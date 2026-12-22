import type { Events } from "./generated";

type Changes = Events["data.changed"];

// Absence of a scope means another writer did not supply one. Refresh conservatively.
export function segmentsChanged(c: Changes, source?: string) {
  if (!c.segment?.length) return false;
  if (!source || c.segment_source?.includes(source) || !c.segment_scoped) return true;
  const scoped = new Set(c.segment_scoped);
  return c.segment.some(id => !scoped.has(id));
}

export function timelineChanged(c: Changes, sample?: string) {
  if (!c.sample?.length) return false;
  const metadata = new Set(c.sample_metadata);
  const timeline = new Set(c.sample_timeline);
  return c.sample.some(id => (!sample || id === sample) && (!metadata.has(id) || timeline.has(id)));
}
