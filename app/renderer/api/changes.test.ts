import { expect, it } from "vitest";
import { segmentsChanged, timelineChanged } from "./changes";

it("avoids unrelated timeline reads without losing unscoped events", () => {
  const c = { segment: ["a"], segment_scoped: ["a"], segment_source: ["one"] };
  expect(segmentsChanged(c, "two")).toBe(false);
  expect(segmentsChanged({ ...c, segment: ["a", "b"] }, "two")).toBe(true);
  expect(timelineChanged({ sample: ["s"], sample_metadata: ["s"] })).toBe(false);
  expect(timelineChanged({ sample: ["s"], sample_metadata: ["s"], sample_timeline: ["s"] })).toBe(true);
});
