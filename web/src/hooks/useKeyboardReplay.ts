/**
 * 回放键盘快捷键 —— `static/app.js::bindEvents` 里 keydown 的移植。
 *
 * guard 比旧版更严：焦点在输入控件、有 antd 弹窗打开、或 Select 下拉展开时都跳过。
 */

import { useEffect } from "react";

export interface KeyboardReplayOptions {
  enabled: boolean;
  maxCursor: number;
  cursor: number;
  onGoTo: (cursor: number) => void;
}

const EDITABLE_TAGS = new Set(["INPUT", "SELECT", "TEXTAREA"]);

function shouldSkip(): boolean {
  const active = document.activeElement;
  if (active instanceof HTMLElement && EDITABLE_TAGS.has(active.tagName)) return true;
  if (active instanceof HTMLElement && active.isContentEditable) return true;
  if (document.querySelector(".ant-modal-open")) return true;
  if (document.querySelector(".ant-select-dropdown:not(.ant-select-dropdown-hidden)")) return true;
  return false;
}

export function useKeyboardReplay({ enabled, maxCursor, cursor, onGoTo }: KeyboardReplayOptions): void {
  useEffect(() => {
    if (!enabled) return;
    const handler = (event: KeyboardEvent) => {
      if (shouldSkip()) return;
      const step = event.shiftKey ? 10 : 1;
      if (event.key === "ArrowRight") {
        event.preventDefault();
        onGoTo(cursor + step);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        onGoTo(cursor - step);
      } else if (event.key === "Home") {
        event.preventDefault();
        onGoTo(1);
      } else if (event.key === "End") {
        event.preventDefault();
        onGoTo(maxCursor);
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [enabled, maxCursor, cursor, onGoTo]);
}
