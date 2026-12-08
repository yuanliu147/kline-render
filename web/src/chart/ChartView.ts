/**
 * KLineChart 封装 —— `static/chart.js` 的 TypeScript 移植。
 *
 * 纯命令式，不含任何 React；由 `components/KLineChart.tsx` 在 mount 时创建一次，
 * 通过 `ChartContext` 暴露给其他组件调用。
 */

import {
  ActionType,
  DomPosition,
  LineType,
  dispose as disposeChart,
  init as initChart,
  type Chart,
  type IndicatorCreate,
  type KLineData,
  type OverlayCreate,
} from "klinecharts";
import { bindGestures } from "./gestures.ts";
import { registerChanOverlays } from "./overlays.ts";
import { maColor } from "./palette.ts";
import { settle } from "./settle.ts";
import { MAIN_PANE, SUB_PANES, chartStyles } from "./styles.ts";
import type { BsSignal, ChartConfig, Dataset, IndicatorName, IndicatorReadout, Readout, Snapshot } from "../types.ts";

const GROUP_ID = "chan-replay";
const STRATEGY_GROUP_ID = "strategy-replay";
const MAIN_INDICATORS: IndicatorName[] = ["MA", "BOLL"];
const ALL_INDICATORS: IndicatorName[] = ["MA", "BOLL", "VOL", "MACD", "KDJ", "RSI"];

export type HoverCallback = (index: number | null) => void;
export type ViewChangeCallback = (viewLimited: boolean) => void;

export class ChartView {
  readonly #element: HTMLElement;
  readonly #chart: Chart;
  readonly #unbindGestures: () => void;
  readonly #resizeObserver: ResizeObserver;
  readonly #onHover: HoverCallback;
  readonly #onViewChange: ViewChangeCallback | undefined;
  readonly #subscriptions: Array<[ActionType, (data?: unknown) => void]> = [];

  #dataset: Dataset | null = null;
  #chartData: KLineData[] = [];
  #cursor = 0;
  #snapshot: Snapshot | null = null;
  #config: ChartConfig | null = null;
  #rightBlank = 0;
  #viewLimited = false;

