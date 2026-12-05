/**
 * klinecharts 的 async API 是回调式的（`applyNewData` / `updateData` /
 * `createIndicator` 的最后一个参数），这里用轮询谓词把它们包成 promise。
 *
 * 与 `static/chart.js::settle` 逻辑一致：先触发动作，再每 20ms 检查谓词，
 * 最多等 800ms 后无条件放行，避免图表卡住时把 UI 拖死。
 */

export function settle(
  action: (done: () => void) => void,
  predicate: () => boolean,
  timeout = 800,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let finished = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = () => {
      if (finished) return;
      finished = true;
      if (timer !== null) clearTimeout(timer);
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
      try {
        ready = predicate();
      } catch {
        ready = false;
      }
      if (ready || Date.now() - startedAt >= timeout) finish();
      else timer = setTimeout(poll, 20);
    };
    poll();
  });
}
