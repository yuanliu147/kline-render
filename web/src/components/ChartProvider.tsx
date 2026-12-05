/**
 * 图表实例的提供者。
 *
 * `ChartView` 是命令式对象，整个应用生命周期只创建一次。这里负责：
 * - 用 ref callback 接收 DOM 元素，元素就绪后才创建实例
 * - 通过 context 把实例暴露给工具栏 / 回放控制 / 读数面板，避免 prop drilling
 * - 十字光标回调用订阅机制分发，读数面板自己订阅，鼠标移动不会重渲染整棵树
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChartView } from "../chart/ChartView.ts";

export type HoverListener = (index: number | null) => void;

export interface ChartContextValue {
  view: ChartView | null;
  /** 传给图表容器 div 的 ref callback。 */
  setElement: (element: HTMLDivElement | null) => void;
  /** 初始区间比屏幕宽、无法完整显示时为 true。 */
  viewLimited: boolean;
  subscribeHover: (listener: HoverListener) => () => void;
}

const ChartContext = createContext<ChartContextValue | null>(null);

export function useChart(): ChartContextValue {
  const value = useContext(ChartContext);
  if (!value) {
    throw new Error("useChart 必须在 ChartProvider 内使用");
  }
  return value;
}

export function ChartProvider({ children }: { children: ReactNode }): ReactNode {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [view, setView] = useState<ChartView | null>(null);
  const [viewLimited, setViewLimited] = useState(false);
  const hoverListeners = useRef(new Set<HoverListener>());

  const subscribeHover = useCallback((listener: HoverListener) => {
    hoverListeners.current.add(listener);
    return () => {
      hoverListeners.current.delete(listener);
    };
  }, []);

  useEffect(() => {
    if (!element) return;
    const instance = new ChartView(
      element,
      (index) => {
        for (const listener of hoverListeners.current) listener(index);
      },
      (limited) => setViewLimited(limited),
    );
    setView(instance);
    return () => {
      instance.dispose();
      setView(null);
      setViewLimited(false);
    };
  }, [element]);

  const value = useMemo<ChartContextValue>(
    () => ({ view, setElement, viewLimited, subscribeHover }),
    [view, viewLimited, subscribeHover],
  );

  return <ChartContext.Provider value={value}>{children}</ChartContext.Provider>;
}
