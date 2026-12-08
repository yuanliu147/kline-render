/** 标的与区间表单。完全受控，联动规则在 `utils/form.ts`。 */

import { Alert, Button, Card, Checkbox, Collapse, Col, DatePicker, InputNumber, Row, Select, Space, Typography } from "antd";
import dayjs from "dayjs";
import type { RecentItem } from "../state/recent.ts";
import type { Adjust, AssetType, Source } from "../types.ts";
import { SOURCE_HINTS, symbolPick, type FormValues } from "../utils/form.ts";
import { RecentSymbols } from "./RecentSymbols.tsx";
import { SymbolSearch } from "./SymbolSearch.tsx";

const SOURCE_OPTIONS: Array<{ value: Source; label: string }> = [
  { value: "duckdb", label: "本地 DuckDB" },
  { value: "baostock", label: "Baostock 在线" },
];

const ASSET_OPTIONS: Array<{ value: AssetType; label: string }> = [
  { value: "stock", label: "个股" },
  { value: "index", label: "指数" },
  { value: "etf", label: "ETF" },
];

const ADJUST_OPTIONS: Array<{ value: Adjust; label: string }> = [
  { value: "qfq", label: "前复权" },
  { value: "hfq", label: "后复权" },
  { value: "raw", label: "不复权" },
];

export interface DatasetFormProps {
  values: FormValues;
  onChange: (patch: Partial<FormValues>) => void;
  onSubmit: () => void;
  loading: boolean;
  recent: RecentItem[];
  onSelectRecent: (item: RecentItem) => void;
  error: string | null;
  onDismissError: () => void;
  warnings: string[];
}

export function DatasetForm({
  values,
  onChange,
  onSubmit,
  loading,
  recent,
  onSelectRecent,
  error,
  onDismissError,
  warnings,
}: DatasetFormProps) {
  const assetLocked = values.source === "duckdb";
  const adjustLocked = values.asset_type === "index";

  return (
    <Card
      size="small"
      title="选择标的与区间"
      extra={<RecentSymbols items={recent} onSelect={onSelectRecent} />}
      styles={{ body: { paddingBlock: 12 } }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <Row gutter={[10, 10]} align="bottom">
          <Col xs={12} md={6} lg={3}>
            <label className="field-label">数据源</label>
            <Select
              value={values.source}
              options={SOURCE_OPTIONS}
              onChange={(source) => onChange({ source })}
              style={{ width: "100%" }}
              size="small"
            />
          </Col>
          <Col xs={12} md={6} lg={6}>
            <label className="field-label">证券代码 / 名称</label>
            <SymbolSearch
              value={values.symbol}
              displayValue={values.symbolLabel}
              onChange={(symbol) => onChange({ symbol, symbolLabel: null })}
              onPick={(hit) => onChange(symbolPick(values, hit))}
            />
          </Col>
          <Col xs={12} md={6} lg={3}>
            <label className="field-label">资产类型</label>
            <Select
              value={values.asset_type}
              options={ASSET_OPTIONS}
              disabled={assetLocked}
              onChange={(asset_type) => onChange({ asset_type })}
              style={{ width: "100%" }}
              size="small"
            />
          </Col>
          <Col xs={12} md={6} lg={3}>
            <label className="field-label">复权口径</label>
            <Select
              value={values.adjust}
              options={ADJUST_OPTIONS}
              disabled={adjustLocked}
              onChange={(adjust) => onChange({ adjust })}
              style={{ width: "100%" }}
              size="small"
            />
          </Col>
          <Col xs={12} md={6} lg={3}>
            <label className="field-label">初始开始日</label>
            <DatePicker
              value={dayjs(values.start)}
              onChange={(date) => date && onChange({ start: date.format("YYYY-MM-DD") })}
              allowClear={false}
              style={{ width: "100%" }}
              size="small"
            />
          </Col>
          <Col xs={12} md={6} lg={3}>
            <label className="field-label">初始截止日</label>
            <DatePicker
              value={dayjs(values.end)}
              onChange={(date) => date && onChange({ end: date.format("YYYY-MM-DD") })}
              allowClear={false}
              style={{ width: "100%" }}
              size="small"
            />
          </Col>
          <Col xs={24} md={6} lg={3}>
            <Button type="primary" htmlType="submit" loading={loading} block size="small">
              {loading ? "正在加载…" : "加载图表"}
            </Button>
          </Col>
        </Row>

        <Space size={16} wrap style={{ marginTop: 10 }}>
          <Typography.Text type="secondary">{SOURCE_HINTS[values.source]}</Typography.Text>
          <Checkbox checked={values.refresh} onChange={(event) => onChange({ refresh: event.target.checked })}>
            忽略缓存，重新获取
          </Checkbox>
        </Space>

        <Collapse
          ghost
          size="small"
          style={{ marginTop: 4 }}
          items={[
            {
              key: "advanced",
              label: "计算设置",
              children: (
                <Row gutter={[10, 10]}>
                  <Col xs={12} md={6}>
                    <label className="field-label">数据截止日</label>
                    <DatePicker
                      value={dayjs(values.until)}
                      onChange={(date) => date && onChange({ until: date.format("YYYY-MM-DD") })}
                      allowClear={false}
                      style={{ width: "100%" }}
                      size="small"
                    />
                    <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                      默认今天，只加载到这天的 K 线
                    </Typography.Text>
                  </Col>
                  <Col xs={12} md={6}>
                    <label className="field-label">指标预热交易日</label>
                    <InputNumber
                      value={values.warmup_bars}
                      min={60}
                      max={2000}
                      step={10}
                      onChange={(warmup_bars) => onChange({ warmup_bars: warmup_bars ?? 500 })}
                      style={{ width: "100%" }}
                      size="small"
                    />
                  </Col>
                  <Col xs={12} md={6}>
                    <label className="field-label">笔最小长度</label>
                    <InputNumber
                      value={values.min_bi_len}
                      min={3}
                      max={20}
                      step={1}
                      onChange={(min_bi_len) => onChange({ min_bi_len: min_bi_len ?? 6 })}
                      style={{ width: "100%" }}
                      size="small"
                    />
                  </Col>
                </Row>
              ),
            },
          ]}
        />
      </form>

      {error ? (
        <Alert type="error" showIcon closable message={error} onClose={onDismissError} style={{ marginTop: 8 }} />
      ) : null}
      {warnings.map((text) => (
        <Alert key={text} type="warning" showIcon message={`注意：${text}`} style={{ marginTop: 8 }} />
      ))}
    </Card>
  );
}
