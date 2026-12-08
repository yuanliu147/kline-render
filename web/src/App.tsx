/** 应用根组件：组装表单、图表、回放控制与读数面板。 */

import { Alert, App as AntdApp, Button, Card, Col, ConfigProvider, Row, Typography } from "antd";
import zhCN from "antd/locale/zh_CN";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchStrategies } from "./api/client.ts";
import { AppHeader } from "./components/AppHeader.tsx";
import { ChartCanvas } from "./components/ChartCanvas.tsx";
import { ChartProvider, useChart } from "./components/ChartProvider.tsx";
import { ChartToolbar } from "./components/ChartToolbar.tsx";
import { DatasetForm } from "./components/DatasetForm.tsx";
import { IndicatorParamsModal } from "./components/IndicatorParamsModal.tsx";
import { ReadoutPanel } from "./components/ReadoutPanel.tsx";
import { ReplayControls } from "./components/ReplayControls.tsx";
import { StrategyParamsModal } from "./components/StrategyParamsModal.tsx";
import { useKeyboardReplay } from "./hooks/useKeyboardReplay.ts";
import { useDebugHandle } from "./hooks/useDebugHandle.ts";
import { useReplayController } from "./hooks/useReplayController.ts";
import { getConfig, setConfig, useConfig } from "./state/config.ts";
import { addRecent, useRecent, type RecentItem } from "./state/recent.ts";
import { darkTheme } from "./theme.ts";
import type { ChanKey, ChartConfig, IndicatorName, IndicatorParams, StrategyMeta } from "./types.ts";
import { applyRecent, couple, dateRangeError, defaultValues, toRequest, type FormValues } from "./utils/form.ts";
import { symbolTitle } from "./utils/format.ts";
import { clampStrategyParams } from "./utils/strategyParams.ts";

export function App() {
  return (
    <ConfigProvider locale={zhCN} theme={darkTheme}>
      <AntdApp>
        <div className="app-shell">
          <ChartProvider>
            <Workspace />
          </ChartProvider>
        </div>
      </AntdApp>
    </ConfigProvider>
  );
}

