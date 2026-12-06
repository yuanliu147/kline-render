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
  /** 指标线颜色，在标签前渲染成小圆点，与图上线条对应。 */
  swatch?: string;
}

export function MetricDescriptions({ items, columns = 2 }: { items: MetricItem[]; columns?: number }) {
  return (
    <Descriptions size="small" column={columns} colon={false} styles={{ label: { width: 92, whiteSpace: "nowrap" } }}>
      {items.map((item) => (
        <Descriptions.Item
          key={item.label}
          label={
            item.swatch ? (
              <span className="metric-label">
                <i className="legend-swatch" style={{ backgroundColor: item.swatch }} />
                {item.label}
              </span>
            ) : (
              item.label
            )
          }
        >
          <span className={item.tone ? `tone-${item.tone}` : undefined}>{item.value}</span>
        </Descriptions.Item>
      ))}
    </Descriptions>
  );
}
