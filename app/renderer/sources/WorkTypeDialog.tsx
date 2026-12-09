import { useEffect, useState } from "react";
import { CoreFailure, call } from "../api/core";
import type { SourceRow, SourceStream } from "../api/types";
import { Button } from "../components/Button";
import { Callout, Checkbox } from "../components/Controls";
import { Select, TextField } from "../components/Fields";
import { DialogBox } from "../components/Overlay";
import { errorText, t } from "../i18n";
import { useUndo } from "../shell/useUndo";
import { useApp } from "../state/store";
import { analysisStreamOption, analysisStreams, parseOriginalBpm } from "./inputSettings";
import s from "./Sources.module.css";

const same = (xs: string[]) => (xs.every((x) => x === xs[0]) ? (xs[0] ?? "") : "");

function sharedStreams(streams: SourceStream[][]): SourceStream[] {
  const [first = [], ...rest] = streams;
  return first.filter((stream) => rest.every((options) => options.some((other) =>
    other.ordinal === stream.ordinal && other.language === stream.language &&
    other.title === stream.title && (stream.title != null || other.codec === stream.codec),
  )));
}

export function WorkTypeDialog(props: { rows: SourceRow[]; onClose: () => void; onDone: () => void }) {
  const toast = useApp((st) => st.toast);
  const undo = useUndo();
  const rows = props.rows;
  const [setWorkOn, setSetWorkOn] = useState(false);
  const [setTypeOn, setSetTypeOn] = useState(false);
  const [setBpmOn, setSetBpmOn] = useState(false);
  const [setAudioOn, setSetAudioOn] = useState(false);
  const [work, setWork] = useState(() => same(rows.filter((r) => !r.root_id).map((r) => r.work)));
  const [type, setType] = useState(() => same(rows.map((r) => r.source_type)));
  const [bpm, setBpm] = useState("");
  const [candidates, setCandidates] = useState("keep");
  const [audio, setAudio] = useState("pick");
  const [streams, setStreams] = useState<SourceStream[] | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFolders = rows.filter((r) => r.root_id).length;

  useEffect(() => {
    if (!setAudioOn || streams || audioError) return;
    let live = true;
    const load = async (row: SourceRow) => {
      const [source, assets] = await Promise.all([
        call("sources.get", { id: row.id }),
        call("assets.listForSource", { sourceId: row.id }),
      ]);
      return analysisStreams(source, assets);
    };
    void Promise.all(rows.map(load)).then(
      (all) => { if (live) setStreams(sharedStreams(all)); },
      (e: unknown) => { if (live) setAudioError(e instanceof CoreFailure ? errorText(e.wire) : String(e)); },
    );
    return () => { live = false; };
  }, [rows, setAudioOn, streams, audioError]);

  const audioValid = streams?.some((stream) => String(stream.ordinal) === audio);
  const hasChanges = setWorkOn || setTypeOn || setBpmOn || setAudioOn || candidates !== "keep";

  const apply = async () => {
    if (busy || !hasChanges || (setAudioOn && !audioValid)) return;
    setError(null);
    const originalBpm = parseOriginalBpm(bpm);
    if (setBpmOn && originalBpm === undefined) {
      setError(t("sources.originalBpmInvalid"));
      return;
    }
    const shared: Record<string, unknown> = {};
    if (setTypeOn) shared.source_type = type.trim();
    if (setBpmOn) shared.original_bpm = originalBpm;
    if (setAudioOn) shared.default_audio_stream = Number(audio);
    if (candidates !== "keep") shared.subtitle_candidates = candidates === "on";
    const ops = rows.flatMap((row) => {
      const fields = setWorkOn && !row.root_id ? { ...shared, work: work.trim() } : shared;
      return Object.keys(fields).length ? [{ entity: "source" as const, id: row.id, version: row.version, fields }] : [];
    });
    setBusy(true);
    try {
      const result = await call("edits.apply", { batch: { label: { code: "sources-meta", args: { n: ops.length } }, ops } });
      if (result.edit_id) {
        toast({ text: t("workType.done", { n: result.changes.length }), action: { label: t("common.undo"), run: () => void undo().then(props.onDone) } });
        props.onDone();
      }
      props.onClose();
    } catch (e) {
      setError(e instanceof CoreFailure ? errorText(e.wire) : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogBox
      isOpen
      onClose={props.onClose}
      title={t("workType.title")}
      sub={t("workType.sub", { n: rows.length })}
      width={560}
      testId="work-type-dialog"
      footer={
        <>
          <span className={s.grow} />
          <Button variant="flat" onPress={props.onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" isPending={busy} isDisabled={!hasChanges || (setAudioOn && !audioValid)} onPress={() => void apply()} data-testid="work-type-ok">
            {t("common.save")}
          </Button>
        </>
      }
    >
      <Callout>{t("workType.note")}</Callout>
      {inFolders ? <Callout tone="warn">{t("workType.inFolders", { n: inFolders })}</Callout> : null}
      <div className={s.batchSettings}>
        <Checkbox isSelected={setWorkOn} onChange={setSetWorkOn} isDisabled={inFolders === rows.length} label={t("sources.field.work")} testId="work-type-work-on">
          {t("sources.field.work")}
        </Checkbox>
        <TextField value={work} onChange={setWork} isDisabled={!setWorkOn} label={t("sources.field.work")} placeholder={t("workType.workHint")} testId="work-type-work" />
        <Checkbox isSelected={setTypeOn} onChange={setSetTypeOn} label={t("sources.field.type")}>
          {t("sources.field.type")}
        </Checkbox>
        <TextField value={type} onChange={setType} isDisabled={!setTypeOn} label={t("sources.field.type")} placeholder={t("sources.field.typeHint")} />
        <Checkbox isSelected={setBpmOn} onChange={setSetBpmOn} label={t("sources.originalBpm")}>
          {t("sources.originalBpm")}
        </Checkbox>
        <TextField value={bpm} onChange={setBpm} isDisabled={!setBpmOn} label={t("sources.originalBpm")} placeholder={t("workType.clearBpm")} />
        <span className={s.formLabel}>{t("sources.subtitleCandidates")}</span>
        <Select
          value={candidates}
          onChange={setCandidates}
          label={t("sources.subtitleCandidates")}
          testId="batch-subtitle-candidates"
          options={[
            { id: "keep", label: t("workType.keep") },
            { id: "on", label: t("common.on") },
            { id: "off", label: t("common.off") },
          ]}
        />
        {candidates === "on" ? <span className={s.batchSettingsHint}>{t("workType.candidateTracks")}</span> : null}
        <Checkbox isSelected={setAudioOn} onChange={(on) => { setSetAudioOn(on); setAudioError(null); }} label={t("sources.field.audio")}>
          {t("sources.field.audio")}
        </Checkbox>
        <Select
          value={audio}
          onChange={setAudio}
          label={t("sources.field.audio")}
          testId="batch-analysis-track"
          isDisabled={!setAudioOn || !streams?.length}
          options={[{ id: "pick", label: t("workType.pickAudio") }, ...(streams ?? []).map(analysisStreamOption)]}
        />
        {setAudioOn ? <span className={s.batchSettingsHint}>{audioError ?? (streams == null ? t("common.loading") : t(streams.length ? "workType.commonAudio" : "workType.noCommonAudio"))}</span> : null}
      </div>
      {error ? <Callout tone="warn">{error}</Callout> : null}
    </DialogBox>
  );
}
