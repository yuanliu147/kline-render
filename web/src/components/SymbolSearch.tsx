/** 证券代码 / 名称搜索框：输入关键字命中代码或名称，选中后回填。 */

import { AutoComplete, Spin } from "antd";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { searchSymbols } from "../api/client.ts";
import type { SymbolEntry } from "../types.ts";
import { assetName, symbolDisplay } from "../utils/format.ts";

const DEBOUNCE_MS = 180;

interface Option {
  value: string;
  label: ReactNode;
}

export interface SymbolSearchProps {
  value: string;
  /** 选中后的回显文本（如「贵州茅台(600519.SH)」）；只影响输入框显示，不影响提交值。 */
  displayValue?: string | null;
  /** 输入框文本变化（含自由输入，未选中列表项时也生效）。 */
  onChange: (value: string) => void;
  /** 选中搜索命中项。 */
  onPick: (hit: SymbolEntry) => void;
  disabled?: boolean;
}

export function SymbolSearch({ value, displayValue, onChange, onPick, disabled }: SymbolSearchProps) {
  const [options, setOptions] = useState<Option[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const hits = useRef(new Map<string, SymbolEntry>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const controller = useRef<AbortController | null>(null);
  // 选中后 antd 可能再回调 onChange / onSearch（文本变成代码或回显文本）。
  // 这些回声不能当成用户输入，否则回显文本会被写进提交值，或下拉被重新打开。
  const echo = useRef(new Set<string>());
  const isEcho = (text: string) => echo.current.has(text);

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
    if (isEcho(text)) return;
    echo.current.clear();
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
      value={displayValue ?? value}
      options={options}
      onChange={(text: string) => {
        if (isEcho(text)) return;
        echo.current.clear();
        onChange(text);
      }}
      onSelect={(symbol: string) => {
        const hit = hits.current.get(symbol);
        if (!hit) return;
        echo.current = new Set([symbol, symbolDisplay(hit.name, symbol)]);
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
