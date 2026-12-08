"""RSI 超买超卖：从超卖区回升记买点，从超买区回落记卖点。"""
from __future__ import annotations

import math
from typing import Any, Mapping, Sequence

import pandas as pd

from ..models import Bar
from .base import ParamSpec, StrategyError, make_event


class RsiReversion:
    id = "rsi_reversion"
    name = "RSI 超买超卖"
    params = (
        ParamSpec("n", "RSI 周期", 14, 2, 100),
        ParamSpec("oversold", "超卖阈值", 30, 1, 99),
        ParamSpec("overbought", "超买阈值", 70, 1, 99),
    )

    def events(self, bars: Sequence[Bar], params: Mapping[str, float]) -> list[dict[str, Any]]:
        period, oversold, overbought = params["n"], params["oversold"], params["overbought"]
        if oversold >= overbought:
            raise StrategyError(
                "INVALID_STRATEGY_PARAM",
                "超卖阈值必须小于超买阈值",
                422,
                {"oversold": oversold, "overbought": overbought},
            )

        close = pd.Series([bar.close for bar in bars], dtype="float64")
        delta = close.diff()
        # Wilder 平滑：alpha=1/n 的因果递推
        up = delta.clip(lower=0).ewm(alpha=1 / period, adjust=False).mean()
        down = (-delta).clip(lower=0).ewm(alpha=1 / period, adjust=False).mean()
        # down 为 0（区间内无下跌）时 RSI 记 100；避免除零产生 Inf
        rsi = (100 - 100 / (1 + up / down.mask(down == 0))).fillna(100.0).tolist()

        events: list[dict[str, Any]] = []
        # ewm 无 NaN，但 Wilder 平滑在预热期内没有意义，周期之前不产生信号
        for index in range(max(1, period), len(bars)):
            previous, current = rsi[index - 1], rsi[index]
            if not (math.isfinite(previous) and math.isfinite(current)):
                continue
            if previous < oversold <= current:
                events.append(make_event(bars[index], "buy", "超卖"))
            elif previous > overbought >= current:
                events.append(make_event(bars[index], "sell", "超买"))
        return events
