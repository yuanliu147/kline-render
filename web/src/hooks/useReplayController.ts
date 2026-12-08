/**
 * 回放控制器 —— `static/app.js` 里 loadDataset / goTo 状态机的移植。
 *
 * 保持原有的并发控制：两个序号计数器 + 两个 AbortController，
 * 过期响应按序号丢弃，AbortError 静默吞掉。
 */

import { useCallback, useRef, useState } from "react";
import { createDataset, replay, strategyReplay } from "../api/client.ts";
import { useChart } from "../components/ChartProvider.tsx";
import type { ChartConfig, DataRequest, Dataset, Snapshot } from "../types.ts";
import { requiredWarmupBars } from "../utils/warmup.ts";

export interface GoToOptions {
  skipRender?: boolean;
  forceRedraw?: boolean;
}

export interface ReplayController {
  dataset: Dataset | null;
  /** UI 上显示的目标 cursor（拖滑块时先动，响应回来才落到 appliedCursor）。 */
  cursor: number;
  /** 已经应用到图表上的 cursor。 */
  appliedCursor: number;
  snapshot: Snapshot | null;
  loading: boolean;
  replaying: boolean;
  error: string | null;
  /** 策略买卖点拉取失败；与主回放互不影响。 */
  strategyError: string | null;
  /** 图表内部状态变了（缩放/滚动/指标重算），读数需要重读。 */
  revision: number;
  load: (request: DataRequest, config: ChartConfig, preserveDate?: string) => Promise<void>;
  goTo: (target: number, options?: GoToOptions) => Promise<void>;
  clearError: () => void;
  clearStrategyError: () => void;
  /** 指标参数变化后调用：预热不够就重载数据集，否则只重算指标。 */
  applyIndicators: (config: ChartConfig) => Promise<void>;
  /** 缠论图层开关变化后重画 overlay。 */
  renderStructure: (config: ChartConfig) => void;
  /** 策略开关或参数变化后按当前时点重取买卖点。 */
  applyStrategies: (config: ChartConfig) => void;
  resetView: () => void;
}

function cursorForDate(dataset: Dataset, date: string): number {
  let cursor = 0;
  dataset.bars.forEach((bar, index) => {
    if (bar.date <= date) cursor = index + 1;
  });
  return Math.max(1, cursor || dataset.initial_cursor);
}

