import type { MaterialMatch, MaterialReport, MaterialSegment, MaterialUse, SampleRow } from "../api/types";
import { t } from "../i18n";

type Basis = Pick<MaterialMatch, "evidence"> & { ambiguous: boolean; precision: MaterialSegment["precision"] };
// Tabs saved before evidence was retained have neither basis nor per-use metadata.
export type LookupUse = MaterialUse & Partial<Basis>;
export type LookupCut = Omit<MaterialSegment, "uses"> & { sourceId: string; uses: LookupUse[]; basis?: Basis[] };
export interface LookupSnapshot {
  groups: Record<string, LookupCut[]>;
  lookupHints: Record<string, (Basis & { uses: MaterialUse[] })[]>;
}

export function evidenceLabel(basis?: Partial<Basis>[]) {
  if (!basis?.length) return t("lookup.unverified");
  const labels = basis.map(({ evidence, ambiguous }) => {
    if (!evidence) return t("lookup.unverified");
    const label = [t(`lookup.${evidence}`)];
    if (ambiguous) label.push(t("lookup.ambiguous"));
    if (!["digest", "embedded", "conflict"].includes(evidence)) label.push(t("lookup.unverified"));
    return label.join(" · ");
  });
  return [...new Set(labels)].join(" / ");
}

export function cutLabel(cut: LookupCut) {
  const precision = (p: MaterialSegment["precision"]) =>
    t(p === "exact" ? "lookup.exact" : p === "export" ? "lookup.export" : "lookup.unknownRange");
  if (!cut.basis?.length) return precision(cut.precision) + " · " + t("lookup.unverified");
  return cut.basis.map(b => precision(b.precision) + " · " + evidenceLabel([b])).join(" / ");
}

// Deduplicate the selectable range, never the evidence of an individual use (DECISIONS §10).
export function lookupGroups(report: MaterialReport): LookupSnapshot {
  const groups: LookupSnapshot["groups"] = {};
  const lookupHints: LookupSnapshot["lookupHints"] = {};
  const seen = new Map<string, LookupCut & { basis: Basis[] }>();
  for (const row of report.rows) for (const origin of row.candidates) {
    const id = origin.sampleId;
    if (!id) continue;
    const cuts = groups[id] ??= [];
    for (const part of origin.segments) {
      const basis = { evidence: row.evidence, ambiguous: row.candidates.length > 1, precision: part.precision };
      if (part.precision === "sample") {
        // Sample-only matches must not acquire a selectable cut or change segment indices.
        (lookupHints[id] ??= []).push({ ...basis, uses: part.uses });
        continue;
      }
      const key = JSON.stringify([id, origin.sourceId, part.assetId, part.start.toFixed(9), part.end.toFixed(9)]);
      let cut = seen.get(key);
      if (!cut) {
        cut = { ...part, sourceId: origin.sourceId, uses: [], basis: [] };
        seen.set(key, cut);
        cuts.push(cut);
      }
      if (part.precision === "exact") cut.precision = "exact";
      cut.uses.push(...part.uses.map(use => ({ ...use, ...basis })));
      if (!cut.basis.some(b => b.evidence === basis.evidence && b.ambiguous === basis.ambiguous && b.precision === basis.precision)) {
        cut.basis.push(basis);
      }
    }
  }
  return { groups, lookupHints };
}

export function cutRange(row: SampleRow, cut?: LookupCut) {
  if (!cut || row.asset_id !== cut.assetId || cut.localStart == null || cut.localEnd == null ||
      cut.localStart < row.start || cut.localEnd > row.end || cut.localStart >= cut.localEnd) return null;
  return { assetId: row.asset_id, sampleId: row.id, start: cut.localStart, end: cut.localEnd };
}
