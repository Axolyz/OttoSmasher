import { useCallback, useEffect, useRef, useState } from "react";
import { type Page, useApp } from "../state/store";
import { showFailure, useCoreEvent } from "./core";
import type { Events } from "./generated";

// Read only for a visible page. A pending navigation takes precedence over its old target.
export function usePageRead<T>(page: Page, key: string | null, read: () => Promise<T>, accept: (value: T) => void,
                               failed: (error: unknown) => void = showFailure) {
  const visible = useApp(s => s.page === page);
  const [revision, bump] = useState(0);
  const callbacks = useRef({ read, accept, failed });
  callbacks.current = { read, accept, failed };
  const last = useRef<string | null>(null);
  const invalidate = useCallback(() => bump(n => n + 1), []);
  useEffect(() => {
    if (!key) { last.current = null; return; }
    const token = JSON.stringify([key, revision]);
    if (last.current === token) return;
    last.current = null;
    if (!visible) return;
    let live = true;
    const timer = setTimeout(() => {
      if (useApp.getState().page !== page) return;
      void callbacks.current.read().then(value => {
        if (!live) return;
        last.current = token;
        callbacks.current.accept(value);
      }, e => { if (live) callbacks.current.failed(e); });
    }, 0);
    return () => { live = false; clearTimeout(timer); };
  }, [key, visible, revision, page]);
  return invalidate;
}

// An owner change hides previously accepted data immediately. A revision change
// refreshes the same object in place, without blanking its view while waiting.
export function usePageSnapshot<T>(page: Page, owner: string | null, revision: string | null, read: () => Promise<T>,
                                   failed: (error: unknown) => void = showFailure) {
  const [snapshot, setSnapshot] = useState<{ owner: string; value: T }>();
  usePageRead(page, owner === null || revision === null ? null : JSON.stringify([owner, revision]), read,
    value => { if (owner !== null) setSnapshot({ owner, value }); },
    error => { setSnapshot(undefined); failed(error); });
  return snapshot && snapshot.owner === owner ? snapshot.value : undefined;
}

type Changes = Events["data.changed"];
export function usePageChanges(page: Page, apply: (changes: Changes, resumed: boolean) => void) {
  const visible = useApp(st => st.page === page);
  const pending = useRef(new Map<string, Set<string>>());
  useCoreEvent("data.changed", changes => {
    if (useApp.getState().page === page) return apply(changes, false);
    for (const [entity, ids] of Object.entries(changes)) {
      const set = pending.current.get(entity) ?? new Set<string>();
      for (const id of ids) set.add(id);
      pending.current.set(entity, set);
    }
  });
  useEffect(() => {
    if (!visible || !pending.current.size) return;
    const changes: Changes = {};
    for (const [entity, ids] of pending.current) changes[entity] = [...ids];
    pending.current.clear();
    apply(changes, true);
  }, [visible]);
}
