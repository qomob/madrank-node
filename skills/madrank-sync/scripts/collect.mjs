// MADRank sync skill collector — @qomob/madrank-node@0.3.0
// Single self-contained artifact; do not edit by hand.
// sha256 pins this file; collect.mjs refuses --sync on mismatch.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { basename, dirname, join } from "node:path";
import { homedir } from "node:os";
//#region src/identity.mjs
/**
* identity.mjs — 身份与本地状态(与 DSH 插件共享,一人一节点)。
*
* 关键决策:installation-id 与 dsh-madrank 插件共用同一文件
* (~/.madrank/usage/installation-id)。同一台机器上插件与本 CLI
* 是同一个节点 —— 服务端 (anonId, date) 单调 upsert 保证按日取
* 最大值,不双计(anonId 相同即同一行 usage_days)。
* 原始安装 UUID 仅通过 TLS 传输用于上报、whoami、删除与 Top 5 认领;
* 服务端加盐哈希后才落库,永不以明文存储或对外返回(protocol v1)。
*/
function dataDir() {
	return process.env.MADRANK_USAGE_DIR ?? join(homedir(), ".madrank", "usage");
}
function installationIdPath() {
	return join(dataDir(), "installation-id");
}
/** 读取或创建安装 ID(与插件同源同格式:一行 UUID)。 */
function readOrCreateInstallationId() {
	const file = installationIdPath();
	try {
		const v = readFileSync(file, "utf8").trim();
		if (v.length >= 8) return v;
	} catch {}
	const id = randomUUID();
	mkdirSync(dataDir(), { recursive: true });
	writeFileSync(file, id + "\n", { mode: 384 });
	return id;
}
/**
* @typedef {Object} NodeState
* @property {1} stateVersion
* @property {Record<string, {total: number, at: number}>} uploadedTotals 已上报日 → 服务端已知总量
* @property {string} [shareToken] whoami 返回的分享令牌(服务端加盐哈希 id)
* @property {string} [maskAnon]
* @property {string} [endpoint]
*/
const STATE_FILE = "node-state.json";
function emptyState() {
	return {
		stateVersion: 1,
		uploadedTotals: {}
	};
}
/** @returns {NodeState} */
function loadState() {
	try {
		const raw = JSON.parse(readFileSync(join(dataDir(), STATE_FILE), "utf8"));
		if (raw && raw.stateVersion === 1 && typeof raw.uploadedTotals === "object") return raw;
	} catch {}
	return emptyState();
}
/** @param {NodeState} s */
function saveState(s) {
	mkdirSync(dataDir(), { recursive: true });
	const tmp = join(dataDir(), STATE_FILE + ".tmp");
	writeFileSync(tmp, JSON.stringify(s));
	renameSync(tmp, join(dataDir(), STATE_FILE));
}
/** 日 yyyy-mm-dd(UTC,已完成日上界)。 */
function yesterdayYmd(now = Date.now()) {
	return (/* @__PURE__ */ new Date(now - 864e5)).toISOString().slice(0, 10);
}
/**
* 模型身份轻量归一(SPEC §12:只做身份归一,不做价格归一)。
* 规则:剥 provider 前缀("anthropic/claude-opus-4-6" → "claude-opus-4-6")。
* 服务端 llm-rank 另有完整 registry,此处只减少模型动物园的重复键。
*/
function canonicalModel(name) {
	if (typeof name !== "string" || name.length === 0) return "unknown";
	const bare = name.includes("/") ? name.slice(name.lastIndexOf("/") + 1) : name;
	return bare.trim().length > 0 ? bare.trim() : name;
}
/**
* 合并多个来源的 days 映射(同日同模型累加)。
* @param {Array<Record<string, Record<string, {inputTokens:number, cacheWrite:number, cacheRead:number, outputTokens:number, requests:number}>>>} sources
*/
function mergeDays(sources) {
	/** @type {Record<string, Record<string, {inputTokens:number, cacheWrite:number, cacheRead:number, outputTokens:number, requests:number}>>} */
	const merged = {};
	for (const days of sources) for (const [ymd, models] of Object.entries(days)) {
		const day = merged[ymd] ??= {};
		for (const [name, b] of Object.entries(models)) {
			const t = day[name] ??= {
				inputTokens: 0,
				cacheWrite: 0,
				cacheRead: 0,
				outputTokens: 0,
				requests: 0
			};
			t.inputTokens += b.inputTokens ?? 0;
			t.cacheWrite += b.cacheWrite ?? 0;
			t.cacheRead += b.cacheRead ?? 0;
			t.outputTokens += b.outputTokens ?? 0;
			t.requests += b.requests ?? 0;
		}
	}
	return merged;
}
/** 某日主指标总量(uncached input + cache-write + output;与 wire / 排名口径一致)。 */
function dayTotal(models) {
	let t = 0;
	for (const b of Object.values(models)) t += (b.inputTokens ?? 0) + (b.cacheWrite ?? 0) + (b.outputTokens ?? 0);
	return t;
}
/** 聚合形状 → wire payload 的 days 段(≤30 日/请求由 sync 分块)。 */
function composeDaysWire(days, dates) {
	return dates.map((ymd) => ({
		date: ymd,
		models: Object.fromEntries(Object.entries(days[ymd]).map(([name, b]) => [name, {
			input: (b.inputTokens ?? 0) + (b.cacheWrite ?? 0),
			cacheRead: b.cacheRead ?? 0,
			output: b.outputTokens ?? 0,
			requests: b.requests ?? 0
		}]))
	}));
}
/**
* 待上传日选择:已完成日(≤ yesterday)、可选回看窗口、跳过未增长日。
* 返回 { toSend, skipped } —— 本地已知总量 ≥ 当前总量(缩水)或相等的日不重传。
*/
function selectPendingDays(days, state, opts = {}) {
	const { maxYmd, limitDays } = opts;
	const all = Object.keys(days).filter((d) => d <= maxYmd).sort();
	const capped = typeof limitDays === "number" && limitDays > 0 ? all.slice(-limitDays) : all;
	const toSend = [];
	const skipped = [];
	for (const ymd of capped) {
		const total = dayTotal(days[ymd]);
		const known = state.uploadedTotals[ymd]?.total;
		if (known !== void 0 && total <= known) {
			skipped.push({
				ymd,
				total,
				known,
				reason: total < known ? "shrunk" : "unchanged"
			});
			continue;
		}
		toSend.push(ymd);
	}
	return {
		toSend,
		skipped
	};
}
//#endregion
//#region src/trust.mjs
/**
* trust.mjs — Parser Trust 层(SPEC §9-10 / §25-27 / 附录 A-7)。
*
* 原则:跨厂商 usage 的核心问题不是"有没有数字",而是"数字多可信"。
* - 不静默补 0;必须区分 0 与 unknown
* - 每个 parser 有版本号(schema 变化升 @2,不改 @1 —— 历史数据可解释)
* - placeholder 检测:检测并显著标注;数值仍计数(单事件 1-2 token 数值影响
*   可忽略),受影响源整体 confidence 降级 derived
*/
const PARSER_VERSIONS = {
	"claude-code": "claude-code@1",
	codex: "codex@1",
	"gemini-cli": "gemini-cli@1",
	opencode: "opencode@1",
	dsh: "dsh@1"
};
/** 发布状态机:experimental → verified → stable(SPEC §65)。 */
const SOURCE_STATUS = {
	"claude-code": "verified",
	codex: "verified",
	"gemini-cli": "experimental",
	opencode: "verified",
	dsh: "verified"
};
/**
* Claude placeholder output 检测(GH#25941:部分版本落盘 output_tokens 恒 1-2)。
* 判据:output ≤ 2 且该消息内容长度异常(>200 字符的 JSON 序列化)。
* @returns {boolean}
*/
function isClaudePlaceholder(usage, contentJsonLength) {
	return (typeof usage?.output_tokens === "number" ? usage.output_tokens : 0) <= 2 && contentJsonLength > 200;
}
/** 源整体置信度:出现 placeholder 且占比 >1% → derived(降级而非剔除)。 */
function sourceConfidence(eventCount, placeholderCount, base = "exact") {
	if (placeholderCount > 0 && eventCount > 0 && placeholderCount / eventCount > .01) return "derived";
	return base;
}
/** 空源元数据模板(每个 collector 的返回骨架,字段全量可观察)。 */
function emptyScanMeta(source) {
	return {
		source,
		parserVersion: PARSER_VERSIONS[source] ?? source + "@0",
		status: SOURCE_STATUS[source] ?? "experimental",
		detected: false,
		files: 0,
		usageEvents: 0,
		duplicates: 0,
		invalid: 0,
		placeholderSuspect: 0,
		zeroRows: 0,
		confidence: "exact",
		warnings: []
	};
}
//#endregion
//#region src/sources/claude-code.mjs
/**
* claude-code.mjs — Claude Code 本机会话日志采集器(parser: claude-code@1)。
*
* 事实源:~/.claude/projects/<projectDir>/<sessionId>.jsonl(Claude Code 官方落盘)。
* 每行一个事件;只消费 type === 'assistant' 且 message.usage 存在的行:
*   message.usage = { input_tokens, cache_creation_input_tokens,
*                     cache_read_input_tokens, output_tokens, ... }
* 口径映射(protocol v1 / 与 dsh-madrank caliber 同族):
*   inputTokens = input_tokens;cacheWrite = cache_creation_input_tokens;
*   cacheRead = cache_read_input_tokens;outputTokens = output_tokens;
*   requests = usage 事件行数(一行 = 一次真实 API 响应)
*
* Trust 层(SPEC §9-10,附录 A-7;背景 GH#25941:部分版本落盘
* output_tokens 为 placeholder 恒 1-2):
* - placeholder 检测:output ≤ 2 且内容序列化 >200 字符 → 计入 placeholderSuspect;
*   数值仍计数(影响可忽略),源置信度按占比降级 derived 并在 doctor 显著标注
* - 幂等:按顶层 uuid 去重(重放/续传重复行不计);模型键经 canonicalModel 归一
* 隐私红线:不读不存 message.content 文本(仅取其序列化长度做 placeholder 判据);
* 只取数字桶 + 模型名 + 时间戳。Parse only fields you need。
*/
function claudeProjectsDir() {
	return process.env.MADRANK_CLAUDE_DIR ?? join(homedir(), ".claude", "projects");
}
/** 递归收集 *.jsonl(项目目录一层 + 兼容更深嵌套)。 */
function listTranscriptFiles(root) {
	const out = [];
	let stack;
	try {
		stack = readdirSync(root, { withFileTypes: true });
	} catch {
		return out;
	}
	for (const e of stack) {
		if (e.name.startsWith(".")) continue;
		const p = join(root, e.name);
		if (e.isDirectory()) out.push(...listTranscriptFiles(p));
		else if (e.isFile() && e.name.endsWith(".jsonl")) out.push(p);
	}
	return out;
}
function num$4(v) {
	return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}
