/** 后端 API 客户端 —— 与 `static/app.js::api` 行为一致。 */

import type { DataRequest, Dataset, Snapshot } from "../types.ts";

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function api<T>(url: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
  if (!response.ok) {
    const message = payload?.error?.message;
    throw new ApiError(message ?? `请求失败（${response.status}）`, response.status);
  }
  return payload as T;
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
