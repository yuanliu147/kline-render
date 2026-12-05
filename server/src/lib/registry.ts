/**
 * 数据集注册表 —— Node 侧只存元信息，bars 只存在于 Python 侧车。
 *
 * 旧 Python store 是无界的；现在 Node 和 Python 各存一份，bars 只在侧车，
 * 但注册表仍需 LRU：淘汰时通知侧车 `dataset.release` 释放内存。
 * 被淘汰的 id 返回 `410 dataset_not_found` —— 本来就是既定的"失效"响应，
 * 契约不变。
 */

import { randomUUID } from "node:crypto";
import type { DataRequest } from "./validate.ts";

export interface RegistryEntry {
  id: string;
  request: DataRequest;
  createdAt: number;
}

export interface CreateResult {
  entry: RegistryEntry;
  /** 因超出容量被挤掉的 id，需要通知侧车释放。 */
  evicted: string[];
}

export class DatasetRegistry {
  readonly #entries = new Map<string, RegistryEntry>();
  readonly #capacity: number;

  /** @param capacity 最多保留多少个数据集；0 表示不限制。 */
  constructor(capacity: number) {
    this.#capacity = capacity > 0 ? capacity : Number.POSITIVE_INFINITY;
  }

  /** 登记一个新数据集，返回 `uuid4().hex` 形态的 id（32 位小写十六进制，无横线）。 */
  create(request: DataRequest): CreateResult {
    const entry: RegistryEntry = {
      id: randomUUID().replaceAll("-", ""),
      request,
      createdAt: Date.now(),
    };
    this.#entries.set(entry.id, entry);
    return { entry, evicted: this.#evict() };
  }

  has(id: string): boolean {
    return this.#entries.has(id);
  }

  get(id: string): RegistryEntry | undefined {
    return this.#entries.get(id);
  }

  delete(id: string): boolean {
    return this.#entries.delete(id);
  }

  size(): number {
    return this.#entries.size;
  }

  /** 超出容量时按插入顺序淘汰最旧的。 */
  #evict(): string[] {
    if (this.#capacity === Number.POSITIVE_INFINITY) return [];
    const evicted: string[] = [];
    while (this.#entries.size > this.#capacity) {
      const oldest = this.#entries.keys().next();
      if (oldest.done) break;
      this.#entries.delete(oldest.value);
      evicted.push(oldest.value);
    }
    return evicted;
  }
}
