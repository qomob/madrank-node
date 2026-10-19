/**
 * trust.mjs — Parser Trust 层(SPEC §9-10 / §25-27 / 附录 A-7)。
 *
 * 原则:跨厂商 usage 的核心问题不是"有没有数字",而是"数字多可信"。
 * - 不静默补 0;必须区分 0 与 unknown
 * - 每个 parser 有版本号(schema 变化升 @2,不改 @1 —— 历史数据可解释)
 * - placeholder 检测:检测并显著标注;数值仍计数(单事件 1-2 token 数值影响
 *   可忽略),受影响源整体 confidence 降级 derived
 */

export const PARSER_VERSIONS = {
  'claude-code': 'claude-code@1',
  codex: 'codex@1',
  'gemini-cli': 'gemini-cli@1',
  opencode: 'opencode@1',
  dsh: 'dsh@1',
}

/** 发布状态机:experimental → verified → stable(SPEC §65)。 */
export const SOURCE_STATUS = {
  'claude-code': 'verified',
  codex: 'verified',
  'gemini-cli': 'experimental',
  opencode: 'verified',
  dsh: 'verified',
}

/**
 * Claude placeholder output 检测(GH#25941:部分版本落盘 output_tokens 恒 1-2)。
 * 判据:output ≤ 2 且该消息内容长度异常(>200 字符的 JSON 序列化)。
 * @returns {boolean}
 */
export function isClaudePlaceholder(usage, contentJsonLength) {
  const out = typeof usage?.output_tokens === 'number' ? usage.output_tokens : 0
  return out <= 2 && contentJsonLength > 200
}

/** 源整体置信度:出现 placeholder 且占比 >1% → derived(降级而非剔除)。 */
export function sourceConfidence(eventCount, placeholderCount, base = 'exact') {
  if (placeholderCount > 0 && eventCount > 0 && placeholderCount / eventCount > 0.01) return 'derived'
  return base
}

/** 空源元数据模板(每个 collector 的返回骨架,字段全量可观察)。 */
export function emptyScanMeta(source) {
  return {
    source,
    parserVersion: PARSER_VERSIONS[source] ?? source + '@0',
    status: SOURCE_STATUS[source] ?? 'experimental',
    detected: false,
    files: 0,
    usageEvents: 0,
    duplicates: 0,
    invalid: 0,
    placeholderSuspect: 0,
    zeroRows: 0,
    confidence: 'exact',
    warnings: [],
  }
}
