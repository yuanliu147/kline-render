"""不可变数据集与进程内存储。"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, Iterable
from uuid import uuid4

from . import providers
from .models import Bar, DataRequest

Loader = Callable[[DataRequest], tuple[list[Bar], list[Bar], dict[str, Any]]]


@dataclass(frozen=True)
class Dataset:
    id: str
    request: DataRequest
    warmup: tuple[Bar, ...]
    bars: tuple[Bar, ...]
    meta: dict[str, Any]


class DatasetStore:
    def __init__(self) -> None:
        self._datasets: dict[str, Dataset] = {}

    def create(
        self,
        request: DataRequest,
        warmup: Iterable[Bar] | None = None,
        bars: Iterable[Bar] | None = None,
        meta: dict[str, Any] | None = None,
        *,
        loader: Loader | None = None,
    ) -> Dataset:
        direct = warmup is not None or bars is not None or meta is not None
        if direct:
            if warmup is None or bars is None or meta is None:
                raise ValueError("直接创建数据集时必须同时提供 warmup、bars 和 meta")
        else:
            warmup, bars, meta = (loader or providers.load_dataset)(request)
        dataset = Dataset(
            id=uuid4().hex,
            request=request,
            warmup=tuple(warmup),
            bars=tuple(bars),
            meta=dict(meta),
        )
        self._datasets[dataset.id] = dataset
        return dataset

    def get(self, dataset_id: str) -> Dataset:
        try:
            return self._datasets[dataset_id]
        except KeyError:
            raise KeyError(f"数据集不存在：{dataset_id}") from None