  constructor(element: HTMLElement, onHover: HoverCallback, onViewChange?: ViewChangeCallback) {
    this.#element = element;
    this.#onHover = onHover;
    this.#onViewChange = onViewChange;

    registerChanOverlays();

    const chart = initChart(element, { timezone: "Asia/Shanghai", locale: "zh-CN" });
    if (!chart) {
      throw new Error("KLineChart 初始化失败");
    }
    this.#chart = chart;

    chart.setStyles(chartStyles());
    chart.setOffsetRightDistance(0);
    chart.setRightMinVisibleBarCount(2);
    chart.setLeftMinVisibleBarCount(2);
    // 关键修复：原先是 setZoomEnabled(false)，而 zoomAtCoordinate / 原生滚轮缩放 /
    // X 轴拖拽缩放 / 原生触摸捏合全部走被它门控的 TimeScaleStore.zoom()。
    chart.setZoomEnabled(true);
    chart.setScrollEnabled(true);

    this.#subscribe(ActionType.OnCrosshairChange, (data) => {
      const payload = data as { dataIndex?: number } | undefined;
      const index = payload && Number.isInteger(payload.dataIndex) ? (payload.dataIndex as number) : null;
      this.#onHover(index);
    });

    // 缩放/滚动后 rightBlank 与 viewLimited 都会失效（resetView 只算一次），
    // 订阅这些事件重算，否则「初始区间较宽」的提示会在用户缩放后变成谎报。
    const recompute = () => this.#recomputeViewState();
    this.#subscribe(ActionType.OnZoom, recompute);
    this.#subscribe(ActionType.OnScroll, recompute);
    this.#subscribe(ActionType.OnVisibleRangeChange, recompute);

    this.#unbindGestures = bindGestures(element, () => this.#chart);

    this.#resizeObserver = new ResizeObserver(() => {
      this.#chart.resize();
      this.#recomputeViewState();
    });
    this.#resizeObserver.observe(element);
  }

  get viewLimited(): boolean {
    return this.#viewLimited;
  }

  get snapshot(): Snapshot | null {
    return this.#snapshot;
  }

  get cursor(): number {
    return this.#cursor;
  }

  /** 暴露给 `window.klineRender` 调试句柄。 */
  get chart(): Chart {
    return this.#chart;
  }

  #subscribe(type: ActionType, callback: (data?: unknown) => void): void {
    this.#chart.subscribeAction(type, callback);
    this.#subscriptions.push([type, callback]);
  }

  #plotWidth(): number {
    const mainSize = this.#chart.getSize(MAIN_PANE, DomPosition.Main);
    if (mainSize?.width) return mainSize.width;
    return (this.#element.clientWidth || 900) - 60;
  }

  /**
   * 重算右侧留白与 viewLimited。
   *
   * `setMaxOffsetRightDistance` 会把 `_scrollLimitRole` 永久翻成 1，而
   * `_maxOffsetDistance.left` 仍是默认 50px；缩放或 resize 之后必须重新设置，
   * 否则右侧留白的钳制会用到过期的绘图宽度。
   */
  #recomputeViewState(): void {
    if (!this.#dataset) return;
    const plotWidth = this.#plotWidth();
    this.#chart.setMaxOffsetRightDistance(plotWidth);
    this.#rightBlank = this.#chart.getOffsetRightDistance();

    const visibleCount = Math.max(1, this.#dataset.initial_cursor);
    const desiredSpace = plotWidth / Math.max(1, visibleCount - 1);
    const range = this.#chart.getVisibleRange();
    const limited = desiredSpace < 1 || range.realFrom > this.#dataset.warmup.length;
    if (limited !== this.#viewLimited) {
      this.#viewLimited = limited;
      this.#onViewChange?.(limited);
    }
  }

  async setDataset(dataset: Dataset): Promise<void> {
    this.#dataset = dataset;
    this.#chartData = [...dataset.warmup, ...dataset.bars].map((bar) => ({
      timestamp: bar.timestamp,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: bar.volume,
      // 后端的 amount 映射到 klinecharts 的 turnover（AVP 等指标依赖它）
      turnover: bar.amount,
    }));
    this.#cursor = dataset.initial_cursor;
    this.#snapshot = null;
    this.#chart.clearData();
    this.#chart.removeOverlay({ groupId: GROUP_ID });

    const expectedLength = dataset.warmup.length + this.#cursor;
    await settle(
      (done) => this.#chart.applyNewData(this.#chartData.slice(0, expectedLength), false, done),
      () => this.#chart.getDataList().length === expectedLength,
    );
    this.resetView();
  }

  async renderCursor(cursor: number, incremental: boolean): Promise<void> {
    if (!this.#dataset) return;
    const nextAbsoluteLength = this.#dataset.warmup.length + cursor;
    const currentLength = this.#chart.getDataList().length;
    const ready = () => {
      const data = this.#chart.getDataList();
      const last = data[data.length - 1];
      return data.length === nextAbsoluteLength && last?.timestamp === this.#chartData[nextAbsoluteLength - 1]?.timestamp;
    };

    const useIncremental = incremental && cursor === this.#cursor + 1 && currentLength === nextAbsoluteLength - 1;
    if (useIncremental) {
      const next = this.#chartData[nextAbsoluteLength - 1];
      if (next) {
        await settle((done) => this.#chart.updateData(next, done), ready);
      }
    } else {
      await settle(
        (done) => this.#chart.applyNewData(this.#chartData.slice(0, nextAbsoluteLength), false, done),
        ready,
      );
    }

    this.#cursor = cursor;
    if (incremental && this.#rightBlank > 0) {
      this.#chart.setOffsetRightDistance(Math.max(0, this.#rightBlank - this.#chart.getBarSpace()));
    }
    this.#rightBlank = this.#chart.getOffsetRightDistance();
    if (!incremental || this.#rightBlank <= 0) {
      this.#chart.scrollToDataIndex(nextAbsoluteLength - 1, 0);
    }
    this.#recomputeViewState();
  }

  /** 恢复初始视窗：让初始区间的 K 线恰好铺满绘图区。 */
  resetView(): void {
    if (!this.#dataset) return;
    const visibleCount = Math.max(1, this.#dataset.initial_cursor);
    const plotWidth = this.#plotWidth();
    const desiredSpace = plotWidth / Math.max(1, visibleCount - 1);
    // setBarSpace 在 barSpace < 1 或 > 50 时静默 no-op，无法突破这个硬钳制
    this.#chart.setBarSpace(Math.min(50, Math.max(1, desiredSpace)));
    const actualSpace = this.#chart.getBarSpace();
    this.#rightBlank = Math.max(0, plotWidth - actualSpace * Math.max(1, visibleCount - 1));
    this.#chart.scrollToDataIndex(this.#dataset.warmup.length + this.#dataset.initial_cursor - 1, 0);
    this.#chart.setMaxOffsetRightDistance(plotWidth);
    this.#chart.setOffsetRightDistance(this.#rightBlank);
    this.#recomputeViewState();
  }

  async applyIndicators(config: ChartConfig): Promise<void> {
    this.#config = config;
    this.#chart.removeIndicator(MAIN_PANE);
    SUB_PANES.forEach((paneId) => this.#chart.removeIndicator(paneId));

    const pending: Array<Promise<void>> = [];
    const create = (name: IndicatorName, isStack: boolean, paneId: string) => {
      const dataLength = this.#chart.getDataList().length;
      const calcParams = this.#calcParams(name);
      const value: IndicatorCreate = { name, calcParams };
      // 均线按周期顺序上色，与 ChartToolbar 的图例、读数面板的圆点共用同一调色板
      if (name === "MA") {
        value.styles = {
          lines: calcParams.map((_, index) => ({
            color: maColor(index),
            size: 1,
            style: LineType.Solid,
            dashedValue: [2, 2],
            smooth: false,
          })),
        };
      }
      pending.push(
        settle(
          (done) =>
            this.#chart.createIndicator(
              value,
              isStack,
              name === "MA" || name === "BOLL" ? { id: paneId } : { id: paneId, height: 122, minHeight: 90, dragEnabled: true },
              done,
            ),
          () => {
            const indicator = this.#chart.getIndicatorByPaneId(paneId, name) as
              | { result?: unknown[] }
              | null
              | undefined;
            return Boolean(indicator?.result && (dataLength === 0 || indicator.result.length >= dataLength));
          },
        ),
      );
    };

    for (const name of MAIN_INDICATORS) {
      if (config.indicators[name]) create(name, true, MAIN_PANE);
    }
    for (const name of ["VOL", "MACD", "KDJ", "RSI"] as IndicatorName[]) {
      if (config.indicators[name]) create(name, false, `pane-${name}`);
    }
    await Promise.all(pending);
  }

  #calcParams(name: IndicatorName): number[] {
    const params = this.#config?.params;
    if (!params) return [];
    switch (name) {
      case "MA":
        return params.MA.periods;
      case "BOLL":
        return [params.BOLL.n, params.BOLL.p];
      case "MACD":
        return [params.MACD.fast, params.MACD.slow, params.MACD.signal];
      case "KDJ":
        return [params.KDJ.n, params.KDJ.m1, params.KDJ.m2];
      case "RSI":
        return [params.RSI.n];
      default:
        return [];
    }
  }

  /** 重画缠论结构。全部 overlay 共用 groupId，一次 removeOverlay 清空。 */
  renderStructure(snapshot: Snapshot | null, visibility: ChartConfig["chan"]): void {
    this.#snapshot = snapshot;
    this.#chart.removeOverlay({ groupId: GROUP_ID });
    if (!snapshot) return;

    const overlays: OverlayCreate[] = [];
    if (visibility.bis) {
      for (const bi of snapshot.confirmed_bis ?? []) {
        overlays.push(this.#biOverlay(bi, false));
      }
      if (snapshot.active_bi) {
        overlays.push(this.#biOverlay(snapshot.active_bi, true));
      }
    }
    if (visibility.zs) {
      for (const zs of snapshot.zs ?? []) {
        overlays.push({
          name: "chanZs",
          groupId: GROUP_ID,
          lock: true,
          points: [
            { timestamp: zs.start_timestamp, value: zs.zg },
            { timestamp: zs.end_timestamp, value: zs.zd },
          ],
        });
      }
    }
    if (visibility.fx) {
      for (const fx of snapshot.fractals ?? []) {
        overlays.push({
          name: "chanFractal",
          groupId: GROUP_ID,
          lock: true,
          points: [{ timestamp: fx.timestamp, value: fx.value }],
          extendData: { mark: fx.mark },
        });
      }
    }
    if (visibility.signals) {
      for (const signal of snapshot.signals ?? []) {
        overlays.push({
          // id 唯一且可预测：浏览器调试时能按 id 断言某事件是否存在
          id: `bs-${signal.kind}-${signal.timestamp}-${signal.signal}`,
          name: "chanSignal",
          groupId: GROUP_ID,
          lock: true,
          points: [{ timestamp: signal.timestamp, value: signal.price }],
          extendData: { kind: signal.kind, label: signal.label },
        });
      }
    }
    if (overlays.length) {
      this.#chart.createOverlay(overlays, MAIN_PANE);
    }
  }

  /** 重画非缠论策略的买卖点。独立 groupId，与缠论 overlay 互不影响。 */
  renderStrategySignals(groups: Array<{ strategy: string; signals: BsSignal[] }>): void {
    this.#chart.removeOverlay({ groupId: STRATEGY_GROUP_ID });
    const overlays: OverlayCreate[] = [];
    for (const group of groups) {
      for (const signal of group.signals) {
        overlays.push({
          id: `st-${group.strategy}-${signal.kind}-${signal.timestamp}`,
          name: "chanSignal",
          groupId: STRATEGY_GROUP_ID,
          lock: true,
          points: [{ timestamp: signal.timestamp, value: signal.price }],
          extendData: { kind: signal.kind, label: signal.label, source: "strategy" },
        });
      }
    }
    if (overlays.length) {
      this.#chart.createOverlay(overlays, MAIN_PANE);
    }
  }

  #biOverlay(bi: Snapshot["confirmed_bis"][number], active: boolean): OverlayCreate {
    return {
      name: "segment",
      groupId: GROUP_ID,
      lock: true,
      needDefaultPointFigure: false,
      needDefaultXAxisFigure: false,
      needDefaultYAxisFigure: false,
      points: [
        { timestamp: bi.start_timestamp, value: bi.start_value },
        { timestamp: bi.end_timestamp, value: bi.end_value },
      ],
      styles: {
        line: active
          ? // 进行中/延伸尾笔
            { color: "#c3d0df", style: LineType.Dashed, dashedValue: [5, 4], size: 1.4 }
          : // 已完成笔
            { color: "#f5b83d", style: LineType.Solid, size: 1.5 },
      },
    };
  }

  /** 取当前读数。hoverIndex 无效时回落到回放位置。 */
  getReadout(hoverIndex: number | null): Readout | null {
    if (!this.#dataset || !this.#cursor) return null;
    const currentIndex = this.#dataset.warmup.length + this.#cursor - 1;
    const index =
      hoverIndex !== null && Number.isInteger(hoverIndex) && hoverIndex >= 0 && hoverIndex <= currentIndex
        ? hoverIndex
        : currentIndex;
    const source = [...this.#dataset.warmup, ...this.#dataset.bars][index];
    if (!source) return null;

    const indicators: IndicatorReadout[] = [];
    for (const name of ALL_INDICATORS) {
      if (!this.#config?.indicators[name]) continue;
      const paneId = MAIN_INDICATORS.includes(name) ? MAIN_PANE : `pane-${name}`;
      const indicator = this.#chart.getIndicatorByPaneId(paneId, name) as
        | { result?: Array<Record<string, number>> }
        | null
        | undefined;
      const row = indicator?.result?.[index];
      indicators.push({ name, params: this.#calcParams(name), values: row ?? {} });
    }
    return { bar: source, index, hovering: index !== currentIndex, indicators };
  }

  dispose(): void {
    for (const [type, callback] of this.#subscriptions) {
      this.#chart.unsubscribeAction(type, callback);
    }
    this.#subscriptions.length = 0;
    this.#unbindGestures();
    this.#resizeObserver.disconnect();
    disposeChart(this.#element);
  }
}
