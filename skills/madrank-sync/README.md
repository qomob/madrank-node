# madrank-sync skill

无安装版 MADRank 用量同步:技能 + 一个钉签脚本(Node 即可运行)。
数字由脚本计算与上传,agent 只负责展示与确认 —— **禁数据诱导虚报**。

## 安装(任选其一)

| 宿主 | 目录 | 方式 |
|---|---|---|
| Claude Code | `~/.claude/skills/madrank-sync/` | 复制本目录 |
| DSH | `~/.dsh/skills/madrank-sync/`(或项目 `.dsh/skills/`) | 复制本目录 |
| Codex | 无技能系统 | 读 `../codex/AGENTS.md`,或用 CLI(见主 README) |

DSH 会自动发现 `skills/madrank-sync/SKILL.md`(frontmatter + 正文),无需重启。

## 校验

```bash
shasum -a 256 scripts/collect.mjs
# 必须与 scripts/collect.mjs.sha256 一致;不一致时拒绝 --sync
```

## 运行

```bash
node scripts/collect.mjs --dry-run            # 先看摘要(无网络)
node scripts/collect.mjs --sync --yes          # 确认后上传
node scripts/collect.mjs --sync --yes --channel=claude-code   # 标记渠道
```

行为:只上传已完成 UTC 日;当天永不外发;幂等(重复跑不双计);
与服务端单调契约一致;身份与 CLI/插件共享(`~/.madrank/usage/installation-id`),
一人一节点。上传后打印 RACE 名次与分享链接(OG 社交卡)。

## 删除数据

脚本不含删除动作。用 CLI(`madrank-node delete`)或发送站内删除请求移除匿名行。

## 构建(开发者)

```bash
node madrank-node/tools/build-skill.mjs   # 重新打包 collect.mjs + sha256
```

产物 = madrank-node src 的 rolldown 单文件化,同一份 parser 代码,单一事实源。

## 获取(用户视角)

| 方式 | 路径 | 状态 |
|---|---|---|
| npm 随包 | 装 @qomob/madrank-node(≥0.2.1)后 `node_modules/@qomob/madrank-node/skills/madrank-sync/` | ✅ 已发布(0.2.1) |
| 官网 /install | madrank.ai/install 提供复制目标与校验命令 | ✅ 已上线 |
| 公开 Git 仓库 | 独立 public repo(skill 源) | 待开(账户决策) |
| Claude Code 市场 | `claude skills add` 一键 | 待公库后注册 |
| DSH 内置目录 | 复制到 ~/.dsh/skills/ | 文档即目录 |

校验:shasum -a 256 scripts/collect.mjs === collect.mjs.sha256(不符即拒绝同步)。

| Claude Code 市场 | `claude skills add qomob/madrank-sync madrank-sync` | ✅ 已上线(github.com/qomob/madrank-sync) |

### Windows 校验

macOS/Linux 用 `shasum -a 256`;Windows PowerShell:

```powershell
Get-FileHash scripts/collect.mjs -Algorithm SHA256
# 与 collect.mjs.sha256 比对(去掉路径头)
```