export function useReplayController(minBiLen: number, config: ChartConfig): ReplayController {
  const { view } = useChart();

  const [dataset, setDataset] = useState<Dataset | null>(null);
  const [cursor, setCursor] = useState(0);
  const [appliedCursor, setAppliedCursor] = useState(0);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [replaying, setReplaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [strategyError, setStrategyError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);

  const datasetSequence = useRef(0);
  const replaySequence = useRef(0);
  const strategySequence = useRef(0);
  const datasetController = useRef<AbortController | null>(null);
  const replayController = useRef<AbortController | null>(null);
  const strategyController = useRef<AbortController | null>(null);
  // 命令式状态：goTo 依赖最新的 dataset / appliedCursor，用 ref 避免闭包过期
  const datasetRef = useRef<Dataset | null>(null);
  const appliedCursorRef = useRef(0);
  const requestRef = useRef<DataRequest | null>(null);
  const minBiLenRef = useRef(minBiLen);
  minBiLenRef.current = minBiLen;
  // 缠论图层开关变化后要重画 overlay，goTo 也需要最新的 chan 可见性
  const configRef = useRef(config);
  configRef.current = config;

  /** 按配置拉取已启用策略的买卖点；失败只记 strategyError，不影响主回放。 */
  const renderStrategies = useCallback(
    async (datasetId: string, cursor: number, next: ChartConfig) => {
      const enabled = Object.entries(next.strategies).filter(([, value]) => value.enabled);
      const sequence = ++strategySequence.current;
      strategyController.current?.abort();
      if (enabled.length === 0) {
        view?.renderStrategySignals([]);
        setStrategyError(null);
        return;
      }

      const controller = new AbortController();
      strategyController.current = controller;
      try {
        const groups = await Promise.all(
          enabled.map(async ([id, value]) => {
            const snapshot = await strategyReplay(datasetId, cursor, id, value.params, controller.signal);
            return { strategy: id, signals: snapshot.signals };
          }),
        );
        if (sequence !== strategySequence.current) return;
        view?.renderStrategySignals(groups);
        setStrategyError(null);
      } catch (caught) {
        if ((caught as Error).name === "AbortError" || sequence !== strategySequence.current) return;
        setStrategyError(`策略买卖点获取失败：${(caught as Error).message}`);
      }
    },
    [view],
  );

  const goTo = useCallback(
    async (target: number, options: GoToOptions = {}) => {
      const current = datasetRef.current;
      if (!current || !view) return;
      const next = Math.max(1, Math.min(current.max_cursor, Number(target)));
      const previousApplied = appliedCursorRef.current;
      setCursor(next);

      const sequence = ++replaySequence.current;
      replayController.current?.abort();
      const controller = new AbortController();
      replayController.current = controller;
      setReplaying(true);

      try {
        const result = await replay(current.dataset_id, next, minBiLenRef.current, controller.signal);
        if (sequence !== replaySequence.current) return;
        if (!options.skipRender) {
          await view.renderCursor(next, !options.forceRedraw && next === previousApplied + 1);
          if (sequence !== replaySequence.current) return;
        }
        appliedCursorRef.current = next;
        setAppliedCursor(next);
        setSnapshot(result);
        // 缠论结构必须在这里画：overlay 挂在图表上，不是 React 状态
        view.renderStructure(result, configRef.current.chan);
        void renderStrategies(current.dataset_id, next, configRef.current);
        setError(null);
      } catch (caught) {
        if ((caught as Error).name !== "AbortError" && sequence === replaySequence.current) {
          setCursor(previousApplied);
          setError(`回放定位失败：${(caught as Error).message}`);
        }
      } finally {
        if (sequence === replaySequence.current) setReplaying(false);
      }
    },
    [view, renderStrategies],
  );

  const load = useCallback(
    async (request: DataRequest, config: ChartConfig, preserveDate?: string) => {
      if (!view) return;
      const required = requiredWarmupBars(config);
      const effective = required > request.warmup_bars ? { ...request, warmup_bars: required } : request;

      const sequence = ++datasetSequence.current;
      datasetController.current?.abort();
      replayController.current?.abort();
      replaySequence.current += 1;
      strategyController.current?.abort();
      strategySequence.current += 1;
      const controller = new AbortController();
      datasetController.current = controller;
      setLoading(true);
      setError(null);

      try {
        const result = await createDataset(effective, controller.signal);
        if (sequence !== datasetSequence.current) return;
        if (!result.bars.length || result.initial_cursor < 1) {
          throw new Error("初始区间内没有交易日，请调整日期。");
        }

        datasetRef.current = result;
        requestRef.current = effective;
        appliedCursorRef.current = result.initial_cursor;
        setDataset(result);
        setCursor(result.initial_cursor);
        setAppliedCursor(result.initial_cursor);
        setSnapshot(null);

        await view.setDataset(result);
        if (sequence !== datasetSequence.current) return;
        await view.applyIndicators(config);
        if (sequence !== datasetSequence.current) return;
        view.resetView();
        view.renderStructure(null, config.chan);
        view.renderStrategySignals([]);
        setStrategyError(null);
        setRevision((value) => value + 1);

        const target = preserveDate ? cursorForDate(result, preserveDate) : result.initial_cursor;
        await goTo(target, { skipRender: target === appliedCursorRef.current });
      } catch (caught) {
        if ((caught as Error).name !== "AbortError" && sequence === datasetSequence.current) {
          setError((caught as Error).message);
        }
      } finally {
        if (sequence === datasetSequence.current) setLoading(false);
      }
    },
    [view, goTo],
  );

  const applyIndicators = useCallback(
    async (config: ChartConfig) => {
      const current = datasetRef.current;
      const request = requestRef.current;
      if (!current || !request || !view) return;

      const applied = appliedCursorRef.current || cursor;
      const currentDate = current.bars[applied - 1]?.date;
      const required = requiredWarmupBars(config);
      if (required > request.warmup_bars) {
        await load({ ...request, warmup_bars: required }, config, currentDate);
        return;
      }
      await view.applyIndicators(config);
      if (datasetRef.current?.dataset_id !== current.dataset_id) return;
      // 指标重算后读数要重读
      setRevision((value) => value + 1);
    },
    [view, load, cursor],
  );

  const renderStructure = useCallback(
    (next: ChartConfig) => {
      view?.renderStructure(view.snapshot, next.chan);
    },
    [view],
  );

  const applyStrategies = useCallback(
    (next: ChartConfig) => {
      const current = datasetRef.current;
      if (!current || !view) return;
      void renderStrategies(current.dataset_id, appliedCursorRef.current || 1, next);
    },
    [renderStrategies, view],
  );

  const resetView = useCallback(() => {
    view?.resetView();
    setRevision((value) => value + 1);
  }, [view]);

  return {
    dataset,
    cursor,
    appliedCursor,
    snapshot,
    loading,
    replaying,
    error,
    strategyError,
    revision,
    load,
    goTo,
    clearError: useCallback(() => setError(null), []),
    clearStrategyError: useCallback(() => setStrategyError(null), []),
    applyIndicators,
    renderStructure,
    applyStrategies,
    resetView,
  };
}
