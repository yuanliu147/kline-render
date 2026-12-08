/**
 * Fastify 应用构建。
 *
 * 路由与错误契约逐条对齐旧 FastAPI 服务：
 * - 业务错误 `{"error":{code,message,details}}`，`Content-Type` 为裸 `application/json`
 * - 404/405 用 Starlette 形状 `{"detail":…}`（**不是**错误信封）
 * - 不做 SPA catch-all：未知路径一律 404，与旧服务一致
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import fastifyStatic from "@fastify/static";
import { AppError, RequestValidationError, datasetNotFound, errorBody } from "./lib/errors.ts";
import { log } from "./lib/logger.ts";
import type { DuckDBClient } from "./lib/duckdb.ts";
import type { NamesClient } from "./lib/names.ts";
import type { DatasetRegistry } from "./lib/registry.ts";
import type { SidecarClient } from "./lib/sidecar.ts";
import { parseJsonBody, validateDataRequest, validateReplayRequest, validateStrategyReplayRequest, type DataRequest } from "./lib/validate.ts";
import type { Config } from "./config.ts";

export interface AppDeps {
  config: Config;
  sidecar: SidecarClient;
  duckdb: DuckDBClient;
  names: NamesClient;
  registry: DatasetRegistry;
}

interface Bar {
  date: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  amount: number;
  pct_change: number | null;
  amplitude: number | null;
}

interface DatasetResult {
  warmup: Bar[];
  bars: Bar[];
  meta: Record<string, unknown>;
}

/** Fastify 默认把 body 解析成对象；这里要原始字节才能复刻 FastAPI 的 content-type 分支。 */
interface RequestWithRawBody extends FastifyRequest {
  rawBody?: Buffer;
}

const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

/**
 * 发送裸 `application/json` 响应。
 *
 * `reply.type("application/json")` 会被 Fastify 补上 `; charset=utf-8`，
 * 而旧 FastAPI 服务发的是裸 `application/json`，契约要求逐字一致。
 * 实测 Fastify 只对 **string** 载荷补 charset，Buffer 不会，因此统一发 Buffer。
 * `payload` 为 string 时按原样透传（用于 `/api/replay` 的 Python 原始文本）。
 */
