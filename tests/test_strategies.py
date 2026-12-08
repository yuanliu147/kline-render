"""非缠论买卖点策略：事件形状、确定性、无前视、NaN 守卫与参数校验。"""
from __future__ import annotations

import json
import math
import unittest
from datetime import date, timedelta

from backend import strategies
from backend.models import Bar
from backend.strategies import StrategyError

START = date(2024, 1, 1)
SIGNAL_KEYS = {"timestamp", "date", "kind", "label", "price", "signal"}


def synthetic_bars(count=120, start=START, extreme=False):
    bars = []
    previous = 10.0
    for i in range(count):
        close = 10 + i * 0.08 + 2 * math.sin(i * 0.85)
        if extreme:
            close = 10000 if i % 2 else 0.01
        open_ = previous
        high = max(open_, close) + 0.35
        low = max(0.001, min(open_, close) - 0.35)
        bars.append(
            Bar(
                date=start + timedelta(days=i),
                open=open_,
                high=high,
                low=low,
                close=close,
                volume=1000 + i,
                amount=10000 + i * 10,
            )
        )
        previous = close
    return bars


class StrategyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.bars = synthetic_bars()
        cls.ids = [item["id"] for item in strategies.describe()]

    def test_describe_declares_params(self):
        self.assertEqual(self.ids, ["ma_cross", "macd_cross", "rsi_reversion"])
        for item in strategies.describe():
            self.assertTrue(item["name"])
            self.assertGreater(len(item["params"]), 0)
            for spec in item["params"]:
                self.assertEqual(set(spec), {"name", "label", "default", "min", "max", "step", "kind"})
                self.assertLessEqual(spec["min"], spec["default"])
                self.assertLessEqual(spec["default"], spec["max"])

    def test_event_shape_matches_chan_signals(self):
        by_timestamp = {bar.timestamp: bar for bar in self.bars}
        for strategy_id in self.ids:
            events = strategies.run(strategy_id, self.bars)
            self.assertGreater(len(events), 0, strategy_id)
            for event in events:
                self.assertEqual(set(event), SIGNAL_KEYS)
                self.assertIn(event["kind"], ("buy", "sell"))
                bar = by_timestamp[event["timestamp"]]
                self.assertEqual(event["date"], bar.date.isoformat())
                self.assertEqual(event["price"], bar.low if event["kind"] == "buy" else bar.high)
                self.assertTrue(event["signal"].startswith(f"{strategy_id}:"))

    def test_deterministic(self):
        for strategy_id in self.ids:
            self.assertEqual(strategies.run(strategy_id, self.bars), strategies.run(strategy_id, self.bars))

    def test_future_bars_do_not_change_history(self):
        head = self.bars[:80]
        future = synthetic_bars(30, start=head[-1].date + timedelta(days=1), extreme=True)
        for strategy_id in self.ids:
            base = strategies.run(strategy_id, head)
            extended = strategies.run(strategy_id, [*head, *future])
            self.assertEqual(extended[: len(base)], base, strategy_id)
            self.assertLessEqual(max(event["timestamp"] for event in base), head[-1].timestamp)

    def test_warmup_plus_bars_slice_equals_flat_sequence(self):
        warmup, bars = self.bars[:30], self.bars[30:]
        cursor = 40
        for strategy_id in self.ids:
            self.assertEqual(
                strategies.run(strategy_id, [*warmup, *bars[:cursor]]),
                strategies.run(strategy_id, self.bars[: 30 + cursor]),
            )

    def test_short_series_has_no_events_and_serializes(self):
        for strategy_id in self.ids:
            events = strategies.run(strategy_id, self.bars[:3])
            self.assertEqual(events, [])
            json.dumps(events, ensure_ascii=False, allow_nan=False)

    def test_extreme_series_never_leaks_nan(self):
        extreme = synthetic_bars(60, extreme=True)
        for strategy_id in self.ids:
            text = json.dumps(strategies.run(strategy_id, extreme), ensure_ascii=False, allow_nan=False)
            self.assertNotIn("NaN", text)
            self.assertNotIn("Infinity", text)

    def test_defaults_are_filled_and_fingerprinted(self):
        events = strategies.run("ma_cross", self.bars, {})
        self.assertEqual(events[0]["signal"], "ma_cross:fast=5,slow=20")
        custom = strategies.run("ma_cross", self.bars, {"fast": 3, "slow": 30})
        self.assertEqual(custom[0]["signal"], "ma_cross:fast=3,slow=30")

    def test_rejects_invalid_params(self):
        cases = [
            ("ma_cross", {"unknown": 1}),
            ("ma_cross", {"fast": 1}),
            ("ma_cross", {"fast": 500}),
            ("ma_cross", {"fast": float("nan")}),
            ("ma_cross", {"fast": "5"}),
            ("ma_cross", {"fast": True}),
            ("ma_cross", {"fast": 50, "slow": 20}),
            ("macd_cross", {"fast": 30, "slow": 26}),
            ("rsi_reversion", {"oversold": 80, "overbought": 70}),
        ]
        for strategy_id, params in cases:
            with self.subTest(strategy=strategy_id, params=params):
                with self.assertRaises(StrategyError) as caught:
                    strategies.run(strategy_id, self.bars, params)
                self.assertEqual(caught.exception.code, "INVALID_STRATEGY_PARAM")
                self.assertEqual(caught.exception.status, 422)

    def test_rejects_unknown_strategy(self):
        with self.assertRaises(StrategyError) as caught:
            strategies.run("nope", self.bars)
        self.assertEqual(caught.exception.code, "UNKNOWN_STRATEGY")
        self.assertEqual(caught.exception.status, 404)

    def test_strategy_error_must_not_collide_with_cursor_or_dataset_errors(self):
        self.assertFalse(issubclass(StrategyError, ValueError))
        self.assertFalse(issubclass(StrategyError, KeyError))
