import { useEffect, useRef, useState } from "react";
import { call } from "../api/core";
import { reportError } from "./VoicebankTypes";

/** Recover a local working copy only while its source row is unchanged. */
export function useVoicebankDraft<T extends object>(page: string, baseline: string, initial: T) {
  const [value, setValue] = useState(initial);
  const [ready, setReady] = useState(false);
  const initialText = useRef(JSON.stringify(initial));
  const edited = useRef(false);
  const pending = useRef<T | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const write = (next: T | null) => (
    call("ui.set", { page, key: "draft", value: next ? { baseline, value: next } : null }).catch(reportError)
  );
  const flush = () => {
    clearTimeout(timer.current);
    const next = pending.current;
    pending.current = undefined;
    if (next) void write(JSON.stringify(next) === initialText.current ? null : next);
  };

  useEffect(() => {
    let mounted = true;
    window.addEventListener("beforeunload", flush);
    void call("ui.get", { page }).then(({ draft }) => {
      const saved = draft as { baseline?: string; value?: T } | null | undefined;
      if (mounted && !edited.current && saved?.baseline === baseline && saved.value) setValue(saved.value);
    }, reportError).finally(() => { if (mounted) setReady(true); });
    return () => {
      mounted = false;
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, [baseline, page]); // eslint-disable-line react-hooks/exhaustive-deps

  const patch = (changes: Partial<T>) => {
    edited.current = true;
    const next = { ...(pending.current ?? value), ...changes };
    setValue(next);
    pending.current = next;
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 300);
  };
  const discard = () => {
    edited.current = true;
    pending.current = undefined;
    clearTimeout(timer.current);
    void write(null);
  };
  return { value, ready, patch, discard };
}
