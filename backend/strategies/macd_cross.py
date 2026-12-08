"""MACD 金叉死叉：DIF 上穿 DEA 记买点，下穿记卖点。"""
from __future__ import annotations

from typing import Any, Mapping, Sequence

import pandas as pd

from ..models import Bar
from .base import ParamSpec, StrategyError, cross_events


class MacdCross:
    id = "macd_cross"
    name = "MACD 金叉死叉"
    params = (
        ParamSpec("fast", "快线周期", 12, 2, 100),
        ParamSpec("slow", "慢线周期", 26, 3, 200),
        ParamSpec("signal", "信号线周期", 9, 2, 100),
    )

    def events(self, bars: Sequence[Bar], params: Mapping[str, float]) -> list[dict[str, Any]]:
        fast_n, slow_n, signal_n = params["fast"], params["slow"], params["signal"]
        if fast_n >= slow_n:
            raise StrategyError("INVALID_STRATEGY_PARAM", "快线周期必须小于慢线周期", 422, {"fast": fast_n, "slow": slow_n})

        close = pd.Series([bar.close for bar in bars], dtype="float64")
        # adjust=False 是因果递推，只用到 ≤ t 的数据；不能用 center=True 或 shift(-k)
        dif = close.ewm(span=fast_n, adjust=False).mean() - close.ewm(span=slow_n, adjust=False).mean()
        dea = dif.ewm(span=signal_n, adjust=False).mean()
        # EMA 无 NaN，但慢线与信号线都预热完之前不产生信号
        return cross_events(bars, dif.tolist(), dea.tolist(), "金叉", "死叉", start_index=slow_n + signal_n)
