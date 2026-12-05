/**
 * `window.klineRender` 调试句柄 —— 与旧版 `static/app.js` 末尾暴露的一致。
 *
 * 手势无法在 jsdom 里验证，只能在真实浏览器里手工/脚本化测试；
 * 这个句柄让测试能读到 bar space、可见区间等内部状态。
 */

import { useEffect } from "react";
import type { ChartView } from "../chart/ChartView.ts";

interface DebugHandle {
  readonly chart: ChartView["chart"];
  getVisibleBars: () => ReturnType<ChartView["chart"]["getDataList"]>;
  getVisibleRange: () => ReturnType<ChartView["chart"]["getVisibleRange"]>;
  getBarSpace: () => number;
  getRightOffset: () => number;
  isZoomEnabled: () => boolean;
}

declare global {
  interface Window {
    klineRender?: DebugHandle;
  }
}

export function useDebugHandle(view: ChartView | null): void {
  useEffect(() => {
    if (!view) return;
    const chart = view.chart;
    window.klineRender = Object.freeze({
      get chart() {
        return chart;
      },
      getVisibleBars: () => chart.getDataList(),
      getVisibleRange: () => chart.getVisibleRange(),
      getBarSpace: () => chart.getBarSpace(),
      getRightOffset: () => chart.getOffsetRightDistance(),
      isZoomEnabled: () => chart.isZoomEnabled(),
    });
    return () => {
      delete window.klineRender;
    };
  }, [view]);
}
