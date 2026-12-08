/** 前后端共享的数据形状（与 Node 服务端 / Python 侧车的契约一致）。 */

export type Source = "duckdb" | "baostock";
export type AssetType = "stock" | "index" | "etf";
export type Adjust = "raw" | "qfq" | "hfq";
export type IndicatorName = "MA" | "BOLL" | "VOL" | "MACD" | "KDJ" | "RSI";
export type ChanKey = "bis" | "zs" | "fx" | "signals";

export interface Bar {
  date: string;
  /** 上海时区当日零点的 Unix 毫秒，由服务端根据 date 计算。 */
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  amount: number;
  /** 比值而非百分数（0.01 = +1%），首根或前收为 0 时为 null。 */
  pct_change: number | null;
  amplitude: number | null;
  /** 收盘口径量比：当日成交量 / 前 5 个交易日平均成交量；不足 5 根时为 null。 */
  volume_ratio: number | null;
}

export interface DatasetMeta {
  source: Source;
  symbol: string;
  /** 股票名称；未收录（如北交所代码）时为 null。 */
  name: string | null;
  asset_type: AssetType;
  adjust: Adjust;
  warmup_actual: number;
  warnings: string[];
}

export interface Dataset {
  dataset_id: string;
  meta: DatasetMeta;
  warmup: Bar[];
  bars: Bar[];
  /** 日期 <= end 的 bar 数量。 */
  initial_cursor: number;
  max_cursor: number;
}

/** 证券搜索命中项（GET /api/symbols）。 */
export interface SymbolEntry {
  symbol: string;
  code: string;
  name: string;
  asset_type: AssetType;
  status: "listed" | "delisted";
}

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

export interface Bi {
  start_timestamp: number;
  end_timestamp: number;
  start_value: number;
  end_value: number;
  direction: "Up" | "Down";
}

export interface ActiveBi extends Bi {
  confirmed: false;
  extended: boolean;
}

export interface Fractal {
  timestamp: number;
  value: number;
  mark: "顶" | "底";
}

export interface Zone {
  sdt: number;
  edt: number;
  start_timestamp: number;
  end_timestamp: number;
  zg: number;
  zd: number;
  gg: number;
  dd: number;
}

/** czsc 信号库输出的一/二/三类买卖点（已按状态段折叠成单个事件）。 */
export interface BsSignal {
  timestamp: number;
  date: string;
  kind: "buy" | "sell";
  /** 一买、二买、三买、一卖、二卖、三卖。 */
  label: string;
  /** 买点取当日最低价、卖点取当日最高价，作为标记锚点。 */
  price: number;
  /** 原始信号列名，便于排查。 */
  signal: string;
}

export interface Snapshot {
  cursor: number;
  date: string;
  bar: Bar;
  confirmed_bis: Bi[];
  active_bi: ActiveBi | null;
  fractals: Fractal[];
  zs: Zone[];
  /** 只包含当前 cursor 及之前的事件，不含未来数据。 */
  signals: BsSignal[];
}

export interface IndicatorParams {
  MA: { periods: number[] };
  BOLL: { n: number; p: number };
  MACD: { fast: number; slow: number; signal: number };
  KDJ: { n: number; m1: number; m2: number };
  RSI: { n: number };
}

/** 策略参数声明（GET /api/strategies）。 */
export interface StrategyParamSpec {
  name: string;
  label: string;
  default: number;
  min: number;
  max: number;
  step: number;
  kind: "int" | "float";
}

export interface StrategyMeta {
  id: string;
  name: string;
  params: StrategyParamSpec[];
}

export interface StrategyConfig {
  enabled: boolean;
  params: Record<string, number>;
}

/** 非缠论策略的买卖点快照（POST /api/strategy/replay）。 */
export interface StrategySnapshot {
  strategy: string;
  cursor: number;
  date: string;
  signals: BsSignal[];
}

export interface ChartConfig {
  indicators: Record<IndicatorName, boolean>;
  chan: Record<ChanKey, boolean>;
  params: IndicatorParams;
  /** 策略 id → 开关与参数；未收录的策略视为关闭。 */
  strategies: Record<string, StrategyConfig>;
}

export interface IndicatorReadout {
  name: IndicatorName;
  params: number[];
  values: Record<string, number | undefined>;
}

export interface Readout {
  bar: Bar;
  index: number;
  /** true 表示读数来自十字光标而非回放位置。 */
  hovering: boolean;
  indicators: IndicatorReadout[];
}
