/** 回放控制：当前日期、进度、滑块与五个跳转按钮。 */

import { Button, Card, Slider, Space, Typography } from "antd";
import { useEffect, useRef } from "react";
import type { Dataset } from "../types.ts";

export interface ReplayControlsProps {
  dataset: Dataset | null;
  cursor: number;
  loading: boolean;
  replaying: boolean;
  onGoTo: (cursor: number, options?: { forceRedraw?: boolean }) => void;
}

const SLIDER_DEBOUNCE_MS = 70;

export function ReplayControls({ dataset, cursor, loading, replaying, onGoTo }: ReplayControlsProps) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current);
  }, []);

  const disabled = loading || !dataset;
  const max = dataset?.max_cursor ?? 1;
  const bar = dataset?.bars[cursor - 1];

  // 拖动时先更新 UI，70ms 后才发请求；松手时立即发。
  const handleSlide = (value: number) => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => onGoTo(value), SLIDER_DEBOUNCE_MS);
  };

  return (
    <Card size="small" className="replay-card" aria-label="回放控制">
      <div className="replay-topline">
        <Space size={8}>
          <Typography.Text type="secondary">回放截至</Typography.Text>
          <Typography.Text strong aria-live="polite">
            {bar?.date ?? "—"}
          </Typography.Text>
        </Space>
        <Typography.Text type="secondary">
          {dataset ? `${cursor} / ${max}` : "0 / 0"}
        </Typography.Text>
      </div>

      <Slider
        min={1}
        max={max}
        step={1}
        value={cursor || 1}
        disabled={disabled}
        onChange={handleSlide}
        onChangeComplete={(value) => {
          if (timer.current !== null) clearTimeout(timer.current);
          onGoTo(value);
        }}
        tooltip={{ formatter: (value) => (value ? `${value} / ${max}` : "") }}
        style={{ margin: "8px 0 12px" }}
      />

      <Space size={6} wrap>
        <Button size="small" disabled={disabled || cursor <= 1} onClick={() => onGoTo(1)}>
          首根
        </Button>
        <Button size="small" disabled={disabled || cursor <= 1} onClick={() => onGoTo(cursor - 1)}>
          上一根 <kbd>←</kbd>
        </Button>
        <Button
          size="small"
          type="primary"
          disabled={disabled || cursor >= max}
          loading={replaying}
          onClick={() => onGoTo(cursor + 1)}
        >
          下一根 <kbd>→</kbd>
        </Button>
        <Button size="small" disabled={disabled || cursor >= max} onClick={() => onGoTo(max)}>
          末根
        </Button>
        <Button
          size="small"
          disabled={disabled || cursor === dataset?.initial_cursor}
          onClick={() => onGoTo(dataset?.initial_cursor ?? 1, { forceRedraw: true })}
        >
          回到初始区间
        </Button>
      </Space>
    </Card>
  );
}
