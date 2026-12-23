import type { SampleFilter } from "../api/types";
import { EMPTY_FIND, type FindState, normScope, scopeSize } from "./FindBar";
import { PURPOSES, type Purpose } from "./libraryModel";
import { metricFilter, newMetricsDraft, restoreMetricsDraft, type MetricsDraft } from "./search/MetricsComposer";

// DECISIONS §13. A list view only affects which members are displayed and selected.
export interface SampleView {
  find: FindState;
  purpose: Purpose;
  projectOnly: boolean;
  metricsDraft: MetricsDraft;
  anchor: number;
}

export const EMPTY_VIEW: SampleView = {
  find: EMPTY_FIND, purpose: "all", projectOnly: false, metricsDraft: newMetricsDraft("transient"), anchor: 0,
};

export function restoreView(value: unknown, anchor = 0): SampleView {
  const v = value as Partial<SampleView> | null;
  const f = v?.find;
  return {
    find: f ? { ...EMPTY_FIND, text: f.text ?? "", starred: !!f.starred, tags: normScope(f.tags), preset: f.preset ?? null } : EMPTY_FIND,
    purpose: v?.purpose && PURPOSES.includes(v.purpose) ? v.purpose : "all",
    projectOnly: v?.projectOnly === true,
    metricsDraft: restoreMetricsDraft(v?.metricsDraft) ?? EMPTY_VIEW.metricsDraft,
    anchor: v?.anchor != null && Number.isSafeInteger(v.anchor) && v.anchor >= 0 ? v.anchor : anchor,
  };
}

export function sampleFilters({ find, purpose, projectOnly }: SampleView, currentTag?: string): SampleFilter {
  return {
    ...(purpose !== "all" && { natures: [purpose] }),
    ...(find.starred && { starred: true }),
    ...(projectOnly && currentTag && { projectTag: currentTag }),
    ...(find.text.trim() && { text: find.text.trim() }),
    ...(find.legacyExpr && { expr: find.legacyExpr }),
    ...(scopeSize(find.tags) && { tags: find.tags }),
    ...(find.source && { sourceId: find.source.sourceId }),
  };
}

export function listFilters(view: SampleView, currentTag?: string): SampleFilter {
  const metrics = metricFilter(view.metricsDraft);
  return { ...sampleFilters(view, currentTag), ...(metrics && { metrics }) };
}
