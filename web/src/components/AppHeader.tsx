/** 页头：标题 + 当前数据源/复权口径标签。 */

import { Space, Tag, Typography } from "antd";
import type { DatasetMeta } from "../types.ts";
import { ADJUST_NAMES, SOURCE_NAMES, assetName } from "../utils/format.ts";

export function AppHeader({ meta }: { meta: DatasetMeta | null }) {
  return (
    <div className="app-header">
      <div>
        <Typography.Title level={3} style={{ margin: 0 }}>
          缠论 K 线回放
        </Typography.Title>
        <Typography.Text type="secondary">指定标的 · 固定初始区间 · 按交易日逐步推进</Typography.Text>
      </div>
      <Space size={6} aria-label="当前图表状态">
        <Tag color={meta ? "gold" : "default"}>{meta ? (SOURCE_NAMES[meta.source] ?? meta.source) : "尚未加载"}</Tag>
        <Tag>{meta ? `${ADJUST_NAMES[meta.adjust] ?? meta.adjust} · ${assetName(meta.asset_type)}` : "日线"}</Tag>
      </Space>
    </div>
  );
}
