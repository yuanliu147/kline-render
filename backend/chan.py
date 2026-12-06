"""基于 czsc 的无前视缠论结构回放。"""
from __future__ import annotations

import json
import os
import sys
from datetime import datetime
from typing import Any

import czsc
from czsc import CZSC, Freq, RawBar

from .models import Bar, shanghai_timestamp
from .store import Dataset

# ── 买卖点信号 ─────────────────────────────────────────────────────────
# 使用 czsc 内置的缠论三类买卖点信号；freq 与日线的回放口径一致。
# cxt_second_bs_V240524 要求 w > 5、t >= 2，这里取 9/3（比最小参数 6/2
# 平滑，避免震荡区间里反复闪烁）；三买/三卖用 SMA5 辅助判断。
SIGNAL_FREQ = "日线"
SIGNALS_CONFIG: tuple[dict[str, Any], ...] = (
    {"name": "cxt_first_buy_V221126", "freq": SIGNAL_FREQ, "di": 1},
    {"name": "cxt_first_sell_V221126", "freq": SIGNAL_FREQ, "di": 1},
    {"name": "cxt_second_bs_V240524", "freq": SIGNAL_FREQ, "di": 1, "w": 9, "t": 3},
    {"name": "cxt_third_bs_V230319", "freq": SIGNAL_FREQ, "di": 1, "ma_type": "SMA", "timeperiod": 5},
)
# 少于这个长度时笔结构还不足以判断买卖点，直接跳过
MIN_SIGNAL_BARS = 30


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


def _bs_events(selected: list[RawBar], min_bi_len: int) -> list[dict[str, Any]]:
    """计算 ≤ 当前 cursor 的买卖点事件（无前视）。

    信号值是形如 ``一买_9笔_任意_0`` 的**状态**，会连续多根保持不变；
    这里只在状态切入「买/卖」时记一个点，避免同一段出现一排标记。
    输入只有 ``selected``（warmup + bars[:cursor]），不读取 cursor 之后的数据。
    """
    if len(selected) < MIN_SIGNAL_BARS:
        return []

    # 信号函数内部会按这两个环境变量重建自己的 CZSC，临时对齐到本次回放的
    # 笔口径与全量笔，算完恢复，避免污染其它调用。
    env = os.environ
    keys = ("CZSC_MIN_BI_LEN", "CZSC_MAX_BI_NUM")
    saved = {key: env.get(key) for key in keys}
    env["CZSC_MIN_BI_LEN"] = str(min_bi_len)
    env["CZSC_MAX_BI_NUM"] = str(len(selected) + 1)
    try:
        frame = czsc.generate_czsc_signals(
            list(selected),
            [dict(config) for config in SIGNALS_CONFIG],
            sdt="",
            init_n=0,
            df=True,
        )
    except Exception as error:  # 买卖点属于辅助信息，失败不应拖垮结构回放
        print(f"[chan] 买卖点计算失败：{error}", file=sys.stderr, flush=True)
        return []
    finally:
        for key, value in saved.items():
            if value is None:
                env.pop(key, None)
            else:
                env[key] = value

    columns = [column for column in frame.columns if column.startswith(f"{SIGNAL_FREQ}_")]
    if not columns:
        return []

    last_timestamp = _timestamp(selected[-1].dt)
    previous = dict.fromkeys(columns, "其他")
    events: list[dict[str, Any]] = []
    for index, row in enumerate(frame[["dt", *columns]].itertuples(index=False, name=None)):
        if index >= len(selected):
            break
        dt, *values = row
        # generate_czsc_signals 的 dt 列是 pandas 序列化后的字符串，不是 Timestamp
        moment = dt if isinstance(dt, datetime) else datetime.fromisoformat(str(dt))
        date_value = moment.date()
        timestamp = shanghai_timestamp(date_value)
        if timestamp > last_timestamp:  # 双保险：绝不输出 cursor 之后的事件
            continue
        for column, value in zip(columns, values):
            label = str(value).split("_", 1)[0]
            if label != previous[column] and label not in ("其他", "任意"):
                is_buy = "买" in label
                bar = selected[index]
                events.append(
                    {
                        "timestamp": timestamp,
                        "date": date_value.isoformat(),
                        "kind": "buy" if is_buy else "sell",
                        "label": label,
                        "price": float(bar.low if is_buy else bar.high),
                        "signal": column,
                    }
                )
            previous[column] = label
    return events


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
    signals = _bs_events(raw_bars, min_bi_len)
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
        "signals": signals,
    }
    json.dumps(result, ensure_ascii=False, allow_nan=False)
    return result
