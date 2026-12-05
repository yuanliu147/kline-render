/** 最近使用的标的；点击后回填表单并重新加载。 */

import { Button, Space, Tooltip } from "antd";
import type { RecentItem } from "../state/recent.ts";
import { SOURCE_NAMES, assetName } from "../utils/format.ts";

export function RecentSymbols({
  items,
  onSelect,
}: {
  items: RecentItem[];
  onSelect: (item: RecentItem) => void;
}) {
  if (!items.length) return null;
  return (
    <Space size={4} wrap aria-label="最近使用">
      {items.map((item) => (
        <Tooltip key={item.key} title={`${SOURCE_NAMES[item.source] ?? item.source} · ${assetName(item.asset_type)}`}>
          <Button size="small" onClick={() => onSelect(item)}>
            {item.name ? `${item.name} ${item.symbol}` : item.symbol}
          </Button>
        </Tooltip>
      ))}
    </Space>
  );
}
