import type { MaterialReport, MaterialSegment, SampleRow } from "../api/types";

export type LookupCut = MaterialSegment & { sourceId: string };
export type LookupGroups = Record<string, LookupCut[]>;

// A tab retains the project snapshot, never the sample itself (DECISIONS §10).
export function lookupGroups(report: MaterialReport) {
  const groups: LookupGroups = {};
  const seen = new Map<string, LookupCut>();
  for (const row of report.rows) for (const origin of row.candidates) {
    const id = origin.sampleId;
    if (!id) continue;
    const cuts = groups[id] ??= [];
    for (const part of origin.segments) {
      if (part.precision === "sample") continue;
      const key = JSON.stringify([id, origin.sourceId, part.assetId, part.start.toFixed(9), part.end.toFixed(9)]);
      const before = seen.get(key);
      if (before) {
        before.uses.push(...part.uses);
        if (part.precision === "exact") before.precision = "exact";
      } else {
        const cut = { ...part, sourceId: origin.sourceId, uses: [...part.uses] };
        seen.set(key, cut);
        cuts.push(cut);
      }
    }
  }
  return groups;
}

export function cutRange(row: SampleRow, cut?: LookupCut) {
  if (!cut || row.asset_id !== cut.assetId || cut.localStart == null || cut.localEnd == null ||
      cut.localStart < row.start || cut.localEnd > row.end || cut.localStart >= cut.localEnd) return null;
  return { assetId: row.asset_id, sampleId: row.id, start: cut.localStart, end: cut.localEnd };
}
