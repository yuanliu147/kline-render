/** 证券代码 / 名称搜索框：输入关键字命中代码或名称，选中后回填。 */

import { AutoComplete, Spin } from "antd";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { searchSymbols } from "../api/client.ts";
import type { SymbolEntry } from "../types.ts";
import { assetName } from "../utils/format.ts";

const DEBOUNCE_MS = 180;

interface Option {
  value: string;
  label: ReactNode;
}

export interface SymbolSearchProps {
  value: string;
  /** 输入框文本变化（含自由输入，未选中列表项时也生效）。 */
  onChange: (value: string) => void;
  /** 选中搜索命中项。 */
  onPick: (hit: SymbolEntry) => void;
  disabled?: boolean;
}

export function SymbolSearch({ value, onChange, onPick, disabled }: SymbolSearchProps) {
  const [options, setOptions] = useState<Option[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const hits = useRef(new Map<string, SymbolEntry>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const controller = useRef<AbortController | null>(null);
  // 选中后 antd 可能再回调一次 onSearch（文本变成代码），跳过这次以免重开下拉
  const suppress = useRef<string | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      controller.current?.abort();
    },
    [],
  );

  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    controller.current?.abort();
    hits.current = new Map();
    setOptions([]);
    setLoading(false);
    setSearched(false);
  };

  const handleSearch = (text: string) => {
    if (suppress.current !== null) {
      const selected = suppress.current;
      suppress.current = null;
      if (text === selected) return;
    }
    if (timer.current) clearTimeout(timer.current);

    const query = text.trim();
    if (!query) {
      clear();
      return;
    }

    setLoading(true);
    timer.current = setTimeout(async () => {
      controller.current?.abort();
      const current = new AbortController();
      controller.current = current;
      try {
        const result = await searchSymbols(query, current.signal);
        if (current.signal.aborted) return;
        hits.current = new Map(result.items.map((hit) => [hit.symbol, hit]));
        setOptions(result.items.map((hit) => ({ value: hit.symbol, label: <OptionLabel hit={hit} /> })));
        setSearched(true);
      } catch {
        if (current.signal.aborted) return;
        hits.current = new Map();
        setOptions([]);
        setSearched(true);
      } finally {
        if (!current.signal.aborted) setLoading(false);
      }
    }, DEBOUNCE_MS);
  };

  return (
    <AutoComplete
      value={value}
      options={options}
      onChange={(text: string) => {
        suppress.current = null;
        onChange(text);
      }}
      onSelect={(symbol: string) => {
        const hit = hits.current.get(symbol);
        if (!hit) return;
        suppress.current = symbol;
        onPick(hit);
      }}
      onSearch={handleSearch}
      notFoundContent={loading ? <Spin size="small" /> : searched ? "无匹配标的" : null}
      placeholder="如 600519 或 茅台"
      aria-label="证券代码或名称"
      // 下拉比输入框宽，名称才不会被挤成省略号；窄屏仍受视口约束
      popupMatchSelectWidth={360}
      styles={{ popup: { root: { maxWidth: "calc(100vw - 24px)" } } }}
      allowClear
      disabled={disabled}
      size="small"
      style={{ width: "100%" }}
    />
  );
}

function OptionLabel({ hit }: { hit: SymbolEntry }) {
  return (
    <span className="symbol-option">
      <span className="symbol-option-name">{hit.name}</span>
      <span className="symbol-option-code">{hit.symbol}</span>
      <span className="symbol-option-tag">{assetName(hit.asset_type)}</span>
      {hit.status === "delisted" ? <span className="symbol-option-tag delisted">退市</span> : null}
    </span>
  );
}
