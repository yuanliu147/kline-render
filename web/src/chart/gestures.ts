/**
 * 图表手势 —— 修复两个真实缺陷。
 *
 * ## 缺陷 1：缩放全部失效
 * `static/chart.js:76` 调了 `chart.setZoomEnabled(false)`。实测 klinecharts 的
 * `TimeScaleStore.zoom()` 开头就是 `if (this._zoomEnabled) { ... }`，而
 * `zoomAtCoordinate()`、原生滚轮缩放、X 轴拖拽缩放、原生触摸捏合**全部**汇聚到
 * 这一个入口。所以 Ctrl/⌘+滚轮、双击、双指捏合三个手写 handler 全是空转。
 * 修复：`ChartView` 里改调 `setZoomEnabled(true)`。
 *
 * ## 缺陷 2：触控板左右滑动被自己抵消
 * klinecharts 在**内层**容器上通过 `mouseenter` 懒注册冒泡阶段的 wheel 监听器
 * （`this._target.addEventListener("wheel", a, {passive:!1})`），横向分支调
 * `scroll(-deltaX)`；`chart.js:147` 又在**外层** `#chart` 上挂了一个调
 * `scrollByDistance(+deltaX)`。klinecharts 没调 `stopPropagation`，两个都执行，
 * 净位移 = 0。另外它的纵向分支**无条件** `preventDefault()`，所以鼠标悬在图上时
 * 页面根本滚不动。
 *
 * 修复：在**外层**元素上用 **capture 阶段**监听 wheel 并 `stopPropagation()`。
 * 祖先的 capture 监听器严格先于后代执行，`stopPropagation()` 让 klinecharts 的
 * 监听器根本不会被调用（不同元素，无需 `stopImmediatePropagation`）。
 *
 * 手势契约：
 * - 触控板捏合（浏览器置 `ctrlKey`）/ Ctrl+⌘+滚轮 → 以光标为锚点缩放
 * - 双指横向滑动 → 平移，**内容跟手**（`+deltaX`，macOS 自然滚动）
 * - 双指纯纵向滚动 → 不拦截、不缩放，页面正常滚动
 * - 双击 → 放大约 1.35 倍（保持冒泡阶段，让 klinecharts 自己的 Y 轴重置仍生效）
 * - 触摸双指捏合 → 比例式缩放；用 capture 守卫压掉 klinecharts 自带的捏合
 *   （原生 `pinchEvent` 灵敏度约低 10 倍：手指张开 10% 只涨约 1% bar space）
 */

import type { Chart } from "klinecharts";

const WHEEL_ZOOM_IN = 1.12;
const WHEEL_ZOOM_OUT = 0.89;
const DBLCLICK_ZOOM = 1.35;

/** 把非像素 deltaMode 归一到像素，与 klinecharts 自身的 `DOM_DELTA_LINE → *32` 一致。 */
function toPixels(event: WheelEvent): { deltaX: number; deltaY: number } {
  const scale = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 32 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 120 : 1;
  return { deltaX: event.deltaX * scale, deltaY: event.deltaY * scale };
}

function touchDistance(touches: TouchList): number {
  const a = touches[0];
  const b = touches[1];
  if (!a || !b) return 0;
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}

/**
 * 绑定全部手势，返回解绑函数。
 *
 * @param element 传给 `klinecharts.init()` 的元素（klinecharts 的监听器挂在它的后代上）
 * @param getChart 取当前 chart 实例
 */
