import { expect, test } from "vitest";
import type { DeletePreview } from "../api/types";
import { t } from "../i18n";
import { previewText } from "./AgentLink";

test("source confirmation warns about rescanning only when removing a folder-managed record", () => {
  const source: DeletePreview = { sourceId: "a", rootId: "folder", path: "a.wav", mediaState: "available",
    samples: 1, independentSamples: 0, generatedAssets: 0, segments: 0, hints: 0, rangeTags: 0, oped: 0, activeJobs: [] };
  const preview = (changes: Partial<DeletePreview>) =>
    previewText({ method: "sources.delete", preview: { ...source, ...changes } });
  const warning = t("sources.deleteRescan");
  expect(preview({})).toContain(warning);
  expect(preview({ rootId: null })).not.toContain(warning);
  expect(preview({ independentSamples: 1 })).not.toContain(warning);
  expect(preview({ independentSamples: 1, mediaState: "released" })).toContain(warning);
});
