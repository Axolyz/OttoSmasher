import { AudioButton } from "../components/AudioButton";
import { FileDrag, fileGroup } from "../components/FileDrag";
import { audioFile } from "../state/audition";
// 分离结果 · 声音资产（规格 05 §5.5.2；任务抽屉「打开结果」）：每个声部可试听、保存为采样、⌥/Alt 拖出。
// 保存为采样 = 统一的建采样动作（所有者 2026-10-09；来源 = 分离声部）：小面板里名称按规则预填（原片 · 模型 · 声部），性质按声部角色预填（C2），都可改。
// 结果不会自动保存为采样，也不会自动设为默认轨。
import { Save } from "lucide-react";
import { useEffect, useState } from "react";
import { ClipPanel } from "../sources/ClipPanel";
import { call } from "../api/core";
import type { AssetRecord } from "../api/types";
import { Button } from "../components/Button";
import { beginDragOut } from "../dragout";
import { seconds } from "../format";
import { t } from "../i18n";
import { assetLabel } from "../library/StageSpeech";
import { startAudition, stopAudition, useAudition } from "../state/audition";
import { useApp } from "../state/store";
import s from "./TaskDrawer.module.css";

type ResultAsset = AssetRecord;

export function SeparationResults({ jobId }: { jobId: string }) {
  const toast = useApp((st) => st.toast);
  const [rows, setRows] = useState<ResultAsset[] | null>(null);
  const playing = useAudition((st) => {
    const target = st.current?.request.target;
    return target?.kind === "stem" ? target.assetId : null;
  });
  const [clipFor, setClipFor] = useState<string | null>(null);
  const setPage = useApp((st) => st.setPage);
  const setOpenSample = useApp((st) => st.setOpenSample);
  useEffect(() => {
    void call("separation.results", { jobId }).then(setRows, () => setRows([]));
  }, [jobId]);
  const clip = (a: ResultAsset) => ({ assetId: a.id, start: 0, end: a.duration, content: a.stem_name ?? "", track: a.stem_name ?? "" });
  const file = (a: ResultAsset) => audioFile(assetLabel(a), () => clip(a));
  const audition = (a: ResultAsset) => {
    if (playing === a.id) return stopAudition();
    return startAudition({ target: { kind: "stem", assetId: a.id }, name: assetLabel(a) }, () => clip(a));
  };
  if (!rows) return null;
  if (!rows.length) return <div className={s.none}>{t("sep.resultsNone")}</div>;
  return (
    <div className={s.results} data-testid="sep-results">
      <div className={s.resultsHead}>
        <FileDrag inline file={fileGroup(rows.map(file))} testId="sep-drag-all" title={t("sep.dragAll")}>
          {t("sep.resultsTitle", { n: rows.length })}
        </FileDrag>
      </div>
      {rows.map((a) => (
        <div
          key={a.id}
          className={s.resultRow}
          title={t("sep.dragHint")}
          onPointerDown={(e) => {
            if ((e.target as Element).closest("button")) return;
            beginDragOut(e, () => file(a)(true));
          }}
          data-audio-row=""
        >
          <b>{a.stem_name}</b>
          <AudioButton file={file(a)} playing={playing === a.id}
            duration={t("format.sec", { v: seconds(a.duration) })} onPress={() => void audition(a)} data-testid="sep-play" />
          {a.roles.length ? <span className={s.chip}>{a.roles.map((r) => t(`role.${r}`)).join(" + ")}</span> : null}
          <span className={s.grow} />
          <ClipPanel
            from={{ kind: "stem", assetId: a.id }}
            assetId={a.id}
            track={a.stem_name ?? ""}
            sel={null}
            isOpen={clipFor === a.id}
            onOpenChange={(o) => setClipFor(o ? a.id : null)}
            afterSave={(id, name) =>
              toast({ text: t("clip.savedHere", { name }), action: { label: t("clip.open"), run: () => (setOpenSample(id), setPage("library")) } })
            }
            trigger={
              <Button size="sm" variant="flat" icon={<Save />} data-testid="sep-save">
                {t("sep.saveAsSample")}
              </Button>
            }
          />
        </div>
      ))}
    </div>
  );
}
