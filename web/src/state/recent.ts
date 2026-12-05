/**
 * 最近使用的标的，持久化到 localStorage。
 *
 * key 与条数上限和 `static/app.js` 一致（`kline-render-recent`，最多 5 条）。
 * 新增 `name` 字段；旧条目没有 `name` 时仍要能正常渲染和加载。
 */

import { useSyncExternalStore } from "react";
import type { AssetType, Source } from "../types.ts";

const STORAGE_KEY = "kline-render-recent";
const MAX_ITEMS = 5;

export interface RecentItem {
  key: string;
  symbol: string;
  source: Source;
  asset_type: AssetType;
  /** 股票名称；旧条目可能缺失。 */
  name?: string | null;
}

function load(): RecentItem[] {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]") as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter(
      (item): item is RecentItem =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as RecentItem).key === "string" &&
        typeof (item as RecentItem).symbol === "string",
    );
  } catch {
    return [];
  }
}

let current = load();
const listeners = new Set<() => void>();

export function getRecent(): RecentItem[] {
  return current;
}

export function addRecent(item: Omit<RecentItem, "key">): void {
  const key = `${item.source}:${item.symbol.toUpperCase()}`;
  const next = [{ ...item, key }, ...current.filter((entry) => entry.key !== key)].slice(0, MAX_ITEMS);
  current = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 同 config：写入失败不影响内存中的列表
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useRecent(): RecentItem[] {
  return useSyncExternalStore(subscribe, getRecent, getRecent);
}