function Workspace() {
  const [values, setValues] = useState<FormValues>(defaultValues);
  const [paramsOpen, setParamsOpen] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [strategies, setStrategies] = useState<StrategyMeta[]>([]);
  const [strategiesError, setStrategiesError] = useState<string | null>(null);
  const [strategyParamsId, setStrategyParamsId] = useState<string | null>(null);
  const config = useConfig();
  const recent = useRecent();
  const { view, viewLimited } = useChart();
  const controller = useReplayController(values.min_bi_len, config);
  const { dataset, load, goTo, applyIndicators, renderStructure, applyStrategies, resetView } = controller;

  useDebugHandle(view);

  // ── 策略清单只拉一次：开关与参数弹窗都由服务端声明驱动 ────────────────
  useEffect(() => {
    const abort = new AbortController();
    fetchStrategies(abort.signal)
      .then((list) => {
        setStrategies(list);
        setStrategiesError(null);
      })
      .catch((error: unknown) => {
        if ((error as Error).name === "AbortError") return;
        setStrategiesError(`策略清单获取失败：${(error as Error).message}`);
      });
    return () => abort.abort();
  }, []);

  // ── 加载成功后写入最近使用 ────────────────────────────────────────────
  const lastAdded = useRef<string | null>(null);
  useEffect(() => {
    if (!dataset || dataset.dataset_id === lastAdded.current) return;
    lastAdded.current = dataset.dataset_id;
    addRecent({
      symbol: dataset.meta.symbol,
      source: dataset.meta.source,
      asset_type: dataset.meta.asset_type,
      name: dataset.meta.name,
    });
  }, [dataset]);

  // ── 笔最小长度变化 → 按新口径重算当前时点 ─────────────────────────────
  const lastMinBiLen = useRef(values.min_bi_len);
  useEffect(() => {
    if (values.min_bi_len === lastMinBiLen.current) return;
    lastMinBiLen.current = values.min_bi_len;
    if (dataset) void goTo(controller.cursor, { forceRedraw: true });
  }, [values.min_bi_len, dataset, goTo, controller.cursor]);

  const handleChange = useCallback((patch: Partial<FormValues>) => {
    setValues((previous) => couple(previous, patch));
  }, []);

  const submit = useCallback(
    async (next: FormValues) => {
      const request = toRequest(next);
      if (!request.symbol) {
        setSubmitError("请输入证券代码。");
        return;
      }
      const rangeError = dateRangeError(next);
      if (rangeError) {
        setSubmitError(rangeError);
        return;
      }
      setSubmitError(null);
      await load(request, getConfig());
    },
    [load],
  );

  const handleSelectRecent = useCallback(
    (item: RecentItem) => {
      const next = applyRecent(values, item);
      setValues(next);
      void submit(next);
    },
    [values, submit],
  );

  const handleIndicatorChange = useCallback(
    (name: IndicatorName, enabled: boolean) => {
      const next: ChartConfig = { ...config, indicators: { ...config.indicators, [name]: enabled } };
      setConfig(next);
      void applyIndicators(next).catch((error: unknown) => {
        setSubmitError(`指标设置失败：${(error as Error).message}`);
      });
    },
    [config, applyIndicators],
  );

  const handleChanChange = useCallback(
    (key: ChanKey, enabled: boolean) => {
      const next: ChartConfig = { ...config, chan: { ...config.chan, [key]: enabled } };
      setConfig(next);
      renderStructure(next);
    },
    [config, renderStructure],
  );

  const handleStrategyChange = useCallback(
    (id: string, enabled: boolean) => {
      const spec = strategies.find((item) => item.id === id);
      if (!spec) return;
      const next: ChartConfig = {
        ...config,
        strategies: {
          ...config.strategies,
          [id]: { enabled, params: clampStrategyParams(spec.params, config.strategies[id]?.params ?? {}) },
        },
      };
      setConfig(next);
      applyStrategies(next);
    },
    [config, strategies, applyStrategies],
  );

  const handleSaveStrategyParams = useCallback(
    (id: string, params: Record<string, number>) => {
      const next: ChartConfig = {
        ...config,
        strategies: { ...config.strategies, [id]: { enabled: config.strategies[id]?.enabled ?? false, params } },
      };
      setConfig(next);
      setStrategyParamsId(null);
      applyStrategies(next);
    },
    [config, applyStrategies],
  );

  const handleSaveParams = useCallback(
    async (params: IndicatorParams) => {
      const next: ChartConfig = { ...config, params };
      setConfig(next);
      setParamsOpen(false);
      await applyIndicators(next);
    },
    [config, applyIndicators],
  );

  useKeyboardReplay({
    enabled: Boolean(dataset),
    maxCursor: dataset?.max_cursor ?? 1,
    cursor: controller.cursor,
    onGoTo: (target) => void goTo(target),
  });

  const meta = dataset?.meta ?? null;
  const lastDate = dataset?.bars.at(-1)?.date ?? "—";
  const summary = dataset
    ? `初始 ${dataset.bars[0]?.date} 起 · 可回放至 ${lastDate} · 预热 ${meta?.warmup_actual} 根` +
      (viewLimited ? " · 初始区间较宽，当前屏幕仅显示末端，可缩小查看完整区间" : "")
    : "选择标的和日期后，图表将停在初始截止日。";

  return (
    <>
      <AppHeader meta={meta} />

      <DatasetForm
        values={values}
        onChange={handleChange}
        onSubmit={() => void submit(values)}
        loading={controller.loading}
        recent={recent}
        onSelectRecent={handleSelectRecent}
        error={submitError ?? controller.error}
        onDismissError={() => {
          setSubmitError(null);
          controller.clearError();
        }}
        warnings={meta?.warnings ?? []}
      />

      <Row gutter={[12, 12]} style={{ marginTop: 12 }} align="stretch">
        <Col xs={24} xl={17}>
          <Card size="small" className="chart-card">
            <div className="chart-heading">
              <div>
                <Typography.Title level={5} style={{ margin: 0 }}>
                  {meta ? `${symbolTitle(meta.name, meta.symbol)} · 日线` : "等待加载"}
                </Typography.Title>
                <Typography.Text type="secondary">{summary}</Typography.Text>
              </div>
              <Button size="small" disabled={!dataset || controller.loading} onClick={() => setParamsOpen(true)}>
                指标参数
              </Button>
            </div>

            <ChartToolbar
              config={config}
              disabled={!dataset || controller.loading}
              strategies={strategies}
              onIndicatorChange={handleIndicatorChange}
              onChanChange={handleChanChange}
              onStrategyChange={handleStrategyChange}
              onStrategyParams={setStrategyParamsId}
              onResetView={resetView}
            />

            {controller.strategyError || strategiesError ? (
              <Alert
                type="warning"
                showIcon
                closable
                message={controller.strategyError ?? strategiesError}
                onClose={() => {
                  controller.clearStrategyError();
                  setStrategiesError(null);
                }}
                style={{ marginBottom: 8 }}
              />
            ) : null}

            <ChartCanvas loading={controller.loading} hasDataset={Boolean(dataset)} />
          </Card>

          <ReplayControls
            dataset={dataset}
            cursor={controller.cursor}
            loading={controller.loading}
            replaying={controller.replaying}
            onGoTo={(target, options) => void goTo(target, options)}
          />
        </Col>

        <Col xs={24} xl={7}>
          <ReadoutPanel
            dataset={dataset}
            snapshot={controller.snapshot}
            config={config}
            minBiLen={values.min_bi_len}
            revision={controller.revision}
          />
        </Col>
      </Row>

      <Typography.Paragraph className="disclaimer">
        本工具仅用于历史数据可视化。复权历史采用当前数据源口径；缠论尾笔与买卖点信号均按当前回放时点现算，可能随后续 K 线修正，不构成交易建议或收益承诺。
      </Typography.Paragraph>

      <IndicatorParamsModal
        open={paramsOpen}
        params={config.params}
        onCancel={() => setParamsOpen(false)}
        onSave={handleSaveParams}
      />

      <StrategyParamsModal
        open={strategyParamsId !== null}
        strategy={strategies.find((item) => item.id === strategyParamsId) ?? null}
        params={config.strategies[strategyParamsId ?? ""]?.params ?? {}}
        onCancel={() => setStrategyParamsId(null)}
        onSave={handleSaveStrategyParams}
      />
    </>
  );
}
