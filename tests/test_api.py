from __future__ import annotations

import math
import unittest
from datetime import date, timedelta
from unittest.mock import patch

from fastapi.testclient import TestClient

import app as application
from backend.models import Bar, DataRequest
from backend.providers import ProviderError
from backend.store import Dataset


START = date(2024, 1, 1)


def synthetic_bars(count: int) -> list[Bar]:
    bars = []
    previous = 10.0
    for index in range(count):
        close = 10 + index * 0.08 + 2 * math.sin(index * 0.85)
        bars.append(
            Bar(
                date=START + timedelta(days=index),
                open=previous,
                high=max(previous, close) + 0.35,
                low=max(0.001, min(previous, close) - 0.35),
                close=close,
                volume=1000 + index,
                amount=10000 + index * 10,
            )
        )
        previous = close
    return bars


def make_dataset() -> Dataset:
    bars = synthetic_bars(40)
    request = DataRequest(
        source="duckdb",
        symbol="600519.SH",
        asset_type="stock",
        adjust="qfq",
        start=bars[0].date,
        end=bars[19].date,
        until=bars[-1].date,
        warmup_bars=0,
    )
    return application.store.create(
        request,
        [],
        bars,
        {
            "source": "duckdb",
            "symbol": request.symbol,
            "name": None,
            "asset_type": request.asset_type,
            "adjust": request.adjust,
            "warmup_actual": 0,
            "warnings": [],
        },
    )


class ApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(application.app)
        cls.dataset = make_dataset()

    def request_body(self):
        return {
            "source": "duckdb",
            "symbol": "600519.SH",
            "asset_type": "stock",
            "adjust": "qfq",
            "start": START.isoformat(),
            "end": (START + timedelta(days=19)).isoformat(),
            "until": (START + timedelta(days=39)).isoformat(),
            "warmup_bars": 0,
        }

    def test_static_files_are_available(self):
        self.assertEqual(self.client.get("/").status_code, 200)
        self.assertEqual(self.client.get("/static/app.js").status_code, 200)
        self.assertEqual(self.client.get("/static/vendor/klinecharts.min.js").status_code, 200)
        self.assertEqual(self.client.get("/favicon.ico").status_code, 204)

    def test_dataset_and_replay_contract(self):
        with patch.object(application.store, "create", return_value=self.dataset):
            response = self.client.post("/api/datasets", json=self.request_body())
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["dataset_id"], self.dataset.id)
        self.assertEqual(payload["initial_cursor"], 20)
        self.assertEqual(payload["max_cursor"], 40)
        self.assertEqual(len(payload["warmup"]), 0)
        self.assertEqual(len(payload["bars"]), 40)
        self.assertEqual(payload["bars"][0]["date"], START.isoformat())

        first = self.client.post(
            "/api/replay",
            json={"dataset_id": self.dataset.id, "cursor": 20, "min_bi_len": 6},
        )
        self.assertEqual(first.status_code, 200)
        replay = first.json()
        self.assertEqual(replay["cursor"], 20)
        self.assertEqual(replay["date"], (START + timedelta(days=19)).isoformat())
        self.assertIn("fractals", replay)
        self.assertIn("confirmed_bis", replay)
        self.assertIn("active_bi", replay)
        self.assertIn("zs", replay)

        later = self.client.post(
            "/api/replay",
            json={"dataset_id": self.dataset.id, "cursor": 40, "min_bi_len": 6},
        ).json()
        self.assertEqual(later["date"], (START + timedelta(days=39)).isoformat())
        self.assertNotEqual(later["bar"]["close"], replay["bar"]["close"])

    def test_replay_errors_are_structured(self):
        missing = self.client.post(
            "/api/replay", json={"dataset_id": "missing", "cursor": 1, "min_bi_len": 6}
        )
        self.assertEqual(missing.status_code, 410)
        self.assertEqual(missing.json()["error"]["code"], "dataset_not_found")

        invalid = self.client.post(
            "/api/replay",
            json={"dataset_id": self.dataset.id, "cursor": 41, "min_bi_len": 6},
        )
        self.assertEqual(invalid.status_code, 422)
        self.assertEqual(invalid.json()["error"]["code"], "invalid_cursor")

        malformed = self.client.post("/api/replay", json={"dataset_id": self.dataset.id})
        self.assertEqual(malformed.status_code, 422)
        self.assertEqual(malformed.json()["error"]["code"], "invalid_request")

    def test_dataset_errors_are_structured(self):
        invalid = self.client.post("/api/datasets", json={"source": "unknown"})
        self.assertEqual(invalid.status_code, 422)
        self.assertEqual(invalid.json()["error"]["code"], "invalid_request")

        error = ProviderError("NO_DATA", "查询区间内没有K线数据", 404)
        with patch.object(application.store, "create", side_effect=error):
            response = self.client.post("/api/datasets", json=self.request_body())
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json()["error"]["message"], "查询区间内没有K线数据")


if __name__ == "__main__":
    unittest.main()
