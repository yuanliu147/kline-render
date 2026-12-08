"""侧车协议测试：帧格式、握手、方法集、错误映射、stdout 隔离、生命周期。"""
from __future__ import annotations

import json
import math
import subprocess
import sys
import unittest
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
START = date(2024, 1, 1)
SHARED_ID = "f" * 32


def synthetic_rows(count=80, start=START, extreme=False):
    """与 tests/test_chan.py::synthetic_bars 常量完全一致的原始行。

    侧车收到的是 DuckDB 风格的 ``[date, open, high, low, close, volume, amount]``，
    因此这里产出列表而非 Bar 对象。
    """
    rows = []
    previous = 10.0
    for i in range(count):
        close = 10 + i * 0.08 + 2 * math.sin(i * 0.85)
        if extreme:
            close = 10000 if i % 2 else 0.01
        open_ = previous
        high = max(open_, close) + 0.35
        low = max(0.001, min(open_, close) - 0.35)
        rows.append(
            [
                (start + timedelta(days=i)).isoformat(),
                open_,
                high,
                low,
                close,
                1000 + i,
                10000 + i * 10,
            ]
        )
        previous = close
    return rows


def duckdb_request(**overrides):
    request = {
        "source": "duckdb",
        "symbol": "600519.SH",
        "asset_type": "stock",
        "adjust": "qfq",
        "start": START.isoformat(),
        "end": (START + timedelta(days=19)).isoformat(),
        "until": (START + timedelta(days=79)).isoformat(),
        "warmup_bars": 0,
        "refresh": False,
    }
    request.update(overrides)
    return request


