(function () {
  const $ = id => document.getElementById(id);
  const SOURCE_NAMES = { duckdb: "DuckDB", baostock: "Baostock" };
  const ADJUST_NAMES = { qfq: "前复权", hfq: "后复权", raw: "不复权" };
  const INDICATOR_NAMES = { MA: "均线", BOLL: "布林线", VOL: "成交量", MACD: "MACD", KDJ: "KDJ", RSI: "RSI" };
  const VALUE_NAMES = {
    up: "上轨", mid: "中轨", dn: "下轨", dif: "DIF", dea: "DEA", macd: "MACD",
    k: "K", d: "D", j: "J", volume: "成交量", turnover: "成交额"
  };
  const DEFAULT_CONFIG = {
    indicators: { MA: true, BOLL: false, VOL: true, MACD: true, KDJ: false, RSI: false },
    chan: { bis: true, zs: true, fx: false },
    params: {
      MA: { periods: [5, 10, 20, 60] },
      BOLL: { n: 20, p: 2 },
      MACD: { fast: 12, slow: 26, signal: 9 },
      KDJ: { n: 9, m1: 3, m2: 3 },
      RSI: { n: 14 }
    }
  };

  const state = {
    dataset: null,
    datasetRequest: null,
    cursor: 0,
    appliedCursor: 0,
    snapshot: null,
    hoverIndex: null,
    datasetSequence: 0,
    replaySequence: 0,
    datasetController: null,
    replayController: null,
    sliderTimer: null,
    indicatorQueue: Promise.resolve(),
    indicatorGeneration: 0,
    lastAsset: "stock",
    config: loadConfig()
  };

  const chart = new ChartView($("chart"), index => {
    state.hoverIndex = index;
    renderReadout();
  });

  function loadConfig() {
    try {
      const saved = JSON.parse(localStorage.getItem("kline-render-config") || "null");
      if (!saved) return structuredClone(DEFAULT_CONFIG);
      return {
        indicators: { ...DEFAULT_CONFIG.indicators, ...saved.indicators },
        chan: { ...DEFAULT_CONFIG.chan, ...saved.chan },
        params: { ...DEFAULT_CONFIG.params, ...saved.params }
      };
    } catch (_) {
      return structuredClone(DEFAULT_CONFIG);
    }
  }

  function saveConfig() {
    localStorage.setItem("kline-render-config", JSON.stringify(state.config));
  }

  function setDefaultDates() {
    const today = new Date();
    const end = new Date(today);
    end.setFullYear(end.getFullYear() - 1);
    const start = new Date(end);
    start.setFullYear(start.getFullYear() - 2);
    $("start").value = toInputDate(start);
    $("end").value = toInputDate(end);
    $("until").value = toInputDate(today);
  }

  function toInputDate(value) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function updateSourceUI() {
    const source = $("source").value;
    const asset = $("asset-type");
    asset.disabled = source === "duckdb";
    if (source === "duckdb") asset.value = "stock";
    $("source-hint").textContent = source === "duckdb"
      ? "本地个股日线，直接只读查询；指数和 ETF 请切换 Baostock。"
      : "在线获取指定个股、指数或 ETF；相同查询 24 小时内使用本地缓存。";
    updateAdjustUI();
  }

  function updateAdjustUI() {
    const asset = $("asset-type").value;
    const previousAsset = state.lastAsset;
    state.lastAsset = asset;
    const adjust = $("adjust");
    if (asset === "index") {
      adjust.value = "raw";
      adjust.disabled = true;
      return;
    }
    adjust.disabled = false;
    if (asset === "etf" && previousAsset !== "etf") adjust.value = "hfq";
    if (asset === "stock" && previousAsset !== "stock") adjust.value = "qfq";
  }

  function formRequest() {
    return {
      source: $("source").value,
      symbol: $("symbol").value.trim(),
      asset_type: $("asset-type").value,
      adjust: $("adjust").value,
      start: $("start").value,
      end: $("end").value,
      until: $("until").value,
      warmup_bars: Number($("warmup-bars").value),
      refresh: $("refresh").checked
    };
  }

  async function api(url, body, signal) {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const error = payload && payload.error;
      throw new Error(error ? error.message : `请求失败（${response.status}）`);
    }
    return payload;
  }

  function showError(message) {
    const box = $("global-error");
    box.textContent = message;
    box.hidden = !message;
  }

  function setDatasetLoading(loading) {
    $("load-button").disabled = loading;
    $("load-button").textContent = loading ? "正在加载…" : "加载图表";
    $("chart-loading").hidden = !loading;
    document.querySelectorAll("[data-indicator], [data-chan]").forEach(input => { input.disabled = loading; });
    $("indicator-dialog-button").disabled = loading || !state.dataset;
    $("reset-view").disabled = loading || !state.dataset;
    ["replay-slider", "first-button", "prev-button", "next-button", "last-button", "reset-replay"]
      .forEach(id => { $(id).disabled = loading || !state.dataset; });
    if (!loading && state.dataset) updateReplayControls();
  }

  async function loadDataset(preserveDate) {
    const request = formRequest();
    if (!request.symbol) {
      showError("请输入证券代码。");
      return;
    }
    const requiredWarmup = requiredWarmupBars();
    if (requiredWarmup > request.warmup_bars) {
      request.warmup_bars = requiredWarmup;
      $("warmup-bars").value = String(requiredWarmup);
    }
    const sequence = ++state.datasetSequence;
    if (state.datasetController) state.datasetController.abort();
    if (state.replayController) state.replayController.abort();
    state.replaySequence += 1;
    state.datasetController = new AbortController();
    setDatasetLoading(true);
    showError("");
    try {
      const dataset = await api("/api/datasets", request, state.datasetController.signal);
      if (sequence !== state.datasetSequence) return;
      if (!dataset.bars.length || dataset.initial_cursor < 1) throw new Error("初始区间内没有交易日，请调整日期。");
      state.dataset = dataset;
      state.datasetRequest = request;
      $("chart-empty").hidden = true;
      state.snapshot = null;
      state.hoverIndex = null;
      state.cursor = dataset.initial_cursor;
      state.appliedCursor = dataset.initial_cursor;
      await chart.setDataset(dataset);
      if (sequence !== state.datasetSequence) return;
      await chart.applyIndicators(state.config);
      if (sequence !== state.datasetSequence) return;
      chart.resetView();
      chart.renderStructure(null, state.config.chan);
      renderReadout();
      clearAndMetric($("chan-readout"), [["状态", "正在计算当前时点结构"]]);
      $("replay-slider").max = String(dataset.max_cursor);
      renderDatasetMeta();
      enableChartControls();
      addRecent(request);
      const target = preserveDate ? cursorForDate(dataset, preserveDate) : dataset.initial_cursor;
      await goTo(target, { skipRender: target === state.appliedCursor });
    } catch (error) {
      if (error.name !== "AbortError" && sequence === state.datasetSequence) showError(error.message);
    } finally {
      if (sequence === state.datasetSequence) setDatasetLoading(false);
    }
  }

  function cursorForDate(dataset, date) {
    let cursor = 0;
    dataset.bars.forEach((bar, index) => {
      if (bar.date <= date) cursor = index + 1;
    });
    return Math.max(1, cursor || dataset.initial_cursor);
  }

  function renderDatasetMeta() {
    const dataset = state.dataset;
    const meta = dataset.meta;
    const title = meta.name ? `${meta.name} ${meta.symbol}` : meta.symbol;
    $("symbol-title").textContent = `${title} · 日线`;
    const lastDate = dataset.bars.length ? dataset.bars[dataset.bars.length - 1].date : "—";
    let summary = `初始 ${dataset.bars[0].date} 起 · 可回放至 ${lastDate} · 预热 ${meta.warmup_actual} 根`;
    if (chart.viewLimited) summary += " · 初始区间较宽，当前屏幕仅显示末端，可缩小查看完整区间";
    $("dataset-summary").textContent = summary;
    $("source-badge").textContent = SOURCE_NAMES[meta.source] || meta.source;
    $("adjust-badge").textContent = `${ADJUST_NAMES[meta.adjust] || meta.adjust} · ${assetName(meta.asset_type)}`;
    const warnings = $("warnings");
    warnings.replaceChildren();
    (meta.warnings || []).forEach(text => {
      const item = document.createElement("div");
      item.textContent = `注意：${text}`;
      warnings.appendChild(item);
    });
  }

  function assetName(asset) {
    return { stock: "个股", index: "指数", etf: "ETF" }[asset] || asset;
  }

  function enableChartControls() {
    ["indicator-dialog-button", "reset-view", "replay-slider"].forEach(id => { $(id).disabled = false; });
  }

  async function goTo(target, options = {}) {
    if (!state.dataset) return;
    const max = state.dataset.max_cursor;
    const cursor = Math.max(1, Math.min(max, Number(target)));
    const previousApplied = state.appliedCursor;
    state.cursor = cursor;
    updateReplayControls();
    const sequence = ++state.replaySequence;
    if (state.replayController) state.replayController.abort();
    state.replayController = new AbortController();
    $("next-button").setAttribute("aria-busy", "true");
    $("readout-mode").textContent = "正在计算";
    try {
      const snapshot = await api("/api/replay", {
        dataset_id: state.dataset.dataset_id,
        cursor,
        min_bi_len: Number($("min-bi-len").value)
      }, state.replayController.signal);
      if (sequence !== state.replaySequence) return;
      if (!options.skipRender) {
        await chart.renderCursor(cursor, !options.forceRedraw && cursor === previousApplied + 1);
        if (sequence !== state.replaySequence) return;
      }
      state.appliedCursor = cursor;
      state.snapshot = snapshot;
      state.hoverIndex = null;
      chart.renderStructure(snapshot, state.config.chan);
      updateReplayControls();
      renderReadout();
      renderChanReadout();
      showError("");
    } catch (error) {
      if (error.name !== "AbortError" && sequence === state.replaySequence) {
        state.cursor = previousApplied;
        updateReplayControls();
        renderReadout();
        showError(`回放定位失败：${error.message}`);
      }
    } finally {
      if (sequence === state.replaySequence) $("next-button").removeAttribute("aria-busy");
    }
  }

  function updateReplayControls() {
    if (!state.dataset) return;
    const cursor = state.cursor;
    const max = state.dataset.max_cursor;
    const bar = state.dataset.bars[cursor - 1];
    $("cursor-date").textContent = bar ? bar.date : "—";
    $("cursor-progress").textContent = `${cursor} / ${max}`;
    $("replay-slider").value = String(cursor);
    $("first-button").disabled = cursor <= 1;
    $("prev-button").disabled = cursor <= 1;
    $("next-button").disabled = cursor >= max;
    $("last-button").disabled = cursor >= max;
    $("reset-replay").disabled = cursor === state.dataset.initial_cursor;
  }

  function addRecent(request) {
    const key = `${request.source}:${request.symbol.toUpperCase()}`;
    const recent = getRecent().filter(item => item.key !== key);
    recent.unshift({ key, symbol: request.symbol.toUpperCase(), source: request.source, asset_type: request.asset_type });
    localStorage.setItem("kline-render-recent", JSON.stringify(recent.slice(0, 5)));
    renderRecent();
  }

  function getRecent() {
    try {
      const value = JSON.parse(localStorage.getItem("kline-render-recent") || "[]");
      return Array.isArray(value) ? value : [];
    } catch (_) { return []; }
  }

  function renderRecent() {
    const container = $("recent-list");
    container.replaceChildren();
    getRecent().forEach(item => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "secondary";
      button.textContent = item.symbol;
      button.title = `${SOURCE_NAMES[item.source] || item.source} · ${assetName(item.asset_type)}`;
      button.addEventListener("click", () => {
        $("source").value = item.source;
        updateSourceUI();
        $("asset-type").value = item.asset_type;
        $("symbol").value = item.symbol;
        updateAdjustUI();
        loadDataset();
      });
      container.appendChild(button);
    });
  }

  function clearAndMetric(container, rows) {
    container.replaceChildren();
    rows.forEach(([label, value, className]) => {
      const wrapper = document.createElement("div");
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      dt.textContent = label;
      dd.textContent = value;
      if (className) dd.className = className;
      wrapper.append(dt, dd);
      container.appendChild(wrapper);
    });
  }

  function renderReadout() {
    const readout = chart.getReadout(state.hoverIndex);
    if (!readout) return;
    const bar = readout.bar;
    $("readout-date").textContent = bar.date;
    $("readout-mode").textContent = readout.hovering ? "十字光标" : "跟随回放";
    const changeClass = bar.pct_change > 0 ? "up" : bar.pct_change < 0 ? "down" : "";
    clearAndMetric($("ohlcv-readout"), [
      ["开盘", formatPrice(bar.open)], ["最高", formatPrice(bar.high)],
      ["最低", formatPrice(bar.low)], ["收盘", formatPrice(bar.close)],
      ["涨跌幅", formatPercent(bar.pct_change), changeClass], ["振幅", formatPercent(bar.amplitude)],
      ["成交量", formatAmount(bar.volume)], ["成交额", formatAmount(bar.amount)]
    ]);
    const container = $("indicator-readout");
    container.replaceChildren();
    readout.indicators.forEach(indicator => {
      const group = document.createElement("section");
      group.className = "indicator-group";
      const heading = document.createElement("h4");
      heading.textContent = indicator.params.length
        ? `${INDICATOR_NAMES[indicator.name]}(${indicator.params.join(",")})`
        : INDICATOR_NAMES[indicator.name];
      const values = document.createElement("div");
      values.className = "indicator-values";
      const entries = Object.entries(indicator.values).filter(([, value]) => typeof value === "number" && Number.isFinite(value));
      if (!entries.length) {
        const span = document.createElement("span");
        span.className = "muted";
        span.textContent = "当前周期历史不足";
        values.appendChild(span);
      } else {
        entries.forEach(([key, value]) => {
          const label = document.createElement("span");
          const number = document.createElement("span");
          label.textContent = indicatorValueName(indicator, key);
          number.textContent = formatPrice(value);
          values.append(label, number);
        });
      }
      group.append(heading, values);
      container.appendChild(group);
    });
    if (!readout.indicators.length) {
      const text = document.createElement("p");
      text.className = "muted";
      text.textContent = "尚未启用指标。";
      container.appendChild(text);
    }
  }

  function indicatorValueName(indicator, key) {
    if (VALUE_NAMES[key]) return VALUE_NAMES[key];
    const ma = key.match(/^ma(\d+)$/i);
    if (ma) {
      const period = indicator.params[Number(ma[1]) - 1] || ma[1];
      return indicator.name === "VOL" ? `均量${period}` : `均线${period}`;
    }
    const rsi = key.match(/^rsi(\d+)$/i);
    if (rsi) return `RSI${indicator.params[Number(rsi[1]) - 1] || rsi[1]}`;
    return key.toUpperCase();
  }

  function renderChanReadout() {
    const snapshot = state.snapshot;
    if (!snapshot) return;
    const confirmed = snapshot.confirmed_bis || [];
    const active = snapshot.active_bi;
    const zones = snapshot.zs || [];
    const lastBi = confirmed[confirmed.length - 1];
    const lastZone = zones[zones.length - 1];
    clearAndMetric($("chan-readout"), [
      ["已完成笔", `${confirmed.length} 笔`],
      ["尾笔状态", active ? (active.extended ? "延伸中" : "未确认") : "无进行中尾笔"],
      ["尾笔方向", active ? directionName(active.direction) : "—"],
      ["最近完成笔", lastBi ? `${directionName(lastBi.direction)} · ${lastBi.end_date || formatTimestamp(lastBi.end_timestamp)}` : "—"],
      ["中枢数量", `${zones.length} 个`],
      ["最近中枢", lastZone ? `${formatPrice(lastZone.zd)} ~ ${formatPrice(lastZone.zg)}` : "—"],
      ["笔最小长度", String($("min-bi-len").value)],
      ["结构口径", "czsc 1.0.2"]
    ]);
  }

  function directionName(direction) {
    return direction === "Up" ? "向上" : direction === "Down" ? "向下" : direction;
  }

  function formatTimestamp(timestamp) {
    if (!timestamp) return "—";
    return new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(timestamp));
  }

  function formatPrice(value) {
    return typeof value === "number" && Number.isFinite(value)
      ? value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 4 })
      : "—";
  }

  function formatPercent(value) {
    return typeof value === "number" && Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : "—";
  }

  function formatAmount(value) {
    if (typeof value !== "number" || !Number.isFinite(value)) return "—";
    if (Math.abs(value) >= 1e8) return `${(value / 1e8).toFixed(2)} 亿`;
    if (Math.abs(value) >= 1e4) return `${(value / 1e4).toFixed(2)} 万`;
    return value.toLocaleString("zh-CN", { maximumFractionDigits: 0 });
  }

  function syncConfigFromControls() {
    document.querySelectorAll("[data-indicator]").forEach(input => {
      state.config.indicators[input.dataset.indicator] = input.checked;
    });
    document.querySelectorAll("[data-chan]").forEach(input => {
      state.config.chan[input.dataset.chan] = input.checked;
    });
  }

  function syncControlsFromConfig() {
    document.querySelectorAll("[data-indicator]").forEach(input => {
      input.checked = Boolean(state.config.indicators[input.dataset.indicator]);
    });
    document.querySelectorAll("[data-chan]").forEach(input => {
      input.checked = Boolean(state.config.chan[input.dataset.chan]);
    });
  }

  function openIndicatorDialog() {
    const p = state.config.params;
    $("param-ma").value = p.MA.periods.join(",");
    $("param-boll-n").value = p.BOLL.n;
    $("param-boll-p").value = p.BOLL.p;
    $("param-macd-fast").value = p.MACD.fast;
    $("param-macd-slow").value = p.MACD.slow;
    $("param-macd-signal").value = p.MACD.signal;
    $("param-kdj-n").value = p.KDJ.n;
    $("param-kdj-m1").value = p.KDJ.m1;
    $("param-kdj-m2").value = p.KDJ.m2;
    $("param-rsi-n").value = p.RSI.n;
    $("parameter-error").hidden = true;
    $("indicator-dialog").showModal();
  }

  async function saveIndicatorParams(event) {
    event.preventDefault();
    try {
      const periods = $("param-ma").value.split(/[,，\s]+/).filter(Boolean).map(Number);
      if (!periods.length || periods.some(n => !Number.isInteger(n) || n < 2 || n > 500)) throw new Error("均线周期需为 2–500 的整数。");
      const next = {
        MA: { periods: [...new Set(periods)].sort((a, b) => a - b) },
        BOLL: { n: Number($("param-boll-n").value), p: Number($("param-boll-p").value) },
        MACD: { fast: Number($("param-macd-fast").value), slow: Number($("param-macd-slow").value), signal: Number($("param-macd-signal").value) },
        KDJ: { n: Number($("param-kdj-n").value), m1: Number($("param-kdj-m1").value), m2: Number($("param-kdj-m2").value) },
        RSI: { n: Number($("param-rsi-n").value) }
      };
      if (next.MACD.fast >= next.MACD.slow) throw new Error("MACD 快线周期必须小于慢线周期。");
      Object.values(next).forEach(params => {
        Object.entries(params).forEach(([key, value]) => {
          if (key !== "periods" && (!Number.isFinite(value) || value <= 0)) throw new Error("指标参数必须为正数。");
        });
      });
      state.config.params = next;
      saveConfig();
      $("indicator-dialog").close();
      await queueIndicatorUpdate();
    } catch (error) {
      if ($("indicator-dialog").open) {
        const box = $("parameter-error");
        box.textContent = error.message;
        box.hidden = false;
      } else {
        showError(`指标设置失败：${error.message}`);
      }
    }
  }

  function queueIndicatorUpdate() {
    const generation = ++state.indicatorGeneration;
    state.indicatorQueue = state.indicatorQueue
      .catch(() => {})
      .then(() => (generation === state.indicatorGeneration ? applyOrReloadIndicators() : undefined));
    return state.indicatorQueue;
  }

  async function applyOrReloadIndicators() {
    if (!state.dataset) return;
    const datasetId = state.dataset.dataset_id;
    const currentCursor = state.appliedCursor || state.cursor;
    const currentDate = state.dataset.bars[currentCursor - 1].date;
    const requiredWarmup = requiredWarmupBars();
    if (requiredWarmup > Number(state.datasetRequest.warmup_bars)) {
      $("warmup-bars").value = String(requiredWarmup);
      await loadDataset(currentDate);
    } else {
      await chart.applyIndicators(state.config);
      if (!state.dataset || state.dataset.dataset_id !== datasetId) return;
      renderReadout();
    }
  }

  function requiredWarmupBars() {
    let longest = 60;
    Object.entries(state.config.indicators).forEach(([name, enabled]) => {
      if (!enabled) return;
      const params = state.config.params[name];
      if (!params) return;
      const values = name === "MA" ? params.periods : Object.values(params);
      longest = Math.max(longest, ...values.filter(value => typeof value === "number"));
    });
    return Math.max(500, Math.ceil((longest * 3) / 10) * 10);
  }

  function bindEvents() {
    $("source").addEventListener("change", updateSourceUI);
    $("asset-type").addEventListener("change", updateAdjustUI);
    $("dataset-form").addEventListener("submit", event => { event.preventDefault(); loadDataset(); });
    $("first-button").addEventListener("click", () => goTo(1));
    $("prev-button").addEventListener("click", () => goTo(state.cursor - 1));
    $("next-button").addEventListener("click", () => goTo(state.cursor + 1));
    $("last-button").addEventListener("click", () => goTo(state.dataset.max_cursor));
    $("reset-replay").addEventListener("click", () => goTo(state.dataset.initial_cursor, { forceRedraw: true }));
    $("reset-view").addEventListener("click", () => {
      chart.resetView();
      renderDatasetMeta();
    });
    $("replay-slider").addEventListener("input", event => {
      state.cursor = Number(event.target.value);
      updateReplayControls();
      clearTimeout(state.sliderTimer);
      state.sliderTimer = setTimeout(() => goTo(state.cursor), 70);
    });
    $("replay-slider").addEventListener("change", () => {
      clearTimeout(state.sliderTimer);
      goTo(state.cursor);
    });
    $("min-bi-len").addEventListener("change", () => { if (state.dataset) goTo(state.cursor, { forceRedraw: true }); });
    document.querySelectorAll("[data-indicator]").forEach(input => input.addEventListener("change", async () => {
      syncConfigFromControls();
      saveConfig();
      try {
        await queueIndicatorUpdate();
      } catch (error) {
        console.error(error);
        showError(`指标设置失败：${error.message}`);
      }
    }));
    document.querySelectorAll("[data-chan]").forEach(input => input.addEventListener("change", () => {
      syncConfigFromControls();
      saveConfig();
      chart.renderStructure(state.snapshot, state.config.chan);
    }));
    $("indicator-dialog-button").addEventListener("click", openIndicatorDialog);
    $("indicator-form").addEventListener("submit", saveIndicatorParams);
    $("close-indicator-dialog").addEventListener("click", () => $("indicator-dialog").close());
    $("cancel-indicator").addEventListener("click", () => $("indicator-dialog").close());
    document.addEventListener("keydown", event => {
      if (!state.dataset || ["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement.tagName) || $("indicator-dialog").open) return;
      const step = event.shiftKey ? 10 : 1;
      if (event.key === "ArrowRight") { event.preventDefault(); goTo(state.cursor + step); }
      if (event.key === "ArrowLeft") { event.preventDefault(); goTo(state.cursor - step); }
      if (event.key === "Home") { event.preventDefault(); goTo(1); }
      if (event.key === "End") { event.preventDefault(); goTo(state.dataset.max_cursor); }
    });
  }

  setDefaultDates();
  updateSourceUI();
  syncControlsFromConfig();
  bindEvents();
  renderRecent();

  window.klineRender = Object.freeze({
    get dataset() { return state.dataset; },
    get cursor() { return state.appliedCursor; },
    get snapshot() { return state.snapshot; },
    getVisibleBars: () => chart.chart.getDataList(),
    getVisibleRange: () => chart.chart.getVisibleRange(),
    getBarSpace: () => chart.chart.getBarSpace(),
    getRightOffset: () => chart.chart.getOffsetRightDistance(),
    getIndicators: () => chart.chart.getIndicatorByPaneId(),
    getPaneSizes: () => ({
      root: chart.chart.getSize("candle_pane", "root"),
      main: chart.chart.getSize("candle_pane", "main"),
      axis: chart.chart.getSize("candle_pane", "yAxis")
    })
  });
})();
