// 拖出手势（DECISIONS §13、规格 12 §12.2、16 R21.8）：把真实文件拖到 Finder / DAW。
// - 按下时冻结请求（之后选区变化不影响这次拖拽）；移动超过 4 px 才开始生成，只生成一次；
// - 生成期间提示“正在准备文件，保持按住鼠标 · Esc 取消”；Esc / 松手 / 指针取消 / 窗口失焦 → 放弃，
//   之后即使生成完成也不再发起系统拖拽（已生成的文件保留）；
// - 生成完成且仍按住 → 主进程启动系统拖拽；之后 Esc 归系统；
// - 生成失败要提示，不吞掉。
// 播放键、批量栏等显式入口直接拖动；行与时间线保持 ⌥/Alt 修饰键规则。
import type React from "react";
import { showFailure } from "./api/core";
import { t } from "./i18n";
import { useApp } from "./state/store";

export const DRAG_THRESHOLD_PX = 4;

export type DragPhase = "idle" | "armed" | "generating" | "started" | "cancelled" | "failed";

export interface DragOutDeps {
  /** 生成文件（按下时冻结的请求），返回要拖出的路径 */
  generate: () => Promise<string[]>;
  startDrag: (paths: string[]) => void;
  onPhase?: (phase: DragPhase, info?: { error?: unknown; count?: number }) => void;
}

export class DragOut {
  phase: DragPhase = "idle";
  private x0 = 0;
  private y0 = 0;
  private deps: DragOutDeps | null = null;
  private token = 0;

  /** 按下：显式入口按需接管左右键，其他位置还要按住 ⌥/Alt。返回是否接管（接管时调用方应阻止普通的选区/拖动行为）。 */
  press(e: { button: number; altKey: boolean; clientX: number; clientY: number }, deps: DragOutDeps, handle = false): boolean {
    if (this.active || (handle ? e.button !== 0 && e.button !== 2 : e.button !== 0 || !e.altKey)) return false;
    this.x0 = e.clientX;
    this.y0 = e.clientY;
    this.deps = deps;
    this.token += 1;
    this.set("armed");
    return true;
  }

  move(e: { clientX: number; clientY: number }): void {
    if (this.phase !== "armed" || !this.deps) return;
    if (Math.hypot(e.clientX - this.x0, e.clientY - this.y0) <= DRAG_THRESHOLD_PX) return;
    const mine = this.token;
    const deps = this.deps;
    this.set("generating");
    deps.generate().then(
      (paths) => {
        if (mine !== this.token || this.phase !== "generating") return; // 已放弃：不再发起系统拖拽
        this.set("started", { count: paths.length });
        deps.startDrag(paths);
        this.reset();
      },
      (error) => {
        if (mine !== this.token || this.phase !== "generating") return;
        this.set("failed", { error });
        this.reset();
      },
    );
  }

  /** 松手、Esc、指针取消、窗口失焦都走这里 */
  cancel(): void {
    if (this.phase === "armed") return this.reset();
    if (this.phase === "generating") {
      this.set("cancelled");
      this.reset();
    }
  }

  get active(): boolean {
    return this.phase === "armed" || this.phase === "generating";
  }

  private set(p: DragPhase, info?: { error?: unknown; count?: number }): void {
    this.phase = p;
    this.deps?.onPhase?.(p, info);
  }

  private reset(): void {
    this.phase = "idle";
    this.deps = null;
  }
}

// ---------------------------------------------------------------- 接到界面


const shared = new DragOut();

/** 在 pointerdown 里调用。返回 true 时不再处理普通选区拖动。 */
export function beginDragOut(
  e: PointerEvent | React.PointerEvent,
  generate: (signal: AbortSignal) => Promise<string[]>,
  handle = false,
  onRelease?: (click: boolean) => void,
  releaseHint?: string,
): boolean {
  const controller = new AbortController();
  const { toast, dismiss } = useApp.getState();
  let hint = 0;
  let escaped = false;
  const cleanup = (click = false, reason = "release") => {
    controller.abort(reason);
    onRelease?.(click);
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("pointercancel", onUp, true);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", onUp);
    if (hint) dismiss(hint);
  };
  const onMove = (ev: PointerEvent) => shared.move(ev);
  const onUp = (ev: Event) => {
    const click = ev.type === "pointerup" && shared.phase === "armed";
    shared.cancel();
    cleanup(click);
  };
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === "Escape" && shared.active) {
      ev.preventDefault();
      ev.stopPropagation();
      escaped = true;
      shared.cancel();
      cleanup(false, "escape");
    }
  };
  const took = shared.press(e, {
    generate: () => generate(controller.signal),
    startDrag: (paths) => window.otto.files.startDrag(paths, e.button === 2),
    onPhase: (phase, info) => {
      if (phase === "generating") hint = toast({ text: t("dragout.preparing"), sticky: true });
      else if (phase === "started") cleanup();
      else if (phase === "failed") {
        cleanup();
        const err = info?.error;
        showFailure(err);
      } else if (phase === "cancelled") toast({ text: !escaped && releaseHint ? releaseHint : t("dragout.cancelled") });
    },
  }, handle);
  if (!took) return false;
  e.preventDefault();
  window.addEventListener("pointermove", onMove, true);
  window.addEventListener("pointerup", onUp, true);
  window.addEventListener("pointercancel", onUp, true);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", onUp);
  return true;
}
