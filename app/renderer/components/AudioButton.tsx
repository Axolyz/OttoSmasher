import { GripVertical, Play, Square } from "lucide-react";
import { useRef, type PointerEvent, type ReactNode } from "react";
import { CoreFailure } from "../api/core";
import { beginDragOut } from "../dragout";
import { errorText, t } from "../i18n";
import { useApp } from "../state/store";
import { Button, type ButtonProps } from "./Button";
import { useContextMenu } from "./Menu";
import s from "./Button.module.css";

export type AudioFile = (dragOut: boolean, modifiers?: { altKey: boolean; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => Promise<string[]>;

export async function revealAudio(file: AudioFile) {
  try {
    const paths = await file(false);
    if (!paths.length) return;
    useApp.getState().setLastExport(paths);
    await window.otto.files.reveal(paths[0]!);
  } catch (e) {
    useApp.getState().toast({ text: e instanceof CoreFailure ? errorText(e.wire) : String(e), tone: "error" });
  }
}

// Click and drag deliberately share a target. Freeze modifiers at pointerdown,
// then suppress the click even if a drag is cancelled over the same button.
export function AudioButton({ file, freeze, playing, secondary, duration, round, onPress, ...props }: ButtonProps & {
  file: AudioFile;
  freeze?: () => AudioFile;
  playing?: boolean;
  secondary?: () => void;
  duration?: ReactNode;
  round?: boolean;
}) {
  const moved = useRef(false);
  const menu = useContextMenu();
  function arm(e: PointerEvent) {
    if (props.isDisabled || e.button !== 0) return;
    moved.current = false;
    const { altKey, shiftKey, metaKey, ctrlKey } = e;
    const frozen = freeze?.() ?? file;
    beginDragOut(e, () => {
      moved.current = true;
      return frozen(true, { altKey, shiftKey, metaKey, ctrlKey });
    }, true);
  }
  const label = props["aria-label"] ?? (typeof props.children === "string" ? props.children : null) ?? props.title ?? (playing ? t("library.stop") : t("library.audition"));
  const hint = (props.title ?? label) + " · " + t("dragout.hint");
  return <span title={hint} className={s.sound} data-round={round || undefined} data-playing={playing || undefined}
    data-swap={duration != null || undefined} onPointerDownCapture={arm}
    onClickCapture={(e) => {
      if (moved.current && e.detail) { e.stopPropagation(); e.preventDefault(); }
    }}
    onContextMenu={(e) => {
      e.stopPropagation();
      e.preventDefault();
      if (props.isDisabled) return;
      if (secondary) return secondary();
      menu.open(e, { items: [{ id: "export-reveal", label: t("dragout.reveal"), run: () => void revealAudio(file) }] });
    }}>
    {duration != null && <span className={s.time}>{duration}</span>}
    <Button data-playing={playing || undefined} size="sm" variant="flat" icon={playing ? <Square /> : <Play />}
      {...props} aria-label={label}
      onPress={(e) => { if (!moved.current || e.pointerType === "keyboard" || e.pointerType === "virtual") onPress?.(e); }}>
      {props.children}{!props.isDisabled && <GripVertical className={s.grip} aria-hidden />}
    </Button>
    {menu.node}
  </span>;
}
