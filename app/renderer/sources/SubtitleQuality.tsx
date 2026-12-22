import { AudioButton, type AudioFile } from "../components/AudioButton";
import { ChevronDown, ChevronUp, Info, X } from "lucide-react";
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
import { isTyping } from "./waveKeys";
import { TimingEditor, TimingReview, useTimingDrafts } from "./TimingDrafts";
import s from "./Sources.module.css";
import { evidence, measuredOutside } from "./timingEvidence";

function detail(edge: SubtitleEndpoint) {
  const m = edge.measurement;
  if (!m) return evidence(edge);
  return [
    t("qc.measurement", { inside: m.insideDb, outside: m.outsideDb ?? "—", threshold: m.thresholdDb, floor: m.floorDb }),
    t("qc.continuity", { gate: (m.thresholdDb - 4).toFixed(1), inward: m.activeMs, outward: measuredOutside(m.outsideMs) }),
    edge.gapMs == null ? "" : edge.gapMs < 0 ? t("qc.overlap", { ms: -edge.gapMs }) : t("qc.gap", { ms: edge.gapMs }),
  ].filter(Boolean).join("\n");
}

type Level = NonNullable<SubtitleQualityParams["level"]>;
export function SubtitleQuality(props: {
  sourceId: string;
  duration: number;
  mixes: { id: string; label: string }[];
  name: (id: string) => string | undefined;
  loaded: string | null;
  onClose: () => void;
  onLocate: (row: SubtitleQualityRow, assetId: string | null, play: boolean) => void;
  file: (a: number, b: number) => AudioFile;
  onPlay: (a: number, b: number) => void;
  onMenu: (id: string, at: { x: number; y: number }) => void;
}) {
  const { sourceId } = props;
  const [level, setLevel] = useState<Level>("normal");
  const [includeOped, setIncludeOped] = useState(false);
  const [fine, setFine] = useState(false);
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
    if (ch.segment || ch.oped || ch.asset || ch.source?.includes(sourceId)) reload();
  });
  useEffect(() => {
    let live = true;
    void call("subtitleQuality.scan", { sourceId, level, includeOped }).then(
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
  }, [sourceId, revision, level, includeOped]);
  const fail = (e: unknown) => {
    toast({ text: e instanceof CoreFailure ? errorText(e.wire) : String(e), tone: "error" });
    reload();
  };
  const configure = (mixId: string | null) => {
    setFocus(null);
    void call("subtitleQuality.configure", { sourceId, mixId }).catch(fail);
  };
  const rows = result?.rows.filter((r) => r.selected) ?? [];
  const index = rows.findIndex((r) => r.id === focus);
  const row = rows[index];
  const timing = useTimingDrafts(sourceId, row, rows, props.duration);
  const ready = !!result?.assetId && props.loaded === result.assetId && result.status !== "failed";
  const locate = (id: string, play: boolean) => {
    const target = rows.find((r) => r.id === id);
    if (!target || !result) return;
    setFocus(id);
    props.onLocate(target, result.assetId, play && !!result.assetId && result.status !== "failed");
  };
  const step = (dir: number) => {
    const target = rows[index + dir];
    if (target) locate(target.id, true);
  };
  const edgeRange = (side: "head" | "tail"): [number, number] => {
    if (!row || !ready) return [0, 0];
    const point = side === "head" ? row.start : row.end;
    const edge = row[side];
    // 非重叠接话的两个端点合在同一段上下文里听。不能用筛选列表里的上一条代替真正的邻句。
    const gap = edge.reason === "shared" && edge.gapMs != null ? Math.max(0, edge.gapMs) / 1000 : 0;
    return [Math.max(0, point - 0.45 - (side === "head" ? gap : 0)), point + 0.45 + (side === "tail" ? gap : 0)];
  };
  const [marking, setMarking] = useState(false);
  const mark = async (advance: boolean) => {
    if (!row?.token || marking) return;
    setMarking(true);
    try {
      if (!advance || !row.listened) {
        await call("subtitleQuality.listened", { sourceId, tokens: [row.token], listened: advance || !row.listened });
      }
      if (advance) step(1);
    } catch (e) {
      fail(e);
    } finally {
      setMarking(false);
    }
  };
  const shortcuts = (e: React.KeyboardEvent) => {
    if (timing.review.length || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.nativeEvent.isComposing || isTyping(document.activeElement)
      || !e.currentTarget.contains(e.target as Node)) return;
    const actions: Record<string, () => void> = {
      j: () => step(1), k: () => step(-1), a: () => props.onPlay(...edgeRange("head")), d: () => props.onPlay(...edgeRange("tail")),
      r: () => row && locate(row.id, true), h: () => void mark(true),
      ...(fine ? {
        t: () => ready && timing.draft && !timing.conflict && props.onPlay(timing.draft.start, timing.draft.end),
        "1": () => timing.nudge("start", -10), "2": () => timing.nudge("start", 10),
        "3": () => timing.nudge("end", -10), "4": () => timing.nudge("end", 10),
      } : {}),
    };
    const act = actions[e.key.toLowerCase()];
    if (!act) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat && !marking) act();
  };
  return (
    <div className={s.transcript} onKeyDownCapture={shortcuts} data-testid="quality">
      <div className={s.qualityBar}>
        {!fine && <strong>{t("qc.title")}</strong>}
        <Button size="sm" aria-pressed={fine} variant={fine ? "flat" : "secondary"} data-testid="qc-fine"
          onPress={() => setFine(!fine)}>{t(fine ? "qc.back" : "qc.fine")}</Button>
        <Tip content={t("qc.help")}><Button variant="flat" size="sm" icon={<Info />} aria-label={t("qc.help")} /></Tip>
        <span className={s.grow} />
        {result && timing.drafts.length > 0 &&
          <Button size="sm" data-testid="qc-batch" onPress={() => timing.setReview(timing.drafts)}>{t("qc.preview", { n: timing.drafts.length })}</Button>}
        <Button variant="flat" size="sm" onPress={props.onClose} icon={<X />} aria-label={t("common.close")} data-testid="qc-close" />
      </div>
      {error ? <Button size="sm" onPress={reload}>{error} · {t("common.retry")}</Button> : null}
      {!result && !error ? t("common.loading") : null}
      {result ? <>
        {!fine && <div className={s.qualityBar}>
          <Select testId="qc-track" label={t("qc.track")} value={result.mixId ?? "vocal"}
            options={[{ id: "vocal", label: t("qc.vocal") }, ...props.mixes]}
            onChange={(id) => configure(id === "vocal" ? null : id)} />
          <Select testId="qc-filter" label={t("qc.filter")} value={level}
            options={["strong", "normal", "wide", "all"].map((id) => ({ id, label: t(`qc.${id}`) }))}
            onChange={(id) => setLevel(id as Level)} />
          {result.rows.some((r) => r.oped) ? (
            <Button size="sm" variant="flat" data-testid="qc-oped" aria-expanded={includeOped} onPress={() => setIncludeOped(!includeOped)}>
              {t(includeOped ? "qc.hideOped" : "qc.showOped")}
            </Button>
          ) : null}
        </div>}
        <div className={s.qualitySummary} data-testid="qc-coverage" data-status={result.status} aria-live="polite">
          {!fine && <span>{t("qc.coverage", { total: result.totalEndpoints, timeline: result.timelineChecked, audio: result.audioChecked })}</span>}
          {(!fine || result.status !== "ready") && <span className={result.error ? s.warn : undefined}>
            {t(`qc.status.${result.status}`)} {result.assetId ? props.name(result.assetId) : ""}
            {result.error ? <> · {errorText(result.error)} <Button size="sm" onPress={() => configure(result.mixId)}>{t("common.retry")}</Button></> : null}
          </span>}
          <span data-testid="qc-progress">{t("qc.progress", {
            done: result.selectedListened, scope: result.selected, flags: result.flagged, left: result.remaining,
          })}</span>
        </div>
        {/* 首次单击后操作栏不能挤走目标行，否则双击会点到上一句。 */}
        <div className={s.qualityBar}>
          <Button size="sm" variant="flat" icon={<ChevronUp />} title={t("qc.prev")} isDisabled={index <= 0 || marking} onPress={() => step(-1)} data-testid="qc-prev" />
          <Button size="sm" variant="flat" icon={<ChevronDown />} title={t("qc.next")} isDisabled={index + 1 >= rows.length || marking} onPress={() => step(1)} data-testid="qc-next" />
          <AudioButton file={props.file(...edgeRange("head"))} size="sm" isDisabled={!ready || !row} onPress={() => props.onPlay(...edgeRange("head"))} data-testid="qc-head">{t("qc.playHead")}</AudioButton>
          <AudioButton file={props.file(...edgeRange("tail"))} size="sm" isDisabled={!ready || !row} onPress={() => props.onPlay(...edgeRange("tail"))} data-testid="qc-tail">{t("qc.playTail")}</AudioButton>
          <Button size="sm" isDisabled={!row?.token || marking} data-testid="qc-listened" onPress={() => void mark(false)}>
            {t(row?.listened ? "qc.undo" : "qc.listened")}
          </Button>
        </div>
        {fine && <TimingEditor file={props.file} timing={timing} row={row} ready={ready} play={props.onPlay} />}
        <div className={s.qualityList}>
          <ActionList<SubtitleQualityRow> label={t("qc.title")} items={rows} textValue={(r) => r.text}
            current={row?.id ?? null} rowTestId="qc-row" pauseFollowMs={0}
            renderDeps={[timing.drafts, fine]}
            empty={<span>{t(result.status === "ready" ? "qc.none" : "qc.noRows")}</span>}
            onPress={(id) => locate(id, false)}
            onDouble={(id) => locate(id, true)}
            onContext={props.onMenu}
            render={(r) => (
              <div className={s.qualityRow}>
                <div className={s.rowTitle}>
                  {timing.byId.has(r.id) ? <span className={s.keep}>{t("qc.staged")} </span>
                    : fine && (r.head.suggestedAt != null || r.tail.suggestedAt != null) ? <span className={s.keep}>{t("qc.proposed")} </span> : null}
                  <span className="num">{clock(r.start, 2)}</span> {r.oped} <span data-user-data="">{r.text}</span>
                </div>
                <div className={r.listened ? s.keep : r.rank === 3 ? s.warn : s.muted}>
                  {r.listened ? "✓ " : ""}
                  <span title={detail(r.head)}>{t("qc.head")} · {evidence(r.head)}</span>
                  {" / "}
                  <span title={detail(r.tail)}>{t("qc.tail")} · {evidence(r.tail)}</span>
                </div>
              </div>
            )} />
        </div>
        {fine && <div className={s.qualityBar}>
          <Button size="sm" variant="flat" isDisabled={!timing.available.length} onPress={timing.proposeAll} data-testid="qc-stage">
            {t("qc.stage", { n: timing.available.length })}
          </Button>
          <span className={s.grow} />
          <Button size="sm" variant="flat" isDisabled={!row?.token || marking} onPress={() => void mark(true)} data-testid="qc-hear-next">{t("qc.hearNext")}</Button>
        </div>}
        {timing.review.length > 0 && <TimingReview timing={timing} sourceId={sourceId} rows={result.rows} reload={reload} />}
      </> : null}
    </div>
  );
}
