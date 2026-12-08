/** 后端 API 客户端 —— 与 `static/app.js::api` 行为一致。 */

import type { DataRequest, Dataset, Snapshot, StrategyMeta, StrategySnapshot, SymbolEntry } from "../types.ts";
import { apiErrorMessage, type ErrorEnvelope } from "../utils/apiError.ts";

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function unwrap<T>(response: Response): Promise<T> {
  const payload = (await response.json().catch(() => null)) as { error?: ErrorEnvelope } | null;
  if (!response.ok) {
    throw new ApiError(apiErrorMessage(response.status, payload?.error), response.status);
  }
  return payload as T;
}

async function api<T>(url: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  return unwrap<T>(response);
}

export interface SymbolSearchResponse {
  query: string;
  total: number;
  items: SymbolEntry[];
}

/** 按代码或名称关键字搜索证券。 */
export async function searchSymbols(query: string, signal?: AbortSignal): Promise<SymbolSearchResponse> {
  const response = await fetch(`/api/symbols?q=${encodeURIComponent(query)}`, { signal });
  return unwrap<SymbolSearchResponse>(response);
}

export function createDataset(request: DataRequest, signal?: AbortSignal): Promise<Dataset> {
  return api<Dataset>("/api/datasets", request, signal);
}

export function replay(
  datasetId: string,
  cursor: number,
  minBiLen: number,
  signal?: AbortSignal,
): Promise<Snapshot> {
  return api<Snapshot>("/api/replay", { dataset_id: datasetId, cursor, min_bi_len: minBiLen }, signal);
}

/** 可用的非缠论买卖点策略及其参数声明。 */
export async function fetchStrategies(signal?: AbortSignal): Promise<StrategyMeta[]> {
  const response = await fetch("/api/strategies", { signal });
  const payload = await unwrap<{ strategies: StrategyMeta[] }>(response);
  return payload.strategies;
}

/** 按策略计算 ≤ cursor 的买卖点事件。 */
export function strategyReplay(
  datasetId: string,
  cursor: number,
  strategy: string,
  params: Record<string, number>,
  signal?: AbortSignal,
): Promise<StrategySnapshot> {
  return api<StrategySnapshot>("/api/strategy/replay", { dataset_id: datasetId, cursor, strategy, params }, signal);
}
