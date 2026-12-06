# kline-render 开发指南

## 项目概览

这是一个本地运行的「缠论 K 线回放」工具：选择单个证券和日期区间，先显示初始截止日，再按交易日前进、后退或跳转，查看 K 线、技术指标、缠论笔/中枢/分型以及一/二/三类买卖点。它用于历史数据可视化，不是交易系统，也不提供收益承诺。

仓库同时保留两套 HTTP 实现，修改时必须先分清主路径与兼容基线：

- **当前主路径**：Node.js 24+ 原生执行 TypeScript，Fastify 提供 HTTP 服务；React 19 + Ant Design 6 + KLineChart 9 构成前端；Python 常驻侧车负责 Baostock 取数、K 线特征与 czsc 缠论计算。
- **旧版兼容基线**：`app.py` 的 FastAPI 服务直接调用 `backend/`，并托管 `static/` 下的原生 JavaScript 前端。`tools/parity.mjs` 用它逐字段、部分逐字节校验新 Node 服务的兼容性。
- Node 版增加了证券名称与搜索、数据集容量管理、侧车容错和可选健康检查；不要把这些扩展误当成旧 FastAPI 已有的接口。

默认只绑定 `127.0.0.1:8000`，没有认证、容器或云部署配置，定位是单机工具。

## 技术栈与关键配置

- 根 `package.json`：npm workspaces（`server`、`web`）及统一启动、构建、测试、类型检查、契约对比命令；要求 Node.js `>=24`。
- 根 `package-lock.json`：workspaces 的根锁文件；`npm install` 应从仓库根执行。
- `server/package.json`：Fastify 5、`@fastify/static`、`@duckdb/node-api`；服务端通过 Node 24 的 TypeScript 类型擦除直接运行 `.ts`，没有服务端编译目录。
- `server/tsconfig.json`：NodeNext ESM、严格模式、`noUncheckedIndexedAccess`、`allowImportingTsExtensions`、`erasableSyntaxOnly`、不生成 JS。
- `web/package.json`：React、Ant Design、Day.js、KLineCharts、Vite 8、Vitest 5。
- `web/tsconfig.json`：浏览器/DOM、Bundler 模块解析、严格模式、不生成 JS。
- `web/vite.config.ts`：开发端口 5173，`/api` 代理到 `127.0.0.1:8000`；生产构建到 `web/dist`，资源 base 为 `/static/`。
- `requirements.txt`：FastAPI/Uvicorn（旧服务）、Pydantic（经 FastAPI 使用）、pandas、DuckDB、Baostock、`czsc==1.0.2` 等。没有 `pyproject.toml`、Poetry、uv 或 pytest 配置。
- `scripts/bootstrap.mjs`：`npm start` 的前置引导，按需安装 Node/Python 依赖、构建前端并检查数据文件。

Node 24 是硬要求：服务端直接使用原生 `.ts` 执行和 `node:sqlite`。Python 引导约定为 3.10+；仓库使用 `from __future__ import annotations` 和现代类型标注。

## 目录与模块分工

