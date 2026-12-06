#!/usr/bin/env node
/**
 * `npm start` 的前置准备：缺什么补什么，已就绪时只做几次 stat，几乎不耗时。
 *
 * 1. Node >= 24
 * 2. node_modules 缺失或 lockfile 更新 → npm install
 * 3. .venv 缺失 / 依赖不全 / requirements.txt 更新 → 建 venv + pip install
 * 4. web/dist 缺失或前端源码更新 → npm run build
 * 5. 数据文件检查（DuckDB 缺失直接报错，名称库缺失只警告）
 */

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB = path.join(ROOT, "web");

function say(message) {
  process.stdout.write(`[准备] ${message}\n`);
}

function die(message) {
  process.stderr.write(`\n[准备] ${message}\n`);
  process.exit(1);
}

function run(command, args, { quiet = false } = {}) {
  say(`$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit",
    encoding: "utf8",
  });
  if (result.error) die(`无法执行 ${command}：${result.error.message}`);
  if (result.status !== 0) {
    if (quiet) process.stderr.write(`${result.stdout ?? ""}${result.stderr ?? ""}`);
    die(`命令失败（退出码 ${result.status}）：${command} ${args.join(" ")}`);
  }
}

// ── 1. Node 版本（服务端用 node:sqlite 与原生执行 .ts）────────────────────
const nodeMajor = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
if (nodeMajor < 24) {
  die(`需要 Node.js >= 24，当前是 v${process.versions.node}。`);
}

// ── 2. Node 依赖 ────────────────────────────────────────────────────────
// npm workspaces 会把依赖提升到根，也可能因版本冲突留在各 workspace 下，三处都要看
const MODULE_ROOTS = [ROOT, path.join(ROOT, "server"), path.join(ROOT, "web")];
function modulePresent(name) {
  return MODULE_ROOTS.some((dir) => existsSync(path.join(dir, "node_modules", name, "package.json")));
}
const REQUIRED_MODULES = ["fastify", "@fastify/static", "@duckdb/node-api", "react", "antd", "klinecharts", "vite"];
const modulesPresent = REQUIRED_MODULES.every(modulePresent);
const lockPath = path.join(ROOT, "package-lock.json");
const installedLockPath = path.join(ROOT, "node_modules", ".package-lock.json");
const lockFresh =
  existsSync(lockPath) &&
  existsSync(installedLockPath) &&
  statSync(lockPath).mtimeMs <= statSync(installedLockPath).mtimeMs;

if (!modulesPresent || !lockFresh) {
  run("npm", ["install", "--no-audit", "--no-fund"]);
} else {
  say("Node 依赖已就绪");
}

// ── 3. Python 侧车虚拟环境 ──────────────────────────────────────────────
const defaultPython = path.join(ROOT, ".venv", "bin", "python");
const requirementsPath = path.join(ROOT, "requirements.txt");
const stampPath = path.join(ROOT, ".venv", ".requirements.stamp");

function pythonReady(python) {
  const probe = spawnSync(python, ["-c", "import czsc, baostock, pydantic"], { stdio: "ignore" });
  return !probe.error && probe.status === 0;
}

function findSystemPython() {
  for (const candidate of ["python3", "python"]) {
    const probe = spawnSync(candidate, ["-c", "import sys"], { stdio: "ignore" });
    if (!probe.error && probe.status === 0) return candidate;
  }
  return null;
}

let venvPython = defaultPython;
const configuredPython = process.env.KLINE_PYTHON;
if (configuredPython && path.resolve(configuredPython) !== path.resolve(defaultPython)) {
  venvPython = configuredPython;
  if (!existsSync(venvPython)) {
    die(`KLINE_PYTHON 指向的解释器不存在：${venvPython}`);
  }
}

if (venvPython === defaultPython && !existsSync(venvPython)) {
  const systemPython = findSystemPython();
  if (!systemPython) die("找不到可用的 python3，请先安装 Python 3.10+。");
  run(systemPython, ["-m", "venv", path.join(ROOT, ".venv")]);
}

const requirementsFresh =
  existsSync(stampPath) && statSync(requirementsPath).mtimeMs <= statSync(stampPath).mtimeMs;
if (!pythonReady(venvPython) || !requirementsFresh) {
  run(venvPython, ["-m", "pip", "install", "--disable-pip-version-check", "-r", requirementsPath]);
  if (!pythonReady(venvPython)) die("Python 依赖仍不完整，请检查 requirements.txt 与网络。");
  writeFileSync(stampPath, `${new Date().toISOString()}\n`);
} else {
  say("Python 侧车依赖已就绪");
}

// ── 4. 前端构建产物 ─────────────────────────────────────────────────────
function newestMtime(target) {
  const stat = statSync(target);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = 0;
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    newest = Math.max(newest, newestMtime(path.join(target, entry.name)));
  }
  return newest;
}

const distIndex = path.join(WEB, "dist", "index.html");
const webInputs = [
  path.join(WEB, "src"),
  path.join(WEB, "index.html"),
  path.join(WEB, "vite.config.ts"),
  path.join(WEB, "package.json"),
  path.join(WEB, "tsconfig.json"),
].filter((target) => existsSync(target));
const newestInput = Math.max(0, ...webInputs.map(newestMtime));

if (!existsSync(distIndex) || newestInput > statSync(distIndex).mtimeMs) {
  run("npm", ["run", "build"]);
} else {
  say("前端产物已是最新");
}

// ── 5. 数据文件（与服务端同一份默认路径）──────────────────────────────
const { loadConfig } = await import(pathToFileURL(path.join(ROOT, "server", "src", "config.ts")).href);
const config = loadConfig();
if (!existsSync(config.duckdbPath)) {
  die(
    `找不到 DuckDB 数据库：${config.duckdbPath}\n` +
      "请设置环境变量 KLINE_DUCKDB_PATH 指向 market.duckdb 后重试。",
  );
}
if (!existsSync(config.namesDbPath)) {
  say(`警告：名称库不存在（${config.namesDbPath}），图表将不显示股票名称。可用 KLINE_NAMES_DB_PATH 指定。`);
}

say("准备完成，启动服务…");