export function bindGestures(element: HTMLElement, getChart: () => Chart): () => void {
  const local = (event: { clientX: number; clientY: number }) => {
    const rect = element.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  // ── wheel：capture 阶段接管，klinecharts 内层监听器永不触发 ──────────────
  const onWheel = (event: WheelEvent) => {
    event.stopPropagation();
    const { deltaX, deltaY } = toPixels(event);

    if (event.ctrlKey || event.metaKey) {
      // 触控板捏合（浏览器合成 ctrlKey=true 的 wheel）或 Ctrl/⌘+滚轮
      event.preventDefault();
      getChart().zoomAtCoordinate(deltaY < 0 ? WHEEL_ZOOM_IN : WHEEL_ZOOM_OUT, local(event), 0);
      return;
    }

    if (Math.abs(deltaX) > Math.abs(deltaY)) {
      event.preventDefault();
      // 内容跟手（macOS 自然滚动）：双指往右滑 → deltaX < 0 → 内容右移。
      //
      // 方向推导（已对 klinecharts 源码 + 浏览器实测双重确认）：
      //   scroll(d) 里 _lastBarRightSideDiffBarCount = start − d / barSpace
      //   adjustVisibleRange 里 realFrom = round(len + diff − 可见容量) − 1
      //   → 正 d 让 diff 减小、realFrom 减小 = 窗口移向更早的 K 线 = 内容右移
      // 所以「内容跟手」需要 d = −deltaX。这也正是 klinecharts 原生
      // mouseWheelHortEvent(e, −deltaX) 的做法 —— 原 chart.js 用 +deltaX 与它
      // 互相抵消，就是这个 bug 的成因。
      getChart().scrollByDistance(-deltaX, 0);
      return;
    }

    // 纯纵向：不 preventDefault、不缩放，让页面正常滚动
  };
  element.addEventListener("wheel", onWheel, { capture: true, passive: false });

  // ── 触摸捏合：capture 守卫压掉 klinecharts 自带捏合 ─────────────────────
  const guardPinch = (event: TouchEvent) => {
    if (event.touches.length === 2) event.stopPropagation();
  };
  element.addEventListener("touchstart", guardPinch, { capture: true, passive: true });
  element.addEventListener("touchmove", guardPinch, { capture: true, passive: false });

  let pinchDistance: number | null = null;

  const onTouchStart = (event: TouchEvent) => {
    if (event.touches.length === 2) {
      pinchDistance = touchDistance(event.touches);
    }
  };

  const onTouchMove = (event: TouchEvent) => {
    if (event.touches.length !== 2 || pinchDistance === null) return;
    event.preventDefault();
    const next = touchDistance(event.touches);
    if (next === 0) return;
    const rect = element.getBoundingClientRect();
    const first = event.touches[0]!;
    const second = event.touches[1]!;
    getChart().zoomAtCoordinate(
      next / pinchDistance,
      { x: (first.clientX + second.clientX) / 2 - rect.left, y: (first.clientY + second.clientY) / 2 - rect.top },
      0,
    );
    pinchDistance = next;
  };

  const onTouchEnd = () => {
    pinchDistance = null;
  };

  // 已知小瑕疵：单指 touchstart 启动的 500ms 长按定时器在捏合期间不会被清掉，
  // 捏合中途可能冒出一个十字光标。可接受。
  element.addEventListener("touchstart", onTouchStart, { passive: true });
  element.addEventListener("touchmove", onTouchMove, { passive: false });
  element.addEventListener("touchend", onTouchEnd, { passive: true });

  // ── 双击放大：保持冒泡阶段、不 stopPropagation ──────────────────────────
  const onDoubleClick = (event: MouseEvent) => {
    event.preventDefault();
    getChart().zoomAtCoordinate(DBLCLICK_ZOOM, local(event), 120);
  };
  element.addEventListener("dblclick", onDoubleClick);

  // ── 键盘：打开缩放后 klinecharts 会接管 Shift+= / Shift+- / Shift+←/→ ────
  // （容器 tabIndex=1），会和回放的 Shift 加速打架，capture 阶段拦掉。
  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.shiftKey) return;
    if (
      event.code === "Equal" ||
      event.code === "Minus" ||
      event.code === "NumpadAdd" ||
      event.code === "NumpadSubtract" ||
      event.code === "ArrowLeft" ||
      event.code === "ArrowRight"
    ) {
      event.stopPropagation();
    }
  };
  element.addEventListener("keydown", onKeyDown, { capture: true });

  return () => {
    element.removeEventListener("wheel", onWheel, { capture: true });
    element.removeEventListener("touchstart", guardPinch, { capture: true });
    element.removeEventListener("touchmove", guardPinch, { capture: true });
    element.removeEventListener("touchstart", onTouchStart);
    element.removeEventListener("touchmove", onTouchMove);
    element.removeEventListener("touchend", onTouchEnd);
    element.removeEventListener("dblclick", onDoubleClick);
    element.removeEventListener("keydown", onKeyDown, { capture: true });
  };
}