- `server/src/index.ts`：主进程启动顺序与退出清理；依次读配置、启动侧车、连接 DuckDB、加载名称库、创建 Fastify 应用并监听。
- `server/src/config.ts`：全部 `KLINE_*` 环境变量和默认路径。
- `server/src/app.ts`：HTTP 路由、原始请求体解析、静态文件、错误契约、数据源分派及侧车调用。
- `server/src/lib/duckdb.ts`：只读 DuckDB 查询，只取原始行；不在 JS 中重算 K 线特征。
- `server/src/lib/validate.ts`：手工复刻 Pydantic v2/FastAPI 的请求强制转换和错误形状。
- `server/src/lib/symbol.ts`：证券代码规范化，是 `backend/models.py` 的同步移植。
- `server/src/lib/names.ts`：启动时只读加载 SQLite `stock_basic`，提供名称注入和代码/名称搜索；名称库故障只降级，不拖垮请求。
- `server/src/lib/registry.ts`：Node 侧数据集注册表，只存请求元信息，不存 bars；超容量按插入顺序淘汰最旧项并通知侧车释放。
- `server/src/lib/sidecar.ts`：常驻 Python 子进程、NDJSON JSON-RPC 客户端、超时、崩溃退避重启和优雅关闭。
- `server/src/lib/errors.ts`、`logger.ts`：HTTP 错误信封和写往 stderr 的结构化日志。
- `sidecar/__main__.py`：侧车入口；业务导入前隔离 stdout，发送 `ready`，再逐行处理 RPC。
- `sidecar/protocol.py`：JSON-RPC 2.0 信封、NDJSON 帧读写、线程安全 Writer。
- `sidecar/methods.py`：`ping`、`dataset.buildFromRows`、`dataset.loadBaostock`、`dataset.release`、`chan.replay`；完整数据集按 `dataset_id` 缓存在 Python 进程内。
- `sidecar/errors.py`：Python 异常到 RPC `error.data`，再到 Node HTTP 错误的映射。
- `backend/models.py`：Pydantic 请求/Bar 模型、代码规范化、上海时区时间戳。
- `backend/providers.py`：旧服务的 DuckDB/Baostock 加载器，以及新旧服务共用的去重排序、特征计算、区间校验、warnings 和 Baostock JSON 缓存。
- `backend/chan.py`：基于 `czsc` 的无前视回放、笔/分型/中枢序列化与买卖点事件提取。
- `backend/store.py`：不可变 Dataset 和旧 FastAPI 的进程内存储；侧车也复用 Dataset 数据结构。
- `app.py`：旧 FastAPI 入口，提供 `/api/datasets`、`/api/replay` 和旧静态页面。
- `web/src/App.tsx`：React 页面组装；表单、工具栏、回放控制、读数面板和指标参数弹窗。
- `web/src/hooks/useReplayController.ts`：加载/回放状态机；用序号和 `AbortController` 取消或丢弃过期请求。
- `web/src/chart/ChartView.ts`：纯命令式 KLineChart 封装，不负责 React 渲染；管理数据截断、视窗、指标、缠论 overlay 和读数。
- `web/src/components/ChartProvider.tsx`：整个应用只创建一个 ChartView，通过 Context 和 hover 订阅共享，避免鼠标移动导致整树重渲染。
- `web/src/api/client.ts`、`web/src/types.ts`：API 调用与前后端数据形状。
- `web/src/state/`：配置和最近标的，用 `useSyncExternalStore` + localStorage，无额外状态库。
- `web/src/utils/`：表单联动、指标参数、预热根数、格式化和错误展示。
- `static/`：旧版 HTML/CSS/JavaScript 及 vendored KLineCharts；不是 Vite 源码。
- `tests/`、`server/test/`、`web/test/`：分别为 Python unittest、Node test、Vitest。
- `tools/parity.mjs`：新旧服务契约对比；`parity/out/report.json` 是生成报告。
- `scripts/bootstrap.mjs`：本地启动准备，不是 CI 或部署流水线。

## 运行时架构与数据流

### 创建数据集：`POST /api/datasets`

1. Node 从原始 Buffer 解析 JSON，校验并规范化请求。必须满足 `start <= end <= until`，代码最终形如 `600519.SH`。
2. Node 注册一个 32 位小写十六进制 `dataset_id`，再按数据源分派；失败时会删除空壳注册项。
3. **DuckDB**：Node 以只读方式查询 raw/qfq/hfq 分别对应的 `v_daily`、`v_daily_qfq`、`v_daily_hfq`，取开始日前的 warmup 和 `[start, until]` 主区间，再通过 `dataset.buildFromRows` 把原始行交给 Python。
4. **Baostock**：Node 调 `dataset.loadBaostock`，Python 在线取数。缓存默认为 `.cache/baostock`，按查询参数 SHA-256 命名，24 小时有效，原子替换写入；`refresh=true` 绕过读取并重新获取。
5. Python 统一构造 Bar、按日期去重排序、截断 warmup，并在 warmup + 主区间的连续序列上计算涨跌幅、振幅和量比。随后校验初始区间并生成 `meta.warnings`。
6. Python 保存完整数据集供后续回放；响应只返回本次数据集。Node 额外从 SQLite 注入 `meta.name`，并计算 `initial_cursor = bars 中 date <= end 的数量`。

