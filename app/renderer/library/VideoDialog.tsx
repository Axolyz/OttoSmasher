// 导出视频片段（规格 12 §12.5、16 R21.9；原型 videoModal；Q8：没有画面报错并给「画面绑定…」，不生成黑屏）。
// 原声版画面原速；卡拍版两种画面：按同一映射变速（音画同步）/ 原速画面（带原声，另存卡拍 WAV 与映射清单）。可选不带声音。
// 编码在任务里做；完成后播放条显示导出的文件（exports.videoDone）。
// 命中（12 §12.5“卡拍版只能导出完整采样或命中”）用同一个对话框：卡拍版按命中证据所选的方案（与命中卡拍试听 / WAV 相同），只有语音命中有。
import { useEffect, useState } from "react";
import { ExportCancelled } from "../state/delivery";
import { CoreFailure, call } from "../api/core";
import { Select } from "../components/Fields";
import { clock } from "../format";
import { evidenceLabel, type LookupUse } from "./lookupSegments";
import type { RhythmPlan, SampleRow } from "../api/types";
import { Button } from "../components/Button";
import { Callout, Checkbox, Segmented } from "../components/Controls";
import { DialogBox } from "../components/Overlay";
import { exportVideoClip, rhythmOptions, sampleSound } from "../state/sound";
import { errorText, t } from "../i18n";
import { useApp } from "../state/store";
import s from "./Library.module.css";

export interface VideoRequest {
  sample: SampleRow;
  segment?: { start: number; end: number; uses: LookupUse[] };
  /** 舞台上的临时方案（卡拍版用） */
  plan?: RhythmPlan;
  mora?: boolean;
  longVowel?: boolean;
  /** 命中：sample = 命中所在的采样（画面按它的有效画面） */
  hit?: { resultId: string; rank: number; index: number; label: string; stretch: boolean };
}

const hasSpeechStretch = (nature: string) => nature === "speech" || nature === "unclassified";

export function VideoDialog(props: { req: VideoRequest | null; onClose: () => void; onBind: (r: SampleRow) => void }) {
  const toast = useApp((st) => st.toast);
  const r = props.req?.sample ?? null;
  const hit = props.req?.hit ?? null;
  const segment = props.req?.segment;
  const usable = segment?.uses.filter(u => !u.reason && u.duration != null && u.duration > 0) ?? [];
  const [useIndex, setUseIndex] = useState("0");
  const canStretch = hit ? hit.stretch : !!r && hasSpeechStretch(r.nature);
  const [version, setVersion] = useState<"original" | "stretched" | "project">("original");
  const [picture, setPicture] = useState<"synced" | "original">("synced");
  const [audio, setAudio] = useState(true);
  const [mode, setMode] = useState<string | null>(null);
  const [error, setError] = useState<{ text: string; none: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!r) return;
    setUseIndex("0");
    setVersion("original");
    setPicture("synced");
    setAudio(true);
    setError(null);
    setMode(null);
    void call("visuals.forSample", { id: r.id }).then(
      (p) => {
        setMode(p.binding ? p.binding.mode : null);
        if (!p.binding) setError({ text: t("error.visual-none"), none: true });
      },
      () => {},
    );
  }, [r?.id, segment]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = async () => {
    if (!r) return;
    setBusy(true);
    try {
      if (version === "project" && !segment) return;
      const res = await exportVideoClip(segment
        ? { kind: "range", sampleId: r.id, assetId: r.asset_id, start: segment.start, end: segment.end, version,
            targetDuration: version === "project" ? usable[Number(useIndex)]?.duration : undefined, ...rhythmOptions(props.req ?? {}) }
        : hit
        ? { kind: "hit", resultId: hit.resultId, rank: hit.rank, index: hit.index, version: version === "stretched" ? "stretched" : "original" }
        : sampleSound(r.id, version === "stretched" ? "stretched" : "original", props.req ?? {}), { picture, audio });
      if (res.reused && res.path) {
        toast({ text: t("video.reused"), action: { label: t("sources.reveal"), run: () => void window.otto.files.reveal(res.path!) } });
      } else toast({ text: t("video.queued", { name: hit ? hit.label : r.name }) });
      props.onClose();
    } catch (e) {
      if (e instanceof ExportCancelled) return;
      const wire = e instanceof CoreFailure ? e.wire : null;
      setError({ text: wire ? errorText(wire) : String(e), none: wire?.code === "visual-none" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogBox
      isOpen={!!r}
      onClose={props.onClose}
      title={t("video.title")}
      sub={r ? `${hit ? hit.label : r.name} · ${mode ? t(`visual.mode.${mode}`) : t("stagePic.none")}` : undefined}
      width={520}
      testId="video-dialog"
      footer={
        <>
          <Button variant="flat" onPress={props.onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onPress={() => void go()} isDisabled={busy || !mode} data-testid="video-go">
            {t("video.go")}
          </Button>
        </>
      }
    >
      <div className={s.hintText}>{t("video.say")}</div>
      {segment && <div className="num">{clock(segment.start)} – {clock(segment.end)}</div>}
      {r && (canStretch || usable.length > 0) ? (
        <div className={s.editGrid}>
          <span>{t("video.version")}</span>
          <Segmented<"original" | "stretched" | "project">
            value={version}
            onChange={setVersion}
            label={t("video.version")}
            options={[
              { id: "original", label: t("video.original") },
              ...(canStretch ? [{ id: "stretched" as const, label: t("video.stretched") }] : []),
              ...(usable.length ? [{ id: "project" as const, label: t("lookup.project") }] : []),
            ]}
          />
          {version === "project" && <>
            <span>{t("lookup.use")}</span>
            <Select label={t("lookup.use")} testId="project-use" value={useIndex} onChange={setUseIndex}
              options={usable.map((u, i) => ({ id: String(i),
                label: [u.project.split(/[\\/]/).pop(), u.track, u.take, clock(u.position), clock(u.duration), evidenceLabel([u])].join(" · ") }))} />
            <span className={s.hintText}>{t("lookup.uniform")}</span>
          </>}
          {version === "stretched" && !segment ? (
            <>
              <span>{t("video.picture")}</span>
              <Segmented<"synced" | "original">
                value={picture}
                onChange={setPicture}
                label={t("video.picture")}
                options={[
                  { id: "synced", label: t("video.synced") },
                  { id: "original", label: t("video.originalSpeed") },
                ]}
              />
            </>
          ) : null}
        </div>
      ) : null}
      <Checkbox isSelected={audio} onChange={setAudio} label={t("video.audio")}>
        {t("video.audio")}
      </Checkbox>
      {error ? (
        <Callout tone="bad" testId="video-error">
          {error.text}
          {error.none && r ? (
            <Button size="sm" variant="flat" onPress={() => props.onBind(r)} data-testid="video-bind">
              {t("visual.menu")}
            </Button>
          ) : null}
        </Callout>
      ) : null}
    </DialogBox>
  );
}