function sendJson(reply: FastifyReply, status: number, payload: unknown): FastifyReply {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  reply.status(status);
  reply.header("content-type", "application/json");
  return reply.send(Buffer.from(text, "utf8"));
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, sidecar, duckdb, names, registry } = deps;
  const staticRoot = config.staticMode === "legacy" ? config.legacyStatic : config.webDist;

  const app = Fastify({
    logger: false,
    // 默认 1 MiB；请求体只有参数，足够
    bodyLimit: 1024 * 1024,
  });

  // 接管全部 body 解析：统一拿原始 Buffer
  app.removeAllContentTypeParsers();
  app.addContentTypeParser("*", { parseAs: "buffer" }, (request, body, done) => {
    (request as RequestWithRawBody).rawBody = body as Buffer;
    done(null, body);
  });

  // ── 错误处理 ─────────────────────────────────────────────────────────
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) {
      return sendJson(reply, error.status, errorBody(error));
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (status === 404) {
      return sendJson(reply, 404, { detail: "Not Found" });
    }
    if (status === 405) {
      return sendJson(reply, 405, { detail: "Method Not Allowed" });
    }
    if (status === 413) {
      return sendJson(reply, 413, errorBody(new AppError(413, "REQUEST_TOO_LARGE", "请求体过大")));
    }
    log.error("未处理的请求错误", { error: String(error), stack: (error as Error).stack });
    return sendJson(reply, 500, errorBody(new AppError(500, "INTERNAL_ERROR", "服务器内部错误")));
  });

  app.setNotFoundHandler((request, reply) => {
    const url = request.url.split("?")[0] ?? request.url;
    // 路径存在但方法不匹配 → 405，与 Starlette 一致
    for (const method of HTTP_METHODS) {
      if (method === request.method) continue;
      if (app.hasRoute({ method, url })) {
        return sendJson(reply, 405, { detail: "Method Not Allowed" });
      }
    }
    // @fastify/static 只注册 GET/HEAD，Starlette 的 StaticFiles 对其他方法一律 405
    if (url.startsWith("/static/") && request.method !== "GET" && request.method !== "HEAD") {
      return sendJson(reply, 405, { detail: "Method Not Allowed" });
    }
    return sendJson(reply, 404, { detail: "Not Found" });
  });

  // ── POST /api/datasets ───────────────────────────────────────────────
  app.post("/api/datasets", async (request, reply) => {
    const body = parseJsonBody(
      (request as RequestWithRawBody).rawBody ?? Buffer.alloc(0),
      request.headers["content-type"],
    );
    const dataRequest = validateDataRequest(body);

    // DuckDB 只支持股票：提前拦下，避免白跑一次查询
    if (dataRequest.source === "duckdb" && dataRequest.asset_type !== "stock") {
      throw new AppError(400, "UNSUPPORTED_ASSET", "DuckDB 数据源仅支持股票，指数和 ETF 请使用 Baostock");
    }

    const { entry, evicted } = registry.create(dataRequest);
    let result: DatasetResult;
    try {
      result = await loadDataset(deps, entry.id, dataRequest);
    } catch (error) {
      // 侧车没存成功就别留在注册表里，否则 replay 会拿到一个空壳 id
      registry.delete(entry.id);
      throw error;
    }
    // 注册表腾出的位置对应的侧车内存要一起释放
    await releaseEvicted(sidecar, evicted);

    const meta = { ...result.meta, name: names.lookup(dataRequest.symbol) };
    const initialCursor = result.bars.filter((bar) => bar.date <= dataRequest.end).length;

    return sendJson(
      reply,
      200,
      JSON.stringify({
        dataset_id: entry.id,
        meta,
        warmup: result.warmup,
        bars: result.bars,
        initial_cursor: initialCursor,
        max_cursor: result.bars.length,
      }),
    );
  });

  // ── POST /api/replay ─────────────────────────────────────────────────
  app.post("/api/replay", async (request, reply) => {
    const body = parseJsonBody(
      (request as RequestWithRawBody).rawBody ?? Buffer.alloc(0),
      request.headers["content-type"],
    );
    const replayRequest = validateReplayRequest(body);

    if (!registry.has(replayRequest.dataset_id)) {
      throw datasetNotFound();
    }

    const result = await sidecar.call<{ json: string }>("chan.replay", {
      dataset_id: replayRequest.dataset_id,
      cursor: replayRequest.cursor,
      min_bi_len: replayRequest.min_bi_len,
    });

    // 原样透传 Python 序列化的文本：与旧服务字节一致，绕开 JS/Python 浮点格式差异
    return sendJson(reply, 200, result.json);
  });

  // ── GET /api/strategies（非缠论买卖点策略清单）────────────────────────
  app.get("/api/strategies", async (_request, reply) => {
    const result = await sidecar.call<{ json: string }>("strategy.list", {});
    return sendJson(reply, 200, result.json);
  });

  // ── POST /api/strategy/replay ─────────────────────────────────────────
  app.post("/api/strategy/replay", async (request, reply) => {
    const body = parseJsonBody(
      (request as RequestWithRawBody).rawBody ?? Buffer.alloc(0),
      request.headers["content-type"],
    );
    const strategyRequest = validateStrategyReplayRequest(body);

    if (!registry.has(strategyRequest.dataset_id)) {
      throw datasetNotFound();
    }

    const result = await sidecar.call<{ json: string }>("strategy.replay", {
      dataset_id: strategyRequest.dataset_id,
      cursor: strategyRequest.cursor,
      strategy: strategyRequest.strategy,
      params: strategyRequest.params,
    });

    // 与 /api/replay 同样原样透传：策略事件里都是 Python 计算的浮点数
    return sendJson(reply, 200, result.json);
  });

  // ── GET /api/symbols（代码/名称搜索）──────────────────────────────────
  app.get("/api/symbols", async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const rawQuery = typeof query.q === "string" ? query.q : "";
    const rawLimit = typeof query.limit === "string" ? Number.parseInt(query.limit, 10) : Number.NaN;
    const limit = Number.isFinite(rawLimit) ? rawLimit : undefined;
    const result = names.search(rawQuery, limit);
    return sendJson(reply, 200, { query: rawQuery.trim(), total: result.total, items: result.items });
  });

  // ── GET /api/health（可选）───────────────────────────────────────────
  if (config.enableHealth) {
    app.get("/api/health", async (_request, reply) => {
      let sidecarOk = false;
      try {
        await sidecar.call("ping", {}, { timeoutMs: 3000 });
        sidecarOk = true;
      } catch {
        sidecarOk = false;
      }
      return sendJson(reply, 200, {
        sidecar: { ok: sidecarOk },
        names: { rows: names.size() },
        datasets: registry.size(),
      });
    });
  }

  // ── 静态资源 ─────────────────────────────────────────────────────────
  // Starlette 的 StaticFiles 对 `/static/` 直接 404；@fastify/static 会先试目录
  // 重定向再抛 403，所以显式注册一条路由挡在通配符前面。
  app.get("/static/", async (_request, reply) => sendJson(reply, 404, { detail: "Not Found" }));

  await app.register(fastifyStatic, {
    root: staticRoot,
    prefix: "/static/",
    index: false,
    redirect: false,
  });

  app.get("/", async (_request, reply) => {
    try {
      const html = await readFile(path.join(staticRoot, "index.html"));
      return reply.status(200).type("text/html; charset=utf-8").send(html);
    } catch {
      return sendJson(reply, 404, { detail: "Not Found" });
    }
  });

  app.get("/favicon.ico", async (_request, reply) => reply.status(204).send());

  return app;
}

async function loadDataset(deps: AppDeps, datasetId: string, request: DataRequest): Promise<DatasetResult> {
  const { sidecar, duckdb, config } = deps;

  if (request.source === "baostock") {
    return sidecar.call<DatasetResult>("dataset.loadBaostock", {
      dataset_id: datasetId,
      request,
      cache_dir: config.cacheDir,
    });
  }

  const { warmupRows, mainRows } = await duckdb.queryBars(
    request.symbol,
    request.adjust,
    request.start,
    request.until,
    request.warmup_bars,
  );

  return sidecar.call<DatasetResult>("dataset.buildFromRows", {
    dataset_id: datasetId,
    request,
    warmup_rows: warmupRows,
    main_rows: mainRows,
  });
}

/** 供启动流程复用：把侧车返回的 dataset 记进注册表并释放被挤掉的。 */
export async function releaseEvicted(sidecar: SidecarClient, ids: string[]): Promise<void> {
  await Promise.all(
    ids.map((id) =>
      sidecar.call("dataset.release", { dataset_id: id }, { timeoutMs: 5000 }).catch((error) => {
        log.warn("释放数据集失败", { id, error: String(error) });
      }),
    ),
  );
}

export { RequestValidationError };
