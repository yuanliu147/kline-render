/**
 * 请求校验 —— 手工实现以逐字对齐 Pydantic v2 / FastAPI 的错误形状。
 *
 * 不用 zod：契约要求的 `details[].msg` 是 Pydantic v2 的英文原文
 * （`Field required`、`Input should be greater than or equal to 1`…），
 * 与 zod 的 issue 结构差异太大，映射的开销超过手写。
 *
 * 已对旧服务实测确认的行为：
 * - 字段级错误 `loc: ["body", <field>]`；模型级（normalize_symbol / 日期顺序）
 *   `loc: ["body"]`，且**字段级无错时才执行模型级校验**
 * - 多余的 key 被忽略
 * - `Content-Type` 缺失 → 仍按 JSON 解析；`application/json` 与 `application/*+json`
 *   解析；其他类型 → 原始字节 → "Input should be a valid dictionary or object…"
 * - 空 body → `loc: ["body"]`, `msg: "Field required"`
 * - 畸形 JSON → `loc: ["body", 1]`, `msg: "JSON decode error"`
 */

import { AppError, RequestValidationError, type ValidationItem } from "./errors.ts";
import { normalizeSymbol, SymbolError, type AssetType } from "./symbol.ts";

export type Source = "duckdb" | "baostock";
export type Adjust = "raw" | "qfq" | "hfq";

export interface DataRequest {
  source: Source;
  symbol: string;
  asset_type: AssetType;
  adjust: Adjust;
  start: string;
  end: string;
  until: string;
  warmup_bars: number;
  refresh: boolean;
}

export interface ReplayRequest {
  dataset_id: string;
  cursor: number;
  min_bi_len: number;
}

export interface StrategyReplayRequest {
  dataset_id: string;
  cursor: number;
  strategy: string;
  params: Record<string, number>;
}

const SOURCES: readonly Source[] = ["duckdb", "baostock"];
const ASSET_TYPES: readonly AssetType[] = ["stock", "index", "etf"];
const ADJUSTS: readonly Adjust[] = ["raw", "qfq", "hfq"];

const NOT_AN_OBJECT = "Input should be a valid dictionary or object to extract fields from";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Uint8Array);
}

/** Pydantic v2 lax 模式的 int 强制转换。 */
function coerceInt(value: unknown): { ok: true; value: number } | { ok: false; msg: string } {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return { ok: false, msg: "Input should be a valid integer, unable to parse string as an integer" };
    }
    if (!Number.isInteger(value)) {
      return { ok: false, msg: "Input should be a valid integer, got a number with a fractional part" };
    }
    return { ok: true, value };
  }
  if (typeof value === "bigint") {
    return { ok: true, value: Number(value) };
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^[+-]?\d+$/.test(trimmed)) {
      return { ok: false, msg: "Input should be a valid integer, unable to parse string as an integer" };
    }
    return { ok: true, value: Number(trimmed) };
  }
  if (typeof value === "boolean") {
    return { ok: false, msg: "Input should be a valid integer, unable to parse boolean as an integer" };
  }
  return { ok: false, msg: "Input should be a valid integer" };
}

/** Pydantic v2 lax 模式的 bool 强制转换。 */
function coerceBool(value: unknown): { ok: true; value: boolean } | { ok: false; msg: string } {
  if (typeof value === "boolean") return { ok: true, value };
  if (typeof value === "number") {
    if (value === 0 || value === 1) return { ok: true, value: value === 1 };
    return { ok: false, msg: "Input should be a valid boolean, unable to interpret input" };
  }
  if (typeof value === "string") {
    const lowered = value.trim().toLowerCase();
    if (["true", "yes", "on", "t", "y", "1"].includes(lowered)) return { ok: true, value: true };
    if (["false", "no", "off", "f", "n", "0"].includes(lowered)) return { ok: true, value: false };
  }
  return { ok: false, msg: "Input should be a valid boolean, unable to interpret input" };
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/;

/** 解析 `YYYY-MM-DD`（允许带时间后缀），返回规范化后的 ISO 日期。 */
function coerceDate(value: unknown): { ok: true; value: string } | { ok: false; msg: string } {
  if (typeof value !== "string") {
    return { ok: false, msg: "Input should be a valid date or datetime" };
  }
  const match = DATE_PATTERN.exec(value.trim());
  if (!match) {
    return { ok: false, msg: "Input should be a valid date or datetime, input is too short" };
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) {
    return {
      ok: false,
      msg: "Input should be a valid date or datetime, month value is outside expected range of 1-12",
    };
  }
  if (day < 1 || day > 31) {
    return {
      ok: false,
      msg: "Input should be a valid date or datetime, day value is outside expected range of 1-31",
    };
  }
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return {
      ok: false,
      msg: "Input should be a valid date or datetime, day value is outside expected range of 1-31",
    };
  }
  return { ok: true, value: `${match[1]}-${match[2]}-${match[3]}` };
}

