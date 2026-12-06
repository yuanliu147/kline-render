/**
 * 证券名录 —— 读本地 baostock SQLite 的 `stock_basic`。
 *
 * 为什么不用 DuckDB：`dim_symbol.name` 实测 5586 行**全为 NULL**，不可用。
 *
 * 启动时一次性把全部行读进内存，无逐请求 I/O、不阻塞事件循环：
 * - `lookup()` 供 `/api/datasets` 注入 `meta.name`
 * - `search()` 供 `/api/symbols` 按代码或名称关键字筛选
 *
 * DB 缺失 / 不可读 / 代码未收录 → 返回 null，**绝不失败请求**。
 * `stock_basic` 里没有 `bj.*` 记录，所以北交所代码永远查不到名称。
 */

import { DatabaseSync } from "node:sqlite";
import type { AssetType } from "./symbol.ts";
import { toBaostockCode } from "./symbol.ts";

export interface SymbolEntry {
  /** `600519.SH` 形态。 */
  symbol: string;
  code: string;
  name: string;
  asset_type: AssetType;
  status: "listed" | "delisted";
}

export interface SymbolSearchResult {
  /** 命中总数（截断到 limit 之前）。 */
  total: number;
  items: SymbolEntry[];
}

export interface NamesClient {
  lookup(symbol: string): string | null;
  search(query: string, limit?: number): SymbolSearchResult;
  size(): number;
}

/** `stock_basic.type`：1 股票、2 指数、5 ETF；3 其它、4 可转债本工具不支持，不进搜索。 */
const TYPE_TO_ASSET = new Map<number, AssetType>([
  [1, "stock"],
  [2, "index"],
  [5, "etf"],
]);

export const DEFAULT_SEARCH_LIMIT = 20;
export const MAX_SEARCH_LIMIT = 50;

interface IndexedEntry extends SymbolEntry {
  /** `sh.600519`，用户可能按 baostock 形态输入。 */
  baostock: string;
  /** `SH600519`，容忍 `sh600519` / `600519-sh` 之类写法。 */
  compact: string;
}

export function createNamesClient(path: string, warn: (message: string) => void): NamesClient {
  const names = new Map<string, string>();
  const entries: IndexedEntry[] = [];
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = db
        .prepare("SELECT code, code_name, type, status FROM stock_basic")
        .all() as Array<{
        code: string;
        code_name: string | null;
        type: number | null;
        status: number | null;
      }>;
      for (const row of rows) {
        if (!row.code || !row.code_name) continue;
        names.set(row.code, row.code_name);

        const assetType = TYPE_TO_ASSET.get(Number(row.type));
        // key 形如 `sh.600519`，交易所后缀是 key 的一部分
        const [exchange, code] = row.code.split(".");
        if (!assetType || !exchange || !code) continue;
        const suffix = exchange.toUpperCase();
        entries.push({
          symbol: `${code}.${suffix}`,
          code,
          name: row.code_name,
          asset_type: assetType,
          status: Number(row.status) === 1 ? "listed" : "delisted",
          baostock: row.code,
          compact: `${suffix}${code}`,
        });
      }
    } finally {
      db.close();
    }
  } catch (error) {
    warn(`股票名称库不可用，meta.name 将恒为 null：${String(error)}`);
  }

  return {
    lookup(symbol) {
      // key 是 `sh.600519` 形态，交易所后缀是 key 的一部分：
      // 000001.SH（上证综合指数）与 000001.SZ（平安银行）是两行
      return names.get(toBaostockCode(symbol)) ?? null;
    },
    search(query, limit = DEFAULT_SEARCH_LIMIT) {
      const text = query.trim();
      if (!text || entries.length === 0) return { total: 0, items: [] };

      const hits: Array<{ entry: IndexedEntry; score: number }> = [];
      for (const entry of entries) {
        const score = matchScore(entry, text);
        if (score >= 0) hits.push({ entry, score });
      }
      hits.sort(
        (a, b) =>
          a.score - b.score ||
          Number(a.entry.status === "delisted") - Number(b.entry.status === "delisted") ||
          a.entry.code.localeCompare(b.entry.code),
      );

      const size = Math.min(Math.max(Math.trunc(limit), 1), MAX_SEARCH_LIMIT);
      return {
        total: hits.length,
        items: hits.slice(0, size).map((hit) => {
          const { baostock: _baostock, compact: _compact, ...entry } = hit.entry;
          return entry;
        }),
      };
    },
    size() {
      return names.size;
    },
  };
}

/**
 * 排序优先级：精确代码 > 代码前缀 > 名称精确 > 名称前缀 > 名称包含。
 * 返回 -1 表示不命中。
 */
function matchScore(entry: IndexedEntry, query: string): number {
  const upper = query.toUpperCase();
  const lower = query.toLowerCase();
  const compact = upper.replace(/[.\-_\s]/g, "");

  if (entry.code === query || entry.symbol === upper || entry.baostock === lower) return 0;
  if (compact.length > 0 && entry.compact === compact) return 0;
  if (entry.code.startsWith(query)) return 1;
  if (compact.length > 0 && entry.compact.startsWith(compact)) return 1;
  if (entry.name === query) return 2;
  if (entry.name.startsWith(query)) return 3;
  if (entry.name.includes(query)) return 4;
  return -1;
}
