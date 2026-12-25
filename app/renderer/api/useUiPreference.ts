import { useEffect, useRef } from "react";
import { useApp } from "../state/store";
import { call, showFailure } from "./core";

// The first value after loading (even a fallback after an error) is a baseline,
// never an instruction to overwrite the stored value. Use stable state values.
export function useUiPreference(page: string, key: string, value: unknown, loaded: boolean, delay = 0) {
  const ready = useApp(s => s.core.state === "ready");
  const previous = useRef<{ page: string; key: string; value: unknown } | undefined>(undefined);
  useEffect(() => {
    const before = previous.current;
    previous.current = loaded ? { page, key, value } : undefined;
    if (!ready || !loaded || before?.page !== page || before.key !== key || Object.is(before.value, value)) return;
    const save = () => {
      if (useApp.getState().core.state === "ready")
        void call("ui.set", { page, key, value }).catch(showFailure);
    };
    if (!delay) return save();
    const timer = setTimeout(save, delay);
    return () => clearTimeout(timer);
  }, [page, key, value, loaded, ready, delay]);
}
