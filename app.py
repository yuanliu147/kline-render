import argparse
from pathlib import Path

import uvicorn
from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.chan import replay
from backend.providers import ProviderError
from backend.models import DataRequest
from backend.store import DatasetStore

BASE = Path(__file__).resolve().parent
STATIC = BASE / "static"

app = FastAPI(title="缠论 K 线回放", docs_url=None, redoc_url=None, openapi_url=None)
store = DatasetStore()


class ReplayRequest(BaseModel):
    dataset_id: str
    cursor: int = Field(ge=1)
    min_bi_len: int = Field(default=6, ge=3, le=20)


def error_response(status: int, code: str, message: str, details=None):
    return JSONResponse(
        status_code=status,
        content={"error": {"code": code, "message": message, "details": details or {}}},
    )


@app.exception_handler(ProviderError)
async def provider_error_handler(_: Request, error: ProviderError):
    return error_response(error.status, error.code, error.message, error.details)


@app.exception_handler(RequestValidationError)
async def validation_error_handler(_: Request, error: RequestValidationError):
    details = [{"loc": list(item["loc"]), "msg": item["msg"]} for item in error.errors()]
    return error_response(422, "invalid_request", "请求参数不完整或格式错误，请检查输入。", details)


@app.post("/api/datasets")
def create_dataset(request: DataRequest):
    dataset = store.create(request)
    return {
        "dataset_id": dataset.id,
        "meta": jsonable_encoder(dataset.meta),
        "warmup": jsonable_encoder(dataset.warmup),
        "bars": jsonable_encoder(dataset.bars),
        "initial_cursor": sum(bar.date <= request.end for bar in dataset.bars),
        "max_cursor": len(dataset.bars),
    }


@app.post("/api/replay")
def replay_dataset(request: ReplayRequest):
    try:
        dataset = store.get(request.dataset_id)
    except KeyError:
        return error_response(410, "dataset_not_found", "数据集已失效，请重新加载标的。")
    try:
        return replay(dataset, request.cursor, request.min_bi_len)
    except ValueError as error:
        return error_response(422, "invalid_cursor", str(error))


@app.get("/", include_in_schema=False)
def index():
    return FileResponse(STATIC / "index.html")


@app.get("/favicon.ico", include_in_schema=False)
def favicon():
    return Response(status_code=204)


app.mount("/static", StaticFiles(directory=STATIC), name="static")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="本地缠论 K 线回放")
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="info")
