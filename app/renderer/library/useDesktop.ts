// DECISIONS §12. Only explicit desktop actions can take over the current view.
import { useEffect, useRef } from "react";
import { call, useCoreEvent } from "../api/core";
import type { DesktopAction, DesktopContext } from "../api/types";
import { startAudition, auditionPosition, stopAudition, stopSourceRange, useAudition } from "../state/audition";
import { checkedSources, current, navigate } from "../state/navigation";
import { useApp } from "../state/store";
import { blockWaveSwitch } from "../state/waveEdit";
import { EMPTY_FIND } from "./FindBar";
import type { LibraryView } from "./LibraryPage";
import { newMetricsDraft } from "./search/MetricsComposer";
import { lookupGroups, cutRange } from "./lookupSegments";
import { BROWSE } from "./search/useResults";

function snapshot({ collection: c, hits }: LibraryView): DesktopContext {
  const { page, stageRhythm, bpm, currentProject } = useApp.getState();
  const position = current();
  const { current: playing, last, sourceStart } = useAudition.getState();
  return {
    currentProject: currentProject ?? null, projectTag: c.currentTag ?? null,
    offset: c.inResult ? c.resOffset : c.offset,
    sort: c.inResult ? "rank" : c.candidates ? "orderedIds" : c.sort,
    direction: c.inResult || c.candidates ? null : c.direction,
    page, position: position && !("pageOnly" in position) ? { ...position } : null,
    clock: !position || "pageOnly" in position ? null : page === "sources" ? "source" : "asset",
    focus: c.focus, checked: [...c.checked], checkedSources: checkedSources(), resultId: c.inResult ? c.results.active : null,
    hit: hits.cut ? { ...hits.cut, index: hits.hitIndex, available: !!hits.range } : hits.stageHit ? { ...hits.stageHit, rank: hits.focusedResult?.rank, index: hits.hitIndex } : c.results.activeTemporary ? null : c.focusHit,
    scope: { ...c.query, lookupHints: c.results.activeTemporary?.lookupHints?.[c.focus ?? ""], lookupCuts: c.results.activeTemporary?.groups?.[c.focus ?? ""] }, visible: c.items.map(row => row.id), bpm, rhythm: { ...stageRhythm },
    audition: { current: sourceStart == null ? playing : last, last, auditionSeconds: auditionPosition(),
      sourceSeconds: page === "sources" ? window.otto.player.position("source") : null },
  };
}

const invalid = (reason: string): never => { throw new Error(reason); };

