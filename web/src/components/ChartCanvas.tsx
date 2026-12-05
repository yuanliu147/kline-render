/**
 * 图表画布：KLineChart 容器 + 空态/加载态覆盖层 + 手势提示。
 *
 * `touch-action: pan-y` 让浏览器接管纵向页面平移，横向拖拽与捏合交给 JS。
 * klinecharts 全程不设 `touch-action`，不设的话浏览器默认行为会和手势 handler 抢。
 */

import { Empty, Spin, Typography } from "antd";
import { useChart } from "./ChartProvider.tsx";

export function ChartCanvas({ loading, hasDataset }: { loading: boolean; hasDataset: boolean }) {
  const { setElement } = useChart();
  return (
    <>
      <div className="chart-wrap">
        <div ref={setElement} className="chart-container" aria-label="K 线图" />
        {!hasDataset && !loading ? (
          <div className="chart-overlay">
            <Empty description="先加载一只证券" />
            <Typography.Text type="secondary">不会批量加载股票；只查询你输入的代码。</Typography.Text>
          </div>
        ) : null}
        {loading ? (
          <div className="chart-overlay">
            <Spin />
            <Typography.Text type="secondary">正在计算当前时点的缠论结构…</Typography.Text>
          </div>
        ) : null}
      </div>
      <Typography.Text type="secondary" className="gesture-hint">
        拖动或双指横向滑动＝平移 · 触控板捏合 / Ctrl+滚轮 / 双击＝缩放 · 双指上下滚动＝滚动页面 · ←/→＝逐根回放，Shift 加速
      </Typography.Text>
    </>
  );
}
