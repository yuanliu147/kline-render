/** 指标参数弹窗 —— 校验规则见 `utils/indicatorParams.ts`。 */

import { Alert, Col, Form, Input, InputNumber, Modal, Row } from "antd";
import { useEffect, useState } from "react";
import type { IndicatorParams } from "../types.ts";
import { parseIndicatorParams, type IndicatorParamsInput } from "../utils/indicatorParams.ts";

export interface IndicatorParamsModalProps {
  open: boolean;
  params: IndicatorParams;
  onCancel: () => void;
  onSave: (next: IndicatorParams) => Promise<void>;
}

export function IndicatorParamsModal({ open, params, onCancel, onSave }: IndicatorParamsModalProps) {
  const [form] = Form.useForm<IndicatorParamsInput>();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    form.setFieldsValue({
      ma: params.MA.periods.join(","),
      bollN: params.BOLL.n,
      bollP: params.BOLL.p,
      macdFast: params.MACD.fast,
      macdSlow: params.MACD.slow,
      macdSignal: params.MACD.signal,
      kdjN: params.KDJ.n,
      kdjM1: params.KDJ.m1,
      kdjM2: params.KDJ.m2,
      rsiN: params.RSI.n,
    });
    setError(null);
  }, [open, params, form]);

  return (
    <Modal
      open={open}
      title="指标参数"
      onCancel={onCancel}
      okText="保存参数"
      cancelText="取消"
      destroyOnHidden
      onOk={async () => {
        try {
          const next = parseIndicatorParams(form.getFieldsValue());
          setError(null);
          await onSave(next);
        } catch (caught) {
          setError((caught as Error).message);
        }
      }}
    >
      <p className="muted-note">仅修改已启用指标；保存后图上数值与右侧读数同步更新。</p>
      <Form form={form} layout="vertical" size="small">
        <Form.Item label="均线周期（逗号分隔）" name="ma">
          <Input inputMode="numeric" />
        </Form.Item>
        <Row gutter={10}>
          <Col span={12}>
            <Form.Item label="布林线 N" name="bollN">
              <InputNumber min={2} max={500} style={{ width: "100%" }} />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item label="布林线倍数" name="bollP">
              <InputNumber min={0.1} max={10} step={0.1} style={{ width: "100%" }} />
            </Form.Item>
          </Col>
        </Row>
        <Row gutter={10}>
          <Col span={8}>
            <Form.Item label="MACD 快" name="macdFast">
              <InputNumber min={1} max={500} style={{ width: "100%" }} />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item label="MACD 慢" name="macdSlow">
              <InputNumber min={2} max={500} style={{ width: "100%" }} />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item label="MACD 信号" name="macdSignal">
              <InputNumber min={1} max={500} style={{ width: "100%" }} />
            </Form.Item>
          </Col>
        </Row>
        <Row gutter={10}>
          <Col span={8}>
            <Form.Item label="KDJ N" name="kdjN">
              <InputNumber min={2} max={500} style={{ width: "100%" }} />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item label="KDJ M1" name="kdjM1">
              <InputNumber min={1} max={100} style={{ width: "100%" }} />
            </Form.Item>
          </Col>
          <Col span={8}>
            <Form.Item label="KDJ M2" name="kdjM2">
              <InputNumber min={1} max={100} style={{ width: "100%" }} />
            </Form.Item>
          </Col>
        </Row>
        <Form.Item label="RSI 周期" name="rsiN">
          <InputNumber min={2} max={500} style={{ width: "100%" }} />
        </Form.Item>
      </Form>
      {error ? <Alert type="error" showIcon message={error} /> : null}
    </Modal>
  );
}
