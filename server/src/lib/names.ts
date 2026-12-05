/**
 * 股票名称查询 —— 读本地 baostock SQLite 的 `stock_basic.code_name`。
 *
 * 为什么不用 DuckDB：`dim_symbol.name` 实测 5586 行**全为 NULL**，不可用。
 *
 * 启动时一次性把 9030 行读进 Map（约 1 MB），无逐请求 I/O、不阻塞事件循环。
 * DB 缺失 / 不可读 / 代码未收录 → 返回 null，**绝不失败请求**。
 * `stock_basic` 里没有 `bj.*` 记录，所以北交所代码永远查不到名称。
 */

import { DatabaseSync } from "node:sqlite";
import { toBaostockCode } from "./symbol.ts";

export interface NamesClient {
  lookup(symbol: string): string | null;
  size(): number;
}

export function createNamesClient(path: string, warn: (message: string) => void): NamesClient {
  const names = new Map<string, string>();
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = db.prepare("SELECT code, code_name FROM stock_basic").all() as Array<{
        code: string;
        code_name: string | null;
      }>;
      for (const row of rows) {
        if (row.code && row.code_name) {
          names.set(row.code, row.code_name);
        }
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
    size() {
      return names.size;
    },
  };
}
