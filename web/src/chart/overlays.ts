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
}
