import { useEffect, useRef, useState } from "react";
import { call, CoreFailure } from "../api/core";
import type { PronunciationParams, VoiceLibraryMarks, VoiceLibraryRaw } from "../api/types";
import { errorText, t } from "../i18n";
import { useApp } from "../state/store";

// The IPC codec turns undefined properties into null. Optional API fields must be absent.
export function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

export function report(error: unknown) {
  useApp.getState().toast({ text: error instanceof CoreFailure ? errorText(error.wire) : String(error), tone: "error" });
}

export type SearchRank = Exclude<NonNullable<PronunciationParams["rank"]>, "pitch">;

export function rankOptions(hasTarget: boolean, showVoiced = true) {
  return [
    { id: "duration" as const, label: t("voices.durationFirst") },
    ...(showVoiced ? [{ id: "voiced" as const, label: t("voices.voicedFirst") }] : []),
    { id: "stable" as const, label: t("voices.stableFirst") },
    { id: "target" as const, label: t("pron.target"), isDisabled: !hasTarget },
  ];
}

export function targetHint(timed: boolean, pitched: boolean) {
  return t(timed ? pitched ? "pron.targetHint" : "pron.durationHint" : "pron.pitchHint");
}

export function runDetails(run: VoiceLibraryRaw["voicedRun"], onset: number) {
  if (run === undefined) return null;
  if (!run) return t("voices.noRun");
  return t("voices.runDetails", {
    ms: Math.round((run.end - run.start) * 1000), offset: Math.round((run.start - onset) * 1000),
  });
}

export function label(key: string) {
  return key.split(">").map((part) => part.replaceAll(".", "").replace(/^N$/u, "\u3093").replace(/^cl$/u, "\u3063")).join(" → ");
}

export function notes(midi: number) {
  return `${["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"][Math.round(midi) % 12]}${Math.floor(Math.round(midi) / 12) - 1}`;
}

export const MARK_NAMES = ["start", "onset", "fixed", "end"] as const;
export const MARK_STEP = 0.001;

export function marks(raw: Required<VoiceLibraryMarks>, patch: VoiceLibraryMarks = {}) {
  const { start, onset, fixed, end } = { ...raw, ...patch };
  // Old drafts can omit fixed. Only push an inner mark when an edge crosses it.
  const beat = Math.max(start, onset < end ? onset : end - MARK_STEP);
  return { start, onset: beat, fixed: Math.max(beat, fixed < end ? fixed : end - MARK_STEP), end };
}

export function useDraft<T extends object>(page: string, base: string, initial: T) {
  const [value, setValue] = useState<T>(initial);
  const [ready, setReady] = useState(false);
  const changed = useRef(false);
  const initialValue = useRef(initial);
  const pending = useRef<T | null | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flush = () => {
    clearTimeout(timer.current);
    const current = pending.current;
    pending.current = undefined;
    if (current !== undefined) void call("ui.set", { page, key: "draft", value: current ? { base, value: current } : null }).catch(report);
  };
  useEffect(() => {
    let mounted = true;
    window.addEventListener("beforeunload", flush);
    void call("ui.get", { page }).then((result) => {
      const draft = result.draft as { base?: string; value?: T } | undefined;
      if (mounted && !changed.current && draft?.base === base && draft.value) setValue(draft.value);
    }, report).finally(() => { if (mounted) setReady(true); });
    return () => {
      mounted = false;
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, [page, base]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    ready, value,
    save(next: T) {
      changed.current = true;
      setValue(next);
      pending.current = JSON.stringify(next) === JSON.stringify(initialValue.current) ? null : next;
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, 220);
    },
    clear() { pending.current = null; flush(); },
  };
}
