"""可插拔买卖点策略。

与缠论解耦：策略只读调用方传入的 bars（调用方保证是 warmup + bars[:cursor]），
不 import czsc、不缓存任何状态，保证同一输入多次调用结果完全一致。
"""
from __future__ import annotations

import math
from typing import Any, Mapping, Sequence

from ..models import Bar
from .base import ParamSpec, Strategy, StrategyError
from .ma_cross import MaCross
from .macd_cross import MacdCross
from .rsi_reversion import RsiReversion

STRATEGIES: tuple[Strategy, ...] = (MaCross(), MacdCross(), RsiReversion())
REGISTRY: dict[str, Strategy] = {strategy.id: strategy for strategy in STRATEGIES}


def describe() -> list[dict[str, Any]]:
    """可用策略及其参数声明，供前端渲染开关与参数弹窗。"""
    return [
        {
            "id": strategy.id,
            "name": strategy.name,
            "params": [
                {
                    "name": spec.name,
                    "label": spec.label,
                    "default": spec.default,
                    "min": spec.min,
                    "max": spec.max,
                    "step": spec.step,
                    "kind": spec.kind,
                }
                for spec in strategy.params
            ],
        }
        for strategy in STRATEGIES
    ]


def resolve_params(strategy: Strategy, params: Mapping[str, Any]) -> dict[str, float]:
    specs = {spec.name: spec for spec in strategy.params}
    unknown = sorted(set(params) - set(specs))
    if unknown:
        raise StrategyError("INVALID_STRATEGY_PARAM", f"未知参数：{'、'.join(unknown)}", 422, {"unknown": unknown})

    resolved: dict[str, float] = {}
    for name, spec in specs.items():
        value = params.get(name, spec.default)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise StrategyError("INVALID_STRATEGY_PARAM", f"参数 {name} 必须是有限数值", 422, {"name": name})
        if not spec.min <= value <= spec.max:
            raise StrategyError(
                "INVALID_STRATEGY_PARAM",
                f"参数 {name} 必须在 {spec.min:g}–{spec.max:g} 之间",
                422,
                {"name": name, "min": spec.min, "max": spec.max},
            )
        resolved[name] = int(value) if spec.kind == "int" else float(value)
    return resolved


def run(strategy_id: str, bars: Sequence[Bar], params: Mapping[str, Any] | None = None) -> list[dict[str, Any]]:
    """按策略计算买卖点事件；`signal` 字段统一填「策略 id:参数指纹」。"""
    strategy = REGISTRY.get(strategy_id)
    if strategy is None:
        raise StrategyError("UNKNOWN_STRATEGY", f"未知策略：{strategy_id}", 404, {"strategy": strategy_id})

    resolved = resolve_params(strategy, params or {})
    try:
        events = strategy.events(bars, resolved)
    except StrategyError:
        raise
    except Exception as error:  # 策略属于辅助信息，但错误码不能被误映射成 invalid_cursor
        raise StrategyError("STRATEGY_FAILED", f"策略 {strategy_id} 计算失败：{error}", 500, repr(error)) from error

    fingerprint = ",".join(f"{spec.name}={resolved[spec.name]:g}" for spec in strategy.params)
    for event in events:
        event["signal"] = f"{strategy_id}:{fingerprint}"
    return events
