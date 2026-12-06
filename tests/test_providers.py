from __future__ import annotations

import json
import os
import tempfile
import unittest
from dataclasses import FrozenInstanceError
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo

from pydantic import ValidationError

from backend.models import Bar, DataRequest
from backend.providers import BAOSTOCK_FIELDS, ProviderError, load_dataset
from backend.store import DatasetStore


D0 = date(2024, 1, 1)


def make_request(**changes) -> DataRequest:
    values = {
        "source": "baostock",
        "symbol": "600519",
        "asset_type": "stock",
        "adjust": "raw",
        "start": D0 + timedelta(days=2),
        "end": D0 + timedelta(days=3),
        "until": D0 + timedelta(days=4),
        "warmup_bars": 2,
    }
    values.update(changes)
    return DataRequest(**values)


def duckdb_row(day: int, close: float) -> tuple:
    return (D0 + timedelta(days=day), close - 0.5, close + 1, close - 1, close, 100, 1000)


def baostock_row(day: int, close: float) -> list[str]:
    return [
        (D0 + timedelta(days=day)).isoformat(),
        "sh.600519",
        str(close - 0.5),
        str(close + 1),
        str(close - 1),
        str(close),
        str(close - 0.25),
        "100",
        "1000",
        "999",
    ]


class FakeStatus:
    def __init__(self, error_code="0", error_msg=""):
        self.error_code = error_code
        self.error_msg = error_msg


class FakeResult(FakeStatus):
    def __init__(self, rows, error_code="0", error_msg=""):
        super().__init__(error_code, error_msg)
        self.rows = rows
        self.index = -1

    def next(self):
        self.index += 1
        return self.index < len(self.rows)

    def get_row_data(self):
        return self.rows[self.index]


class FakeBaostock:
    def __init__(self, rows=(), login_error="0"):
        self.rows = list(rows)
        self.login_error = login_error
        self.login_count = 0
        self.logout_count = 0
        self.queries = []

    def login(self):
        self.login_count += 1
        return FakeStatus(self.login_error, "登录失败")

    def logout(self):
        self.logout_count += 1

    def query_history_k_data_plus(self, code, fields, **kwargs):
        self.queries.append((code, fields, kwargs))
        return FakeResult(self.rows)


class FakeCursor:
    def __init__(self, rows):
        self.rows = rows

    def fetchall(self):
        return self.rows


class FakeDuckDBConnection:
    def __init__(self, warmup_rows, rows):
        self.warmup_rows = warmup_rows
        self.rows = rows
        self.calls = []
        self.closed = False

    def execute(self, sql, params):
        self.calls.append((sql, params))
        if "date < ?" in sql:
            selected = sorted(self.warmup_rows, key=lambda row: row[0], reverse=True)[: params[2]]
            return FakeCursor(selected)
        return FakeCursor(self.rows)

    def close(self):
        self.closed = True


class FakeDuckDB:
    def __init__(self, warmup_rows, rows):
        self.connection = FakeDuckDBConnection(warmup_rows, rows)
        self.connect_kwargs = None

    def connect(self, path, read_only):
        self.connect_kwargs = (path, read_only)
        return self.connection


class ModelTests(unittest.TestCase):
    def test_symbol_normalization_and_dates(self):
        cases = [
            ({"symbol": "sh.600519"}, "600519.SH"),
            ({"symbol": "600519.SH"}, "600519.SH"),
            ({"symbol": "000001"}, "000001.SZ"),
            ({"symbol": "000001", "asset_type": "index"}, "000001.SH"),
            ({"symbol": "399001", "asset_type": "index"}, "399001.SZ"),
            ({"symbol": "159915", "asset_type": "etf"}, "159915.SZ"),
            ({"symbol": "510300", "asset_type": "etf"}, "510300.SH"),
            ({"symbol": "000001.SH"}, "000001.SH"),
        ]
        for changes, expected in cases:
            with self.subTest(changes=changes):
                self.assertEqual(make_request(**changes).symbol, expected)

        with self.assertRaisesRegex(ValidationError, "证券代码不能为空"):
            make_request(symbol=" ")
        with self.assertRaisesRegex(ValidationError, "无法识别证券代码"):
            make_request(symbol="贵州茅台")
        with self.assertRaisesRegex(ValidationError, "start <= end <= until"):
            make_request(start=D0 + timedelta(days=4))
        with self.assertRaises(ValidationError):
            make_request(warmup_bars=-1)
        with self.assertRaises(ValidationError):
            make_request(warmup_bars=5001)

    def test_bar_timestamp_is_shanghai_midnight(self):
        bar = Bar(
            date=date(2024, 3, 10), open=1, high=2, low=0.5, close=1.5, volume=10, amount=20
        )
        expected = int(datetime(2024, 3, 10, tzinfo=ZoneInfo("Asia/Shanghai")).timestamp() * 1000)
        self.assertEqual(bar.timestamp, expected)
        self.assertIsNone(bar.pct_change)
        json.dumps(bar.model_dump(mode="json"))


