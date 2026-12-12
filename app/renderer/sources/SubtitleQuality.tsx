import { Info, X } from "lucide-react";
import { useEffect, useState } from "react";
import { call, CoreFailure, useCoreEvent } from "../api/core";
import type { SubtitleEndpoint, SubtitleQualityParams, SubtitleQualityResult, SubtitleQualityRow } from "../api/types";
import { ActionList } from "../components/ActionList";
import { Button } from "../components/Button";
import { Select } from "../components/Fields";
import { Tip } from "../components/Overlay";
import { clock } from "../format";
import { errorText, t } from "../i18n";
import { useApp } from "../state/store";
import s from "./Sources.module.css";

function evidence(edge: SubtitleEndpoint) {
  const m = edge.measurement;
  const parts = [];
  if (edge.outsideSource) parts.push(t("qc.outside"));
  if (edge.gapMs != null && edge.gapMs < 0) parts.push(t("qc.overlap", { ms: -edge.gapMs }));
  const ms = edge.reason === "padding" ? m?.quietMs : m?.outsideMs;
  parts.push(t(`qc.reason.${edge.reason}`, { ms: ms ?? 0 }));
  return parts.join(" · ");
}

function detail(edge: SubtitleEndpoint) {
  const m = edge.measurement;
  if (!m) return evidence(edge);
  return t("qc.measurement", { inside: m.insideDb, outside: m.outsideDb ?? "—", threshold: m.thresholdDb, floor: m.floorDb });
}

type Level = NonNullable<SubtitleQualityParams["level"]>;
export function SubtitleQuality(props: {
  sourceId: string;
  mixes: { id: string; label: string }[];
  name: (id: string) => string | undefined;
  loaded: string | null;
  onClose: () => void;
  onLocate: (row: SubtitleQualityRow, assetId: string | null) => void;
  onPlay: (a: number, b: number) => void;
  onMenu: (id: string, at: { x: number; y: number }) => void;
}) {
  const { sourceId } = props;
  const [level, setLevel] = useState<Level>("normal");
  const [focus, setFocus] = useState<string | null>(null);
  const [result, setResult] = useState<SubtitleQualityResult>();
  const [revision, refresh] = useState(0);
  const [error, setError] = useState("");
  const toast = useApp((st) => st.toast);
  const reload = () => refresh((n) => n + 1);
  useCoreEvent("subtitleQuality.changed", (data) => {
    if ((data as { sourceId: string }).sourceId === sourceId) reload();
  });
  useCoreEvent("data.changed", (data) => {
    const ch = data as Record<string, string[]>;
    if (ch.segment || ch.asset || ch.source?.includes(sourceId)) reload();
  });
  useEffect(() => {
    let live = true;
    void call("subtitleQuality.scan", { sourceId, level }).then(
      (r) => {
        if (!live) return;
        setResult(r);
        setError("");
      },
      (e) => {
        if (!live) return;
        setResult(undefined);
        setError(e instanceof CoreFailure ? errorText(e.wire) : String(e));
      },
    );
    return () => { live = false; };
  }, [sourceId, revision, level]);
  const fail = (e: unknown) => {
    toast({ text: e instanceof CoreFailure ? errorText(e.wire) : String(e), tone: "error" });
    reload();
  };
  const configure = (mixId: string | null) => {
    setFocus(null);
    void call("subtitleQuality.configure", { sourceId, mixId }).catch(fail);
  };
  const rows = result?.rows.filter((r) => r.selected) ?? [];
  const row = rows.find((r) => r.id === focus);
  const ready = !!result?.assetId && props.loaded === result.assetId && result.status !== "failed";
  const play = (point?: number) => {
    if (!ready || !row) return;
    if (point == null) props.onPlay(row.start, row.end);
    else props.onPlay(Math.max(0, point - 0.45), point + 0.45);
  };
  return (
    <div className={s.transcript} data-testid="quality">
      <div className={s.qualityBar}>
        <strong>{t("qc.title")}</strong>
        <Tip content={t("qc.help")}><Button variant="flat" size="sm" icon={<Info />} aria-label={t("qc.help")} /></Tip>
        <span className={s.grow} />
        <Button variant="flat" size="sm" onPress={props.onClose} icon={<X />} aria-label={t("common.close")} data-testid="qc-close" />
      </div>
      {error ? <Button size="sm" onPress={reload}>{error} · {t("common.retry")}</Button> : null}
      {!result && !error ? t("common.loading") : null}
      {result ? <>
        <div className={s.qualityBar}>
          <Select testId="qc-track" label={t("qc.track")} value={result.mixId ?? "vocal"}
            options={[{ id: "vocal", label: t("qc.vocal") }, ...props.mixes]}
            onChange={(id) => configure(id === "vocal" ? null : id)} />
          <Select testId="qc-filter" label={t("qc.filter")} value={level}
            options={["strong", "normal", "wide", "all"].map((id) => ({ id, label: t(`qc.${id}`) }))}
            onChange={(id) => setLevel(id as Level)} />
        </div>
        <div className={s.qualitySummary} data-testid="qc-coverage" data-status={result.status} aria-live="polite">
          <span>{t("qc.coverage", { total: result.totalEndpoints, timeline: result.timelineChecked, audio: result.audioChecked })}</span>
          <span className={result.error ? s.warn : undefined}>
            {t(`qc.status.${result.status}`)} {result.assetId ? props.name(result.assetId) : ""}
            {result.error ? <> · {errorText(result.error)} <Button size="sm" onPress={() => configure(result.mixId)}>{t("common.retry")}</Button></> : null}
          </span>
          <span data-testid="qc-progress">{t("qc.progress", {
            done: result.selectedListened, scope: result.selected, flags: result.flagged, left: result.remaining,
          })}</span>
        </div>
        {row ? <div className={s.qualityBar}>
          <Button size="sm" isDisabled={!ready} onPress={() => play(row.start)} data-testid="qc-head">{t("qc.head")}</Button>
          <Button size="sm" isDisabled={!ready} onPress={() => play(row.end)} data-testid="qc-tail">{t("qc.tail")}</Button>
          <Button size="sm" isDisabled={!row.token} data-testid="qc-listened"
            onPress={() => { if (row.token) void call("subtitleQuality.listened", { sourceId, tokens: [row.token], listened: !row.listened }).catch(fail); }}>
            {t(row.listened ? "qc.undo" : "qc.listened")}
          </Button>
        </div> : null}
        <div className={s.qualityList}>
          <ActionList<SubtitleQualityRow> label={t("qc.title")} items={rows} textValue={(r) => r.text}
            current={row?.id ?? null} rowTestId="qc-row"
            empty={<span>{t(result.status === "ready" ? "qc.none" : "qc.noRows")}</span>}
            onPress={(id) => {
              const target = rows.find((r) => r.id === id);
              if (!target) return;
              setFocus(id);
              props.onLocate(target, result.assetId);
            }}
            onDouble={(id) => { if (id === row?.id) play(); }}
            onContext={props.onMenu}
            render={(r) => (
              <div className={s.qualityRow}>
                <div className={s.rowTitle}><span className="num">{clock(r.start, 2)}</span> <span data-user-data="">{r.text}</span></div>
                <div className={r.listened ? s.keep : r.rank === 3 ? s.warn : s.muted}>
                  {r.listened ? "✓ " : ""}
                  <span title={detail(r.head)}>{t("qc.head")} · {evidence(r.head)}</span>
                  {" / "}
                  <span title={detail(r.tail)}>{t("qc.tail")} · {evidence(r.tail)}</span>
                </div>
              </div>
            )} />
        </div>
      </> : null}
    </div>
  );
}
