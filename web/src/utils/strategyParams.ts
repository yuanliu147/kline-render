/** 策略参数的取值规整 —— 区间、类型与缺省全部以服务端声明为准。 */

import type { StrategyParamSpec } from "../types.ts";

/**
 * 把输入夹到声明区间内并按 kind 取整；未声明的参数丢弃，缺失的参数用默认值。
 * 越界值不在这里报错：弹窗已经限制了输入范围，这里只兜住旧存档与手工改 localStorage。
 */
export function clampStrategyParams(
  specs: StrategyParamSpec[],
  values: Record<string, number | null | undefined>,
): Record<string, number> {
  const params: Record<string, number> = {};
  for (const spec of specs) {
    const raw = values[spec.name];
    const value = typeof raw === "number" && Number.isFinite(raw) ? raw : spec.default;
    const clamped = Math.min(spec.max, Math.max(spec.min, value));
    params[spec.name] = spec.kind === "int" ? Math.round(clamped) : clamped;
  }
  return params;
}
