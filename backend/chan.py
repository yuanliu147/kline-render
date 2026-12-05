"""基于 czsc 的无前视缠论结构回放。"""
from __future__ import annotations

import json
from datetime import datetime
from typing import Any

from czsc import CZSC, Freq, RawBar

from .models import Bar, shanghai_timestamp
from .store import Dataset


def _timestamp(value: Any) -> int:
    return shanghai_timestamp(value.date())


def _serialize_bi(bi: Any) -> dict[str, Any]:
    direction = getattr(bi.direction, "name", str(bi.direction))
    if direction not in ("Up", "Down"):
        direction = "Up" if str(bi.direction) in ("向上", "Direction.Up") else "Down"
    return {
        "start_timestamp": _timestamp(bi.fx_a.dt),
        "end_timestamp": _timestamp(bi.fx_b.dt),
        "start_value": float(bi.fx_a.fx),
        "end_value": float(bi.fx_b.fx),
        "direction": direction,
    }


def _serialize_fx(fx: Any) -> dict[str, Any]:
    mark = getattr(fx.mark, "name", str(fx.mark))
    return {
        "timestamp": _timestamp(fx.dt),
        "value": float(fx.fx),
        "mark": "顶" if mark == "G" else "底",
    }


def _serialize_zs(zs: Any) -> dict[str, Any]:
    start_timestamp = _timestamp(zs.sdt)
    end_timestamp = _timestamp(zs.edt)
    return {
        "sdt": start_timestamp,
        "edt": end_timestamp,
        "start_timestamp": start_timestamp,
        "end_timestamp": end_timestamp,
        "zg": float(zs.zg),
        "zd": float(zs.zd),
        "gg": float(zs.gg),
        "dd": float(zs.dd),
    }


def replay(dataset: Dataset, cursor: int, min_bi_len: int = 6) -> dict[str, Any]:
    """回放至 cursor（含当前根），不读取其后的任何 K 线。"""
    if not 1 <= cursor <= len(dataset.bars):
        raise ValueError(f"cursor 必须满足 1 <= cursor <= {len(dataset.bars)}")
    if min_bi_len < 1:
        raise ValueError("min_bi_len 必须大于等于 1")

    selected = [*dataset.warmup, *dataset.bars[:cursor]]
    raw_bars = [
        RawBar(
            symbol=dataset.request.symbol,
            dt=datetime(bar.date.year, bar.date.month, bar.date.day),
            freq=Freq.D,
            open=bar.open,
            close=bar.close,
            high=bar.high,
            low=bar.low,
            vol=bar.volume,
            amount=bar.amount,
            id=index,
        )
        for index, bar in enumerate(selected)
    ]
    engine = CZSC(raw_bars, max_bi_num=len(raw_bars) + 1, min_bi_len=min_bi_len)
    confirmed_bis = [_serialize_bi(bi) for bi in engine.finished_bis]
    active_bi = None
    if engine.bi_list:
        last = engine.bi_list[-1]
        extended = bool(engine.last_bi_extend)
        if last not in engine.finished_bis or extended:
            active_bi = {
                **_serialize_bi(last),
                "confirmed": False,
                "extended": extended,
            }

    current: Bar = dataset.bars[cursor - 1]
    result = {
        "cursor": cursor,
        "date": current.date.isoformat(),
        "bar": current.model_dump(mode="json"),
        "confirmed_bis": confirmed_bis,
        "active_bi": active_bi,
        "fractals": [_serialize_fx(fx) for fx in engine.fx_list],
        "zs": [_serialize_zs(zs) for zs in engine.zs_list],
    }
    json.dumps(result, ensure_ascii=False, allow_nan=False)
    return result