DuckDB 仅支持股票。Baostock 支持股票、指数、ETF，但指数只能不复权，北交所不受支持；ETF 前复权会附加风险 warning。即使只打算使用 Baostock，当前 Node 启动流程仍会连接 DuckDB，因此 DuckDB 文件缺失会阻止启动。

### 回放：`POST /api/replay`

1. Node 校验 `cursor >= 1`、`3 <= min_bi_len <= 20`，并先检查注册表。
2. Python 仅取 `warmup + bars[:cursor]`，每次从头重建 CZSC，序列化已完成笔、进行中/延伸尾笔、分型、中枢和买卖点。
3. 买卖点来自 czsc 内置信号的状态切换，只保留离散事件，且事件时间不得晚于当前 cursor。
4. Python 用紧凑 JSON、`allow_nan=False` 序列化；Node **原样透传文本**，避免 JS/Python 浮点格式差异破坏字节级兼容。

不得为了“预计算”而让当前快照读取 cursor 之后的数据。现有测试会追加极端未来 K 线，并要求同一 cursor 的结构和信号完全不变。

### 其他路由与进程行为

- `GET /api/symbols?q=...&limit=...`：Node 新增接口；默认返回 20 条，limit 钳制到 1–50，`total` 不被截断。精确代码优先，其次代码前缀、名称精确、名称前缀、名称包含；在市标的排在退市标的之前。
- `GET /api/health`：仅 `KLINE_ENABLE_HEALTH=1` 时注册，报告侧车、名称条数和数据集数量。
- `/` 返回所选静态根目录的 `index.html`；`/static/` 提供资源；没有 SPA catch-all，未知路径返回 404。
- 业务错误为 `{"error":{"code","message","details"}}`；404/405 保持 Starlette 的 `{"detail":...}` 形状。API JSON 的 Content-Type 必须精确为裸 `application/json`。
- 侧车启动失败不是监听失败，服务进入受限模式；调用时返回 `SIDECAR_UNAVAILABLE`。崩溃后按 200/500/1000/2000/5000 ms 最多重启 5 次。
- 侧车重启会丢失 Python 内存中的数据集；已有 id 在后续 replay 时应变成 `410 dataset_not_found`，不能悄悄重放另一份数据。
- Node 数据集容量默认 20，`KLINE_DATASET_CACHE=0` 表示不限制；淘汰时调用 `dataset.release`。
- SIGINT/SIGTERM 会关闭 Fastify、DuckDB 和侧车；stdin EOF 也会让 Python 退出，避免孤儿进程。

### 前端状态与图表

- `ChartView` 只把 `warmup + bars[:cursor]` 交给 KLineChart；单根前进优先用增量更新，跳转/回退则重建当前可见数据。
- MA、BOLL、VOL、MACD、KDJ、RSI 都在浏览器计算，不在 Python 计算。所需 warmup 至少 500 根，或最长启用指标周期的约 3 倍；参数变长时控制器会重载数据集。
- 数据集加载和回放分别有请求序号与 AbortController；修改异步流程时必须保留过期响应隔离。
- 配置存于 localStorage `kline-render-config`，最近标的存于 `kline-render-recent`（最多 5 条）；坏 JSON 回退默认值，写入失败仍保留内存状态。
- `window.klineRender` 暴露图表、可见数据、可见区间、bar space、右侧偏移和缩放状态，供真实浏览器调试。
- 当前没有 jsdom 或浏览器 E2E 套件；手势、缩放、视窗和 canvas overlay 需要浏览器手工/脚本验证。

## 安装、启动与构建

以下命令均从仓库根执行，除非另有说明。

### 准备环境

```bash
npm install
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
```

当前默认数据路径是开发机专属路径，其他机器通常必须覆盖：

