"""请求、K 线与响应数据模型。"""
from __future__ import annotations

import re
from datetime import date, datetime
from typing import Any, Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Source = Literal["duckdb", "baostock"]
AssetType = Literal["stock", "index", "etf"]
Adjust = Literal["raw", "qfq", "hfq"]
_SHANGHAI = ZoneInfo("Asia/Shanghai")
_EXCHANGE_PATTERN = re.compile(
    r"^(?:(?P<prefix>SH|SZ|BJ)[.\-]?(?P<prefix_code>\d{6})|"
    r"(?P<suffix_code>\d{6})[.\-]?(?P<suffix>SH|SZ|BJ))$"
)


def shanghai_timestamp(value: date) -> int:
    """返回上海时区当日零点的 Unix 毫秒时间戳。"""
    return int(datetime(value.year, value.month, value.day, tzinfo=_SHANGHAI).timestamp() * 1000)


def normalize_symbol(symbol: str, asset_type: AssetType = "stock") -> str:
    """将常见证券代码规范为 ``600519.SH`` 形式。"""
    value = symbol.strip().upper()
    if not value:
        raise ValueError("证券代码不能为空")

    match = _EXCHANGE_PATTERN.fullmatch(value)
    if match:
        code = match.group("prefix_code") or match.group("suffix_code")
        exchange = match.group("prefix") or match.group("suffix")
        return f"{code}.{exchange}"

    if not re.fullmatch(r"\d{6}", value):
        raise ValueError("无法识别证券代码，请使用 600519.SH 或 sh.600519 格式")

    if asset_type == "index":
        if value.startswith("000"):
            return f"{value}.SH"
        if value.startswith("399"):
            return f"{value}.SZ"
        raise ValueError("无法判断指数交易所，请明确使用 SH 或 SZ 后缀")

    if value[0] in "569":
        return f"{value}.SH"
    if value[0] in "0123":
        return f"{value}.SZ"
    if value[0] in "48":
        return f"{value}.BJ"
    raise ValueError("无法判断证券交易所，请明确使用 SH、SZ 或 BJ 后缀")


class DataRequest(BaseModel):
    model_config = ConfigDict(frozen=True)

    source: Source
    symbol: str
    asset_type: AssetType
    adjust: Adjust
    start: date
    end: date
    until: date
    warmup_bars: int = Field(default=500, ge=0, le=5000)
    refresh: bool = False

    @field_validator("symbol")
    @classmethod
    def validate_symbol(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("证券代码不能为空")
        return value.strip()

    @model_validator(mode="after")
    def normalize_and_validate(self) -> "DataRequest":
        object.__setattr__(self, "symbol", normalize_symbol(self.symbol, self.asset_type))
        if not self.start <= self.end <= self.until:
            raise ValueError("日期范围必须满足 start <= end <= until")
        return self


class Bar(BaseModel):
    model_config = ConfigDict(frozen=True)

    date: date
    timestamp: int = 0
    open: float
    high: float
    low: float
    close: float
    volume: float
    amount: float
    pct_change: float | None = None
    amplitude: float | None = None
    # 量比（收盘口径）：当日成交量 / 前 5 个交易日平均成交量；历史不足 5 根时为 null
    volume_ratio: float | None = None

    @model_validator(mode="after")
    def set_timestamp(self) -> "Bar":
        object.__setattr__(self, "timestamp", shanghai_timestamp(self.date))
        return self


class DatasetResponse(BaseModel):
    dataset_id: str
    meta: dict[str, Any]
    warmup: list[Bar]
    bars: list[Bar]
    initial_cursor: int = Field(ge=0)
    max_cursor: int = Field(ge=0)
