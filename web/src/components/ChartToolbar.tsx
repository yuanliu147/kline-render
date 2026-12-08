/** 图表显示设置：主图/副图指标开关、缠论图层开关、重置视窗。 */

import { Button, Checkbox, Divider, Space, Tooltip } from "antd";
import { maColor } from "../chart/palette.ts";
import type { ChanKey, ChartConfig, IndicatorName, StrategyMeta } from "../types.ts";
import { INDICATOR_NAMES } from "../utils/format.ts";

const MAIN_INDICATORS: IndicatorName[] = ["MA", "BOLL"];
const SUB_INDICATORS: IndicatorName[] = ["VOL", "MACD", "KDJ", "RSI"];
const CHAN_KEYS: Array<{ key: ChanKey; label: string }> = [
  { key: "bis", label: "笔" },
  { key: "zs", label: "中枢" },
  { key: "fx", label: "分型" },
  { key: "signals", label: "买卖点" },
];

export interface ChartToolbarProps {
  config: ChartConfig;
  disabled: boolean;
  strategies: StrategyMeta[];
  onIndicatorChange: (name: IndicatorName, enabled: boolean) => void;
  onChanChange: (key: ChanKey, enabled: boolean) => void;
  onStrategyChange: (id: string, enabled: boolean) => void;
  onStrategyParams: (id: string) => void;
  onResetView: () => void;
}

export function ChartToolbar({
  config,
  disabled,
  strategies,
  onIndicatorChange,
  onChanChange,
  onStrategyChange,
  onStrategyParams,
  onResetView,
}: ChartToolbarProps) {
  return (
    <div className="chart-toolbar" aria-label="图表显示设置">
      <Space size={4} wrap>
        <span className="toolbar-group-label">主图</span>
        {MAIN_INDICATORS.map((name) => (
          <Checkbox
            key={name}
            checked={config.indicators[name]}
            disabled={disabled}
            onChange={(event) => onIndicatorChange(name, event.target.checked)}
          >
            {INDICATOR_NAMES[name]}
          </Checkbox>
        ))}
        <Divider type="vertical" />
        <span className="toolbar-group-label">副图</span>
        {SUB_INDICATORS.map((name) => (
          <Checkbox
            key={name}
            checked={config.indicators[name]}
            disabled={disabled}
            onChange={(event) => onIndicatorChange(name, event.target.checked)}
          >
            {INDICATOR_NAMES[name]}
          </Checkbox>
        ))}
        <Divider type="vertical" />
        <span className="toolbar-group-label">缠论</span>
        {CHAN_KEYS.map(({ key, label }) => (
          <Checkbox
            key={key}
            checked={config.chan[key]}
            disabled={disabled}
            onChange={(event) => onChanChange(key, event.target.checked)}
          >
            {label}
          </Checkbox>
        ))}
        <Divider type="vertical" />
        <span className="toolbar-group-label">策略</span>
        {strategies.map((strategy) => {
          const enabled = config.strategies[strategy.id]?.enabled ?? false;
          return (
            <Space key={strategy.id} size={2}>
              <Checkbox
                checked={enabled}
                disabled={disabled}
                onChange={(event) => onStrategyChange(strategy.id, event.target.checked)}
              >
                {strategy.name}
              </Checkbox>
              {enabled ? (
                <Button size="small" type="text" disabled={disabled} onClick={() => onStrategyParams(strategy.id)}>
                  参数
                </Button>
              ) : null}
            </Space>
          );
        })}
        <Divider type="vertical" />
        <Tooltip title="恢复初始视窗">
          <Button size="small" disabled={disabled} onClick={onResetView}>
            重置视窗
          </Button>
        </Tooltip>
      </Space>
      {config.indicators.MA && config.params.MA.periods.length > 0 ? (
        <div className="ma-legend" aria-label="均线图例">
          {config.params.MA.periods.map((period, index) => (
            <span key={`${period}-${index}`} className="ma-legend-item">
              <i className="legend-swatch" style={{ backgroundColor: maColor(index) }} />
              MA{period}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
