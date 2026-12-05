/**
 * HTTP 错误信封与状态码映射。
 *
 * 契约与旧 FastAPI 服务逐字对齐：
 * - 业务错误：`{"error":{"code","message","details"}}`
 * - 404/405：Starlette 形状 `{"detail":"Not Found"}` / `{"detail":"Method Not Allowed"}`
 *   （**不是**错误信封）
 * - `Content-Type` 必须是裸 `application/json`，不带 `; charset=utf-8`
 */

export interface ValidationItem {
  loc: Array<string | number>;
  msg: string;
}

export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details: unknown = {}) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class RequestValidationError extends AppError {
  constructor(items: ValidationItem[]) {
    super(422, "invalid_request", "请求参数不完整或格式错误，请检查输入。", items);
    this.name = "RequestValidationError";
  }
}

export function errorBody(error: AppError): { error: { code: string; message: string; details: unknown } } {
  return {
    error: {
      code: error.code,
      message: error.message,
      // 与旧服务的 `details or {}` 一致：falsy details 塌缩成 {}
      details: error.details || {},
    },
  };
}

/** 数据集不在注册表或侧车缓存里：侧车重启、LRU 淘汰或服务重启。 */
export function datasetNotFound(): AppError {
  return new AppError(410, "dataset_not_found", "数据集已失效，请重新加载标的。");
}
