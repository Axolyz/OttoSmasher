// 动作列表（台本这类“点一行 = 做一件事”的列表；UI_PLAN §4 台本）：
// 单击 = onPress（带 Shift 状态）；双击 = onDouble；右键 = onContext（行的菜单）；Enter = onPress；当前行（例如正在播放的那句）高亮并自动滚到可视区，
// 用户手动滚动后暂停跟随一段时间（默认 3.5 秒，规格 03 §3.4）。没有勾选——要勾选用 CollectionList。
// React Aria GridList：↑↓ 移动焦点、读屏语义。
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { GridList, GridListItem } from "react-aria-components";
import s from "./Collection.module.css";

function markRow(el: HTMLElement, id: string, state: { current: string | null; selected?: ReadonlySet<string> }) {
  if (state.current === id) el.dataset.current = "true";
  else delete el.dataset.current;
  if (state.selected?.has(id)) el.dataset.selectedRow = "true";
  else delete el.dataset.selectedRow;
}

export function ActionList<T extends { id: string }>(props: {
  label: string;
  items: T[];
  textValue: (item: T) => string;
  render: (item: T) => ReactNode;
  current: string | null;
  /** 与当前选区对应的行（描边） */
  selected?: ReadonlySet<string>;
  onPress: (id: string, mods: { shift: boolean }) => void;
  onDouble?: (id: string) => void;
  onContext?: (id: string, at: { x: number; y: number }) => void;
  pauseFollowMs?: number;
  /** render 用到的其他状态（行被 React Aria 缓存，这些变了才重画） */
  renderDeps?: unknown[];
  empty?: ReactNode;
  testId?: string;
  rowTestId?: string;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const shift = useRef(false);
  const userScrollAt = useRef(0);

  // 播放头和选区只改变高亮。保持 GridList 不变，避免拖选时逐帧重建整份台本。
  const rows = useRef(new Map<string, HTMLElement>());
  const active = useRef({ current: props.current, selected: props.selected });
  const onPress = useRef(props.onPress);
  useLayoutEffect(() => { onPress.current = props.onPress; });

  useLayoutEffect(() => {
    const prev = active.current;
    active.current = { current: props.current, selected: props.selected };
    const changed = new Set([prev.current, props.current, ...(prev.selected ?? []), ...(props.selected ?? [])]);
    for (const id of changed) {
      if (id == null) continue;
      const el = rows.current.get(id);
      if (el) markRow(el, id, active.current);
    }
  }, [props.current, props.selected]);

  const empty = props.items.length ? null : props.empty;
  const grid = useMemo(() => (
    <GridList
      aria-label={props.label}
      items={props.items}
      selectionMode="none"
      disallowTypeAhead
      onAction={(k) => onPress.current(String(k), { shift: shift.current })}
      dependencies={props.renderDeps}
      className={s.actionList}
      renderEmptyState={() => empty ?? null}
    >
      {(item) => {
        return (
          <GridListItem
            id={item.id}
            ref={el => {
              // GridList 的行可能晚于列表挂载，首次出现时也要带上当前标记。
              if (el) {
                rows.current.set(item.id, el);
                markRow(el, item.id, active.current);
              } else rows.current.delete(item.id);
            }}
            textValue={props.textValue(item)}
            className={s.actionRow}
            data-testid={props.rowTestId}
          >
            {props.render(item)}
          </GridListItem>
        );
      }}
    </GridList>
  ), [props.items, props.label, props.rowTestId, empty, ...(props.renderDeps ?? [])]);

  useEffect(() => {
    if (!props.current) return;
    if (performance.now() - userScrollAt.current < (props.pauseFollowMs ?? 3500)) return;
    const el = rows.current.get(props.current);
    if (!el) return;
    el.scrollIntoView({ block: "nearest" });
  }, [props.current, props.pauseFollowMs]);

  return (
    <div
      ref={wrap}
      className={s.actionWrap}
      data-testid={props.testId}
      onPointerDownCapture={(e) => (shift.current = e.shiftKey)}
      onKeyDownCapture={(e) => (shift.current = e.shiftKey)}
      // 只把真正的“手动滚动”算作暂停跟随：滚轮、拖滚动条（点击行时列表自己的聚焦滚动不算）
      onWheel={() => (userScrollAt.current = performance.now())}
      onPointerDown={(e) => {
        if (e.target === wrap.current) userScrollAt.current = performance.now();
      }}
      onDoubleClick={(e) => {
        if ((e.target as Element).closest("button")) return;
        const row = (e.target as HTMLElement).closest<HTMLElement>("[data-key]");
        if (row && wrap.current?.contains(row)) props.onDouble?.(row.dataset.key!);
      }}
      onContextMenu={(e) => {
        const row = (e.target as HTMLElement).closest<HTMLElement>("[data-key]");
        if (!row || !wrap.current?.contains(row) || !props.onContext) return;
        e.preventDefault();
        props.onContext(row.dataset.key!, { x: e.clientX, y: e.clientY });
      }}
    >
      {grid}
    </div>
  );
}
