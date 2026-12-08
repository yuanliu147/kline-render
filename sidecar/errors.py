"""把 Python 异常映射为 JSON-RPC error.data，由 Node 还原成 HTTP 错误信封。"""
from __future__ import annotations

from typing import Any

from pydantic import ValidationError

from backend.providers import ProviderError
from backend.strategies import StrategyError

DATASET_MISSING_MESSAGE = "数据集已失效，请重新加载标的。"
INVALID_REQUEST_MESSAGE = "请求参数不完整或格式错误，请检查输入。"


def to_rpc_error(exc: BaseException) -> dict[str, Any]:
    """返回 ``{"code": int, "message": str, "data": {...}}``。

    ``data`` 携带 Node 侧构造 ``AppError`` 所需的全部字段：
    ``app_code`` 对应 HTTP 错误码，``status`` 对应 HTTP 状态码。
    """
    if isinstance(exc, ProviderError):
        return {
            "code": -32000,
            "message": exc.message,
            "data": {
                "app_code": exc.code,
                "status": exc.status,
                "message": exc.message,
                "details": exc.details,
            },
        }
    if isinstance(exc, StrategyError):
        # 必须排在 ValidationError / ValueError / KeyError 之前：
        # 策略错误自带 code 与 status，不能被误映射成 invalid_cursor 或 dataset_not_found。
        return {
            "code": -32000,
            "message": exc.message,
            "data": {
                "app_code": exc.code,
                "status": exc.status,
                "message": exc.message,
                "details": exc.details,
            },
        }
    if isinstance(exc, ValidationError):
        # 必须是防御性路径：Node 已用 zod 校验过。命中说明 Node 侧校验有漏。
        # 注意 ValidationError 是 ValueError 子类，必须排在 ValueError 之前判断。
        details = [{"loc": ["body", *item["loc"]], "msg": item["msg"]} for item in exc.errors()]
        return {
            "code": -32000,
            "message": INVALID_REQUEST_MESSAGE,
            "data": {
                "app_code": "invalid_request",
                "status": 422,
                "message": INVALID_REQUEST_MESSAGE,
                "details": details,
            },
        }
    if isinstance(exc, ValueError):
        # backend.chan.replay 的 cursor / min_bi_len 越界，以及 NaN 守卫
        return {
            "code": -32000,
            "message": str(exc),
            "data": {
                "app_code": "invalid_cursor",
                "status": 422,
                "message": str(exc),
                "details": {},
            },
        }
    if isinstance(exc, KeyError):
        # 数据集不在侧车缓存里：侧车重启或被 LRU 淘汰
        return {
            "code": -32000,
            "message": "dataset missing",
            "data": {
                "app_code": "dataset_not_found",
                "status": 410,
                "message": DATASET_MISSING_MESSAGE,
                "details": {},
            },
        }
    return {
        "code": -32603,
        "message": "internal error",
        "data": {
            "app_code": "SIDECAR_PROTOCOL_ERROR",
            "status": 500,
            "message": "服务器内部错误",
            "details": repr(exc),
        },
    }