class DuckDBTests(unittest.TestCase):
    def test_adjust_tables_warmup_and_features(self):
        for adjust, table in [("raw", "v_daily"), ("qfq", "v_daily_qfq"), ("hfq", "v_daily_hfq")]:
            with self.subTest(adjust=adjust), tempfile.TemporaryDirectory() as directory:
                fake = FakeDuckDB(
                    [duckdb_row(0, 10), duckdb_row(1, 20)],
                    [duckdb_row(2, 40), duckdb_row(3, 30), duckdb_row(4, 60)],
                )
                request = make_request(source="duckdb", adjust=adjust)
                with patch.dict(os.environ, {"KLINE_DUCKDB_PATH": directory}):
                    warmup, bars, meta = load_dataset(request, duckdb_module=fake)
                self.assertEqual(fake.connect_kwargs, (directory, True))
                self.assertTrue(fake.connection.closed)
                self.assertEqual(len(fake.connection.calls), 2)
                self.assertIn(f"FROM {table} ", fake.connection.calls[0][0])
                self.assertIn("thscode = ?", fake.connection.calls[0][0])
                self.assertEqual(fake.connection.calls[0][1][:2], ["600519.SH", request.start])
                self.assertEqual(fake.connection.calls[1][1], ["600519.SH", request.start, request.until])
                self.assertEqual([bar.date.day for bar in warmup], [1, 2])
                self.assertEqual([bar.date.day for bar in bars], [3, 4, 5])
                self.assertIsNone(warmup[0].pct_change)
                self.assertAlmostEqual(warmup[1].pct_change, 1.0)
                self.assertAlmostEqual(bars[0].pct_change, 1.0)
                self.assertAlmostEqual(bars[0].amplitude, 2 / 20)
                self.assertEqual(meta["warmup_actual"], 2)
                self.assertEqual(meta["warnings"], [])

    def test_volume_ratio_uses_previous_five_volumes(self):
        volumes = [100, 100, 100, 100, 100, 400, 50]
        rows = [
            (D0 + timedelta(days=i), 10, 11, 9, 10, volume, 1000)
            for i, volume in enumerate(volumes)
        ]
        request = make_request(
            source="duckdb",
            start=D0,
            end=D0 + timedelta(days=3),
            until=D0 + timedelta(days=6),
            warmup_bars=0,
        )
        _, bars, _ = load_dataset(request, duckdb_module=FakeDuckDB([], rows))
        # 前 5 根没有足够历史，量比为 null
        self.assertEqual([bar.volume_ratio for bar in bars[:5]], [None] * 5)
        # 400 / mean(100×5) = 4；50 / mean(100×4 + 400) = 50/160 = 0.3125
        self.assertAlmostEqual(bars[5].volume_ratio, 4.0)
        self.assertAlmostEqual(bars[6].volume_ratio, 0.3125)

    def test_rejects_non_stock_and_warns_about_short_warmup(self):
        with self.assertRaisesRegex(ProviderError, "仅支持股票") as caught:
            load_dataset(make_request(source="duckdb", symbol="000001", asset_type="index"), duckdb_module=FakeDuckDB([], []))
        self.assertEqual(caught.exception.code, "UNSUPPORTED_ASSET")

        fake = FakeDuckDB([duckdb_row(1, 20)], [duckdb_row(2, 40)])
        warmup, _, meta = load_dataset(
            make_request(source="duckdb", warmup_bars=5), duckdb_module=fake
        )
        self.assertEqual(len(warmup), 1)
        self.assertIn("预热K线不足", meta["warnings"][0])

    def test_rejects_empty_initial_window(self):
        fake = FakeDuckDB([], [duckdb_row(4, 60)])
        with self.assertRaisesRegex(ProviderError, "初始区间内没有交易日") as caught:
            load_dataset(make_request(source="duckdb"), duckdb_module=fake)
        self.assertEqual(caught.exception.code, "EMPTY_INITIAL_WINDOW")
        self.assertEqual(caught.exception.status, 422)