function coerceString(value: unknown): { ok: true; value: string } | { ok: false; msg: string } {
  // Pydantic v2 lax 模式不会把数字/布尔隐式转成字符串
  if (typeof value !== "string") {
    return { ok: false, msg: "Input should be a valid string" };
  }
  return { ok: true, value };
}

function coerceEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
): { ok: true; value: T } | { ok: false; msg: string } {
  if (typeof value === "string" && (allowed as readonly string[]).includes(value)) {
    return { ok: true, value: value as T };
  }
  const quoted = allowed.map((item) => `'${item}'`);
  const list = quoted.length <= 2 ? quoted.join(" or ") : `${quoted.slice(0, -1).join(", ")}, or ${quoted.at(-1)}`;
  return { ok: false, msg: `Input should be ${list}` };
}

interface FieldSpec<T> {
  name: string;
  read: (raw: Record<string, unknown>) => { ok: true; value: T } | { ok: false; msg: string };
  /** 数值区间约束，越界时追加一条错误。 */
  range?: { min?: number; max?: number };
}

function readField<T>(raw: Record<string, unknown>, spec: FieldSpec<T>, errors: ValidationItem[]): T | undefined {
  const key = spec.name;
  if (!(key in raw) || raw[key] === undefined) {
    errors.push({ loc: ["body", key], msg: "Field required" });
    return undefined;
  }
  const result = spec.read(raw);
  if (!result.ok) {
    errors.push({ loc: ["body", key], msg: result.msg });
    return undefined;
  }
  if (spec.range && typeof result.value === "number") {
    const { min, max } = spec.range;
    if (min !== undefined && result.value < min) {
      errors.push({ loc: ["body", key], msg: `Input should be greater than or equal to ${min}` });
      return undefined;
    }
    if (max !== undefined && result.value > max) {
      errors.push({ loc: ["body", key], msg: `Input should be less than or equal to ${max}` });
      return undefined;
    }
  }
  return result.value;
}

/** 校验并规范化 `/api/datasets` 请求体。 */
export function validateDataRequest(body: unknown): DataRequest {
  if (!isPlainObject(body)) {
    throw new RequestValidationError([{ loc: ["body"], msg: NOT_AN_OBJECT }]);
  }

  const errors: ValidationItem[] = [];
  const source = readField(body, { name: "source", read: (raw) => coerceEnum(raw.source, SOURCES) }, errors);
  // symbol 的字段级校验只查空白；normalize 属于模型级校验
  const symbolRaw = readField(body, { name: "symbol", read: (raw) => coerceString(raw.symbol) }, errors);
  const assetType = readField(body, { name: "asset_type", read: (raw) => coerceEnum(raw.asset_type, ASSET_TYPES) }, errors);
  const adjust = readField(body, { name: "adjust", read: (raw) => coerceEnum(raw.adjust, ADJUSTS) }, errors);
  const start = readField(body, { name: "start", read: (raw) => coerceDate(raw.start) }, errors);
  const end = readField(body, { name: "end", read: (raw) => coerceDate(raw.end) }, errors);
  const until = readField(body, { name: "until", read: (raw) => coerceDate(raw.until) }, errors);

  let warmupBars: number | undefined;
  if (!("warmup_bars" in body) || body.warmup_bars === undefined) {
    warmupBars = 500;
  } else {
    warmupBars = readField(
      body,
      { name: "warmup_bars", read: (raw) => coerceInt(raw.warmup_bars), range: { min: 0, max: 5000 } },
      errors,
    );
  }

  let refresh: boolean | undefined;
  if (!("refresh" in body) || body.refresh === undefined) {
    refresh = false;
  } else {
    refresh = readField(body, { name: "refresh", read: (raw) => coerceBool(raw.refresh) }, errors);
  }

  if (errors.length > 0) {
    throw new RequestValidationError(errors);
  }

  // ── 模型级校验（仅在字段级全部通过后执行）──────────────────────────
  const trimmed = (symbolRaw as string).trim();
  if (!trimmed) {
    throw new RequestValidationError([{ loc: ["body", "symbol"], msg: "Value error, 证券代码不能为空" }]);
  }

  let symbol: string;
  try {
    symbol = normalizeSymbol(trimmed, assetType as AssetType);
  } catch (error) {
    const message = error instanceof SymbolError ? error.message : String(error);
    throw new RequestValidationError([{ loc: ["body"], msg: `Value error, ${message}` }]);
  }

  if (!(start! <= end! && end! <= until!)) {
    throw new RequestValidationError([
      { loc: ["body"], msg: "Value error, 日期范围必须满足 start <= end <= until" },
    ]);
  }

  return {
    source: source as Source,
    symbol,
    asset_type: assetType as AssetType,
    adjust: adjust as Adjust,
    start: start as string,
    end: end as string,
    until: until as string,
    warmup_bars: warmupBars as number,
    refresh: refresh as boolean,
  };
}

