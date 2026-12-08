/** 策略参数弹窗 —— 字段由服务端返回的参数声明动态生成。 */

import { Col, Form, InputNumber, Modal, Row } from "antd";
import { useEffect } from "react";
import type { StrategyMeta } from "../types.ts";
import { clampStrategyParams } from "../utils/strategyParams.ts";

export interface StrategyParamsModalProps {
  open: boolean;
  strategy: StrategyMeta | null;
  params: Record<string, number>;
  onCancel: () => void;
  onSave: (strategyId: string, params: Record<string, number>) => void;
}

export function StrategyParamsModal({ open, strategy, params, onCancel, onSave }: StrategyParamsModalProps) {
  const [form] = Form.useForm<Record<string, number>>();

  useEffect(() => {
    if (!open || !strategy) return;
    form.setFieldsValue(clampStrategyParams(strategy.params, params));
  }, [open, strategy, params, form]);

  return (
    <Modal
      open={open && Boolean(strategy)}
      title={strategy ? `${strategy.name} 参数` : "策略参数"}
      onCancel={onCancel}
      okText="保存参数"
      cancelText="取消"
      destroyOnHidden
      onOk={() => {
        if (!strategy) return;
        onSave(strategy.id, clampStrategyParams(strategy.params, form.getFieldsValue()));
      }}
    >
      <p className="muted-note">保存后按当前回放时点重新计算该策略的买卖点。</p>
      <Form form={form} layout="vertical" size="small">
        <Row gutter={10}>
          {strategy?.params.map((spec) => (
            <Col span={12} key={spec.name}>
              <Form.Item label={spec.label} name={spec.name}>
                <InputNumber min={spec.min} max={spec.max} step={spec.step} style={{ width: "100%" }} />
              </Form.Item>
            </Col>
          ))}
        </Row>
      </Form>
    </Modal>
  );
}
