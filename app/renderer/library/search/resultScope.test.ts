import { expect, test } from "vitest";
import { resultScope } from "./resultScope";

test("speech and pitch reuse the saved filters, independent of playback and browse settings", () => {
  const filters = { text: "a", projectTag: "#one", starred: true, createdBySession: "s1" };
  expect(resultScope({ kind: "speech", scope: { scope: filters, bpm: 120 } })).toEqual(filters);
  expect(resultScope({ kind: "pitch", scope: { scope: { ...filters, roles: [] } } })).toEqual(filters);
  const tracks = { sourceId: "original", roles: ["vocal"] };
  expect(resultScope({ kind: "pitch", scope: { scope: tracks } })).toEqual(tracks);
});

test("pronunciation intersects both ID restrictions in the pinned order and retains filters", () => {
  const filters = { orderedIds: ["a", "b", "c"], sourceId: "one" };
  const scope = { filters, sampleIds: ["c", "d", "a"] };
  expect(resultScope({ kind: "pronunciation", scope })).toEqual({ sourceId: "one", orderedIds: ["c", "a"] });
  expect(resultScope({ kind: "pronunciation", scope: { filters } })).toEqual(filters);
});

test("an empty candidate set stays empty, even after the original tab closes", () => {
  for (const scope of [{ sampleIds: [] }, { filters: { orderedIds: [] } },
    { sampleIds: ["a"], filters: { orderedIds: ["b"] } }]) {
    expect(resultScope({ kind: "pronunciation", scope })).toEqual({ orderedIds: [] });
  }
  expect(resultScope({ kind: "speech", scope: { scope: { orderedIds: [] } } })).toEqual({ orderedIds: [] });
});
