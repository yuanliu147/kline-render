/**
 * 指标/缠论/K 线读数的通用网格。
 *
 * OHLCV、指标读数、缠论结构三处共用，支持按值着色（红涨绿跌）。
 */

import { Descriptions } from "antd";
import type { ReactNode } from "react";

export interface MetricItem {
  label: string;
  value: ReactNode;
  /** 着色方向：up 用红、down 用绿（中国市场惯例，与 antd 的 success/error 相反）。 */
  tone?: "up" | "down";
}

export function MetricDescriptions({ items, columns = 2 }: { items: MetricItem[]; columns?: number }) {
  return (
    <Descriptions size="small" column={columns} colon={false} styles={{ label: { width: 92, whiteSpace: "nowrap" } }}>
      {items.map((item) => (
        <Descriptions.Item key={item.label} label={item.label}>
          <span className={item.tone ? `tone-${item.tone}` : undefined}>{item.value}</span>
        </Descriptions.Item>
      ))}
    </Descriptions>
  );
}
