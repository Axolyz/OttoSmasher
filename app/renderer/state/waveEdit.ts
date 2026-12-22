import { useLayoutEffect, useRef, type RefObject } from "react";
import { t } from "../i18n";

// Single active wave editor. Lightweight text fields have their own blur/escape semantics.
let active: (() => void) | null = null;

export function blockWaveSwitch() {
  if (!active) return false;
  active();
  return true;
}

export function useWaveEdit(editing: boolean, root: RefObject<HTMLElement | null>, discard: () => void,
                            notify: (message: string) => void) {
  const latest = useRef({ discard, notify });
  latest.current = { discard, notify };
  useLayoutEffect(() => {
    if (!editing) return;
    const focus = () => root.current?.focus({ preventScroll: true });
    const stay = () => {
      focus();
      latest.current.notify(t("edit.finishFirst"));
    };
    active = stay;
    focus();
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing ||
          document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      latest.current.discard();
      focus();
    };
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      if (active === stay) active = null;
    };
  }, [editing, root]);
}
