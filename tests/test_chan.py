from __future__ import annotations

import json
import math
import unittest
from datetime import date, timedelta

from backend.chan import replay
from backend.models import Bar, DataRequest, shanghai_timestamp
from backend.store import Dataset


START = date(2024, 1, 1)


def synthetic_bars(count=80, start=START, extreme=False):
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


def make_dataset(bars=None, warmup=()) -> Dataset:
    bars = tuple(synthetic_bars() if bars is None else bars)
    request = DataRequest(
        source="baostock",
        symbol="000001",
        asset_type="stock",
        adjust="raw",
        start=bars[0].date if bars else START,
        end=bars[-1].date if bars else START,
        until=bars[-1].date if bars else START,
        warmup_bars=len(warmup),
    )
    return Dataset(
        id="test",
        request=request,
        warmup=tuple(warmup),
        bars=bars,
        meta={"source": "test", "warnings": []},
    )


class ChanReplayTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dataset = make_dataset()

    def test_first_last_and_json_serialization(self):
        first = replay(self.dataset, 1)
        self.assertEqual(first["cursor"], 1)
        self.assertEqual(first["date"], START.isoformat())
        self.assertEqual(first["bar"]["timestamp"], shanghai_timestamp(START))
        self.assertEqual(first["confirmed_bis"], [])
        self.assertIsNone(first["active_bi"])

        last = replay(self.dataset, len(self.dataset.bars))
        self.assertEqual(last["date"], self.dataset.bars[-1].date.isoformat())
        self.assertGreater(len(last["confirmed_bis"]), 0)
        for bi in last["confirmed_bis"]:
            self.assertLess(bi["start_timestamp"], bi["end_timestamp"])
            self.assertIn(bi["direction"], ("Up", "Down"))
            if bi["direction"] == "Up":
                self.assertLess(bi["start_value"], bi["end_value"])
            else:
                self.assertGreater(bi["start_value"], bi["end_value"])
            self.assertIn(bi["start_timestamp"], [bar.timestamp for bar in self.dataset.bars])
            self.assertIn(bi["end_timestamp"], [bar.timestamp for bar in self.dataset.bars])
        for fx in last["fractals"]:
            self.assertEqual(set(fx), {"timestamp", "value", "mark"})
            self.assertIn(fx["mark"], ("顶", "底"))
            self.assertIn(fx["timestamp"], [bar.timestamp for bar in self.dataset.bars])
        for zs in last["zs"]:
            self.assertEqual(
                set(zs), {"sdt", "edt", "start_timestamp", "end_timestamp", "zg", "zd", "gg", "dd"}
            )
            self.assertLessEqual(zs["sdt"], zs["edt"])
            self.assertEqual(zs["start_timestamp"], zs["sdt"])
            self.assertEqual(zs["end_timestamp"], zs["edt"])
        json.dumps(last, ensure_ascii=False, allow_nan=False)

    def test_out_of_range_and_no_bi(self):
        for cursor in (0, -1, len(self.dataset.bars) + 1):
            with self.subTest(cursor=cursor), self.assertRaisesRegex(ValueError, "cursor"):
                replay(self.dataset, cursor)
        short = make_dataset(synthetic_bars(5))
        result = replay(short, 5)
        self.assertEqual(result["confirmed_bis"], [])
        self.assertIsNone(result["active_bi"])
        self.assertEqual(result["zs"], [])
        with self.assertRaisesRegex(ValueError, "min_bi_len"):
            replay(short, 1, min_bi_len=0)

    def test_active_and_confirmed_tail(self):
        active = replay(self.dataset, 20)
        self.assertIsNotNone(active["active_bi"])
        self.assertFalse(active["active_bi"]["confirmed"])
        self.assertIs(active["active_bi"]["extended"], False)
        self.assertEqual(len(active["confirmed_bis"]), 1)

        confirmed = replay(self.dataset, 30)
        self.assertIsNone(confirmed["active_bi"])
        self.assertEqual(len(confirmed["confirmed_bis"]), 2)

    def test_same_cursor_and_rollback_are_identical(self):
        initial = replay(self.dataset, 40)
        self.assertEqual(replay(self.dataset, 40), initial)
        replay(self.dataset, 60)
        replay(self.dataset, 75)
        self.assertEqual(replay(self.dataset, 40), initial)

    def test_warmup_prefix_equals_longer_cursor(self):
        all_bars = self.dataset.bars
        split = make_dataset(all_bars[20:], warmup=all_bars[:20])
        full_result = replay(self.dataset, 60)
        split_result = replay(split, 40)
        self.assertEqual(split_result["date"], full_result["date"])
        self.assertEqual(split_result["bar"], full_result["bar"])
        for key in ("confirmed_bis", "active_bi", "fractals", "zs", "signals"):
            self.assertEqual(split_result[key], full_result[key])

    def test_signals_are_discrete_and_point_in_time(self):
        """买卖点必须落在真实 K 线上、不晚于当前 cursor，且按时间升序。"""
        snapshot = replay(self.dataset, 80)
        signals = snapshot["signals"]
        self.assertGreater(len(signals), 0)
        bars_by_timestamp = {bar.timestamp: bar for bar in self.dataset.bars}
        previous_timestamp = 0
        for signal in signals:
            self.assertEqual(
                set(signal), {"timestamp", "date", "kind", "label", "price", "signal"}
            )
            self.assertIn(signal["timestamp"], bars_by_timestamp)
            self.assertLessEqual(signal["timestamp"], snapshot["bar"]["timestamp"])
            self.assertGreaterEqual(signal["timestamp"], previous_timestamp)
            previous_timestamp = signal["timestamp"]
            bar = bars_by_timestamp[signal["timestamp"]]
            if signal["kind"] == "buy":
                self.assertIn("买", signal["label"])
                self.assertEqual(signal["price"], float(bar.low))
            else:
                self.assertIn("卖", signal["label"])
                self.assertEqual(signal["price"], float(bar.high))

    def test_signals_ignore_future_bars(self):
        """追加极端未来 K 线后，同一 cursor 的买卖点必须逐字段不变。"""
        cursor = 60
        historical = replay(self.dataset, cursor)
        self.assertGreater(len(historical["signals"]), 0)
        future = synthetic_bars(
            30,
            start=self.dataset.bars[-1].date + timedelta(days=1),
            extreme=True,
        )
        extended = Dataset(
            id="extended-signals",
            request=self.dataset.request,
            warmup=self.dataset.warmup,
            bars=(*self.dataset.bars, *future),
            meta=self.dataset.meta,
        )
        extended_result = replay(extended, cursor)
        self.assertEqual(extended_result["signals"], historical["signals"])
        self.assertLessEqual(
            max(signal["timestamp"] for signal in extended_result["signals"]),
            extended_result["bar"]["timestamp"],
        )

    def test_future_extreme_bars_do_not_change_history(self):
        cursor = 40
        historical = replay(self.dataset, cursor)
        future = synthetic_bars(
            20,
            start=self.dataset.bars[-1].date + timedelta(days=1),
            extreme=True,
        )
        extended = Dataset(
            id="extended",
            request=self.dataset.request,
            warmup=self.dataset.warmup,
            bars=(*self.dataset.bars, *future),
            meta=self.dataset.meta,
        )
        self.assertEqual(replay(extended, cursor), historical)
        self.assertNotEqual(replay(extended, len(extended.bars))["bar"]["close"], historical["bar"]["close"])


if __name__ == "__main__":
    unittest.main()
