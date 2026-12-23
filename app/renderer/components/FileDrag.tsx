// DECISIONS §13. A drag owns the original target until release, even when
// preparing a file fails or the pointer returns to the button after Esc.
import { GripVertical } from "lucide-react";
import { useRef, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { beginDragOut } from "../dragout";
import s from "./Button.module.css";

type DragOptions = {
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  right?: boolean;
  signal?: AbortSignal;
};
export type AudioFile = (dragOut: boolean, options?: DragOptions) => Promise<string[]>;

// Keep table order and stop requesting further files after cancellation.
// Only hand the complete set to the OS.
export function fileGroup(files: AudioFile[]): AudioFile {
  return async (dragOut, options) => {
    const paths: string[] = [];
    for (const file of files) {
      options?.signal?.throwIfAborted();
      paths.push(...await file(dragOut, options));
    }
    return paths;
  };
}

type Point = { clientX: number; clientY: number };
type Target = {
  file?: AudioFile;
  freeze?: () => AudioFile;
  secondary?: (at: Point) => void;
  releaseHint?: string;
};

export function useFileDrag({ file, freeze, secondary, releaseHint }: Target) {
  const moved = useRef(false);
  const pressing = useRef(false);
  const rightPress = useRef(false);
  const owns = (e: MouseEvent) => (e.target as Element).closest("[data-file-drag]") === e.currentTarget;
  const bind = {
    "data-file-drag": file ? "" : undefined,
    onPointerDownCapture(e: PointerEvent) {
      if (!file || !owns(e)) return;
      const right = e.button === 2;
      rightPress.current = right && !!secondary;
      if (right ? !secondary : e.button !== 0) return;
      moved.current = false;
      const { altKey, shiftKey, metaKey, ctrlKey, clientX, clientY } = e;
      const frozen = freeze?.() ?? file;
      pressing.current = beginDragOut(e, (signal) => {
        moved.current = true;
        return frozen(true, { altKey, shiftKey, metaKey, ctrlKey, right, signal });
      }, true, (click) => {
        pressing.current = false;
        moved.current = !click;
        // contextmenu can arrive at either press or release, depending on OS.
        if (click && right) secondary?.({ clientX, clientY });
      }, releaseHint);
    },
    onContextMenuCapture(e: MouseEvent) {
      if (!owns(e) || !secondary || !rightPress.current || e.button !== 2) return;
      e.preventDefault();
      e.stopPropagation();
    },
    onClickCapture(e: MouseEvent) {
      if (owns(e) && moved.current && e.detail) {
        e.stopPropagation();
        e.preventDefault();
      }
    },
  };
  return { bind, moved, pressing };
}

export function DragMark({ corner = false }: { corner?: boolean }) {
  return <GripVertical aria-hidden size={13} className={corner ? s.grip : s.mark} />;
}

export function FileDrag({ file, freeze, secondary, releaseHint, children, title, testId, inline }: Target & {
  children: ReactNode; title?: string; testId?: string; inline?: boolean;
}) {
  const { bind } = useFileDrag({ file, freeze, secondary, releaseHint });
  return <span {...bind} className={inline ? s.dragLabel : s.dragWrap} title={title} data-testid={testId}>
    {children}{inline && <DragMark />}
  </span>;
}