- `KLINE_DUCKDB_PATH`：默认 `/Users/admin/Library/Application Support/hithink-finance/data/market.duckdb`，必需；需包含上述三个日线视图。
- `KLINE_NAMES_DB_PATH`：默认 `/Users/admin/WorkSpace/baostock_data/data/baostock.db`，可选；需有 `stock_basic(code, code_name, type, status)`，缺失时名称为 null、搜索为空。
- `KLINE_PYTHON`：默认 `.venv/bin/python`。
- `KLINE_CACHE_DIR`：默认 `.cache/baostock`。
- `KLINE_HOST` / `KLINE_PORT`：默认 `127.0.0.1` / `8000`。
- `KLINE_WEB_DIST`：默认 `web/dist`。
- `KLINE_STATIC_MODE`：默认 `dist`；设为 `legacy` 时 Node 托管 `static/` 旧前端。
- `KLINE_DATASET_CACHE`：默认 20；0 不限制。
- `KLINE_SIDECAR_STARTUP_TIMEOUT_MS` / `KLINE_SIDECAR_TIMEOUT_MS`：默认 20000 / 45000。
- `KLINE_ENABLE_HEALTH=1`：启用健康检查。
- `KLINE_LOG_LEVEL`：`debug`、`info`、`warn`、`error`，默认 `info`。

### 当前主路径

```bash
npm start
```

`prestart` 会检查 Node 版本和依赖，按需创建/更新 `.venv`，按需重建 `web/dist`，检查 DuckDB/名称库，然后启动 Node。它会执行安装和构建，不是纯的进程启动命令。

手动开发时使用两个终端：

```bash
npm run dev:server
npm run dev:web
```

访问 Vite 的 `http://127.0.0.1:5173` 可获得前端开发体验，API 自动代理到 8000。若直接访问 Node 的 8000 端口，看到的是 `web/dist`，修改 `web/src` 后必须重新构建。`dev:server` 使用 `node --watch`，但没有自动监听 Python 文件或重建前端的完整编排。

```bash
npm run build       # 只构建 web/dist
npm run typecheck   # server + web，tsc --noEmit
```

Vite 生产资源使用 `/static/` base，不要随意改回 `/assets/`，否则与 Node 静态挂载不匹配。

### 旧 FastAPI 基线

```bash
.venv/bin/python app.py --port 8000
# 或
.venv/bin/python -m uvicorn app:app --host 127.0.0.1 --port 8000
```

旧入口只托管 `static/`，不读取 `web/dist`。它也使用 `KLINE_DUCKDB_PATH`，但没有 Node 版名称搜索和可选健康检查。

## 测试与兼容性验证

### 常规测试

```bash
.venv/bin/python -m unittest discover -s tests -v
node --test server/test/*.test.ts
npm --workspace web run test
npm run typecheck
npm run build
```

测试策略：

- Python 使用标准库 `unittest`，不是 pytest。`test_providers.py` 用 fake DuckDB/Baostock 和临时目录；`test_chan.py` 用合成 K 线检查 czsc 指纹、幂等、回退和无前视；`test_sidecar.py` 启动真实侧车子进程验证协议、stdout 隔离、错误映射和生命周期；`test_api.py` 用 FastAPI TestClient 和合成数据。
- Node 使用 `node:test` + `assert/strict`。`symbol.test.ts`、`validate.test.ts` 是纯逻辑测试；`contract.test.ts` 会启动真实侧车、打开真实 DuckDB/名称库并跑完整 HTTP 链路，不是可脱离数据运行的单元测试。名称库的独立测试在文件缺失时会 skip，但完整 contract 仍依赖实际数据内容。
- Web 使用 Vitest，当前覆盖格式化、表单联动、指标参数、预热计算、配色、错误提示和 localStorage；用内存 stub，不引入 jsdom。
- 修改 Node/Python 重复实现的代码规范化、SQL、校验或错误契约时，要同步两侧测试，并跑 parity。
- 修改回放时必须保留无前视、同 cursor 幂等、回退一致、 warmup 前缀等价、NaN/Infinity 防护等测试。
- 修改图表后除了 Vitest，还应在真实浏览器检查加载、逐根前进/回退、拖动、Ctrl+滚轮/触控板缩放、resize、指标重算、overlay 和右侧读数；可借助 `window.klineRender`。

