import { GripVertical } from "lucide-react";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { call, CoreFailure } from "../api/core";
import type { VoiceLibraryAudition, VoiceRegion } from "../api/types";
import { Button } from "../components/Button";
import { Tip } from "../components/Overlay";
import { beginDragOut } from "../dragout";
import { exportWords } from "../exportWords";
import { t } from "../i18n";
import { useApp } from "../state/store";
import type { Recipe } from "./AssemblyEditor";
import { marks, report } from "./voiceLibrary";
import s from "./VoiceLibrary.module.css";

type Recording = VoiceLibraryAudition;
type Picked = { recording: Recording; name: string; draftPage: string; base: string };
type EditorClip = { id: string; key: string; revision?: number; jobId?: string; recording: Recording | null };
type Generate = () => Promise<string[]>;
type Prepare = () => Generate;

export function prepareVoice(clip: Recording | null, region?: VoiceRegion): Prepare | undefined {
  return clip ? () => () => exportVoice(clip, region) : undefined;
}

// When another cell is open the editor is unmounted. Read the matching draft
// from the same UI state as useDraft, so switching cells cannot reset the cut.
async function matrixClip(pick: Picked): Promise<Recording> {
  const { recording, draftPage, base } = pick;
  const state = await call("ui.get", { page: draftPage });
  const draft = state.draft as { base: string; value: Recipe | ReturnType<typeof marks> } | null;
  if (!draft || draft.base !== base) return recording;
  if ("parts" in draft.value) {
    const entry = await call("voiceLibrary.entry", { roleId: recording.roleId, key: recording.key });
    if (!entry.takes.some((r) => r.id === recording.takeId && r.revision === recording.revision && !r.stale))
      throw new Error(t("voices.pickAgain"));
    const { parts, timing } = draft.value;
    if (timing === null || parts.length < 2) throw new Error(t("voices.dragNotReady"));
    return { roleId: recording.roleId, key: recording.key, parts, ...(timing && { timing }) };
  }
  return { ...recording, marks: marks(draft.value) };
}

export async function exportVoice(recording: Recording | null, region?: VoiceRegion) {
  if (!recording) throw new Error(t("voices.dragNotReady"));
  const words = { ...exportWords(), assembled: t("voices.assembled"), region: region ? t(`voices.use.${region.use}`) : "" };
  const file = await call("voiceLibrary.exportWav", { recording, words });
  return [file.path];
}

// Only an explicit choice becomes a matrix shortcut. A default highlighted row
// or automatic advance after S/X must never replace it.
export function useVoiceDrags(page: string) {
  const [picks, setPicks] = useState<Record<string, Picked | null>>({});
  const editor = useRef<EditorClip>(null);
  const restore = (state: Record<string, unknown>) => {
    setPicks(Object.fromEntries(Object.entries(state).filter(([k]) => k.startsWith("drag."))
      .map(([k, v]) => [k.slice(5), v as Picked | null])));
  };
  const remember = (cell: string, value: Picked | null) => {
    setPicks((old) => ({ ...old, [cell]: value }));
    void call("ui.set", { page, key: "drag." + cell, value }).catch(report);
  };
  const prepare = (ref: Recording, pick?: Picked): Prepare => () => {
    const live = editor.current;
    const id = ref.takeId ?? ref.candidate?.candidateId;
    const active = live && live.id === id && live.key === ref.key;
    return async () => {
      try {
        if (active) {
          if (ref.revision !== live.revision || ref.candidate?.jobId !== live.jobId) throw new Error(t("voices.pickAgain"));
          return await exportVoice(live.recording);
        }
        return await exportVoice(pick ? await matrixClip(pick) : ref);
      } catch (error) {
        if (pick && error instanceof CoreFailure && ["voice-library-changed", "voice-library-stale", "voice-library-not-found"].includes(error.wire.code))
          throw new Error(t("voices.pickAgain"));
        throw error;
      }
    };
  };
  return { picks, editor, restore, remember, prepare };
}

export const VoiceDragContext = createContext<ReturnType<typeof useVoiceDrags> | null>(null);
export function useVoiceDrag() { return useContext(VoiceDragContext)!; }

// Capture before React Aria handles a press. Once over the drag threshold,
// releasing inside the same control must not also activate its click action.
export function DragSurface({ prepare, children, className, alt = false }: {
  prepare?: Prepare; children: ReactNode; className?: string; alt?: boolean;
}) {
  const dragged = useRef(false);
  return <span className={className} data-voice-drag={!!prepare && !alt || undefined}
    onPointerDownCapture={(e) => {
      dragged.current = false;
      if (!prepare || e.button !== 0 || (alt && !e.altKey)) return;
      const generate = prepare();
      beginDragOut(e, () => { dragged.current = true; return generate(); }, !alt);
    }}
    onClickCapture={(e) => {
      if (dragged.current && e.detail) { e.stopPropagation(); e.preventDefault(); }
    }}>{children}</span>;
}

export function VoiceDrag({ prepare, grip, draft, testId }: {
  prepare?: Prepare; grip?: "row" | "title"; draft?: boolean; testId: string;
}) {
  const hint = t(draft ? "voices.dragDraft" : grip === "row" ? "voices.dragRow" : "voices.dragHint");
  return <DragSurface className={grip === "row" ? s.grip : s.drag} prepare={prepare}>
    <Tip content={hint}>
      <Button size="sm" variant={grip ? "flat" : "secondary"} icon={<GripVertical />} isDisabled={!prepare}
        aria-label={hint} data-testid={testId} onPress={() => {
          if (prepare) void prepare()().then((paths) => {
            useApp.getState().setLastExport(paths);
            return window.otto.files.reveal(paths[0]!);
          }).catch(report);
        }}>
        {!grip && t("pron.drag")}{draft && <span className={s.draftDot} />}
      </Button>
    </Tip>
  </DragSurface>;
}
