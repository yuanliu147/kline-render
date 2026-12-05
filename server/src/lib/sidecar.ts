/**
 * Python 侧车客户端：常驻子进程 + stdio NDJSON JSON-RPC。
 *
 * 生命周期：
 * - 启动时 spawn，等 `ready` 帧（超时视为启动失败）
 * - 崩溃后按 200/500/1000/2000/5000 ms 退避重启，最多 5 次，之后保持 down
 * - 重启后侧车里的 dataset 全部丢失；不清 Node 注册表，让下一次 `chan.replay`
 *   拿到 `dataset_not_found` → 410，这正是既定的"数据集已失效"契约
 * - 优雅关闭：先发 `shutdown`，2 秒内没退出就 SIGKILL
 * - 侧车把 stdin EOF 当关闭信号，所以 Node 被 SIGKILL 也不会留下孤儿进程
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { AppError } from "./errors.ts";
import { log } from "./logger.ts";
import { appErrorFromSidecar } from "./validate.ts";

const RESTART_BACKOFF_MS = [200, 500, 1000, 2000, 5000];
const SHUTDOWN_GRACE_MS = 2000;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout | undefined;
}

export interface SidecarOptions {
  python: string;
  cwd: string;
  startupTimeoutMs: number;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
}

export interface CallOptions {
  timeoutMs?: number;
}

export class SidecarClient {
  readonly #options: SidecarOptions;
  #child: ChildProcessWithoutNullStreams | undefined;
  #buffer = "";
  #nextId = 0;
  #pending = new Map<number, Pending>();
  #ready: Promise<void> | undefined;
  #restarts = 0;
  #down = true;
  #stopping = false;

  constructor(options: SidecarOptions) {
    this.#options = options;
  }

  get isUp(): boolean {
    return !this.#down;
  }

  /** 启动（或重新启动）侧车，返回 ready 握手完成的 promise。 */
  start(): Promise<void> {
    if (this.#ready) return this.#ready;
    this.#ready = new Promise<void>((resolve, reject) => {
      let settled = false;
      const child = spawn(this.#options.python, ["-u", "-m", "sidecar"], {
        cwd: this.#options.cwd,
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, ...this.#options.env },
      });
      this.#child = child;

      const startupTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill("SIGKILL");
        this.#down = true;
        reject(new AppError(500, "SIDECAR_UNAVAILABLE", "Python 侧车启动超时"));
      }, this.#options.startupTimeoutMs);

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => this.#onStdout(chunk, () => {
        if (settled) return;
        settled = true;
        clearTimeout(startupTimer);
        this.#down = false;
        this.#restarts = 0;
        resolve();
      }));

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        for (const line of chunk.split("\n")) {
          if (line.trim()) log.debug("sidecar", { line: line.trim() });
        }
      });

      child.on("error", (error) => {
        log.error("侧车进程无法启动", { error: String(error) });
        if (!settled) {
          settled = true;
          clearTimeout(startupTimer);
          this.#down = true;
          reject(new AppError(500, "SIDECAR_UNAVAILABLE", "Python 侧车无法启动", String(error)));
        }
      });

      child.on("exit", (code, signal) => {
        this.#down = true;
        this.#ready = undefined;
        this.#child = undefined;
        this.#rejectAll(new AppError(500, "SIDECAR_UNAVAILABLE", "Python 侧车已退出"));
        if (!settled) {
          settled = true;
          clearTimeout(startupTimer);
          reject(new AppError(500, "SIDECAR_UNAVAILABLE", "Python 侧车启动失败"));
        }
        if (this.#stopping) return;
        log.warn("侧车退出", { code, signal, restarts: this.#restarts });
        this.#scheduleRestart();
      });
    });
    return this.#ready;
  }

  #scheduleRestart(): void {
    const delay = RESTART_BACKOFF_MS[this.#restarts];
    if (delay === undefined) {
      log.error("侧车连续重启失败，保持 down 状态，需人工介入");
      return;
    }
    this.#restarts += 1;
    setTimeout(() => {
      if (this.#stopping) return;
      this.start().then(
        () => log.info("侧车已重启", { attempt: this.#restarts }),
        (error) => log.error("侧车重启失败", { attempt: this.#restarts, error: String(error) }),
      );
    }, delay).unref();
  }

  #onStdout(chunk: string, onReady: () => void): void {
    this.#buffer += chunk;
    let newline = this.#buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.#buffer.slice(0, newline).trim();
      this.#buffer = this.#buffer.slice(newline + 1);
      newline = this.#buffer.indexOf("\n");
      if (!line) continue;
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        log.error("侧车返回了无法解析的行", { line: line.slice(0, 200) });
        continue;
      }
      this.#dispatch(message, onReady);
    }
  }

  #dispatch(message: unknown, onReady: () => void): void {
    if (typeof message !== "object" || message === null) return;
    const frame = message as { method?: string; id?: number; result?: unknown; error?: { message?: string; data?: unknown } };

    if (frame.method === "ready") {
      onReady();
      return;
    }
    if (typeof frame.id !== "number") return;

    const pending = this.#pending.get(frame.id);
    if (!pending) return;
    this.#pending.delete(frame.id);
    if (pending.timer) clearTimeout(pending.timer);

    if (frame.error) {
      const data = frame.error.data;
      if (typeof data === "object" && data !== null) {
        pending.reject(appErrorFromSidecar(data as Parameters<typeof appErrorFromSidecar>[0]));
      } else {
        pending.reject(
          new AppError(500, "SIDECAR_PROTOCOL_ERROR", frame.error.message ?? "Python 侧车返回了错误"),
        );
      }
      return;
    }
    pending.resolve(frame.result);
  }

  #rejectAll(error: Error): void {
    for (const [id, pending] of this.#pending) {
      this.#pending.delete(id);
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(error);
    }
  }

  /** 发起一次 RPC 调用。 */
  async call<T>(method: string, params: Record<string, unknown> = {}, options: CallOptions = {}): Promise<T> {
    if (this.#down || !this.#child) {
      throw new AppError(500, "SIDECAR_UNAVAILABLE", "Python 侧车不可用");
    }

    const id = ++this.#nextId;
    const timeoutMs = options.timeoutMs ?? this.#options.timeoutMs;

    const result = await new Promise<unknown>((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.#pending.delete(id);
              reject(new AppError(500, "SIDECAR_TIMEOUT", `Python 侧车调用 ${method} 超时`));
            }, timeoutMs)
          : undefined;
      this.#pending.set(id, { resolve, reject, timer });
      this.#child!.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
        (error) => {
          if (!error) return;
          this.#pending.delete(id);
          if (timer) clearTimeout(timer);
          reject(new AppError(500, "SIDECAR_UNAVAILABLE", "写入 Python 侧车失败", String(error)));
        },
      );
    });

    return result as T;
  }

  /** 优雅关闭：先发 shutdown，宽限期内没退出就 SIGKILL。 */
  async stop(): Promise<void> {
    this.#stopping = true;
    const child = this.#child;
    if (!child) return;

    await new Promise<void>((resolve) => {
      const killTimer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, SHUTDOWN_GRACE_MS);
      child.once("exit", () => {
        clearTimeout(killTimer);
        resolve();
      });
      try {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: -1, method: "shutdown", params: {} })}\n`);
        child.stdin.end();
      } catch {
        clearTimeout(killTimer);
        child.kill("SIGKILL");
        resolve();
      }
    });
    this.#child = undefined;
    this.#down = true;
  }

  /** 兜底：进程退出时确保侧车被杀掉。 */
  killNow(): void {
    this.#stopping = true;
    this.#child?.kill("SIGKILL");
  }
}
