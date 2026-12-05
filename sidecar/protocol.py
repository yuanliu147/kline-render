"""NDJSON 帧读写与 JSON-RPC 信封构造。

帧格式：每行一个 JSON 对象。Node 侧按行切分；``json.dumps`` 会转义内嵌换行，
因此单行内不会出现裸换行，按行切分是安全的。
"""
from __future__ import annotations

import json
import sys
import threading
from typing import Any, Iterator, TextIO

PROTOCOL_VERSION = 1

# 应用层错误统一用 -32000；只有协议层错误才用 JSON-RPC 保留码。
APPLICATION_ERROR = -32000
PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601


class Writer:
    """线程安全的 NDJSON 输出。

    baostock 取数跑在 worker 线程，缠论回放跑在主线程，两者都要写响应，
    因此必须串行化写操作，否则两条消息会交错成一行。
    """

    def __init__(self, stream: TextIO) -> None:
        self._stream = stream
        self._lock = threading.Lock()

    def send(self, payload: dict[str, Any]) -> None:
        line = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        with self._lock:
            self._stream.write(line + "\n")
            self._stream.flush()


def notify(method: str, params: dict[str, Any]) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "method": method, "params": params}


def result(request_id: Any, value: Any) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": request_id, "result": value}


def error(request_id: Any, code: int, message: str, data: Any = None) -> dict[str, Any]:
    payload: dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        payload["data"] = data
    return {"jsonrpc": "2.0", "id": request_id, "error": payload}


def read_requests(stream: TextIO) -> Iterator[dict[str, Any]]:
    """逐行读入请求。畸形行记到 stderr 后跳过（无法确定 id，无从回响应）。

    显式用 ``readline`` 而不是 ``for line in stream``：后者在管道上会预读，
    可能攒够一整块才返回，导致 Node 侧请求迟迟得不到响应。
    """
    while True:
        raw = stream.readline()
        if not raw:  # EOF：Node 已关闭 stdin，视为主动关闭
            return
        line = raw.strip()
        if not line:
            continue
        try:
            payload = json.loads(line)
        except ValueError as exc:
            print(f"[sidecar] 丢弃畸形请求行：{exc}", file=sys.stderr, flush=True)
            continue
        if isinstance(payload, dict):
            yield payload
        else:
            print("[sidecar] 丢弃非对象请求", file=sys.stderr, flush=True)
