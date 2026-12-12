import { useEffect, useState } from "react";
import { call, CoreFailure } from "../api/core";
import type { EditChange, EditOp } from "../api/types";
import { errorText, t } from "../i18n";

// 拖动边界时只预览停下来的那次。版本来自预览，提交时由 Core 在写事务里核对。
export function useAlignmentImpact(ops: EditOp[]) {
  const [preview, setPreview] = useState<{ key: string; changes: EditChange[]; error?: string }>();
  const key = JSON.stringify(ops.filter((op) => op.entity === "segment"));
  useEffect(() => {
    if (key === "[]") {
      setPreview(undefined);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      void call("edits.preview", { batch: { ops: JSON.parse(key) } }).then(
        ({ changes }) => live && setPreview({ key, changes }),
        (e) => live && setPreview({ key, changes: [], error: e instanceof CoreFailure ? errorText(e.wire) : String(e) }),
      );
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key]);

  const current = preview?.key === key ? preview : undefined;
  const changes = current?.changes ?? [];
  const impacts = changes.flatMap((c) => c.alignmentImpacts ?? []);
  const review = impacts.filter((a) => ["text", "timing", "linked", "detached"].includes(a.review));
  const extended = impacts.some((a) => a.nextRunId === a.runId && a.boundaryFit === "extended");
  const notice = current?.error ?? [
    review.length ? t("seg.review", { n: review.length, manual: review.filter((a) => a.manual).length }) : "",
    extended ? t("speech.unit.extended") : "",
  ].filter(Boolean).join(" ");

  async function guarded(batch: EditOp[]) {
    const segments = batch.filter((op) => op.entity === "segment");
    if (!segments.length) return batch;
    // 立即保存时可能还没等到防抖预览，先取一次版本再提交。
    const checked = current && !current.error && changes.length ? changes :
      (await call("edits.preview", { batch: { ops: segments } })).changes;
    const versions = new Map(checked.filter((c) => c.alignmentVersions).map((c) => [c.id, c.alignmentVersions]));
    return batch.map((op) => op.entity === "segment" && op.id && versions.has(op.id)
      ? { ...op, alignmentVersions: versions.get(op.id) } : op);
  }
  return { notice, guarded };
}
