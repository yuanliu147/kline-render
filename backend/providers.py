"""单证券日线数据加载、缓存与特征计算。"""
from __future__ import annotations

import hashlib
import importlib
import json
import os
import tempfile
import time
from contextlib import contextmanager
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, Iterator, Sequence

from .models import Bar, DataRequest

DEFAULT_DUCKDB_PATH = Path("/Users/admin/Library/Application Support/hithink-finance/data/market.duckdb")
CACHE_TTL_SECONDS = 24 * 60 * 60
BAOSTOCK_FIELDS = "date,code,open,high,low,close,preclose,volume,amount,pctChg"
_TABLES = {"raw": "v_daily", "qfq": "v_daily_qfq", "hfq": "v_daily_hfq"}
_ADJUST_FLAGS = {"raw": "3", "qfq": "2", "hfq": "1"}


class ProviderError(Exception):
    def __init__(
        self,
        code: str,
        message: str,
        status: int = 400,
        details: Any = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
        self.details = {} if details is None else details


def load_dataset(
    request: DataRequest,
    *,
    duckdb_module: Any = None,
    baostock_module: Any = None,
    cache_dir: str | Path | None = None,
) -> tuple[list[Bar], list[Bar], dict[str, Any]]:
    """加载指定代码，返回预热 K 线、窗口 K 线与元数据。"""
    if request.source == "duckdb":
        warmup, bars = _load_duckdb(request, duckdb_module)
        name = None
    elif request.source == "baostock":
        warmup, bars = _load_baostock(request, baostock_module, cache_dir)
        name = None
    else:
        raise ProviderError("UNSUPPORTED_SOURCE", f"不支持的数据源：{request.source}")

    return finish_dataset(request, warmup, bars, name)


def finish_dataset(
    request: DataRequest,
    warmup: list[Bar],
    bars: list[Bar],
    name: str | None = None,
) -> tuple[list[Bar], list[Bar], dict[str, Any]]:
    """对已取回的预热/窗口 K 线做特征计算、区间校验并生成元数据。

    供 ``load_dataset`` 与 Node 侧车（数据源已由 Node 取回的场景）共用。
    """
    all_bars = _calculate_features([*warmup, *bars])
    warmup = all_bars[: len(warmup)]
    bars = all_bars[len(warmup) :]
    if not any(bar.date <= request.end for bar in bars):
        raise ProviderError("EMPTY_INITIAL_WINDOW", "初始区间内没有交易日，请调整开始日或截止日", 422)
    warnings: list[str] = []
    if len(warmup) < request.warmup_bars:
        warnings.append(f"预热K线不足：期望 {request.warmup_bars} 根，实际 {len(warmup)} 根")
    if request.asset_type == "etf" and request.adjust == "qfq":
        warnings.append("ETF 前复权数据存在已知异常风险，请核对复权价格")
    meta = {
        "source": request.source,
        "symbol": request.symbol,
        "name": name,
        "asset_type": request.asset_type,
        "adjust": request.adjust,
        "warmup_actual": len(warmup),
        "warnings": warnings,
    }
    return warmup, bars, meta


def _load_duckdb(request: DataRequest, module: Any = None) -> tuple[list[Bar], list[Bar]]:
    if request.asset_type != "stock":
        raise ProviderError(
            "UNSUPPORTED_ASSET",
            "DuckDB 数据源仅支持股票，指数和 ETF 请使用 Baostock",
            400,
        )
    duckdb = module or importlib.import_module("duckdb")
    path = os.environ.get("KLINE_DUCKDB_PATH", str(DEFAULT_DUCKDB_PATH))
    table = _TABLES[request.adjust]
    connection = None
    try:
        connection = duckdb.connect(path, read_only=True)
        warmup_rows: Sequence[Sequence[Any]] = []
        if request.warmup_bars:
            warmup_rows = connection.execute(
                f"SELECT date, open, high, low, close, volume, amount FROM {table} "
                "WHERE thscode = ? AND date < ? ORDER BY date DESC LIMIT ?",
                [request.symbol, request.start, request.warmup_bars],
            ).fetchall()
        rows = connection.execute(
            f"SELECT date, open, high, low, close, volume, amount FROM {table} "
            "WHERE thscode = ? AND date >= ? AND date <= ? ORDER BY date ASC",
            [request.symbol, request.start, request.until],
        ).fetchall()
    except ProviderError:
        raise
    except Exception as exc:
        raise ProviderError("DUCKDB_QUERY_FAILED", "DuckDB 数据查询失败", 500, str(exc)) from exc
    finally:
        if connection is not None:
            connection.close()

    warmup = _rows_to_bars(warmup_rows)
    bars = _rows_to_bars(rows)
    if not bars:
        raise ProviderError("NO_DATA", "查询区间内没有K线数据", 404)
    return warmup[-request.warmup_bars :] if request.warmup_bars else [], bars


def _baostock_query_start(request: DataRequest) -> date:
    if request.warmup_bars == 0:
        return request.start
    return request.start - timedelta(days=max(30, request.warmup_bars * 3 + 30))


def _load_baostock(
    request: DataRequest,
    module: Any = None,
    cache_dir: str | Path | None = None,
) -> tuple[list[Bar], list[Bar]]:
    if request.asset_type == "index" and request.adjust != "raw":
        raise ProviderError("UNSUPPORTED_ADJUST", "Baostock 指数仅支持不复权数据", 400)
    if request.symbol.endswith(".BJ"):
        raise ProviderError("UNSUPPORTED_EXCHANGE", "Baostock 不支持北交所代码", 400)

    baostock = module or importlib.import_module("baostock")
    query_start = _baostock_query_start(request)
    directory = Path(cache_dir) if cache_dir is not None else Path(__file__).resolve().parent.parent / ".cache" / "baostock"
    key = {
        "symbol": request.symbol,
        "asset_type": request.asset_type,
        "adjust": request.adjust,
        "frequency": "d",
        "fields": BAOSTOCK_FIELDS,
        "start": query_start.isoformat(),
        "end": request.until.isoformat(),
    }
    cache_path = directory / f"{hashlib.sha256(json.dumps(key, ensure_ascii=False, sort_keys=True).encode()).hexdigest()}.json"

    rows: list[list[Any]] | None = None
    if not request.refresh:
        rows = _read_cache(cache_path, key)
    if rows is None:
        rows = _fetch_baostock(baostock, request, query_start)
        all_bars = _baostock_rows_to_bars(rows)
        if not any(bar.date >= request.start for bar in all_bars):
            raise ProviderError("NO_DATA", "Baostock 查询区间内没有K线数据", 404)
        _write_cache(cache_path, key, rows)

    all_bars = _baostock_rows_to_bars(rows)
    warmup = [bar for bar in all_bars if bar.date < request.start]
    bars = [bar for bar in all_bars if request.start <= bar.date <= request.until]
    if not bars:
        raise ProviderError("NO_DATA", "Baostock 查询区间内没有K线数据", 404)
    if request.warmup_bars:
        warmup = warmup[-request.warmup_bars :]
    else:
        warmup = []
    return warmup, bars


@contextmanager
def _baostock_login(module: Any) -> Iterator[None]:
    result = module.login()
    if getattr(result, "error_code", "0") != "0":
        raise ProviderError(
            "BAOSTOCK_LOGIN_FAILED",
            "Baostock 登录失败",
            502,
            getattr(result, "error_msg", ""),
        )
    try:
        yield
    finally:
        module.logout()


def _fetch_baostock(module: Any, request: DataRequest, query_start: date) -> list[list[Any]]:
    code = f"{request.symbol.split('.')[1].lower()}.{request.symbol.split('.')[0]}"
    try:
        with _baostock_login(module):
            result = module.query_history_k_data_plus(
                code,
                BAOSTOCK_FIELDS,
                start_date=query_start.isoformat(),
                end_date=request.until.isoformat(),
                frequency="d",
                adjustflag=_ADJUST_FLAGS[request.adjust],
            )
            if getattr(result, "error_code", "0") != "0":
                raise ProviderError(
                    "BAOSTOCK_QUERY_FAILED",
                    "Baostock 数据查询失败",
                    502,
                    getattr(result, "error_msg", ""),
                )
            rows: list[list[Any]] = []
            while result.next():
                rows.append(list(result.get_row_data()))
    except ProviderError:
        raise
    except Exception as exc:
        raise ProviderError("BAOSTOCK_QUERY_FAILED", "Baostock 数据查询失败", 502, str(exc)) from exc
    if not rows:
        raise ProviderError("NO_DATA", "Baostock 没有返回K线数据", 404)
    return rows


def _read_cache(path: Path, key: dict[str, str]) -> list[list[Any]] | None:
    try:
        if time.time() - path.stat().st_mtime > CACHE_TTL_SECONDS:
            return None
        payload = json.loads(path.read_text(encoding="utf-8"))
        if payload.get("key") != key or not isinstance(payload.get("rows"), list):
            return None
        return payload["rows"]
    except (OSError, ValueError, TypeError, json.JSONDecodeError):
        return None


def _write_cache(path: Path, key: dict[str, str], rows: list[list[Any]]) -> None:
    temporary: str | None = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent, prefix=f".{path.name}.", delete=False
        ) as handle:
            temporary = handle.name
            json.dump({"key": key, "rows": rows}, handle, ensure_ascii=False, separators=(",", ":"))
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    except OSError as exc:
        if temporary is not None:
            try:
                os.unlink(temporary)
            except OSError:
                pass
        raise ProviderError("CACHE_WRITE_FAILED", "Baostock 缓存写入失败", 500, str(exc)) from exc


