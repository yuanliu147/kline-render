(function () {
  const GROUP_ID = "chan-replay";
  const MAIN_PANE = "candle_pane";
  const SUB_PANES = ["VOL", "MACD", "KDJ", "RSI"].map(name => `pane-${name}`);

  klinecharts.registerOverlay({
    name: "chanZs",
    totalStep: 3,
    lock: true,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures({ coordinates }) {
      if (coordinates.length < 2) return [];
      const left = Math.min(coordinates[0].x, coordinates[1].x);
      const top = Math.min(coordinates[0].y, coordinates[1].y);
      return [{
        type: "rect",
        attrs: {
          x: left,
          y: top,
          width: Math.abs(coordinates[1].x - coordinates[0].x),
          height: Math.abs(coordinates[1].y - coordinates[0].y)
        },
        styles: {
          style: "stroke_fill",
          color: "rgba(245, 158, 11, 0.09)",
          borderColor: "rgba(251, 191, 36, 0.72)",
          borderSize: 1
        },
        ignoreEvent: true
      }];
    }
  });

  klinecharts.registerOverlay({
    name: "chanFractal",
    totalStep: 2,
    lock: true,
    needDefaultPointFigure: false,
    needDefaultXAxisFigure: false,
    needDefaultYAxisFigure: false,
    createPointFigures({ coordinates, overlay }) {
      if (!coordinates.length) return [];
      const isTop = overlay.extendData.mark === "顶";
      return [{
        type: "text",
        attrs: {
          x: coordinates[0].x,
          y: coordinates[0].y + (isTop ? -8 : 8),
          text: isTop ? "顶" : "底",
          align: "center",
          baseline: isTop ? "bottom" : "top"
        },
        styles: { color: isTop ? "#ff9c91" : "#64d8ae", size: 11, weight: "600" },
        ignoreEvent: true
      }];
    }
  });

  class ChartView {
    constructor(element, onHover) {
      this.element = element;
      this.onHover = onHover;
      this.dataset = null;
      this.chartData = [];
      this.cursor = 0;
      this.snapshot = null;
      this.config = null;
      this.pinchDistance = null;
      this.chart = klinecharts.init(element, { timezone: "Asia/Shanghai", locale: "zh-CN" });
      this.chart.setStyles(this.chartStyles());
      this.chart.setOffsetRightDistance(0);
      this.chart.setRightMinVisibleBarCount(2);
      this.chart.setLeftMinVisibleBarCount(2);
      this.chart.setZoomEnabled(false);
      this.chart.setScrollEnabled(true);
      this.chart.subscribeAction("onCrosshairChange", data => {
        const index = data && Number.isInteger(data.dataIndex) ? data.dataIndex : null;
        this.onHover(index);
      });
      this.bindGestures();
      this.resizeObserver = new ResizeObserver(() => this.chart.resize());
      this.resizeObserver.observe(element);
    }

    chartStyles() {
      return {
        grid: {
          horizontal: { color: "#223047" },
          vertical: { color: "#223047" }
        },
        candle: {
          bar: {
            upColor: "#d95858", downColor: "#24a779", noChangeColor: "#94a3b8",
            upBorderColor: "#ff7474", downBorderColor: "#42c99a", noChangeBorderColor: "#94a3b8",
            upWickColor: "#ff7474", downWickColor: "#42c99a", noChangeWickColor: "#94a3b8"
          },
          priceMark: {
            last: {
              upColor: "#d95858", downColor: "#24a779", noChangeColor: "#94a3b8",
              text: { color: "#ffffff", size: 11 }
            }
          },
          tooltip: {
            showRule: "none"
          }
        },
        xAxis: {
          axisLine: { color: "#35445c" },
          tickText: { color: "#8e9db2", size: 11 }
        },
        yAxis: {
          position: "left",
          axisLine: { color: "#35445c" },
          tickText: { color: "#8e9db2", size: 11 }
        },
        separator: { color: "#2b3a52" },
        crosshair: {
          horizontal: {
            line: { color: "#8b98ab", style: "dashed" },
            text: { backgroundColor: "#33445d", color: "#f8fafc" }
          },
          vertical: {
            line: { color: "#8b98ab", style: "dashed" },
            text: { backgroundColor: "#33445d", color: "#f8fafc" }
          }
        },
        indicator: {
          lastValueMark: { show: false },
          tooltip: { showRule: "none" }
        }
      };
    }

    bindGestures() {
      this.element.addEventListener("wheel", event => {
        if (event.ctrlKey || event.metaKey) {
          event.preventDefault();
          const rect = this.element.getBoundingClientRect();
          this.chart.zoomAtCoordinate(event.deltaY < 0 ? 1.12 : 0.89, {
            x: event.clientX - rect.left,
            y: event.clientY - rect.top
          }, 0);
        } else if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
          event.preventDefault();
          this.chart.scrollByDistance(event.deltaX, 0);
        }
      }, { passive: false });

      this.element.addEventListener("dblclick", event => {
        event.preventDefault();
        const rect = this.element.getBoundingClientRect();
        this.chart.zoomAtCoordinate(1.35, {
          x: event.clientX - rect.left,
          y: event.clientY - rect.top
        }, 120);
      });

      this.element.addEventListener("touchstart", event => {
        if (event.touches.length === 2) {
          this.pinchDistance = this.touchDistance(event.touches);
        }
      }, { passive: true });
      this.element.addEventListener("touchmove", event => {
        if (event.touches.length !== 2 || !this.pinchDistance) return;
        event.preventDefault();
        const nextDistance = this.touchDistance(event.touches);
        const rect = this.element.getBoundingClientRect();
        const x = (event.touches[0].clientX + event.touches[1].clientX) / 2 - rect.left;
        const y = (event.touches[0].clientY + event.touches[1].clientY) / 2 - rect.top;
        this.chart.zoomAtCoordinate(nextDistance / this.pinchDistance, { x, y }, 0);
        this.pinchDistance = nextDistance;
      }, { passive: false });
      this.element.addEventListener("touchend", () => { this.pinchDistance = null; }, { passive: true });
    }

    touchDistance(touches) {
      return Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
    }

    settle(action, predicate, timeout = 800) {
      return new Promise((resolve, reject) => {
        let finished = false;
        let timer = null;
        const finish = () => {
          if (finished) return;
          finished = true;
          if (timer) clearTimeout(timer);
          resolve();
        };
        try {
          action(finish);
        } catch (error) {
          reject(error);
          return;
        }
        const startedAt = Date.now();
        const poll = () => {
          if (finished) return;
          let ready = false;
          try { ready = predicate(); } catch (_) { ready = false; }
          if (ready || Date.now() - startedAt >= timeout) finish();
          else timer = setTimeout(poll, 20);
        };
        poll();
      });
    }

    setDataset(dataset) {
      this.dataset = dataset;
      this.chartData = [...dataset.warmup, ...dataset.bars].map(bar => ({
        timestamp: bar.timestamp,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
        turnover: bar.amount
      }));
      this.cursor = dataset.initial_cursor;
      this.snapshot = null;
      this.chart.clearData();
      this.chart.removeOverlay({ groupId: GROUP_ID });
      const expectedLength = dataset.warmup.length + this.cursor;
      return this.settle(
        done => this.chart.applyNewData(this.chartData.slice(0, expectedLength), false, done),
        () => this.chart.getDataList().length === expectedLength
      ).then(() => this.resetView());
    }

    renderCursor(cursor, incremental) {
      if (!this.dataset) return Promise.resolve();
      const nextAbsoluteLength = this.dataset.warmup.length + cursor;
      const currentLength = this.chart.getDataList().length;
      const ready = () => {
        const data = this.chart.getDataList();
        return data.length === nextAbsoluteLength && data[data.length - 1].timestamp === this.chartData[nextAbsoluteLength - 1].timestamp;
      };
      const applied = incremental && cursor === this.cursor + 1 && currentLength === nextAbsoluteLength - 1
        ? this.settle(done => this.chart.updateData(this.chartData[nextAbsoluteLength - 1], done), ready)
        : this.settle(done => this.chart.applyNewData(this.chartData.slice(0, nextAbsoluteLength), false, done), ready);
      return applied.then(() => {
        this.cursor = cursor;
        if (incremental && this.rightBlank > 0) {
          this.chart.setOffsetRightDistance(Math.max(0, this.rightBlank - this.chart.getBarSpace()));
        }
        this.rightBlank = this.chart.getOffsetRightDistance();
        if (!incremental || this.rightBlank <= 0) {
          this.chart.scrollToDataIndex(nextAbsoluteLength - 1, 0);
        }
      });
    }

    resetView() {
      if (!this.dataset) return;
      const visibleCount = Math.max(1, this.dataset.initial_cursor);
      const chartWidth = this.element.clientWidth || 900;
      const mainSize = this.chart.getSize(MAIN_PANE, "main");
      const plotWidth = mainSize && mainSize.width ? mainSize.width : chartWidth - 60;
      const desiredSpace = plotWidth / Math.max(1, visibleCount - 1);
      this.chart.setBarSpace(Math.min(50, Math.max(1, desiredSpace)));
      const actualSpace = this.chart.getBarSpace();
      this.rightBlank = Math.max(0, plotWidth - actualSpace * Math.max(1, visibleCount - 1));
      this.chart.scrollToDataIndex(this.dataset.warmup.length + this.dataset.initial_cursor - 1, 0);
      this.chart.setMaxOffsetRightDistance(plotWidth);
      this.chart.setOffsetRightDistance(this.rightBlank);
      const range = this.chart.getVisibleRange();
      this.viewLimited = desiredSpace < 1 || range.realFrom > this.dataset.warmup.length;
    }

    applyIndicators(config) {
      this.config = config;
      this.chart.removeIndicator(MAIN_PANE);
      SUB_PANES.forEach(paneId => this.chart.removeIndicator(paneId));
      const pending = [];
      const create = (name, isStack, paneOptions) => {
        const dataLength = this.chart.getDataList().length;
        pending.push(this.settle(
          done => this.chart.createIndicator({ name, calcParams: this.calcParams(name) }, isStack, paneOptions, done),
          () => {
            const indicator = this.chart.getIndicatorByPaneId(paneOptions.id, name);
            return Boolean(indicator && indicator.result && (dataLength === 0 || indicator.result.length >= dataLength));
          }
        ));
      };
      ["MA", "BOLL"].forEach(name => {
        if (config.indicators[name]) create(name, true, { id: MAIN_PANE });
      });
      ["VOL", "MACD", "KDJ", "RSI"].forEach(name => {
        if (config.indicators[name]) {
          create(name, false, { id: `pane-${name}`, height: 122, minHeight: 90, dragEnabled: true });
        }
      });
      return Promise.all(pending);
    }

    calcParams(name) {
      const params = this.config.params[name];
      if (name === "MA") return params.periods;
      if (name === "BOLL") return [params.n, params.p];
      if (name === "MACD") return [params.fast, params.slow, params.signal];
      if (name === "KDJ") return [params.n, params.m1, params.m2];
      if (name === "RSI") return [params.n];
      return [];
    }

    renderStructure(snapshot, chanVisibility) {
      this.snapshot = snapshot;
      this.chart.removeOverlay({ groupId: GROUP_ID });
      if (!snapshot) return;
      const overlays = [];
      if (chanVisibility.bis) {
        (snapshot.confirmed_bis || []).forEach(bi => overlays.push(this.biOverlay(bi, false)));
        if (snapshot.active_bi) overlays.push(this.biOverlay(snapshot.active_bi, true));
      }
      if (chanVisibility.zs) {
        (snapshot.zs || []).forEach(zs => overlays.push({
          name: "chanZs",
          groupId: GROUP_ID,
          lock: true,
          points: [
            { timestamp: zs.start_timestamp, value: zs.zg },
            { timestamp: zs.end_timestamp, value: zs.zd }
          ]
        }));
      }
      if (chanVisibility.fx) {
        (snapshot.fractals || []).forEach(fx => overlays.push({
          name: "chanFractal",
          groupId: GROUP_ID,
          lock: true,
          points: [{ timestamp: fx.timestamp, value: fx.value }],
          extendData: { mark: fx.mark }
        }));
      }
      if (overlays.length) this.chart.createOverlay(overlays, MAIN_PANE);
    }

    biOverlay(bi, active) {
      return {
        name: "segment",
        groupId: GROUP_ID,
        lock: true,
        needDefaultPointFigure: false,
        needDefaultXAxisFigure: false,
        needDefaultYAxisFigure: false,
        points: [
          { timestamp: bi.start_timestamp, value: bi.start_value },
          { timestamp: bi.end_timestamp, value: bi.end_value }
        ],
        styles: {
          line: active
            ? { color: "#c3d0df", style: "dashed", dashedValue: [5, 4], size: 1.4 }
            : { color: "#f5b83d", style: "solid", size: 1.5 }
        }
      };
    }

    getReadout(hoverIndex) {
      if (!this.dataset || !this.cursor) return null;
      const currentIndex = this.dataset.warmup.length + this.cursor - 1;
      const index = Number.isInteger(hoverIndex) && hoverIndex >= 0 && hoverIndex <= currentIndex ? hoverIndex : currentIndex;
      const source = [...this.dataset.warmup, ...this.dataset.bars][index];
      if (!source) return null;
      const indicators = [];
      ["MA", "BOLL", "VOL", "MACD", "KDJ", "RSI"].forEach(name => {
        if (!this.config || !this.config.indicators[name]) return;
        const paneId = ["MA", "BOLL"].includes(name) ? MAIN_PANE : `pane-${name}`;
        const indicator = this.chart.getIndicatorByPaneId(paneId, name);
        const row = indicator && indicator.result ? indicator.result[index] : null;
        indicators.push({ name, params: this.calcParams(name), values: row || {} });
      });
      return { bar: source, index, hovering: index !== currentIndex, indicators };
    }
  }

  window.ChartView = ChartView;
})();