class Sidecar:
    """测试用的侧车客户端。"""

    def __init__(self):
        self.process = subprocess.Popen(
            [sys.executable, "-u", "-m", "sidecar"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            cwd=ROOT,
        )
        self._next_id = 0
        self.ready = json.loads(self.process.stdout.readline())

    def call(self, method, params=None):
        self._next_id += 1
        request_id = self._next_id
        self.process.stdin.write(
            json.dumps({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params or {}})
            + "\n"
        )
        self.process.stdin.flush()
        line = self.process.stdout.readline()
        if not line:
            raise AssertionError(f"侧车在响应 {method} 前退出：{self.process.stderr.read()}")
        response = json.loads(line)
        assert response.get("id") == request_id, f"响应 id 不匹配：{response}"
        return response

    def result(self, method, params=None):
        response = self.call(method, params)
        assert "error" not in response, f"{method} 意外失败：{response['error']}"
        return response["result"]

    def error(self, method, params=None):
        response = self.call(method, params)
        assert "error" in response, f"{method} 意外成功：{response.get('result')}"
        return response["error"]

    def raw(self, text):
        self.process.stdin.write(text + "\n")
        self.process.stdin.flush()

    def close(self):
        if self.process.poll() is None:
            self.process.stdin.close()
            self.process.wait(timeout=10)
        self.process.stdout.close()
        self.process.stderr.close()
        return self.process.returncode


class SidecarTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sidecar = Sidecar()
        # 共享的 80 根合成数据集，供所有 replay 用例使用。
        # 在 setUpClass 里建好，避免依赖 unittest 的字母序执行顺序。
        cls.sidecar.result(
            "dataset.buildFromRows",
            {
                "dataset_id": SHARED_ID,
                "request": duckdb_request(),
                "warmup_rows": [],
                "main_rows": synthetic_rows(80),
            },
        )

    @classmethod
    def tearDownClass(cls):
        cls.sidecar.close()

    def test_ready_handshake_reports_versions(self):
        params = self.sidecar.ready["params"]
        self.assertEqual(self.sidecar.ready["method"], "ready")
        self.assertEqual(params["protocol"], 1)
        self.assertEqual(params["czsc"], "1.0.2")
        self.assertNotEqual(params["baostock"], "unknown")

    def test_ping_reports_dataset_count(self):
        result = self.sidecar.result("ping")
        self.assertTrue(result["ok"])
        self.assertIsInstance(result["datasets"], int)
        self.assertGreaterEqual(result["uptime_ms"], 0)

    def test_build_from_rows_produces_bars_and_meta(self):
        result = self.sidecar.result(
            "dataset.buildFromRows",
            {
                "dataset_id": "b" * 32,
                "request": duckdb_request(),
                "warmup_rows": [],
                "main_rows": synthetic_rows(80),
            },
        )
        self.assertEqual(len(result["bars"]), 80)
        self.assertEqual(result["warmup"], [])
        self.assertEqual(result["meta"]["source"], "duckdb")
        self.assertEqual(result["meta"]["symbol"], "600519.SH")
        # 名称由 Node 侧注入，侧车保持 null
        self.assertIsNone(result["meta"]["name"])
        self.assertEqual(result["meta"]["warmup_actual"], 0)
        self.assertEqual(result["meta"]["warnings"], [])
        first = result["bars"][0]
        self.assertEqual(
            set(first),
            {
                "date",
                "timestamp",
                "open",
                "high",
                "low",
                "close",
                "volume",
                "amount",
                "pct_change",
                "amplitude",
                "volume_ratio",
            },
        )
        self.assertEqual(first["date"], START.isoformat())
        # 首根没有前收、也没有 5 日量能历史，特征为 null
        self.assertIsNone(first["pct_change"])
        self.assertIsNone(first["amplitude"])
        self.assertIsNone(first["volume_ratio"])
        self.assertIsNotNone(result["bars"][1]["pct_change"])
        self.assertIsNone(result["bars"][4]["volume_ratio"])
        self.assertIsNotNone(result["bars"][5]["volume_ratio"])

    def test_build_from_rows_warns_on_short_warmup(self):
        rows = synthetic_rows(10)
        result = self.sidecar.result(
            "dataset.buildFromRows",
            {
                "dataset_id": "c" * 32,
                "request": duckdb_request(warmup_bars=5),
                "warmup_rows": rows[:2],
                "main_rows": rows[2:],
            },
        )
        self.assertEqual(len(result["warmup"]), 2)
        self.assertEqual(result["meta"]["warmup_actual"], 2)
        self.assertIn("预热K线不足", result["meta"]["warnings"][0])

    def test_build_from_rows_rejects_non_stock(self):
        error = self.sidecar.error(
            "dataset.buildFromRows",
            {
                "dataset_id": "d" * 32,
                "request": duckdb_request(asset_type="index"),
                "warmup_rows": [],
                "main_rows": synthetic_rows(5),
            },
        )
        self.assertEqual(error["data"]["app_code"], "UNSUPPORTED_ASSET")
        self.assertEqual(error["data"]["status"], 400)

    def test_build_from_rows_rejects_empty_result(self):
        error = self.sidecar.error(
            "dataset.buildFromRows",
            {"dataset_id": "e" * 32, "request": duckdb_request(), "warmup_rows": [], "main_rows": []},
        )
        self.assertEqual(error["data"]["app_code"], "NO_DATA")
        self.assertEqual(error["data"]["status"], 404)

    def test_build_from_rows_rejects_empty_initial_window(self):
        # start/end 落在非交易日：首根 bar 晚于 end，初始区间内没有交易日。
        rows = synthetic_rows(5, start=START + timedelta(days=1))
        error = self.sidecar.error(
            "dataset.buildFromRows",
            {
                "dataset_id": "7" * 32,
                "request": duckdb_request(
                    start=START.isoformat(),
                    end=START.isoformat(),
                    until=(START + timedelta(days=10)).isoformat(),
                ),
                "warmup_rows": [],
                "main_rows": rows,
            },
        )
        self.assertEqual(error["data"]["app_code"], "EMPTY_INITIAL_WINDOW")
        self.assertEqual(error["data"]["status"], 422)

    def test_replay_matches_czsc_fingerprints(self):
        at20 = json.loads(self.sidecar.result("chan.replay", {"dataset_id": SHARED_ID, "cursor": 20})["json"])
        self.assertIsNotNone(at20["active_bi"])
        self.assertFalse(at20["active_bi"]["confirmed"])
        self.assertIs(at20["active_bi"]["extended"], False)
        self.assertEqual(len(at20["confirmed_bis"]), 1)

        at30 = json.loads(self.sidecar.result("chan.replay", {"dataset_id": SHARED_ID, "cursor": 30})["json"])
        self.assertIsNone(at30["active_bi"])
        self.assertEqual(len(at30["confirmed_bis"]), 2)

    def test_replay_signals_no_lookahead(self):
        """买卖点只由 cursor 及之前的 K 线决定，追加未来数据不得改变结果。"""
        base_id = "4" * 32
        future_id = "5" * 32
        rows = synthetic_rows(400)
        self.sidecar.result(
            "dataset.buildFromRows",
            {
                "dataset_id": base_id,
                "request": duckdb_request(until=(START + timedelta(days=399)).isoformat()),
                "warmup_rows": [],
                "main_rows": rows,
            },
        )
        future = synthetic_rows(30, start=START + timedelta(days=400), extreme=True)
        self.sidecar.result(
            "dataset.buildFromRows",
            {
                "dataset_id": future_id,
                "request": duckdb_request(until=(START + timedelta(days=429)).isoformat()),
                "warmup_rows": [],
                "main_rows": rows + future,
            },
        )

        base = json.loads(self.sidecar.result("chan.replay", {"dataset_id": base_id, "cursor": 300})["json"])
        extended = json.loads(
            self.sidecar.result("chan.replay", {"dataset_id": future_id, "cursor": 300})["json"]
        )
        self.assertGreater(len(base["signals"]), 0)
        self.assertEqual(base["signals"], extended["signals"])
        self.assertLessEqual(
            max(signal["timestamp"] for signal in base["signals"]),
            base["bar"]["timestamp"],
        )

    def test_replay_is_deterministic_and_rollback_safe(self):
        initial = self.sidecar.result("chan.replay", {"dataset_id": SHARED_ID, "cursor": 40})["json"]
        self.sidecar.result("chan.replay", {"dataset_id": SHARED_ID, "cursor": 60})
        self.sidecar.result("chan.replay", {"dataset_id": SHARED_ID, "cursor": 75})
        self.assertEqual(self.sidecar.result("chan.replay", {"dataset_id": SHARED_ID, "cursor": 40})["json"], initial)

    def test_replay_json_is_byte_stable(self):
        """透传文本必须与 Python 自身序列化一致，Node 才能保证字节级兼容。"""
        raw = self.sidecar.result("chan.replay", {"dataset_id": SHARED_ID, "cursor": 25})["json"]
        self.assertEqual(
            raw,
            json.dumps(json.loads(raw), ensure_ascii=False, allow_nan=False, separators=(",", ":")),
        )
        self.assertNotIn("NaN", raw)
        self.assertNotIn("Infinity", raw)

    def test_replay_no_lookahead(self):
        extended_id = "2" * 32
        rows = synthetic_rows(80)
        future = synthetic_rows(20, start=START + timedelta(days=80), extreme=True)
        self.sidecar.result(
            "dataset.buildFromRows",
            {
                "dataset_id": extended_id,
                "request": duckdb_request(until=(START + timedelta(days=99)).isoformat()),
                "warmup_rows": [],
                "main_rows": rows + future,
            },
        )
        historical = self.sidecar.result("chan.replay", {"dataset_id": SHARED_ID, "cursor": 40})["json"]
        with_future = self.sidecar.result("chan.replay", {"dataset_id": extended_id, "cursor": 40})["json"]
        self.assertEqual(historical, with_future)

    def test_replay_rejects_out_of_range_cursor(self):
        error = self.sidecar.error("chan.replay", {"dataset_id": SHARED_ID, "cursor": 999})
        self.assertEqual(error["data"]["app_code"], "invalid_cursor")
        self.assertEqual(error["data"]["status"], 422)
        self.assertIn("cursor", error["data"]["message"])

    def test_replay_rejects_missing_dataset(self):
        error = self.sidecar.error("chan.replay", {"dataset_id": "0" * 32, "cursor": 1})
        self.assertEqual(error["data"]["app_code"], "dataset_not_found")
        self.assertEqual(error["data"]["status"], 410)
        self.assertEqual(error["data"]["message"], "数据集已失效，请重新加载标的。")

    def test_extreme_series_never_leaks_nan(self):
        """NaN/Inf 绝不能出现在响应里。

        ``backend.chan.replay`` 内有 ``allow_nan=False`` 守卫；侧车再序列化一次时
        同样禁用 NaN。这里用极端价格序列确认整条链路上没有漏网的 NaN。
        """
        dataset_id = "9" * 32
        self.sidecar.result(
            "dataset.buildFromRows",
            {
                "dataset_id": dataset_id,
                "request": duckdb_request(),
                "warmup_rows": [],
                "main_rows": synthetic_rows(40, extreme=True),
            },
        )
        response = self.sidecar.call("chan.replay", {"dataset_id": dataset_id, "cursor": 40})
        text = json.dumps(response, ensure_ascii=False)
        self.assertNotIn("NaN", text)
        self.assertNotIn("Infinity", text)
        if "result" in response:
            # 极端序列不构成笔/分型/中枢，结果应当是有限值
            self.assertEqual(json.loads(response["result"]["json"])["confirmed_bis"], [])
        else:
            # 若 czsc 真的算出 NaN，必须被守卫拦成 422 invalid_cursor
            self.assertEqual(response["error"]["data"]["app_code"], "invalid_cursor")

    def test_validation_error_maps_to_invalid_request(self):
        error = self.sidecar.error(
            "dataset.buildFromRows",
            {
                "dataset_id": "a" * 32,
                "request": duckdb_request(symbol="贵州茅台"),
                "warmup_rows": [],
                "main_rows": synthetic_rows(5),
            },
        )
        self.assertEqual(error["data"]["app_code"], "invalid_request")
        self.assertEqual(error["data"]["status"], 422)
        self.assertEqual(error["data"]["details"][0]["loc"], ["body"])

    def test_unknown_method(self):
        self.assertEqual(self.sidecar.error("nope")["code"], -32601)

    def test_release_is_idempotent(self):
        dataset_id = "8" * 32
        self.sidecar.result(
            "dataset.buildFromRows",
            {"dataset_id": dataset_id, "request": duckdb_request(), "warmup_rows": [], "main_rows": synthetic_rows(5)},
        )
        self.assertTrue(self.sidecar.result("dataset.release", {"dataset_id": dataset_id})["released"])
        self.assertFalse(self.sidecar.result("dataset.release", {"dataset_id": dataset_id})["released"])

    def test_malformed_line_does_not_corrupt_stream(self):
        self.sidecar.raw("not json")
        self.sidecar.raw("[]")
        self.sidecar.raw("   ")
        self.assertTrue(self.sidecar.result("ping")["ok"])


class StrategyRpcTests(unittest.TestCase):
    """非缠论买卖点策略的 RPC：清单形状、字节稳定、无前视与错误码。"""

    STRATEGY_ID = "1" * 32

    @classmethod
    def setUpClass(cls):
        cls.sidecar = Sidecar()
        cls.sidecar.result(
            "dataset.buildFromRows",
            {
                "dataset_id": cls.STRATEGY_ID,
                "request": duckdb_request(),
                "warmup_rows": [],
                "main_rows": synthetic_rows(80),
            },
        )

    @classmethod
    def tearDownClass(cls):
        cls.sidecar.close()

    def replay(self, **overrides):
        params = {"dataset_id": self.STRATEGY_ID, "cursor": 60, "strategy": "ma_cross"}
        params.update(overrides)
        return self.sidecar.result("strategy.replay", params)["json"]

    def test_strategy_list_shape(self):
        payload = json.loads(self.sidecar.result("strategy.list")["json"])
        ids = [item["id"] for item in payload["strategies"]]
        self.assertEqual(ids, ["ma_cross", "macd_cross", "rsi_reversion"])
        for item in payload["strategies"]:
            self.assertTrue(item["name"])
            self.assertGreater(len(item["params"]), 0)

    def test_replay_is_byte_stable(self):
        raw = self.replay()
        self.assertEqual(
            raw,
            json.dumps(json.loads(raw), ensure_ascii=False, allow_nan=False, separators=(",", ":")),
        )
        self.assertNotIn("NaN", raw)
        self.assertNotIn("Infinity", raw)

        payload = json.loads(raw)
        self.assertEqual(payload["strategy"], "ma_cross")
        self.assertEqual(payload["cursor"], 60)
        self.assertGreater(len(payload["signals"]), 0)
        for signal in payload["signals"]:
            self.assertEqual(set(signal), {"timestamp", "date", "kind", "label", "price", "signal"})

    def test_replay_no_lookahead(self):
        extended_id = "3" * 32
        rows = synthetic_rows(80)
        future = synthetic_rows(20, start=START + timedelta(days=80), extreme=True)
        self.sidecar.result(
            "dataset.buildFromRows",
            {
                "dataset_id": extended_id,
                "request": duckdb_request(until=(START + timedelta(days=99)).isoformat()),
                "warmup_rows": [],
                "main_rows": rows + future,
            },
        )
        historical = self.replay(cursor=40, strategy="macd_cross")
        with_future = self.replay(dataset_id=extended_id, cursor=40, strategy="macd_cross")
        self.assertEqual(historical, with_future)

    def test_replay_is_deterministic_and_rollback_safe(self):
        initial = self.replay(cursor=30)
        self.replay(cursor=70)
        self.assertEqual(self.replay(cursor=30), initial)

    def test_replay_rejects_out_of_range_cursor(self):
        error = self.sidecar.error(
            "strategy.replay",
            {"dataset_id": self.STRATEGY_ID, "cursor": 999, "strategy": "ma_cross"},
        )
        self.assertEqual(error["data"]["app_code"], "invalid_cursor")
        self.assertEqual(error["data"]["status"], 422)

    def test_replay_rejects_missing_dataset(self):
        error = self.sidecar.error("strategy.replay", {"dataset_id": "0" * 32, "cursor": 1, "strategy": "ma_cross"})
        self.assertEqual(error["data"]["app_code"], "dataset_not_found")
        self.assertEqual(error["data"]["status"], 410)

    def test_replay_rejects_unknown_strategy(self):
        error = self.sidecar.error(
            "strategy.replay",
            {"dataset_id": self.STRATEGY_ID, "cursor": 60, "strategy": "nope"},
        )
        self.assertEqual(error["data"]["app_code"], "UNKNOWN_STRATEGY")
        self.assertEqual(error["data"]["status"], 404)

    def test_replay_rejects_invalid_params(self):
        error = self.sidecar.error(
            "strategy.replay",
            {"dataset_id": self.STRATEGY_ID, "cursor": 60, "strategy": "ma_cross", "params": {"fast": 50, "slow": 20}},
        )
        self.assertEqual(error["data"]["app_code"], "INVALID_STRATEGY_PARAM")
        self.assertEqual(error["data"]["status"], 422)


class LifecycleTests(unittest.TestCase):
    def test_noise_on_stdout_does_not_break_protocol(self):
        """baostock / czsc 会往 stdout 打印，噪音绝不能进协议流。"""
        sidecar = Sidecar()
        try:
            self.assertTrue(sidecar.result("ping")["ok"])
        finally:
            sidecar.close()

    def test_stdin_eof_shuts_down_cleanly(self):
        sidecar = Sidecar()
        self.assertEqual(sidecar.close(), 0)


if __name__ == "__main__":
    unittest.main()