function dayOf$1(ts) {
	if (typeof ts !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(ts)) return null;
	try {
		const d = new Date(ts);
		if (Number.isNaN(d.getTime())) return null;
		return d.toISOString().slice(0, 10);
	} catch {
		return null;
	}
}
/**
* 扫描全部 transcript,产出 per-day per-model 桶 + 信任元数据。
*/
function scanClaudeCode(dir = claudeProjectsDir()) {
	const meta = emptyScanMeta("claude-code");
	const files = listTranscriptFiles(dir);
	meta.files = files.length;
	meta.detected = files.length > 0;
	const days = {};
	const seen = /* @__PURE__ */ new Set();
	for (const file of files) {
		let lines;
		try {
			lines = readFileSync(file, "utf8").split("\n");
		} catch {
			meta.invalid += 1;
			continue;
		}
		for (const line of lines) {
			const trimmed = line.trim();
			if (trimmed.length === 0 || trimmed[0] !== "{") continue;
			let ev;
			try {
				ev = JSON.parse(trimmed);
			} catch {
				meta.invalid += 1;
				continue;
			}
			if (ev?.type !== "assistant") continue;
			const usage = ev?.message?.usage;
			if (!usage || typeof usage !== "object") continue;
			const day = dayOf$1(ev.timestamp);
			if (!day) continue;
			const uuid = typeof ev.uuid === "string" ? ev.uuid : file + ":" + trimmed.length;
			if (seen.has(uuid)) {
				meta.duplicates += 1;
				continue;
			}
			seen.add(uuid);
			let contentLen = 0;
			try {
				contentLen = JSON.stringify(ev.message.content ?? "").length;
			} catch {}
			if (isClaudePlaceholder(usage, contentLen)) meta.placeholderSuspect += 1;
			const model = canonicalModel(typeof ev?.message?.model === "string" && ev.message.model.length > 0 ? ev.message.model : "claude-unknown");
			const bucket = (days[day] ??= {})[model] ??= {
				inputTokens: 0,
				cacheWrite: 0,
				cacheRead: 0,
				outputTokens: 0,
				requests: 0
			};
			bucket.inputTokens += num$4(usage.input_tokens);
			bucket.cacheWrite += num$4(usage.cache_creation_input_tokens);
			bucket.cacheRead += num$4(usage.cache_read_input_tokens);
			bucket.outputTokens += num$4(usage.output_tokens);
			bucket.requests += 1;
			meta.usageEvents += 1;
		}
	}
	meta.confidence = sourceConfidence(meta.usageEvents, meta.placeholderSuspect, "exact");
	if (meta.placeholderSuspect > 0) meta.warnings.push(meta.placeholderSuspect + " event(s) with placeholder-shaped output_tokens (GH#25941 pattern); values kept, source confidence downgraded to " + meta.confidence);
	if (!meta.detected) meta.warnings.push("no transcripts found under " + dir);
	return {
		days,
		...meta
	};
}
//#endregion
//#region src/sources/codex.mjs
/**
* codex.mjs — Codex CLI 本机会话日志采集器(best-effort 口径,诚实标注)。
*
* 事实源:~/.codex/sessions 下(含年份子目录)的 rollout-*.jsonl,以及
* ~/.codex/archived_sessions 下的 rollout-*.jsonl。
* 事件行:{ timestamp, type:'event_msg', payload:{ type:'token_count',
*         info:{ total_token_usage:{input_tokens, cached_input_tokens,
*                output_tokens, ...}, last_token_usage:{...} } } }
* total_token_usage 是会话累计 → 按事件顺序做差分,增量记到较晚事件的那天。
* 模型:就近的 payload.model(turn_context 等行携带);未见则归 'codex'。
* 口径(近似,与主口径同族):
*   uncached input = max(0, input_tokens - cached_input_tokens)
*     —— OpenAI usage 惯例 cached ⊆ input;若某版本日志不符,误差只影响
*        input/cacheRead 两桶的拆分,不影响主指标(两者都不计 cache 计分)。
*   cacheRead = cached_input_tokens;output = output_tokens。
* 幂等:每次全量重扫 + 差分 → 同一文件状态产出相同增量(累计值不变则差为 0)。
* 隐私红线:不读不存消息内容;只取数字桶+模型名+时间戳。
*/
function codexSessionDirs() {
	return [process.env.MADRANK_CODEX_DIR ?? join(homedir(), ".codex", "sessions"), join(homedir(), ".codex", "archived_sessions")];
}
function listFiles(root) {
	const out = [];
	let entries;
	try {
		entries = readdirSync(root, { withFileTypes: true });
	} catch {
		return out;
	}
	for (const e of entries) {
		if (e.name.startsWith(".")) continue;
		const p = join(root, e.name);
		if (e.isDirectory()) out.push(...listFiles(p));
		else if (e.isFile() && e.name.endsWith(".jsonl")) out.push(p);
	}
	return out;
}
const num$3 = (v) => typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
function dayOf(ts) {
	if (typeof ts !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(ts)) return null;
	try {
		const d = new Date(ts);
		if (Number.isNaN(d.getTime())) return null;
		return d.toISOString().slice(0, 10);
	} catch {
		return null;
	}
}
/**
* @returns {{ days: Record<string, Record<string, {inputTokens:number, cacheWrite:number, cacheRead:number, outputTokens:number, requests:number}>>, files: number, usageEvents: number }}
*/
function scanCodex(dirs = codexSessionDirs()) {
	const meta = emptyScanMeta("codex");
	const days = {};
	for (const root of dirs) for (const file of listFiles(root)) {
		meta.files += 1;
		let lines;
		try {
			lines = readFileSync(file, "utf8").split("\n");
		} catch {
			meta.invalid += 1;
			continue;
		}
		let prev = {
			input: 0,
			cached: 0,
			output: 0
		};
		let model = "codex";
		for (const line of lines) {
			const trimmed = line.trim();
			if (trimmed.length === 0 || trimmed[0] !== "{") continue;
			let ev;
			try {
				ev = JSON.parse(trimmed);
			} catch {
				continue;
			}
			const payload = ev?.payload;
			if (payload && typeof payload.model === "string" && payload.model.length > 0) model = canonicalModel(payload.model);
			if (payload?.type !== "token_count") continue;
			const total = payload?.info?.total_token_usage;
			if (!total) continue;
			const cur = {
				input: num$3(total.input_tokens),
				cached: num$3(total.cached_input_tokens),
				output: num$3(total.output_tokens)
			};
			const day = dayOf(ev.timestamp);
			if (day) {
				const dInput = cur.input - prev.input;
				const dCached = cur.cached - prev.cached;
				const dOutput = cur.output - prev.output;
				if (dInput > 0 || dCached > 0 || dOutput > 0) {
					const bucket = (days[day] ??= {})[model] ??= {
						inputTokens: 0,
						cacheWrite: 0,
						cacheRead: 0,
						outputTokens: 0,
						requests: 0
					};
					bucket.inputTokens += Math.max(0, dInput - dCached);
					bucket.cacheRead += Math.max(0, dCached);
					bucket.outputTokens += Math.max(0, dOutput);
					bucket.requests += 1;
					meta.usageEvents += 1;
				}
			}
			prev = cur;
		}
	}
	meta.detected = meta.files > 0;
	meta.confidence = "derived";
	if (!meta.detected) meta.warnings.push("no rollout files found under " + dirs.join(", "));
	return {
		days,
		...meta
	};
}
//#endregion
//#region src/sources/gemini-cli.mjs
/**
* gemini-cli.mjs — Gemini CLI 会话采集器(parser: gemini-cli@1,experimental)。
*
* 事实源:~/.gemini/tmp/<projectHash>/chats/*.json(官方 session-management:
* 本地保存 conversation history / tool executions / token usage)。
* 形态:会话 JSON 内各 model turn 携带 usageMetadata:
*   { promptTokenCount, candidatesTokenCount?, cachedContentTokenCount?,
*     thoughtsTokenCount? }(Gemini API 惯例:prompt 含 cached,cached 单列)
*
* 本机无会话样本 → 按 tolerant walker 实现:深度遍历,凡出现
* usageMetadata 形状节点即计一事件;模型名取遍历路径上最近的 model 字符串。
* 口径(SPEC §11):
*   inputTokens = max(0, prompt - cached)   ← adapter 明确提供,caliber 不猜
*   cacheRead   = cached
*   outputTokens = candidates + thoughts    ← thoughts(推理)归输出侧(附录 A-6)
* 隐私红线:walker 只识别 usageMetadata/model 键,不收集任何内容字段。
*/
function geminiTmpDir() {
	return process.env.MADRANK_GEMINI_DIR ?? join(homedir(), ".gemini", "tmp");
}
function listChatFiles(root) {
	const out = [];
	let entries;
	try {
		entries = readdirSync(root, { withFileTypes: true });
	} catch {
		return out;
	}
	for (const e of entries) {
		if (e.name.startsWith(".")) continue;
		const p = join(root, e.name);
		if (e.isDirectory()) {
			const sub = e.isDirectory() ? safeList(p) : [];
			for (const s of sub) if (s.isDirectory() && s.name === "chats") {
				for (const f of safeList(join(p, s.name))) if (f.isFile() && f.name.endsWith(".json")) out.push(join(p, s.name, f.name));
			}
		}
	}
	return out;
}
function safeList(dir) {
	try {
		return readdirSync(dir, { withFileTypes: true });
	} catch {
		return [];
	}
}
const num$2 = (v) => typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
function isUsageNode(v) {
	return typeof v === "object" && v !== null && typeof v.promptTokenCount === "number" && Number.isFinite(v.promptTokenCount);
}
/** 深度遍历:收集 usageMetadata 节点;沿途记住最近的 model 字符串。 */
function walk(node, model, out) {
	if (Array.isArray(node)) {
		for (const item of node) walk(item, model, out);
		return;
	}
	if (typeof node !== "object" || node === null) return;
	let nextModel = model;
	if (typeof node.model === "string" && node.model.length > 0) nextModel = node.model;
	if (isUsageNode(node)) {
		out.push({
			usage: node,
			model: nextModel
		});
		return;
	}
	for (const v of Object.values(node)) walk(v, nextModel, out);
}
function scanGeminiCli(dir = geminiTmpDir()) {
	const meta = emptyScanMeta("gemini-cli");
	const days = {};
	const files = listChatFiles(dir);
	meta.files = files.length;
	meta.detected = files.length > 0;
	meta.confidence = "derived";
	for (const file of files) {
		let root;
		try {
			root = JSON.parse(readFileSync(file, "utf8"));
		} catch {
			meta.invalid += 1;
			continue;
		}
		const found = [];
		walk(root, "gemini-unknown", found);
		for (const { usage, model } of found) {
			const prompt = num$2(usage.promptTokenCount);
			const cached = num$2(usage.cachedContentTokenCount);
			const candidates = num$2(usage.candidatesTokenCount);
			const thoughts = num$2(usage.thoughtsTokenCount);
			if (prompt === 0 && cached === 0 && candidates === 0 && thoughts === 0) {
				meta.zeroRows += 1;
				continue;
			}
			const ts = typeof usage.timestamp === "string" ? usage.timestamp : null;
			let day = null;
			if (ts) try {
				day = new Date(ts).toISOString().slice(0, 10);
			} catch {
				day = null;
			}
			else day = fileDayHeuristic(file);
			if (!day) {
				meta.invalid += 1;
				continue;
			}
			const key = canonicalModel(model);
			const bucket = (days[day] ??= {})[key] ??= {
				inputTokens: 0,
				cacheWrite: 0,
				cacheRead: 0,
				outputTokens: 0,
				requests: 0
			};
			bucket.inputTokens += Math.max(0, prompt - cached);
			bucket.cacheRead += cached;
			bucket.outputTokens += candidates + thoughts;
			bucket.requests += 1;
			meta.usageEvents += 1;
		}
	}
	if (!meta.detected) meta.warnings.push("no chat files found under " + dir + " (experimental adapter)");
	return {
		days,
		...meta
	};
}
/** 无时间戳时的降级:从文件名(常含时间戳前缀)提取日期;失败返回 null。 */
function fileDayHeuristic(file) {
	const m = file.match(/(20\d{2})-?(\d{2})-?(\d{2})/);
	return m ? m[1] + "-" + m[2] + "-" + m[3] : null;
}
//#endregion
//#region src/sources/opencode.mjs
/**
* opencode.mjs — OpenCode 采集器(parser: opencode@1;SQLite 后端)。
*
* 事实源:~/.local/share/opencode/opencode.db(OpenCode v1.14+ 已从文件存储
* 迁移到 SQLite,ccusage#966 实锤 → 版本/后端感知是硬要求)。
* 实测 schema:message(id, session_id, time_created, time_updated, data JSON);
* data = { role, tokens: { total, input, output, reasoning, cache:{read,write} },
*          modelID, providerID, ... },且 input+output+reasoning = total(disjoint)。
*
* 口径(附录 A-6):
*   inputTokens  = tokens.input
*   outputTokens = tokens.output + tokens.reasoning   ← reasoning 归输出侧
*   cacheRead    = tokens.cache.read;cacheWrite = tokens.cache.write
*   requests     = total>0 的行数;全零行(进行中/占位)剔除并计数
* 依赖:node:sqlite(Node ≥22.5;不可用时检测告警降级,不硬崩 —— SPEC §28)。
* 隐私红线:SELECT 仅 time_created + data;data 只取 tokens/modelID 字段。
*/
function opencodeDbPath() {
	return process.env.MADRANK_OPENCODE_DB ?? join(homedir(), ".local", "share", "opencode", "opencode.db");
}
const num$1 = (v) => typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
async function loadSqlite() {
	try {
		return await import("node:sqlite");
	} catch {
		return null;
	}
}
/**
* 异步入口(bin 用 await 调用)。readOnly 打开;WAL 库只读打开安全。
*/
async function scanOpencode(dbPath = opencodeDbPath()) {
	const meta = emptyScanMeta("opencode");
	const days = {};
	if (!existsSync(dbPath)) {
		meta.warnings.push("no opencode.db at " + dbPath);
		return {
			days,
			...meta
		};
	}
	meta.detected = true;
	const mod = await loadSqlite();
	if (!mod) {
		meta.warnings.push("node:sqlite unavailable (requires Node >= 22.5); source skipped");
		return {
			days,
			...meta
		};
	}
	let db;
	try {
		db = new mod.DatabaseSync(dbPath, { readOnly: true });
	} catch (e) {
		meta.warnings.push("cannot open db: " + (e instanceof Error ? e.message : String(e)));
		return {
			days,
			...meta
		};
	}
	try {
		const rows = db.prepare("SELECT time_created, data FROM message ORDER BY time_created").all();
		meta.files = 1;
		for (const row of rows) {
			let data;
			try {
				data = JSON.parse(row.data);
			} catch {
				meta.invalid += 1;
				continue;
			}
			const tokens = data?.tokens;
			if (!tokens || typeof tokens !== "object") continue;
			const input = num$1(tokens.input);
			const output = num$1(tokens.output);
			const reasoning = num$1(tokens.reasoning);
			if (input === 0 && output === 0 && reasoning === 0 && num$1(tokens.cache?.read) === 0) {
				meta.zeroRows += 1;
				continue;
			}
			const t = typeof row.time_created === "number" ? row.time_created : 0;
			if (t <= 0) {
				meta.invalid += 1;
				continue;
			}
			const day = new Date(t).toISOString().slice(0, 10);
			const model = canonicalModel(typeof data.modelID === "string" && data.modelID.length > 0 ? data.modelID : "opencode-unknown");
			const bucket = (days[day] ??= {})[model] ??= {
				inputTokens: 0,
				cacheWrite: 0,
				cacheRead: 0,
				outputTokens: 0,
				requests: 0
			};
			bucket.inputTokens += input;
			bucket.outputTokens += output + reasoning;
			bucket.cacheRead += num$1(tokens.cache?.read);
			bucket.cacheWrite += num$1(tokens.cache?.write);
			bucket.requests += 1;
			meta.usageEvents += 1;
		}
	} catch (e) {
		meta.warnings.push("query failed: " + (e instanceof Error ? e.message : String(e)));
	} finally {
		try {
			db.close();
		} catch {}
	}
	meta.confidence = "exact";
	return {
		days,
		...meta
	};
}
//#endregion
//#region src/sources/dsh-store.mjs
/**
* dsh-store.mjs — DSH 插件聚合投影读取器(parser: dsh@1)。
*
* 事实源:~/.madrank/usage/usage-store.json(dsh-madrank 插件的本地派生聚合:
* sessions → days → models 四桶;成熟链路的口径复用,不重新解析宿主日志)。
*
* 双上传不双计:插件与 CLI 共享 installation-id(同一 anonId);
* 两边对同一日的数字由服务端 (anonId, date) 单调幂等取最大值吸收。
*
* 隐私红线:只读聚合数字;不含任何会话内容(该文件本身就没有内容字段)。
*/
function dshStorePath() {
	return join(dataDir(), "usage-store.json");
}
const num = (v) => typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
function scanDshStore(file = dshStorePath()) {
	const meta = emptyScanMeta("dsh");
	const days = {};
	if (!existsSync(file)) {
		meta.warnings.push("no plugin store at " + file + " (DSH plugin not installed/not used)");
		return {
			days,
			...meta
		};
	}
	meta.detected = true;
	meta.files = 1;
	let store;
	try {
		store = JSON.parse(readFileSync(file, "utf8"));
	} catch {
		meta.invalid += 1;
		meta.warnings.push("usage-store.json unreadable; source skipped");
		return {
			days,
			...meta
		};
	}
	const sessions = store?.sessions;
	if (typeof sessions !== "object" || sessions === null) {
		meta.warnings.push("usage-store.json has no sessions; nothing to read");
		return {
			days,
			...meta
		};
	}
	for (const session of Object.values(sessions)) {
		const sessionDays = session?.days;
		if (typeof sessionDays !== "object" || sessionDays === null) continue;
		for (const [ymd, day] of Object.entries(sessionDays)) {
			if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) continue;
			const models = day?.models;
			if (typeof models !== "object" || models === null) continue;
			for (const [rawName, b] of Object.entries(models)) {
				const key = canonicalModel(rawName);
				const bucket = (days[ymd] ??= {})[key] ??= {
					inputTokens: 0,
					cacheWrite: 0,
					cacheRead: 0,
					outputTokens: 0,
					requests: 0
				};
				bucket.inputTokens += num(b.inputTokens);
				bucket.outputTokens += num(b.outputTokens);
				bucket.cacheRead += num(b.cacheReadTokens);
				bucket.cacheWrite += num(b.cacheWriteTokens);
				bucket.requests += num(b.requests);
				meta.usageEvents += 1;
			}
		}
	}
	meta.confidence = "exact";
	return {
		days,
		...meta
	};
}
//#endregion
//#region src/doctor.mjs
/**
* doctor.mjs — 源编排 + 健康报告(SPEC §4 doctor / §33 reconcile)。
*
* Parser 的可信度必须可观察,而不是藏在代码里:
* 每源输出 detected / files / events / duplicates / invalid / placeholder /
* zeroRows / confidence / parserVersion / warnings,末尾 Healthy/Warnings/Errors 汇总。
* 错误隔离(SPEC §28):单源抛错 → 记录该源 failed,其余源继续。
*/
const SOURCE_ORDER = [
	"claude-code",
	"codex",
	"gemini-cli",
	"opencode",
	"dsh"
];
/** 短别名(CLI/skill 友好):claude→claude-code,gemini→gemini-cli。 */
function resolveSourceId(id) {
	if (id === "claude") return "claude-code";
	if (id === "gemini") return "gemini-cli";
	return id;
}
/** 全源(或指定源)扫描;async 仅因 opencode(node:sqlite 动态 import)。 */
async function runSources(only = "all") {
	const wanted = only === "all" ? SOURCE_ORDER : [resolveSourceId(only)];
	const out = [];
	for (const id of wanted) try {
		if (id === "claude-code") out.push(scanClaudeCode());
		else if (id === "codex") out.push(scanCodex());
		else if (id === "gemini-cli") out.push(scanGeminiCli());
		else if (id === "opencode") out.push(await scanOpencode());
		else if (id === "dsh") out.push(scanDshStore());
		else out.push({
			source: id,
			days: {},
			detected: false,
			warnings: ["unknown source"],
			files: 0,
			usageEvents: 0,
			duplicates: 0,
			invalid: 0,
			placeholderSuspect: 0,
			zeroRows: 0,
			confidence: "exact",
			parserVersion: id + "@0",
			status: "experimental"
		});
	} catch (err) {
		out.push({
			source: id,
			days: {},
			detected: true,
			files: 0,
			usageEvents: 0,
			duplicates: 0,
			invalid: 0,
			placeholderSuspect: 0,
			zeroRows: 0,
			confidence: "estimated",
			parserVersion: id + "@?",
			status: "experimental",
			failed: true,
			warnings: ["collector threw: " + (err instanceof Error ? err.message : String(err))]
		});
	}
	return out;
}
//#endregion
//#region src/sync.mjs
/**
* sync.mjs — 上传循环(退避重试 + 状态回写 + race 消费)。
*
* 语义对齐 dsh-madrank sync.ts:
* - 只上传已完成 UTC 日(当天永不外发 —— selectPendingDays 已过滤);
* - 幂等:本地状态 + 服务端 (anonId, date) 单调 upsert 双保险;
* - 失败退避(1s/3s/9s ×3),网络异常不丢状态(仅成功请求回写);
* - race 段宽容解析:缺 shape 只影响展示,不影响上传判定。
*/
const DEFAULT_ENDPOINT = "https://madrank.ai/api/usage/ingest";
/** @returns {{rank:number,total:number,topPct:number}|null} */
function parseRaceMe(raw) {
	const me = raw?.me;
	if (typeof me !== "object" || me === null) return null;
	const { rank, total, topPct } = me;
	if (![
		rank,
		total,
		topPct
	].every((v) => typeof v === "number" && Number.isFinite(v))) return null;
	return {
		rank,
		total,
		topPct
	};
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/**
* 上传选定日期(30 日/请求分块)。
* @param {{ anonId: string, days: any, dates: string[], endpoint?: string, fetchImpl?: typeof fetch, clientVersion?: string, onProgress?: (info: {sent: number, total: number}) => void }} args
* @returns {Promise<{ outcomes: Array<{date:string, ok:boolean, detail?:string}>, race: any, raceMe: null | {rank:number,total:number,topPct:number} }>}
*/
async function uploadDays({ anonId, days, dates, endpoint = DEFAULT_ENDPOINT, fetchImpl = fetch, clientVersion, onProgress }) {
	const outcomes = [];
	let race = null;
	let raceMe = null;
	const chunks = [];
	for (let i = 0; i < dates.length; i += 30) chunks.push(dates.slice(i, i + 30));
	let sent = 0;
	for (const chunk of chunks) {
		const body = {
			anonId,
			schemaVersion: 1,
			sourceClientVersion: clientVersion ?? "0.3.0",
			days: composeDaysWire(days, chunk)
		};
		let ok = false;
		let lastErr = "";
		for (let attempt = 0; attempt < 3 && !ok; attempt++) try {
			const res = await fetchImpl(endpoint, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body)
			});
			if (res.ok) {
				ok = true;
				try {
					const parsed = await res.json();
					if (parsed && typeof parsed === "object") race = parsed.race ?? race;
				} catch {}
				for (const date of chunk) outcomes.push({
					date,
					ok: true
				});
			} else {
				lastErr = "http " + res.status;
				if (res.status >= 400 && res.status < 500 && res.status !== 429) break;
				await sleep(1e3 * 3 ** attempt);
			}
		} catch (err) {
			lastErr = err instanceof Error ? err.message : String(err);
			await sleep(1e3 * 3 ** attempt);
		}
		if (!ok) {
			for (const date of chunk) outcomes.push({
				date,
				ok: false,
				detail: lastErr
			});
			break;
		}
		sent += chunk.length;
		onProgress?.({
			sent,
			total: dates.length
		});
	}
	raceMe = parseRaceMe(race);
	return {
		outcomes,
		race,
		raceMe
	};
}
/** 成功后回写状态(逐日总量)。 */
function recordUploaded(state, days, dates) {
	for (const ymd of dates) state.uploadedTotals[ymd] = {
		total: dayTotal(days[ymd]),
		at: Date.now()
	};
}
//#endregion
//#region src/share.mjs
/**
* share.mjs — whoami + 分享链接构建。
*
* whoami:POST /api/usage/whoami { anonId: 原始安装 ID }
*   → { ok, maskAnon, shareToken }。shareToken = 服务端加盐哈希后的
*   节点 id(u+16hex)。它只标识一个匿名节点,不含任何账户信息;
*   持有者可查看该节点的公开榜数据(榜面本就公开,token 只是地址)。
* 分享链接指向 /share/<token>?utm_source=... —— 页面 OG 图由
* /api/og/usage 动态渲染(社交平台自动作为配图),内含 madrank.ai 榜单入口。
*/
function whoamiEndpointFrom(ingestEndpoint) {
	return ingestEndpoint.replace(/\/api\/usage\/ingest\/?$/, "/api/usage/whoami");
}
function siteOriginFrom(ingestEndpoint) {
	try {
		return new URL(ingestEndpoint).origin;
	} catch {
		return "https://madrank.ai";
	}
}
/** token 形状校验(与服务端 lib/share.ts 同规则):u + 16 hex。 */
function isValidShareToken(t) {
	return typeof t === "string" && /^u[0-9a-f]{16}$/.test(t);
}
/**
* @returns {Promise<{ok: boolean, maskAnon?: string, shareToken?: string, detail?: string}>}
*/
async function fetchShareToken(anonId, ingestEndpoint, fetchImpl = fetch) {
	const url = whoamiEndpointFrom(ingestEndpoint);
	try {
		const res = await fetchImpl(url, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ anonId })
		});
		if (!res.ok) return {
			ok: false,
			detail: "http " + res.status
		};
		const body = await res.json();
		if (!isValidShareToken(body?.shareToken)) return {
			ok: false,
			detail: "bad token shape"
		};
		return {
			ok: true,
			maskAnon: body.maskAnon,
			shareToken: body.shareToken
		};
	} catch (err) {
		return {
			ok: false,
			detail: err instanceof Error ? err.message : String(err)
		};
	}
}
function buildShareUrl(shareToken, ingestEndpoint, utmSource = "node-cli") {
	const base = siteOriginFrom(ingestEndpoint);
	const token = isValidShareToken(shareToken) ? shareToken : "";
	return base + (token ? "/share/" + token : "/rank") + "?utm_source=" + encodeURIComponent(utmSource) + "&utm_campaign=usage-node";
}
const SELF = fileURLToPath(import.meta.url);
const SHA_FILE = join(dirname(SELF), basename(SELF) + ".sha256");
const fmt = (n) => {
	if (!Number.isFinite(n)) return "0";
	if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
	if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
	if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
	return String(n);
};
function selfIntegrityOk() {
	try {
		if (!existsSync(SHA_FILE)) return false;
		const pinned = readFileSync(SHA_FILE, "utf8").trim().split(/\s+/)[0];
		return createHash("sha256").update(readFileSync(SELF)).digest("hex") === pinned;
	} catch {
		return false;
	}
}
function parseArgs(argv) {
	const flags = {
		mode: "dry",
		channel: "claude-code",
		yes: false,
		source: "all",
		endpoint: process.env.MADRANK_ENDPOINT ?? "https://madrank.ai/api/usage/ingest"
	};
	for (const a of argv) {
		if (a === "--sync") flags.mode = "sync";
		if (a === "--dry-run") flags.mode = "dry";
		if (a === "--yes") flags.yes = true;
		if (a.startsWith("--channel=")) flags.channel = a.slice(10);
		if (a.startsWith("--source=")) flags.source = a.slice(9);
		if (a.startsWith("--endpoint=")) flags.endpoint = a.slice(11);
	}
	return flags;
}
async function run() {
	const flags = parseArgs(process.argv.slice(2));
	const channel = /^[a-z0-9-]{1,24}$/.test(flags.channel) ? flags.channel : "claude-code";
	const clientVersion = "skill:" + channel + "@0.3.0";
	const anonId = readOrCreateInstallationId();
	const state = loadState();
	const scans = await runSources(flags.source);
	const days = mergeDays(scans.map((s) => s.days));
	const maxYmd = yesterdayYmd();
	const allDays = Object.keys(days).filter((d) => d <= maxYmd).sort();
	let total7d = 0;
	for (const d of allDays.slice(-7)) total7d += dayTotal(days[d]);
	const lines = ["MADRank sync · skill channel " + clientVersion];
	let unhealthy = 0;
	for (const s of scans) {
		const mark = s.failed ? "✗" : s.detected ? "✓" : "–";
		const bits = [];
		if (s.detected && !s.failed) {
			bits.push(s.usageEvents + " records");
			bits.push(fmt(totalPrimaryOf(s.days)) + " all-time");
			if (s.placeholderSuspect > 0) bits.push("⚠ " + s.placeholderSuspect + " placeholder-shaped");
			if (s.invalid > 0) bits.push("⚠ " + s.invalid + " invalid lines");
			if (s.confidence !== "exact") bits.push(s.confidence);
		} else unhealthy += 1;
		lines.push("  " + mark + " " + s.source + (bits.length ? ": " + bits.join(" · ") : ""));
	}
	lines.push("  completed days: " + allDays.length + " · last-7d primary: " + fmt(total7d));
	lines.push("  will upload only completed UTC days; today never.");
	if (flags.mode === "dry") {
		console.log(lines.join("\n"));
		console.log(selfIntegrityOk() ? "  integrity: pinned hash OK" : "  integrity: NOT VERIFIED (abort sync until rehash)");
		return 0;
	}
	if (!selfIntegrityOk()) {
		console.error("REFUSED: collect.mjs hash does not match its pinned sha256 — do not run --sync until the package is re-verified.");
		return 3;
	}
	const { toSend, skipped } = selectPendingDays(days, state, { maxYmd });
	lines.push("  to upload: " + toSend.length + " days" + (skipped.length ? " (" + skipped.length + " already known)" : ""));
	console.log(lines.join("\n"));
	if (!flags.yes) {
		console.error("REFUSED: --sync requires explicit user confirmation (--yes). Ask the user first; never decide on your own.");
		return 2;
	}
	if (toSend.length === 0) {
		console.log("  up to date — nothing to upload.");
		return 0;
	}
	const up = await uploadDays({
		anonId,
		days,
		dates: toSend,
		endpoint: flags.endpoint,
		clientVersion
	});
	const failed = up.outcomes.filter((o) => !o.ok);
	if (failed.length > 0) {
		console.error("  upload failed: " + failed.map((f) => f.date + "(" + f.detail + ")").join(", "));
		return 1;
	}
	recordUploaded(state, days, toSend);
	state.endpoint = flags.endpoint;
	saveState(state);
	if (up.raceMe) console.log("  RACE: #" + up.raceMe.rank + "/" + (up.race?.participants ?? "?") + " · " + fmt(up.raceMe.total) + " tokens · top " + up.raceMe.topPct + "%");
	const token = await fetchShareToken(anonId, flags.endpoint);
	if (token.ok) console.log("  share: " + buildShareUrl(token.shareToken, flags.endpoint, "skill-" + channel));
	return 0;
}
function totalPrimaryOf(days) {
	let t = 0;
	for (const d of Object.values(days)) t += dayTotal(d);
	return t;
}
run().then((code) => {
	process.exitCode = code;
}).catch((err) => {
	console.error("collect failed: " + (err instanceof Error ? err.message : String(err)));
	process.exitCode = 1;
});
//#endregion
export {};