**当前脚本问题**：根 `npm test`（以及 `server/package.json` 中的 `node --test test/`）在当前 Node v24.17.0 环境会以 `Cannot find module .../server/test` 失败，且不会继续执行 web 测试。修复脚本前，使用上面显式展开 `server/test/*.test.ts` 的命令；不要把该根命令当成已经通过的验证。

### 新旧服务契约对比

```bash
npm run parity
npm run parity -- --baostock
```

脚本在固定端口 8001 启动旧 FastAPI、8002 启动 Node（legacy 静态模式），要求 `.venv` 和真实 DuckDB 可用；名称库存在时可同时观察名称注入，缺失时 Node 会按设计降级。默认不访问 Baostock，加 `--baostock` 后会进行在线查询。输出写入被 git 忽略的 `parity/out/report.json`。运行前确认两个端口未被占用。

对比规则是有意设计的：dataset id 只验证格式；`meta.name` 是允许的新差异；dataset 数字按解析值比较；replay 原始文本逐字节比较；Pydantic 校验文案只检查必要结构；Content-Type 必须精确匹配。不要为“简化”而放松这些规则。

## 代码风格与修改约定

- 注释、docstring、UI 和错误消息主要使用中文；协议错误中的部分 Pydantic 文案保留英文。新增说明应解释时区、无前视、协议或兼容性的原因，不要复述显而易见的语句。
- TypeScript 使用 ESM、双引号、分号、显式 `.ts` 导入后缀和 `import type`；遵守严格空值/索引检查。服务端不要引入需要 Downlevel 编译的 TypeScript 运行时语法。
- Python 使用类型标注、`from __future__ import annotations`、Pydantic frozen model 和 frozen dataclass；保持 Dataset/bars 的不可变语义。
- React 负责组件和状态，KLineChart 保持命令式封装。不要把每个 crosshair 事件提升成整棵 React 树的状态更新。
- 没有 ESLint、Prettier、Black、Ruff 等配置或命令；不要声称已运行不存在的 lint。沿用最接近文件的现有格式。
- API 字段、错误码、日期/代码规范化、SQL 和响应序列化都是兼容契约。新增功能可以扩展，但不要无意改变旧字段形状、裸 JSON Content-Type 或 404/405 形式。
- `backend/models.py` 的 Shanghai 时间戳必须保留由 Python 计算的语义：中国 1986–1991 年夏令时意味着历史日期不总是简单 UTC+8，不能轻易替换成 naive JS 日期算法。
- `pct_change`、`amplitude` 是小数比值（0.01 表示 1%）；`volume_ratio` 用当日成交量除以前 5 个交易日平均成交量，不含当日，历史不足时为 null。
- 修改 sidecar 时，stdout 隔离必须发生在任何业务 import 之前；协议 stdout 只能有 NDJSON，普通日志/第三方 print 全部去 stderr。Baostock 方法在单 worker 中串行执行，Writer 的锁不能移除。
- `web/dist/`、`.venv/`、`.cache/`、`node_modules/`、`__pycache__/`、`parity/out/` 都是生成或本地产物，已被 `.gitignore` 排除。

## 安全与部署注意事项

- 默认监听回环地址，应用自身没有登录、授权或 TLS。改用 `KLINE_HOST=0.0.0.0` 会扩大访问范围，部署到共享/公网环境前需要外部访问控制；不要默认它是多租户服务。
- DuckDB 和名称 SQLite 都以只读方式打开。DuckDB 查询值使用参数绑定，复权表名来自固定映射；新增查询时保持这一约束。
- 请求体上限 1 MiB，侧车启动/调用有超时；不要在协议循环中执行不受控代码或让第三方 stdout 污染 RPC。
- Baostock 会访问外部服务，原始响应会写入本地 JSON 缓存。本地数据库路径、缓存和 localStorage 不应被当作密钥存储，也不要把个人数据文件提交进仓库。
- 名称库不可用只允许降级为 null/空搜索；DuckDB 不可用当前属于启动失败。不要混淆这两种故障策略。
- 当前没有 Dockerfile、CI 工作流、进程管理器或云平台部署清单。已实现的“部署”方式就是构建 `web/dist` 后由单个 Node 进程同时提供 API 和静态资源，并由它管理 Python 侧车；不要假设存在其他发布流程。