class BaostockTests(unittest.TestCase):
    def test_session_mapping_warmup_and_etf_warning(self):
        fake = FakeBaostock([baostock_row(i, close) for i, close in enumerate([10, 20, 40, 30, 60])])
        request = make_request(asset_type="etf", symbol="510300", adjust="qfq")
        cache_directory = tempfile.TemporaryDirectory()
        self.addCleanup(cache_directory.cleanup)
        warmup, bars, meta = load_dataset(request, baostock_module=fake, cache_dir=cache_directory.name)
        self.assertEqual(fake.login_count, 1)
        self.assertEqual(fake.logout_count, 1)
        code, fields, kwargs = fake.queries[0]
        self.assertEqual(code, "sh.510300")
        self.assertEqual(fields, BAOSTOCK_FIELDS)
        self.assertEqual(kwargs["adjustflag"], "2")
        self.assertEqual(kwargs["frequency"], "d")
        self.assertEqual(len(warmup), 2)
        self.assertEqual(len(bars), 3)
        self.assertAlmostEqual(bars[0].pct_change, 1.0)
        self.assertAlmostEqual(bars[0].amplitude, 2 / 20)
        self.assertIn("ETF", meta["warnings"][0])

        for adjust, flag in [("raw", "3"), ("qfq", "2"), ("hfq", "1")]:
            with self.subTest(adjust=adjust), tempfile.TemporaryDirectory() as directory:
                module = FakeBaostock([baostock_row(2, 40)])
                load_dataset(make_request(adjust=adjust, warmup_bars=0), baostock_module=module, cache_dir=directory)
                self.assertEqual(module.queries[0][2]["adjustflag"], flag)

    def test_index_adjust_and_empty_data(self):
        with self.assertRaisesRegex(ProviderError, "指数仅支持不复权"):
            load_dataset(
                make_request(symbol="000300", asset_type="index", adjust="qfq"),
                baostock_module=FakeBaostock(),
            )
        with tempfile.TemporaryDirectory() as directory:
            fake = FakeBaostock([])
            with self.assertRaisesRegex(ProviderError, "没有返回K线数据"):
                load_dataset(make_request(), baostock_module=fake, cache_dir=directory)
            self.assertEqual(fake.login_count, 1)
            self.assertEqual(fake.logout_count, 1)
            self.assertEqual(list(Path(directory).glob("*.json")), [])

    def test_cache_key_expiry_and_refresh(self):
        rows = [baostock_row(i, 10 + i) for i in range(5)]
        with tempfile.TemporaryDirectory() as directory:
            first = FakeBaostock(rows)
            _, original, _ = load_dataset(make_request(), baostock_module=first, cache_dir=directory)
            files = list(Path(directory).glob("*.json"))
            self.assertEqual(len(files), 1)
            key = json.loads(files[0].read_text(encoding="utf-8"))["key"]
            self.assertEqual(
                set(key), {"symbol", "asset_type", "adjust", "frequency", "fields", "start", "end"}
            )
            self.assertEqual(key["frequency"], "d")
            self.assertEqual(key["end"], D0.__add__(timedelta(days=4)).isoformat())

            cached_module = FakeBaostock([baostock_row(i, 100 + i) for i in range(5)])
            _, cached, _ = load_dataset(make_request(), baostock_module=cached_module, cache_dir=directory)
            self.assertEqual(cached_module.login_count, 0)
            self.assertEqual([bar.close for bar in cached], [bar.close for bar in original])

            refresh_module = FakeBaostock([baostock_row(i, 100 + i) for i in range(5)])
            _, refreshed, _ = load_dataset(
                make_request(refresh=True), baostock_module=refresh_module, cache_dir=directory
            )
            self.assertEqual(refresh_module.login_count, 1)
            self.assertEqual([bar.close for bar in refreshed], [102.0, 103.0, 104.0])

            expired_module = FakeBaostock(rows)
            old = datetime.now().timestamp() - 25 * 60 * 60
            os.utime(files[0], (old, old))
            load_dataset(make_request(), baostock_module=expired_module, cache_dir=directory)
            self.assertEqual(expired_module.login_count, 1)

            other_range = FakeBaostock(rows)
            load_dataset(make_request(until=D0 + timedelta(days=5)), baostock_module=other_range, cache_dir=directory)
            self.assertEqual(other_range.login_count, 1)


class StoreTests(unittest.TestCase):
    def test_direct_create_get_and_immutability(self):
        request = make_request()
        bar = Bar(date=D0, open=1, high=2, low=0.5, close=1.5, volume=10, amount=20)
        store = DatasetStore()
        dataset = store.create(request, [], [bar], {"source": "test"})
        self.assertIs(store.get(dataset.id), dataset)
        self.assertEqual(dataset.bars, (bar,))
        with self.assertRaises(FrozenInstanceError):
            dataset.id = "other"
        with self.assertRaises(KeyError):
            store.get("missing")

    def test_create_with_injected_loader(self):
        request = make_request()
        bar = Bar(date=request.start, open=1, high=2, low=0.5, close=1.5, volume=10, amount=20)
        store = DatasetStore()
        dataset = store.create(request, loader=lambda _: ([bar], [bar], {"warmup_actual": 1}))
        self.assertEqual(dataset.warmup, (bar,))
        self.assertEqual(dataset.meta["warmup_actual"], 1)


if __name__ == "__main__":
    unittest.main()
