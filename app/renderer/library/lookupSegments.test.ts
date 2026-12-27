import { expect, test } from "vitest";
import type { MaterialMatch, MaterialSegment } from "../api/types";
import { cutLabel, evidenceLabel, lookupGroups } from "./lookupSegments";

function match(evidence: MaterialMatch["evidence"], precision: MaterialSegment["precision"], item: string): MaterialMatch {
  const uses = [{ project: "p", track: "t", item, take: "1", duration: 1, position: 2,
    fileStart: 0, fileEnd: 1, reason: precision === "exact" ? null : "mapping" }];
  return { input: item, evidence, uses, candidates: [{
    sampleId: "a", sourceId: "s", start: 0, end: 1, name: "name", online: true,
    segments: [{ assetId: "asset", precision, start: 0, end: 1, localStart: 0, localEnd: 1, uses }],
  }] };
}

test("merging equal cuts preserves each use's evidence and precision across reloads", () => {
  const rows = [match("digest", "export", "1"), match("filename", "exact", "2"),
    match("conflict", "exact", "3"), match("filename", "exact", "4")];
  const snapshot = lookupGroups({ rows, errors: [] });
  expect(snapshot.groups.a).toHaveLength(1);
  const cut = JSON.parse(JSON.stringify(snapshot)).groups.a[0];
  expect(cut.basis).toHaveLength(3);
  expect(cut.uses).toMatchObject(rows.map(r => ({
    item: r.input, evidence: r.evidence, precision: r.candidates[0]!.segments[0]!.precision,
  })));
  expect(cutLabel(cut)).toBe("导出范围 · 内容一致 / 工程区间 · 同名候选 · 未核验 / 工程区间 · 内容已变");
  expect(cutLabel({ ...cut, basis: undefined })).toBe("工程区间 · 未核验");
});

test("sample-only hints and ambiguity survive without changing cut indices", () => {
  const row = match("partial", "sample", "1");
  row.candidates.push({ ...row.candidates[0]!, sampleId: "b" });
  const tab = lookupGroups({ rows: [row, match("embedded", "exact", "2")], errors: [] });
  expect(tab.groups.b).toEqual([]);
  expect(tab.lookupHints.b?.[0]?.uses[0]?.item).toBe("1");
  expect(evidenceLabel(tab.lookupHints.a)).toBe("部分匹配 · 多个可能来源 · 未核验");
  expect(cutLabel(tab.groups.a![0]!)).toBe("工程区间 · WAV 内嵌来源");
});
