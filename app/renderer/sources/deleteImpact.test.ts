import { expect, test } from "vitest";
import type { DeletePreview } from "../api/types";
import { deleteImpact } from "./deleteImpact";

const source: DeletePreview = { sourceId: "a", rootId: null, path: "a.wav", mediaState: "available", samples: 4,
  independentSamples: 0, generatedAssets: 2, segments: 3, hints: 1, rangeTags: 2, oped: 1, activeJobs: [] };

test("selecting a slice keeps the source record and text, including any existing slices", () => {
  expect(deleteImpact([source])).toMatchObject({ samples: 4, remove: [source], text: { n: 3 } });
  expect(deleteImpact([source], 1)).toMatchObject({ kept: 1, samples: 3, remove: [], text: { n: 0 } });
  expect(deleteImpact([{ ...source, independentSamples: 1 }], 2)).toMatchObject({ kept: 3, samples: 1 });
});

test("mixed selection only retains text for sources being released for the first time", () => {
  const keep = { ...source, sourceId: "b", independentSamples: 2 };
  const remove = { ...source, sourceId: "c", mediaState: "released" as const, samples: 1, independentSamples: 1 };
  expect(deleteImpact([source, keep, remove])).toEqual({ kept: 2, samples: 7, released: 1,
    release: [keep], remove: [source, remove], tracks: 4, text: { n: 6, h: 2, g: 4, o: 2 } });
});
