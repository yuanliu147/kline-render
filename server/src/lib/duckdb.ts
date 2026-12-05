/**
 * DuckDB 只读访问。
 *
 * SQL 与参数和 `backend/providers.py::_load_duckdb` 逐字一致；去重、排序、
 * 特征计算都在 Python 侧车完成，Node 只负责取原始行。
 */

import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";
import { AppError } from "./errors.ts";
import type { Adjust } from "./validate.ts";

const TABLES: Record<Adjust, string> = {
  raw: "v_daily",
  qfq: "v_daily_qfq",
  hfq: "v_daily_hfq",
};

/** DuckDB 的一行原始数据，位置顺序即 SELECT 的列顺序。 */
export type RawRow = Array<string | number | null>;

export interface DuckDBClient {
  queryBars(
    symbol: string,
    adjust: Adjust,
    start: string,
    until: string,
    warmupBars: number,
  ): Promise<{ warmupRows: RawRow[]; mainRows: RawRow[] }>;
  close(): void;
}

/** 把 DuckDB 的 DATE 值转成 `YYYY-MM-DD`，与 Python 的 `_as_date(str(v)[:10])` 对齐。 */
function normalizeCell(value: unknown): string | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string") return value;
  // DuckDBDateValue / DuckDBTimestampValue 的 toString() 就是 ISO 形态
  return String(value).slice(0, 10);
}

export async function createDuckDBClient(path: string): Promise<DuckDBClient> {
  let instance: DuckDBInstance;
  try {
    instance = await DuckDBInstance.create(path, { access_mode: "READ_ONLY" });
  } catch (error) {
    throw new AppError(500, "DUCKDB_QUERY_FAILED", "DuckDB 数据查询失败", String(error));
  }

  return {
    async queryBars(symbol, adjust, start, until, warmupBars) {
      const table = TABLES[adjust];
      let connection: DuckDBConnection | undefined;
      try {
        connection = await instance.connect();

        let warmupRows: RawRow[] = [];
        if (warmupBars > 0) {
          const reader = await connection.runAndReadAll(
            `SELECT date, open, high, low, close, volume, amount FROM ${table} ` +
              "WHERE thscode = ? AND date < ? ORDER BY date DESC LIMIT ?",
            [symbol, start, warmupBars],
          );
          warmupRows = reader.getRows().map((row) => row.map(normalizeCell));
        }

        const reader = await connection.runAndReadAll(
          `SELECT date, open, high, low, close, volume, amount FROM ${table} ` +
            "WHERE thscode = ? AND date >= ? AND date <= ? ORDER BY date ASC",
          [symbol, start, until],
        );
        const mainRows = reader.getRows().map((row) => row.map(normalizeCell));

        return { warmupRows, mainRows };
      } catch (error) {
        throw new AppError(500, "DUCKDB_QUERY_FAILED", "DuckDB 数据查询失败", String(error));
      } finally {
        connection?.closeSync();
      }
    },
    close() {
      instance.closeSync();
    },
  };
}
