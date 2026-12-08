/**
 * 缠论自定义 overlay —— 与 `static/chart.js` 顶部的两个 registerOverlay 逐字一致。
 *
 * `registerOverlay` 是全局注册，用模块级标志保证只注册一次。
 */

import { registerOverlay, type OverlayTemplate } from "klinecharts";

let registered = false;

export function registerChanOverlays(): void {
  if (registered) return;
  registered = true;

  const chanZs: OverlayTemplate = {
    name: "chanZs",
    totalStep: 3,
    lock: true,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures({ coordinates }) {
      if (coordinates.length < 2) return [];
      const left = Math.min(coordinates[0]!.x, coordinates[1]!.x);
      const top = Math.min(coordinates[0]!.y, coordinates[1]!.y);
      return [
        {
          type: "rect",
          attrs: {
            x: left,
            y: top,
            width: Math.abs(coordinates[1]!.x - coordinates[0]!.x),
            height: Math.abs(coordinates[1]!.y - coordinates[0]!.y),
          },
          styles: {
            style: "stroke_fill",
            color: "rgba(245, 158, 11, 0.09)",
            borderColor: "rgba(251, 191, 36, 0.72)",
            borderSize: 1,
          },
          ignoreEvent: true,
        },
      ];
    },
  };

  // 买卖点：B/S + 类型序号（B1=一买，S2=二卖…），买红卖绿，与蜡烛同色系
  const SIGNAL_BADGES: Record<string, string> = {
    一买: "B1",
    二买: "B2",
    三买: "B3",
    一卖: "S1",
    二卖: "S2",
    三卖: "S3",
  };

  const chanSignal: OverlayTemplate = {
    name: "chanSignal",
    totalStep: 2,
    lock: true,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures({ coordinates, overlay }) {
      if (!coordinates.length) return [];
      const data = overlay.extendData as
        | { kind?: "buy" | "sell"; label?: string; source?: "chan" | "strategy" }
        | undefined;
      const isBuy = data?.kind === "buy";
      // 策略信号自带短标签（金叉/死叉/超卖/超买），缠论信号走 B1/S2 徽标
      const text =
        data?.source === "strategy"
          ? (data.label ?? (isBuy ? "B" : "S"))
          : (SIGNAL_BADGES[data?.label ?? ""] ?? (isBuy ? "B" : "S"));
      return [
        {
          type: "text",
          attrs: {
            x: coordinates[0]!.x,
            y: coordinates[0]!.y + (isBuy ? 10 : -10),
            text,
            align: "center",
            baseline: isBuy ? "top" : "bottom",
          },
          styles: {
            color: isBuy ? "#ff8a80" : "#5fd3a5",
            size: 10,
            weight: "600",
            backgroundColor: "rgba(15, 23, 42, 0.78)",
            paddingLeft: 3,
            paddingRight: 3,
            paddingTop: 1,
            paddingBottom: 1,
            borderRadius: 3,
          },
          ignoreEvent: true,
        },
      ];
    },
  };

  const chanFractal: OverlayTemplate = {
    name: "chanFractal",
    totalStep: 2,
    lock: true,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures({ coordinates, overlay }) {
      if (!coordinates.length) return [];
      const isTop = overlay.extendData?.mark === "顶";
      return [
        {
          type: "text",
          attrs: {
            x: coordinates[0]!.x,
            y: coordinates[0]!.y + (isTop ? -8 : 8),
            text: isTop ? "顶" : "底",
            align: "center",
            baseline: isTop ? "bottom" : "top",
          },
          styles: {
            color: isTop ? "#ff9c91" : "#64d8ae",
            size: 11,
            weight: "600",
          },
          ignoreEvent: true,
        },
      ];
    },
  };

  registerOverlay(chanZs);
  registerOverlay(chanFractal);
  registerOverlay(chanSignal);
}