/** 校验 `/api/replay` 请求体。 */
export function validateReplayRequest(body: unknown): ReplayRequest {
  if (!isPlainObject(body)) {
    throw new RequestValidationError([{ loc: ["body"], msg: NOT_AN_OBJECT }]);
  }

  const errors: ValidationItem[] = [];
  const datasetId = readField(body, { name: "dataset_id", read: (raw) => coerceString(raw.dataset_id) }, errors);
  const cursor = readField(
    body,
    { name: "cursor", read: (raw) => coerceInt(raw.cursor), range: { min: 1 } },
    errors,
  );

  let minBiLen: number | undefined;
  if (!("min_bi_len" in body) || body.min_bi_len === undefined) {
    minBiLen = 6;
  } else {
    minBiLen = readField(
      body,
      { name: "min_bi_len", read: (raw) => coerceInt(raw.min_bi_len), range: { min: 3, max: 20 } },
      errors,
    );
  }

  if (errors.length > 0) {
    throw new RequestValidationError(errors);
  }

  return {
    dataset_id: datasetId as string,
    cursor: cursor as number,
    min_bi_len: minBiLen as number,
  };
}

/** 校验 `/api/strategy/replay` 请求体。策略参数的具体取值范围由侧车按策略声明校验。 */
export function validateStrategyReplayRequest(body: unknown): StrategyReplayRequest {
  if (!isPlainObject(body)) {
    throw new RequestValidationError([{ loc: ["body"], msg: NOT_AN_OBJECT }]);
  }

  const errors: ValidationItem[] = [];
  const datasetId = readField(body, { name: "dataset_id", read: (raw) => coerceString(raw.dataset_id) }, errors);
  const cursor = readField(body, { name: "cursor", read: (raw) => coerceInt(raw.cursor), range: { min: 1 } }, errors);
  const strategy = readField(body, { name: "strategy", read: (raw) => coerceString(raw.strategy) }, errors);

  let params: Record<string, number> = {};
  if ("params" in body && body.params !== undefined) {
    const raw = body.params;
    if (!isPlainObject(raw)) {
      errors.push({ loc: ["body", "params"], msg: NOT_AN_OBJECT });
    } else {
      for (const [key, value] of Object.entries(raw)) {
        if (typeof value !== "number" || !Number.isFinite(value)) {
          errors.push({ loc: ["body", "params", key], msg: "Input should be a valid number" });
          continue;
        }
        params[key] = value;
      }
    }
  }

  if (errors.length > 0) {
    throw new RequestValidationError(errors);
  }

  return {
    dataset_id: datasetId as string,
    cursor: cursor as number,
    strategy: strategy as string,
    params,
  };
}

/**
 * 解析 JSON 请求体，行为对齐 FastAPI 的 `get_request_handler`：
 * - 空 body → `loc:["body"]`, `Field required`
 * - 畸形 JSON → `loc:["body",1]`, `JSON decode error`
 * - `Content-Type` 缺失 / `application/json` / `application/*+json` → 解析
 * - 其他 `Content-Type` → 原始字节，交给后续校验报 "Input should be a valid dictionary…"
 */
export function parseJsonBody(raw: Buffer, contentType: string | undefined): unknown {
  if (raw.length === 0) {
    throw new RequestValidationError([{ loc: ["body"], msg: "Field required" }]);
  }

  const shouldParse = contentType === undefined || isJsonContentType(contentType);
  if (!shouldParse) {
    // 非 JSON content-type：FastAPI 把原始字节交给 Pydantic，报"不是对象"
    throw new RequestValidationError([{ loc: ["body"], msg: NOT_AN_OBJECT }]);
  }

  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    throw new RequestValidationError([{ loc: ["body", 1], msg: "JSON decode error" }]);
  }
}

function isJsonContentType(contentType: string): boolean {
  // 对齐 email.message 的 maintype/subtype 解析
  const mainType = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  const slash = mainType.indexOf("/");
  if (slash < 0) return false;
  const type = mainType.slice(0, slash);
  const subtype = mainType.slice(slash + 1);
  return type === "application" && (subtype === "json" || subtype.endsWith("+json"));
}

/** 侧车返回的应用层错误 → HTTP 错误。 */
export function appErrorFromSidecar(data: {
  app_code?: string;
  status?: number;
  message?: string;
  details?: unknown;
}): AppError {
  return new AppError(
    typeof data.status === "number" ? data.status : 500,
    typeof data.app_code === "string" ? data.app_code : "SIDECAR_PROTOCOL_ERROR",
    typeof data.message === "string" ? data.message : "服务器内部错误",
    data.details ?? {},
  );
}
