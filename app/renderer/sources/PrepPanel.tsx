// 准备清单（UI_PLAN §4、§8；原型 prepSteps / 「准备 ▾」）：顶栏里的分段进度，点开是锚定小面板——
// 字幕标记、整轨人声分离、默认人声轨、默认音效轨、OP/ED、字幕候选、语音分析。每项写现状并带入口；没有顺序、不强制。
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { usePageChanges, usePageSnapshot } from "../api/pageRead";
import { segmentsChanged } from "../api/changes";
import { call } from "../api/core";
import type { PrepAsset, SourceRow } from "../api/types";
import { Button } from "../components/Button";
import { StepsBar } from "../components/Controls";
import { AnchoredPanel } from "../components/Panel";
import { t } from "../i18n";
import s from "./Sources.module.css";

type AssetRef = PrepAsset;
export type PrepAction = "subimport" | "separate" | "tracks" | "oped" | "candidates" | "speech";

function assetText(a: AssetRef | null): string {
  if (!a) return "";
  if (a.origin === "stream") return `${t("track.mix")} · ${t("sources.trackN", { n: (a.streamOrdinal ?? 0) + 1 })}`;
  return [a.model, a.stem].filter(Boolean).join(" · ");
}

export function PrepPanel(props: { source: SourceRow; onAction: (a: PrepAction) => void }) {
  const [open, setOpen] = useState(false);
  const { id, version } = props.source;
  const [revision, refresh] = useState(0);
  usePageChanges("sources", changes => {
    // Some asset and analysis events have no source scope. Keep those conservative.
    const other = Object.keys(changes).some(key =>
      !["source", "segment", "segment_source", "segment_scoped"].includes(key));
    if (other || changes.source?.includes(id) || segmentsChanged(changes, id)) refresh(n => n + 1);
  });
  const prep = usePageSnapshot("sources", id, JSON.stringify([version, revision]),
    () => call("sources.prep", { id }), () => {});
  if (!prep) return null;
  const items: Array<{ key: string; ok: boolean; name: string; state: string; action: PrepAction; label: string; disabled?: boolean }> = [
    {
      key: "sub",
      ok: prep.subtitle.ok,
      name: t("prep.subtitle"),
      state: prep.subtitle.ok ? t("prep.subtitleOk", { n: prep.subtitle.markers }) : t("prep.subtitleNo"),
      action: "subimport",
      label: t("prep.import"),
    },
    { key: "sep", ok: prep.separation.ok, name: t("prep.separation"), state: prep.separation.ok ? assetText(prep.separation.asset) : t("prep.separationNo"), action: "separate", label: t("prep.separate") },
    { key: "dv", ok: prep.defaultVocal.ok, name: t("prep.defaultVocal"), state: prep.defaultVocal.ok ? assetText(prep.defaultVocal.asset) : t("prep.unset"), action: "tracks", label: t("prep.assign") },
    { key: "ds", ok: prep.defaultSfx.ok, name: t("prep.defaultSfx"), state: prep.defaultSfx.ok ? assetText(prep.defaultSfx.asset) : t("prep.unset"), action: "tracks", label: t("prep.assign") },
    { key: "op", ok: prep.oped.ok, name: t("prep.oped"), state: prep.oped.ok ? t("prep.opedOk", { n: prep.oped.count }) : t("prep.opedNo"), action: "oped", label: t("prep.opedAction") },
    {
      key: "candidates",
      ok: prep.subtitleCandidates.ok,
      name: t("library.subtitleCandidate"),
      state: t(prep.subtitleCandidates.ok ? "prep.enabled" : "prep.disabled"),
      action: "candidates",
      label: t("prep.configure"),
    },
    {
      key: "sp",
      ok: prep.speech.ok,
      name: t("prep.speech"),
      state:
        t("prep.speechN", { analyzed: prep.speech.analyzed, n: prep.speech.speech }) +
        (prep.speech.unreadable ? t("prep.speechUnreadable", { n: prep.speech.unreadable }) : ""),
      action: "speech",
      label: t("prep.speechAction"),
      disabled: prep.speech.speech === 0,
    },
  ];
  return (
    <AnchoredPanel
      isOpen={open}
      onOpenChange={setOpen}
      title={t("prep.title")}
      aux={t("prep.note")}
      width={460}
      testId="prep-panel"
      trigger={
        <Button variant="secondary" size="sm" data-testid="prep">
          {t("prep.title")}
          <StepsBar steps={items.map((i) => i.ok)} label={t("prep.title")} />
          <ChevronDown size={13} />
        </Button>
      }
    >
      <div className={s.prepList}>
        {items.map((i) => (
          <div key={i.key} className={s.prepRow} data-ok={i.ok || undefined} data-testid={`prep-${i.key}`}>
            <span className={s.prepDot} />
            <span className={s.prepName}>{i.name}</span>
            <span className={s.prepState} title={i.state} data-user-data="">
              {i.state}
            </span>
            <Button
              size="sm"
              variant="flat"
              isDisabled={i.disabled}
              onPress={() => {
                setOpen(false);
                props.onAction(i.action);
              }}
            >
              {i.label}
            </Button>
          </div>
        ))}
      </div>
    </AnchoredPanel>
  );
}
