"""侧车方法实现。

设计要点：
- **Bar 对象由 Python 构造**，Node 只传原始行。理由见 ``backend/models.py``
  的 ``shanghai_timestamp``——中国 1986–1991 实行过夏令时，那几年的 K 线
  时间戳是 UTC+9 而非 +8，naive 的 JS 移植会静默算错。
- **数据集按 dataset_id 缓存在侧车**。``chan.replay`` 每次都要用
  ``warmup + bars[:cursor]`` 从头重建 ``CZSC``，需要全部 bars；逐次传 bars
  是 100–1000 倍的无效 stdio 流量。侧车持有未来数据但是惰性的，
  ``replay`` 依然只切 ``bars[:cursor]``，无前视偏差不受影响。
- ``chan.replay`` 返回 Python 原始 JSON 文本，由 Node 原样透传，
  使 ``/api/replay`` 响应与旧 FastAPI 服务字节一致。
"""
from __future__ import annotations

import json
import threading
import time
from typing import Any, Callable

from backend import providers, strategies
from backend.chan import replay
from backend.models import Bar, DataRequest
from backend.providers import ProviderError
from backend.store import Dataset

# dataset_id -> Dataset。Node 侧持有 LRU 并在淘汰时调 dataset.release。
_datasets: dict[str, Dataset] = {}
_datasets_lock = threading.Lock()

_started_at = time.monotonic()


def _remember(dataset_id: str, request: DataRequest, warmup: list[Bar], bars: list[Bar], meta: dict[str, Any]) -> Dataset:
    dataset = Dataset(
        id=dataset_id,
        request=request,
        warmup=tuple(warmup),
        bars=tuple(bars),
        meta=dict(meta),
    )
    with _datasets_lock:
        _datasets[dataset_id] = dataset
    return dataset


def _require(dataset_id: str) -> Dataset:
    with _datasets_lock:
        dataset = _datasets.get(dataset_id)
    if dataset is None:
        raise KeyError(dataset_id)
    return dataset


def ping(_: dict[str, Any]) -> dict[str, Any]:
    with _datasets_lock:
        count = len(_datasets)
    return {
        "ok": True,
        "datasets": count,
        "uptime_ms": int((time.monotonic() - _started_at) * 1000),
    }


def dataset_build_from_rows(params: dict[str, Any]) -> dict[str, Any]:
    """用 Node 已从 DuckDB 取回的原始行构造数据集。

    等价于 ``providers._load_duckdb`` 去掉 SQL 部分：去重排序、预热截断、
    特征计算、区间校验、warnings 全部走同一套共享代码。
    """
    request = DataRequest(**params["request"])
    if request.source != "duckdb":
        raise ProviderError("UNSUPPORTED_SOURCE", f"不支持的数据源：{request.source}")
    if request.asset_type != "stock":
        raise ProviderError(
            "UNSUPPORTED_ASSET",
            "DuckDB 数据源仅支持股票，指数和 ETF 请使用 Baostock",
            400,
        )

    warmup = providers._rows_to_bars(params.get("warmup_rows") or [])
    bars = providers._rows_to_bars(params.get("main_rows") or [])
    if not bars:
        raise ProviderError("NO_DATA", "查询区间内没有K线数据", 404)
    warmup = warmup[-request.warmup_bars :] if request.warmup_bars else []

    warmup, bars, meta = providers.finish_dataset(request, warmup, bars)
    _remember(params["dataset_id"], request, warmup, bars, meta)
    return {"warmup": _dump(warmup), "bars": _dump(bars), "meta": meta}


def dataset_load_baostock(params: dict[str, Any]) -> dict[str, Any]:
    """走在线 baostock 取数。``cache_dir`` 必须由 Node 显式传入。

    若依赖 ``providers`` 内部基于 ``__file__`` 的相对路径，会解析成
    ``sidecar/.cache``，导致现有 6 个缓存文件全部失效。
    """
    request = DataRequest(**params["request"])
    warmup, bars, meta = providers.load_dataset(request, cache_dir=params["cache_dir"])
    _remember(params["dataset_id"], request, warmup, bars, meta)
    return {"warmup": _dump(warmup), "bars": _dump(bars), "meta": meta}


def dataset_release(params: dict[str, Any]) -> dict[str, Any]:
    with _datasets_lock:
        released = _datasets.pop(params["dataset_id"], None) is not None
    return {"released": released}


def chan_replay(params: dict[str, Any]) -> dict[str, Any]:
    """回放至 cursor（含当前根），返回 Python 原始 JSON 文本。

    ``backend.chan.replay`` 内部已有 ``allow_nan=False`` 守卫；这里再序列化
    一次时同样禁用 NaN，NaN/Inf 会抛 ValueError → 422 invalid_cursor，
    绝不会让 ``NaN`` 出现在响应里。
    """
    dataset = _require(params["dataset_id"])
    snapshot = replay(dataset, int(params["cursor"]), int(params.get("min_bi_len", 6)))
    return {"json": json.dumps(snapshot, ensure_ascii=False, allow_nan=False, separators=(",", ":"))}


def strategy_list(_: dict[str, Any]) -> dict[str, Any]:
    """可用策略及其参数声明。"""
    return {
        "json": json.dumps(
            {"strategies": strategies.describe()},
            ensure_ascii=False,
            allow_nan=False,
            separators=(",", ":"),
        )
    }


def strategy_replay(params: dict[str, Any]) -> dict[str, Any]:
    """按策略计算 ≤ cursor 的买卖点事件，返回 Python 原始 JSON 文本。

    与 ``chan.replay`` 一样只切 ``bars[:cursor]``，结构上不可能看到未来数据。
    """
    dataset = _require(params["dataset_id"])
    cursor = int(params["cursor"])
    if not 1 <= cursor <= len(dataset.bars):
        raise ValueError(f"cursor 必须满足 1 <= cursor <= {len(dataset.bars)}")

    selected = [*dataset.warmup, *dataset.bars[:cursor]]
    result = {
        "strategy": params["strategy"],
        "cursor": cursor,
        "date": dataset.bars[cursor - 1].date.isoformat(),
        "signals": strategies.run(params["strategy"], selected, params.get("params") or {}),
    }
    return {"json": json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(",", ":"))}


def _dump(bars: list[Bar]) -> list[dict[str, Any]]:
    return [bar.model_dump(mode="json") for bar in bars]


# 方法表。``async`` 标记的方法会派发到 worker 线程，避免阻塞主循环——
# baostock 是阻塞 socket 且用模块级全局连接，一次取数可能几秒，
# 若在主线程执行会卡住所有 chan.replay。
METHODS: dict[str, Callable[[dict[str, Any]], dict[str, Any]]] = {
    "ping": ping,
    "dataset.buildFromRows": dataset_build_from_rows,
    "dataset.loadBaostock": dataset_load_baostock,
    "dataset.release": dataset_release,
    "chan.replay": chan_replay,
    "strategy.list": strategy_list,
    "strategy.replay": strategy_replay,
}

# 这些方法必须串行执行（baostock 非线程安全），且不能占用主循环。
WORKER_METHODS = frozenset({"dataset.loadBaostock"})
