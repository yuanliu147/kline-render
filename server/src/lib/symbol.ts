/**
 * 证券代码规范化 —— `backend/models.py::normalize_symbol` 的 1:1 移植。
 *
 * Node 拥有 DuckDB，必须自己归一化出 `thscode` 才能跑 SQL，因此这个函数
 * 无法回避。测试矩阵与 `tests/test_providers.py` 保持一致。
 */

export type AssetType = "stock" | "index" | "etf";

const EXCHANGE_PATTERN = /^(?:(?<prefix>SH|SZ|BJ)[.-]?(?<prefixCode>\d{6})|(?<suffixCode>\d{6})[.-]?(?<suffix>SH|SZ|BJ))$/;
const BARE_CODE = /^\d{6}$/;

/** 规范化失败时抛出，消息与 Python 侧逐字一致。 */
export class SymbolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SymbolError";
  }
}

/** 将常见证券代码规范为 `600519.SH` 形式。 */
export function normalizeSymbol(symbol: string, assetType: AssetType = "stock"): string {
  const value = symbol.trim().toUpperCase();
  if (!value) {
    throw new SymbolError("证券代码不能为空");
  }

  const match = EXCHANGE_PATTERN.exec(value);
  if (match?.groups) {
    const code = match.groups.prefixCode ?? match.groups.suffixCode;
    const exchange = match.groups.prefix ?? match.groups.suffix;
    return `${code}.${exchange}`;
  }

  if (!BARE_CODE.test(value)) {
    throw new SymbolError("无法识别证券代码，请使用 600519.SH 或 sh.600519 格式");
  }

  if (assetType === "index") {
    if (value.startsWith("000")) return `${value}.SH`;
    if (value.startsWith("399")) return `${value}.SZ`;
    throw new SymbolError("无法判断指数交易所，请明确使用 SH 或 SZ 后缀");
  }

  const first = value[0];
  if (first !== undefined && "569".includes(first)) return `${value}.SH`;
  if (first !== undefined && "0123".includes(first)) return `${value}.SZ`;
  if (first !== undefined && "48".includes(first)) return `${value}.BJ`;
  throw new SymbolError("无法判断证券交易所，请明确使用 SH、SZ 或 BJ 后缀");
}

/** `600519.SH` → `sh.600519`，用于查 baostock 形态的 `stock_basic.code`。 */
export function toBaostockCode(symbol: string): string {
  const [code, exchange] = symbol.split(".");
  return `${(exchange ?? "").toLowerCase()}.${code}`;
}
