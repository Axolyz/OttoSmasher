import type { DeletePreview } from "../api/types";

// Counts in the preview describe what exists before deletion. Only an available
// source with independent slices retains its record and text layer.
export function deleteImpact(previews: DeletePreview[], selected = 0) {
  const release: DeletePreview[] = [];
  const remove: DeletePreview[] = [];
  let kept = 0, samples = 0, released = 0;
  for (const p of previews) {
    const keep = p.mediaState === "available" ? p.independentSamples + (previews.length === 1 ? selected : 0) : 0;
    samples += p.samples - keep;
    if (keep) {
      release.push(p);
      kept += keep;
    } else {
      remove.push(p);
      if (p.mediaState === "released") released++;
    }
  }
  const total = (key: "segments" | "hints" | "rangeTags" | "oped" | "generatedAssets") =>
    remove.reduce((n, p) => n + p[key], 0);
  return { release, remove, kept, samples, released, tracks: total("generatedAssets"),
    text: { n: total("segments"), h: total("hints"), g: total("rangeTags"), o: total("oped") } };
}
