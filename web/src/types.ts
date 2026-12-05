/** 前后端共享的数据形状（与 Node 服务端 / Python 侧车的契约一致）。 */

export type Source = "duckdb" | "baostock";
export type AssetType = "stock" | "index" | "etf";
export type Adjust = "raw" | "qfq" | "hfq";
export type IndicatorName = "MA" | "BOLL" | "VOL" | "MACD" | "KDJ" | "RSI";
export type ChanKey = "bis" | "zs" | "fx";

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

export interface Snapshot {
  cursor: number;
  date: string;
  bar: Bar;
  confirmed_bis: Bi[];
  active_bi: ActiveBi | null;
  fractals: Fractal[];
  zs: Zone[];
}

export interface IndicatorParams {
  MA: { periods: number[] };
  BOLL: { n: number; p: number };
  MACD: { fast: number; slow: number; signal: number };
  KDJ: { n: number; m1: number; m2: number };
  RSI: { n: number };
}

export interface ChartConfig {
  indicators: Record<IndicatorName, boolean>;
  chan: Record<ChanKey, boolean>;
  params: IndicatorParams;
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
