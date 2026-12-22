import { useRef, useState, type CompositionEvent } from "react";

type Field = HTMLInputElement | HTMLTextAreaElement;

// Let the IME handle Enter, Esc, arrows and spaces before React Aria or window shortcuts.
export function installCompositionGuard() {
  let active: EventTarget | null = null;
  window.addEventListener("compositionstart", e => { active = e.target; }, true);
  window.addEventListener("compositionend", () => { active = null; }, true);
  // React Aria also emits synthetic blur when virtual focus moves to a menu item.
  window.addEventListener("blur", e => { if (e.isTrusted && e.target === active) active = null; }, true);
  const guard = (e: KeyboardEvent) => {
    if (!e.isComposing && e.keyCode !== 229 && active !== e.target) return;
    e.stopImmediatePropagation();
    if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) e.preventDefault();
  };
  window.addEventListener("keydown", guard, true);
  window.addEventListener("keypress", guard, true);
  window.addEventListener("keyup", guard, true);
}

// Keep pre-edit text visible locally. Only finalized text reaches queries and autosave.
export function useComposedText(value: string, commit: (v: string) => void) {
  const [draft, setDraft] = useState<string | null>(null);
  const composing = useRef(false);
  const final = useRef<string | null>(null);
  return {
    value: draft ?? value,
    change(next: string) {
      if (composing.current) return setDraft(next);
      const duplicate = final.current === next;
      final.current = null;
      if (!duplicate) commit(next);
    },
    events: {
      onCompositionStart(e: CompositionEvent<Field>) {
        composing.current = true;
        final.current = null;
        setDraft(e.currentTarget.value);
      },
      onCompositionEnd(e: CompositionEvent<Field>) {
        if (!composing.current) return;
        composing.current = false;
        setDraft(null);
        const next = e.currentTarget.value;
        final.current = next;
        if (next !== value) commit(next);
        queueMicrotask(() => { final.current = null; });
      },
    },
  };
}
