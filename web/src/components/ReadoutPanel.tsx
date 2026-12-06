/**
 * 右侧读数面板。
 *
 * `hoverIndex` 用组件内部 state + 直接订阅图表的十字光标回调，
 * 避免鼠标每移动一次都重渲染整棵组件树。
 */

import { Card, Space, Tag, Typography } from "antd";
import { useEffect, useMemo, useState } from "react";
import { useChart } from "./ChartProvider.tsx";
import { MetricDescriptions, type MetricItem } from "./MetricDescriptions.tsx";
import type { ChartConfig, Dataset, Snapshot } from "../types.ts";
import { maColor } from "../chart/palette.ts";
import {
  INDICATOR_NAMES,
  directionName,
  finiteEntries,
  formatAmount,
  formatPercent,
  formatPrice,
  formatRatio,
  formatTimestamp,
  indicatorValueName,
} from "../utils/format.ts";

export interface ReadoutPanelProps {
  dataset: Dataset | null;
  snapshot: Snapshot | null;
  config: ChartConfig;
  minBiLen: number;
  /** 图表内部状态变化（缩放/滚动/指标重算）的信号，用于触发重读。 */
  revision: number;
}

export function ReadoutPanel({ dataset, snapshot, config, minBiLen, revision }: ReadoutPanelProps) {
  const { view, subscribeHover } = useChart();
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  useEffect(() => subscribeHover(setHoverIndex), [subscribeHover]);

  // 读数直接向图表要（指标值由 klinecharts 现算），依赖变化时重读。
  // snapshot 随回放 cursor 更新，缺了它十字光标不在图上时读数会停在旧日期。
  const readout = useMemo(
    () => view?.getReadout(hoverIndex) ?? null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- snapshot/revision 是图表状态变化的显式信号
    [view, hoverIndex, dataset, config, snapshot, revision],
  );

  const ohlcvItems: MetricItem[] = useMemo(() => {
    if (!readout) return [{ label: "状态", value: "等待数据" }];
    const { bar } = readout;
    return [
      { label: "开盘", value: formatPrice(bar.open) },
      { label: "最高", value: formatPrice(bar.high) },
      { label: "最低", value: formatPrice(bar.low) },
      { label: "收盘", value: formatPrice(bar.close) },
      {
        label: "涨跌幅",
        value: formatPercent(bar.pct_change),
        tone: bar.pct_change === null ? undefined : bar.pct_change > 0 ? "up" : bar.pct_change < 0 ? "down" : undefined,
      },
      { label: "振幅", value: formatPercent(bar.amplitude) },
      { label: "成交量", value: formatAmount(bar.volume) },
      { label: "成交额", value: formatAmount(bar.amount) },
      { label: "量比", value: formatRatio(bar.volume_ratio) },
    ];
  }, [readout]);

  const chanItems: MetricItem[] = useMemo(() => {
    if (!snapshot) return [{ label: "状态", value: "正在计算当前时点结构" }];
    const confirmed = snapshot.confirmed_bis ?? [];
    const active = snapshot.active_bi;
    const zones = snapshot.zs ?? [];
    const lastBi = confirmed[confirmed.length - 1];
    const lastZone = zones[zones.length - 1];
    return [
      { label: "已完成笔", value: `${confirmed.length} 笔` },
      { label: "尾笔状态", value: active ? (active.extended ? "延伸中" : "未确认") : "无进行中尾笔" },
      { label: "尾笔方向", value: active ? directionName(active.direction) : "—" },
      {
        label: "最近完成笔",
        value: lastBi ? `${directionName(lastBi.direction)} · ${formatTimestamp(lastBi.end_timestamp)}` : "—",
      },
      { label: "中枢数量", value: `${zones.length} 个` },
      { label: "最近中枢", value: lastZone ? `${formatPrice(lastZone.zd)} ~ ${formatPrice(lastZone.zg)}` : "—" },
      { label: "笔最小长度", value: String(minBiLen) },
      { label: "结构口径", value: "czsc 1.0.2" },
    ];
  }, [snapshot, minBiLen]);

  return (
    <Card size="small" className="readout-card" aria-label="当前读数">
      <div className="readout-heading">
        <div>
          <Typography.Text type="secondary">悬浮读数</Typography.Text>
          <Typography.Title level={5} style={{ margin: 0 }}>
            {readout?.bar.date ?? "—"}
          </Typography.Title>
        </div>
        <Tag color={readout?.hovering ? "blue" : "default"}>{readout?.hovering ? "十字光标" : "跟随回放"}</Tag>
      </div>

      <section className="readout-section">
        <Typography.Title level={5}>K 线</Typography.Title>
        <MetricDescriptions items={ohlcvItems} />
      </section>

      <section className="readout-section">
        <Typography.Title level={5}>指标读数</Typography.Title>
        {!readout?.indicators.length ? (
          <Typography.Text type="secondary">尚未启用指标。</Typography.Text>
        ) : (
          readout.indicators.map((indicator) => {
            const entries = finiteEntries(indicator.values);
            const heading = indicator.params.length
              ? `${INDICATOR_NAMES[indicator.name]}(${indicator.params.join(",")})`
              : INDICATOR_NAMES[indicator.name];
            return (
              <div key={indicator.name} className="indicator-group">
                <Typography.Text strong>{heading}</Typography.Text>
                {entries.length ? (
                  <MetricDescriptions
                    items={entries.map(([key, value]) => {
                      // MA 的每个周期与图上线条同色，方便对照
                      const ma = indicator.name === "MA" ? /^ma(\d+)$/.exec(key) : null;
                      return {
                        label: indicatorValueName(indicator, key),
                        value: formatPrice(value),
                        swatch: ma ? maColor(Number(ma[1]) - 1) : undefined,
                      };
                    })}
                  />
                ) : (
                  <Typography.Text type="secondary">当前周期历史不足</Typography.Text>
                )}
              </div>
            );
          })
        )}
      </section>

      <section className="readout-section">
        <Typography.Title level={5}>
          缠论结构 <Typography.Text type="secondary">按当前时点</Typography.Text>
        </Typography.Title>
        <MetricDescriptions items={chanItems} />
        <Space size={12} className="structure-legend">
          <span className="legend-item">
            <span className="solid-sample" />
            已完成笔
          </span>
          <span className="legend-item">
            <span className="dashed-sample" />
            进行中/延伸尾笔
          </span>
        </Space>
      </section>

      {dataset ? null : (
        <Typography.Text type="secondary">加载后显示与图上一致的指标值。</Typography.Text>
      )}
    </Card>
  );
}
