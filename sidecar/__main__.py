"""侧车入口：stdout 隔离 → 导入 czsc → ready 握手 → NDJSON 主循环。

**stdout 隔离必须在任何业务 import 之前完成。** baostock 与 czsc 都会往
stdout 打印（baostock 的 socketutil 在连接失败时直接 ``print``），一行噪音
就会污染协议流，让 Node 侧的 JSON 解析炸掉。
"""
from __future__ import annotations

import os
import sys
from concurrent.futures import ThreadPoolExecutor
from importlib.metadata import PackageNotFoundError, version

# ── stdout 隔离 ──────────────────────────────────────────────────────────
# 先把真正的 fd 1 复制出来作为私有协议通道，再把 fd 1 指向 stderr。
# 这样无论 Python 层 print 还是 C 扩展直接写 fd 1，都进不了协议流。
_protocol = os.fdopen(os.dup(1), "w", encoding="utf-8", buffering=1, newline="\n")
os.dup2(2, 1)
sys.stdout = sys.stderr

# ── 业务 import（此时 stdout 已安全）────────────────────────────────────
from sidecar import protocol  # noqa: E402
from sidecar.errors import to_rpc_error  # noqa: E402
from sidecar.methods import METHODS, WORKER_METHODS  # noqa: E402


def _package_version(name: str) -> str:
    try:
        return version(name)
    except PackageNotFoundError:
        return "unknown"


def _invoke(writer: protocol.Writer, request_id: object, handler, params: dict) -> None:
    try:
        writer.send(protocol.result(request_id, handler(params)))
    except Exception as exc:  # noqa: BLE001 —— 任何异常都要变成 JSON-RPC 错误回给 Node
        rpc = to_rpc_error(exc)
        writer.send(protocol.error(request_id, rpc["code"], rpc["message"], rpc.get("data")))


def main() -> int:
    writer = protocol.Writer(_protocol)
    writer.send(
        protocol.notify(
            "ready",
            {
                "protocol": protocol.PROTOCOL_VERSION,
                "python": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
                "czsc": _package_version("czsc"),
                "baostock": _package_version("baostock"),
            },
        )
    )

    # baostock 非线程安全且是阻塞 socket，用单 worker 串行化，同时不占主循环。
    executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="baostock")

    for request in protocol.read_requests(sys.stdin):
        request_id = request.get("id")
        method = request.get("method")
        params = request.get("params") or {}

        if method == "shutdown":
            writer.send(protocol.result(request_id, {"ok": True}))
            executor.shutdown(wait=False)
            return 0
        if method not in METHODS:
            writer.send(protocol.error(request_id, protocol.METHOD_NOT_FOUND, f"未知方法：{method}"))
            continue

        handler = METHODS[method]
        if method in WORKER_METHODS:
            executor.submit(_invoke, writer, request_id, handler, params)
        else:
            _invoke(writer, request_id, handler, params)

    # stdin EOF：Node 已退出或被 SIGKILL。直接收工，避免留下孤儿进程。
    executor.shutdown(wait=False)
    return 0


if __name__ == "__main__":
    sys.exit(main())
