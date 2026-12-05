/**
 * 图表样式 —— 与 `static/chart.js::chartStyles()` 逐字一致。
 *
 * 约定保持不变：红涨绿跌（中国市场惯例）、Y 轴在左、蜡烛与指标 tooltip 全部
 * `showRule: "none"`（读数由右侧面板用 onCrosshairChange 自行渲染）。
 */

import { LineType, TooltipShowRule, YAxisPosition, type DeepPartial, type Styles } from "klinecharts";

export const MAIN_PANE = "candle_pane";
export const SUB_PANE_NAMES = ["VOL", "MACD", "KDJ", "RSI"] as const;
export const SUB_PANES = SUB_PANE_NAMES.map((name) => `pane-${name}`);

export function chartStyles(): DeepPartial<Styles> {
  return {
    grid: {
      horizontal: { color: "#223047" },
      vertical: { color: "#223047" },
    },
    candle: {
      bar: {
        upColor: "#d95858",
        downColor: "#24a779",
        noChangeColor: "#94a3b8",
        upBorderColor: "#ff7474",
        downBorderColor: "#42c99a",
        noChangeBorderColor: "#94a3b8",
        upWickColor: "#ff7474",
        downWickColor: "#42c99a",
        noChangeWickColor: "#94a3b8",
      },
      priceMark: {
        last: {
          upColor: "#d95858",
          downColor: "#24a779",
          noChangeColor: "#94a3b8",
          text: { color: "#ffffff", size: 11 },
        },
      },
      tooltip: { showRule: TooltipShowRule.None },
    },
    xAxis: {
      axisLine: { color: "#35445c" },
      tickText: { color: "#8e9db2", size: 11 },
    },
    yAxis: {
      position: YAxisPosition.Left,
      axisLine: { color: "#35445c" },
      tickText: { color: "#8e9db2", size: 11 },
    },
    separator: { color: "#2b3a52" },
    crosshair: {
      horizontal: {
        line: { color: "#8b98ab", style: LineType.Dashed },
        text: { backgroundColor: "#33445d", color: "#f8fafc" },
      },
      vertical: {
        line: { color: "#8b98ab", style: LineType.Dashed },
        text: { backgroundColor: "#33445d", color: "#f8fafc" },
      },
    },
    indicator: {
      lastValueMark: { show: false },
      tooltip: { showRule: TooltipShowRule.None },
    },
  };
}
