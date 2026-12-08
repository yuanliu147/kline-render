"""买卖点策略的基础契约。

策略只吃 `backend.models.Bar` 序列，与缠论（czsc）完全解耦：这里不 import czsc，
也不读笔 / 分型 / 中枢。事件形状与 `backend.chan` 的买卖点逐键一致，
前端可以用同一套 overlay 渲染。
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Literal, Mapping, Protocol, Sequence

from ..models import Bar

EventKind = Literal["buy", "sell"]


@dataclass(frozen=True)
class ParamSpec:
    """策略参数声明，前端据此渲染参数弹窗。"""

    name: str
    label: str
    default: float
    min: float
    max: float
    step: float = 1.0
    kind: Literal["int", "float"] = "int"


class StrategyError(Exception):
    """策略层错误。

    故意不继承 ValueError / KeyError：`sidecar.errors` 会把 ValueError 映射成
    invalid_cursor、KeyError 映射成 dataset_not_found，继承它们会串错错误码。
    """

    def __init__(self, code: str, message: str, status: int = 400, details: Any = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
        self.details = {} if details is None else details


class Strategy(Protocol):
    id: str
    name: str
    params: tuple[ParamSpec, ...]

    def events(self, bars: Sequence[Bar], params: Mapping[str, float]) -> list[dict[str, Any]]: ...


def make_event(bar: Bar, kind: EventKind, label: str) -> dict[str, Any]:
    """与 `backend.chan._bs_events` 逐键一致；`signal` 由 `run()` 统一盖章。"""
    return {
        "timestamp": bar.timestamp,
        "date": bar.date.isoformat(),
        "kind": kind,
        "label": label,
        "price": float(bar.low if kind == "buy" else bar.high),
    }


def cross_events(
    bars: Sequence[Bar],
    left: Sequence[float],
    right: Sequence[float],
    buy_label: str,
    sell_label: str,
    start_index: int = 1,
) -> list[dict[str, Any]]:
    """left 上穿 right 记 buy、下穿记 sell。

    只比较相邻两根（t-1 与 t），不做中心化窗口；任一值非有限（预热不足）就跳过。
    `start_index` 之前的 K 线不参与：EMA 从第一根起就是有限值，但预热期内的交叉
    没有统计意义，必须由调用方按指标口径显式拦掉。
    """
    events: list[dict[str, Any]] = []
    for index in range(max(1, start_index), len(bars)):
        previous = (left[index - 1], right[index - 1])
        current = (left[index], right[index])
        if not all(math.isfinite(value) for value in (*previous, *current)):
            continue
        if previous[0] <= previous[1] and current[0] > current[1]:
            events.append(make_event(bars[index], "buy", buy_label))
        elif previous[0] >= previous[1] and current[0] < current[1]:
            events.append(make_event(bars[index], "sell", sell_label))
    return events