async function perform(view: LibraryView, p: DesktopAction, live: () => boolean) {
  const c = view.collection;
  const allowed = () => live() && !blockWaveSwitch() &&
    !document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]');
  const check = () => { if (!allowed()) invalid("busy or superseded"); };
  if (p.action === "stop") { stopAudition(); if (c.page === "sources" || useAudition.getState().sourceStart != null) stopSourceRange(); return; }
  check();
  if (!c.browseRestored) invalid("loading");
  const library = () => { check(); useApp.getState().setPage("library"); };
  if (p.action === "lookup") {
    const report = await call("materials.lookup", p.paths ? { paths: p.paths } : { text: p.text ?? "" });
    const lookup = lookupGroups(report);
    const ids = Object.keys(lookup.groups);
    if (!ids.length) invalid("no matched samples");
    library();
    return c.openTemporary("lookup", ids, lookup);
  }
  if (p.action === "segment") {
    const id = p.id ?? invalid("id required");
    const index = p.index ?? invalid("index required");
    const part = c.results.activeTemporary?.groups?.[id]?.[index];
    if (!part || !cutRange(await call("samples.get", { id }), part)) invalid("segment unavailable");
    library();
    c.setFocus(id);
    c.setFocusHit(prev => ({ id, index, selection: (prev?.selection ?? 0) + 1 }));
    return;
  }
  if (p.action === "candidates") {
    const ids = [...new Set(p.ids)];
    if (!ids.length) invalid("ids required");
    const list = await call("samples.list", { orderedIds: ids, limit: 1 });
    if (list.total !== ids.length) invalid("some samples are unavailable");
    library();
    return c.openTemporary("agent", ids);
  }
  if (p.action === "filter") {
    const tags = p.tag ? { facets: [{ facet: "other" as const, values: [p.tag] }], expr: "" } : EMPTY_FIND.tags;
    await call("samples.list", { text: p.text ?? "", tags, limit: 1 });
    library();
    c.setPurpose("all");
    c.setProjectOnly(false);
    c.setMetricsDraft(newMetricsDraft("transient"));
    c.setFind({ ...EMPTY_FIND, text: p.text ?? "", tags });
    c.setResultTab(BROWSE);
    return;
  }
  if (p.action === "seek") {
    const pos = current();
    const cursor = p.cursor ?? invalid("cursor required");
    if (!pos || "pageOnly" in pos || cursor < 0) return invalid("no active timeline");
    if (pos.page === "sources") {
      const row = await call("sources.get", { id: pos.sourceId });
      check();
      if (row.media_state === "released" || cursor > row.duration) invalid("outside source");
      window.otto.player.seek(cursor);
    } else {
      const row = await call("samples.get", { id: pos.id });
      check();
      if (cursor < row.start || cursor > row.end) invalid("outside sample");
      stopAudition();
      if (!await navigate({ ...pos, cursor }, false, allowed)) invalid("seek blocked");
    }
    return;
  }
  const id = p.id || invalid("id required");
  if (p.action === "result") {
    const { result } = await call("results.page", { id, limit: 1, offset: 0 });
    library();
    c.results.setTabs(ts => ts.some(t => t.id === id) ? ts : [...ts, result]);
    c.setResultTab(id);
    return;
  }
  const range = p.start != null && p.end != null ? { a: p.start, b: p.end } : undefined;
  if ((p.start == null) !== (p.end == null) || (range && (range.a < 0 || range.b <= range.a))) invalid("invalid range");
  if (p.action === "source") {
    const src = await call("sources.get", { id });
    check();
    if (range && range.b > src.duration) invalid("outside source");
    if (!await navigate({ page: "sources", sourceId: id, assetId: p.assetId, a: range?.a ?? 0, b: range?.b ?? 0 }, true, allowed))
      invalid("source unavailable");
    return;
  }
  const row = await call("samples.get", { id });
  check();
  if (range && (range.a < row.start || range.b > row.end)) invalid("outside sample");
  if (p.action === "sample") {
    if (!await navigate({ page: "library", id, range }, true, allowed)) invalid("sample unavailable");
    return;
  }
  if (range && (p.version === "stretched" || (p.sound && p.sound !== "voice"))) invalid("range requires original voice");
  const previous = useAudition.getState().last;
  if (range) await c.playRange(row, range.a, range.b);
  else {
    const audio = await view.actions.prepareSample(row, p.version ?? "original", p)();
    check();
    await startAudition({ target: { kind: "sample", sampleId: id }, name: row.name, version: p.version, sound: p.sound }, () => audio);
  }
  const a = useAudition.getState();
  if (!a.current && a.last === previous) invalid("playback unavailable");
}

export function useDesktop(view: LibraryView) {
  const latest = useRef(view);
  latest.current = view;
  const generation = useRef(0);
  const pending = useRef(new Set<string>());
  useEffect(() => {
    const invalidate = () => { generation.current++; };
    const events = ["pointerdown", "keydown", "wheel", "input"];
    for (const name of events) window.addEventListener(name, invalidate, true);
    return () => {
      invalidate();
      for (const name of events) window.removeEventListener(name, invalidate, true);
    };
  }, []);
  useCoreEvent("desktop.cancel", ({ id }) => { pending.current.delete(id); });
  useCoreEvent("desktop.request", async ({ token, action, expires }) => {
    pending.current.add(token);
    const seq = action ? ++generation.current : generation.current;
    const live = () => generation.current === seq && pending.current.has(token) && Date.now() < expires;
    try {
      if (action) {
        if (!live()) invalid("expired");
        const openedTab = await perform(view, action, live);
        // React commits the selection and the dependent page read separately.
        while (live()) {
          await new Promise(resolve => setTimeout(resolve, 12));
          const c = latest.current.collection;
          if (action.action === "sample" && c.focusRow?.id !== action.id) continue;
          if (action.action === "source" && snapshot(latest.current).position?.sourceId !== action.id) continue;
          if (action.action === "result" && c.resPage?.result.id !== action.id) continue;
          if (action.action === "filter" && (!c.browseLoaded || c.inResult || c.candidates)) continue;
          if (action.action === "segment") {
            const { hits } = latest.current;
            if (c.focusRow?.id !== action.id || hits.hitIndex !== action.index) continue;
            const pos = current();
            if (!hits.range) invalid("segment unavailable");
            if (pos?.page !== "library" || !("range" in pos) || pos.id !== action.id ||
                pos.range?.a !== hits.range?.start || pos.range?.b !== hits.range?.end) continue;
          }
          if (action.action === "lookup" && (c.results.active !== openedTab || !c.temporaryPage)) continue;
          if (action.action === "candidates" && (c.results.active !== openedTab || !c.temporaryPage || c.items[0]?.id !== action.ids?.[0])) continue;
          break;
        }
        if (!live()) invalid("superseded");
      }
      await call("desktop.reply", { token, context: snapshot(latest.current) });
    } catch (error) {
      await call("desktop.reply", { token, reason: String(error) }).catch(reportError);
    } finally {
      pending.current.delete(token);
    }
  });
}
