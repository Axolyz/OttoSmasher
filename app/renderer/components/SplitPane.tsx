// 左右分栏 + 可拖动的分隔条（UI_PLAN §2：列表占 32–68%，记住）。键盘：分隔条获得焦点后 ←→ 每次 2%，Home/End 到边界。
// 比例的保存由页面负责（ui_state），这里只报告变化。leftHidden：收起左侧（右侧留在原来的位置，不重建，例如原片页的播放器）。
import { type ReactNode, useEffect, useRef } from "react";
import s from "./Collection.module.css";

export function SplitPane(props: { left: ReactNode; right: ReactNode; ratio: number; onRatio: (r: number) => void; min?: number; max?: number; label: string; testId?: string; leftHidden?: boolean; stacked?: boolean }) {
  const vertical = props.stacked;
  const min = props.min ?? 0.32;
  const max = props.max ?? 0.68;
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; start: number; ratio: number; size: number } | null>(null);
  useEffect(() => {
    const cancel = () => { drag.current = null; };
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  }, []);
  const clamp = (r: number) => Math.min(max, Math.max(min, r));
  const ratio = clamp(props.ratio);
  // 收起时 hidden 分隔条不参与网格排布，只剩左侧空容器和右侧内容两列。
  const tracks = props.leftHidden ? "0 minmax(0, 1fr)" : `${ratio * 100}% 7px minmax(0, 1fr)`;
  return (
    <div className={s.split} ref={root} style={vertical ? { gridTemplateRows: tracks } : { gridTemplateColumns: tracks }}>
      <div className={s.splitPart}>{props.leftHidden ? null : props.left}</div>
      <div
        hidden={props.leftHidden}
        role="separator"
        aria-orientation={vertical ? "horizontal" : "vertical"}
        aria-label={props.label}
        title={props.label}
        aria-valuemin={Math.round(min * 100)}
        aria-valuemax={Math.round(max * 100)}
        aria-valuenow={Math.round(ratio * 100)}
        tabIndex={0}
        className={s.splitter}
        data-testid={props.testId ?? "splitter"}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return;
          e.preventDefault();
          const box = root.current!.getBoundingClientRect();
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { id: e.pointerId, start: vertical ? e.clientY : e.clientX, ratio, size: vertical ? box.height : box.width };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          // 系统拖动或切窗可能吞掉 pointerup。鼠标再次经过分隔条时不能继续上一次拖动。
          if (!(e.buttons & 1) || !e.currentTarget.hasPointerCapture(d.id)) {
            drag.current = null;
            return;
          }
          const delta = (vertical ? e.clientY : e.clientX) - d.start;
          props.onRatio(clamp(d.ratio + delta / d.size));
        }}
        onLostPointerCapture={(e) => {
          if (drag.current?.id === e.pointerId) drag.current = null;
        }}
        onKeyDown={(e) => {
          const step = e.key === (vertical ? "ArrowUp" : "ArrowLeft") ? -0.02 : e.key === (vertical ? "ArrowDown" : "ArrowRight") ? 0.02 : 0;
          if (step) props.onRatio(clamp(ratio + step));
          else if (e.key === "Home") props.onRatio(min);
          else if (e.key === "End") props.onRatio(max);
          else return;
          e.preventDefault();
        }}
      />
      <div className={s.splitPart}>{props.right}</div>
    </div>
  );
}
