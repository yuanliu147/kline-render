/**
 * 把服务端错误信封翻译成给用户看的一句话。
 *
 * `invalid_request` 的信封 message 是笼统的「请求参数不完整或格式错误」，
 * 真正的原因在 `details[{loc, msg}]` 里 —— 不展示出来用户无从判断是哪个字段错了。
 */

const FIELD_LABELS: Record<string, string> = {
  source: "数据源",
  symbol: "证券代码",
  asset_type: "资产类型",
  adjust: "复权口径",
  start: "初始开始日",
  end: "初始截止日",
  until: "数据截止日",
  warmup_bars: "指标预热交易日",
  refresh: "忽略缓存",
  dataset_id: "数据集",
  cursor: "回放位置",
  min_bi_len: "笔最小长度",
};

/** 模型级校验里的英文参数名对用户没有意义，换成界面用语。 */
const MESSAGE_LABELS: Record<string, string> = {
  "日期范围必须满足 start <= end <= until": "日期顺序必须满足：初始开始日 ≤ 初始截止日 ≤ 数据截止日",
};

export interface ErrorEnvelope {
  code?: unknown;
  message?: unknown;
  details?: unknown;
}

export function apiErrorMessage(status: number, envelope: ErrorEnvelope | null | undefined): string {
  const base =
    typeof envelope?.message === "string" && envelope.message ? envelope.message : `请求失败（${status}）`;
  const extra = envelope?.code === "invalid_request" ? describeDetails(envelope.details) : "";
  return extra ? `${base}（${extra}）` : base;
}

function describeDetails(details: unknown): string {
  if (!Array.isArray(details)) return "";
  const parts: string[] = [];
  for (const item of details) {
    if (typeof item !== "object" || item === null) continue;
    const { loc, msg } = item as { loc?: unknown; msg?: unknown };
    if (typeof msg !== "string" || !msg) continue;
    const key = Array.isArray(loc) ? String(loc.at(-1) ?? "") : "";
    const text = msg.replace(/^Value error, /, "");
    parts.push(FIELD_LABELS[key] ? `${FIELD_LABELS[key]}：${MESSAGE_LABELS[text] ?? text}` : (MESSAGE_LABELS[text] ?? text));
  }
  return parts.join("；");
}
