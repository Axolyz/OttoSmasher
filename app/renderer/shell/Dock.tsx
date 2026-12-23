import { FileAudio, Play, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { RhythmSound } from "../api/types";
import { AudioButton } from "../components/AudioButton";
import { Button } from "../components/Button";
import { DragMark, FileDrag } from "../components/FileDrag";
import { ProgressBar } from "../components/Controls";
import { seconds } from "../format";
import { t } from "../i18n";
import { type AuditionDetails, type AuditionVersion, audioFile, startAudition, auditionPosition, stopAudition, stopSourceRange, useAudition } from "../state/audition";
import { navigate, type Position } from "../state/navigation";
import { useApp } from "../state/store";
import s from "./Shell.module.css";

/** 当前声音的版本说明（UI_PLAN §1：原声 / 卡拍及方案；所有者 2026-10-08 的三种声音） */
function versionLabel(version: AuditionVersion, sound: RhythmSound, { plan, bpm, originalSpeed }: AuditionDetails): string {
  const base =
    version === "original"
      ? t("audition.original")
      : originalSpeed
        ? t("audition.stretchedOriginal", { plan: t(`rhythm.plan.${plan ?? "near_fast"}`) })
        : t("audition.stretchedBpm", { bpm: bpm ?? "", plan: t(`rhythm.plan.${plan ?? "near_fast"}`) });
  return sound === "voice" ? base : `${base} · ${t(`rhythm.sound.${sound}`)}`;
}

/** 全局播放条（UI_PLAN §1）：当前声音（名称、原声/卡拍及方案、进度、停止）；导出交接（最近导出的文件：普通拖动即可拖进 DAW / Finder、定位）；
 *  “资料已更新 · 刷新浏览列表”。 */
export function Dock() {
  const stale = useApp((st) => st.stale);
  const refreshLists = useApp((st) => st.refreshLists);
  const active = useAudition((st) => st.current);
  const sourceStart = useAudition((st) => st.sourceStart);
  const playing = !!active || sourceStart != null;
  const preview = useAudition((st) => st.last);
  const details = preview?.details;
  const target = preview?.request.target;
  const location: Position | undefined = target?.location ?? (target?.kind === "sample" ? { page: "library", id: target.sampleId } : undefined);
  const lastExport = useApp((st) => st.lastExport);
  const setLastExport = useApp((st) => st.setLastExport);
  const [pos, setPos] = useState(0);
  useEffect(() => {
    setPos(0);
    if (!active?.details && sourceStart == null) return;
    const id = setInterval(() => {
      if (sourceStart == null) setPos(auditionPosition() ?? 0);
      else setPos(Math.max(0, (window.otto.player.position("source") ?? sourceStart) - sourceStart));
    }, 100);
    return () => clearInterval(id);
  }, [active, sourceStart]);
  return (
    <footer className={s.dock}>
      <div className={s.np} data-testid="dock-now">
        {preview && details ? (
          <>
            <AudioButton playing={playing} file={audioFile(preview.request.name, () => preview.audio)}
              onPress={() => {
                if (sourceStart != null) stopSourceRange();
                else if (active) stopAudition();
                else void startAudition(preview.request, () => preview.audio);
              }}
              aria-label={t(playing ? "library.stop" : "player.play")}
              data-testid={playing ? "dock-stop" : "dock-replay"} />
            {location ? (
              <div className={s.npLink}>
                <Button size="sm" variant="flat" title={t("nav.locate", { name: preview.request.name })} data-testid="dock-locate"
                  onPress={() => void navigate(location)}>
                  <span className={s.npName} lang="ja" data-user-data="">{preview.request.name}</span>
                </Button>
              </div>
            ) : <span className={s.npName} lang="ja" data-user-data="">{preview.request.name}</span>}
            <span className={s.npVer} data-ver={preview.request.version} data-testid="dock-version">
              {versionLabel(preview.request.version, preview.request.sound, details)}
            </span>
            <span className={s.npBar}>
              <ProgressBar value={details.duration > 0 ? Math.min(pos, details.duration) : null} max={details.duration || 1} label={t("dock.progress")} />
            </span>
            <span className={`${s.muted} num`}>
              {seconds(Math.min(pos, details.duration))} / {seconds(details.duration)}
            </span>
          </>
        ) : (
          <>
            <span className={s.pp} aria-hidden>
              <Play size={14} />
            </span>
            <span className={s.muted}>{t("dock.idle")}</span>
          </>
        )}
      </div>
      <div className={s.grow} />
      {lastExport ? (
        <div className={s.note} data-testid="dock-export">
          <FileDrag file={async () => lastExport} title={t("dock.exportDrag")}>
            <Button size="sm" variant="flat" icon={<FileAudio />} data-testid="dock-reveal"
              onPress={() => void window.otto.files.reveal(lastExport[0]!)}>
              <span className={s.exportFile} data-user-data="">
                {lastExport.length > 1 ? t("dock.exportedN", { n: lastExport.length }) : (lastExport[0]!.split(/[\\/]/).pop() ?? "")}
              </span>
              <DragMark />
            </Button>
          </FileDrag>
          <button type="button" className={s.noteX} title={t("common.close")} onClick={() => setLastExport(null)} aria-label={t("common.close")}>
            <X size={12} />
          </button>
        </div>
      ) : null}
      {stale ? (
        <div className={s.note}>
          {t("dock.stale")}
          <button type="button" className={s.noteBtn} onClick={refreshLists} data-testid="refresh-lists">
            {t("dock.refresh")}
          </button>
        </div>
      ) : null}
    </footer>
  );
}
