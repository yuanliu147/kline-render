"""均线交叉：快线上穿慢线记买点，下穿记卖点。"""
from __future__ import annotations

from typing import Any, Mapping, Sequence

import pandas as pd

from ..models import Bar
from .base import ParamSpec, StrategyError, cross_events


class MaCross:
    id = "ma_cross"
    name = "均线交叉"
    params = (
        ParamSpec("fast", "快线周期", 5, 2, 120),
        ParamSpec("slow", "慢线周期", 20, 3, 250),
    )

    def events(self, bars: Sequence[Bar], params: Mapping[str, float]) -> list[dict[str, Any]]:
        fast_n, slow_n = params["fast"], params["slow"]
        if fast_n >= slow_n:
            raise StrategyError("INVALID_STRATEGY_PARAM", "快线周期必须小于慢线周期", 422, {"fast": fast_n, "slow": slow_n})

        close = pd.Series([bar.close for bar in bars], dtype="float64")
        fast = close.rolling(fast_n, min_periods=fast_n).mean()
        slow = close.rolling(slow_n, min_periods=slow_n).mean()
        return cross_events(bars, fast.tolist(), slow.tolist(), "金叉", "死叉")
