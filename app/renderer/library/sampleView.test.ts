import { expect, test } from "vitest";
import { EMPTY_VIEW, listFilters, restoreView, sampleFilters } from "./sampleView";

test("an older candidate tab retains its page without adding filters", () => {
  const view = restoreView(undefined, 40);
  expect(view.anchor).toBe(40);
  expect(listFilters(view, "project:x")).toEqual({});
  expect(restoreView({ anchor: -1, purpose: "removed" })).toEqual(EMPTY_VIEW);
});

test("restored list conditions compose without mutating the source tab or the default view", () => {
  const saved = {
    find: { text: "  ka ", starred: true, tags: { facets: [{ facet: "person", values: ["A"], single: true }] } },
    purpose: "speech", projectOnly: true, anchor: 20,
  };
  const view = restoreView(saved);
  const expected = {
    text: "ka", starred: true, natures: ["speech"], projectTag: "project:x",
    tags: { ...saved.find.tags, expr: "" },
  };
  expect(listFilters(view, "project:x")).toEqual(expected);
  expect(restoreView(view)).toEqual(view);
  expect(listFilters(view)).not.toHaveProperty("projectTag");
  view.find.tags.facets[0]!.values.push("B");
  expect(saved.find.tags.facets[0]!.values).toEqual(["A"]);
  expect(listFilters(EMPTY_VIEW)).toEqual({});
});

test("instant metric filters only affect the list", () => {
  const view = restoreView({
    metricsDraft: { mode: "transient", chosen: ["attackTime"], ranges: { attackTime: [0, 5] } },
  });
  expect(listFilters(view).metrics?.conditions).toEqual([{ metric: "attackTime", min: 0, max: 5 }]);
  expect(sampleFilters(view)).toEqual({});
});