def _as_date(value: Any) -> date:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    return date.fromisoformat(str(value)[:10])


def _bar_from_row(row: Sequence[Any]) -> Bar:
    try:
        return Bar(
            date=_as_date(row[0]),
            open=float(row[1]),
            high=float(row[2]),
            low=float(row[3]),
            close=float(row[4]),
            volume=float(row[5]),
            amount=float(row[6]),
        )
    except (ValueError, TypeError, IndexError) as exc:
        raise ProviderError("INVALID_DATA", "数据源返回了无效的K线字段", 502, str(exc)) from exc


def _rows_to_bars(rows: Sequence[Sequence[Any]]) -> list[Bar]:
    by_date = {_as_date(row[0]): _bar_from_row(row) for row in rows}
    return [by_date[value] for value in sorted(by_date)]


def _baostock_rows_to_bars(rows: Sequence[Sequence[Any]]) -> list[Bar]:
    by_date: dict[date, Bar] = {}
    for row in rows:
        try:
            bar = Bar(
                date=_as_date(row[0]),
                open=float(row[2]),
                high=float(row[3]),
                low=float(row[4]),
                close=float(row[5]),
                volume=float(row[7]),
                amount=float(row[8]),
            )
        except (ValueError, TypeError, IndexError) as exc:
            raise ProviderError("INVALID_DATA", "Baostock 返回了无效的K线字段", 502, str(exc)) from exc
        by_date[bar.date] = bar
    return [by_date[value] for value in sorted(by_date)]


def _calculate_features(bars: list[Bar]) -> list[Bar]:
    result: list[Bar] = []
    previous_close: float | None = None
    volumes: list[float] = []
    for bar in bars:
        pct_change = None
        amplitude = None
        if previous_close not in (None, 0):
            pct_change = bar.close / previous_close - 1
            amplitude = (bar.high - bar.low) / previous_close
        # 量比按收盘口径：当日成交量 / 前 5 个交易日平均成交量（不含当日）。
        # 只回看，不依赖后面的 K 线，回放到任意 cursor 都不会有前视。
        volume_ratio = None
        if len(volumes) >= 5:
            average_volume = sum(volumes[-5:]) / 5
            if average_volume > 0:
                volume_ratio = bar.volume / average_volume
        result.append(
            bar.model_copy(
                update={"pct_change": pct_change, "amplitude": amplitude, "volume_ratio": volume_ratio}
            )
        )
        previous_close = bar.close
        volumes.append(bar.volume)
    return result
