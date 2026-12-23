import { openSource } from "../state/navigation";
import { AudioButton } from "../components/AudioButton";
import { audioFile } from "../state/audition";
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import { call } from "../api/core";
import type {
  AssetInfo, SampleRow, SourceRow, VoiceLibraryComponent, VoiceLibraryEdit, VoiceLibraryManual, VoiceLibraryPartRef,
  VoiceLibraryRaw, VoiceLibraryScope, VoiceLibraryTake,
} from "../api/types";
import { Button } from "../components/Button";
import { Callout, Disclosure, Segmented } from "../components/Controls";
import { NumberField, Select, TextField } from "../components/Fields";
import { t } from "../i18n";
import { useApp } from "../state/store";
import { useVoiceDrag, exportVoice } from "./VoiceDrag";
import { sourceOption } from "./ScopeFields";
import { ScopePicker } from "./ScopePicker";
import { label, MARK_NAMES, MARK_STEP, marks, report, useDraft } from "./voiceLibrary";
import { playVoice, prepareVoiceAudio, RecordingWave } from "./VoiceRecordingWave";
import s from "./VoiceLibrary.module.css";

type Edit = Omit<VoiceLibraryEdit, "roleId" | "key" | "version">;

export function ManualRecording({ roleId, cell, page, scope, disabled, edit }: {
  roleId: string; cell: string; page: string; scope: VoiceLibraryScope; disabled: boolean;
  edit: (p: Edit) => Promise<boolean>;
}) {
  const [mode, setMode] = useState<"sample" | "source">("sample");
  const [text, setText] = useState("");
  const [samples, setSamples] = useState<SampleRow[]>([]);
  const [sources, setSources] = useState<SourceRow[]>([]);
  const [assets, setAssets] = useState<AssetInfo[]>([]);
  const [source, setSource] = useState("");
  const [asset, setAsset] = useState("");
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(0.3);
  const [failure, setFailure] = useState(false);
  const draft = useDraft<{ manual: VoiceLibraryManual | null }>(`${page}.manual`, "1", { manual: null });
  const selection = draft.value.manual;
  const [preview, setPreview] = useState<VoiceLibraryRaw | null>(null);
  const handoff = useApp((st) => st.voiceSourceRange);
  useEffect(() => {
    if (handoff?.page !== page) return;
    draft.save({ manual: handoff.manual });
    useApp.getState().setVoiceSourceRange(null);
  }, [handoff, page]); // eslint-disable-line react-hooks/exhaustive-deps
  const search = () => {
    void call("samples.list", { ...scope.filters, ...(text && { text }), limit: 60 }).then((data) => {
      setSamples(scope.sampleIds ? data.rows.filter((x) => scope.sampleIds?.includes(x.id)) : data.rows);
    }, report);
  };
  useEffect(() => { search(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (mode === "source" && !sources.length) void call("sources.list").then(setSources, report);
  }, [mode, sources.length]);
  useEffect(() => {
    let current = true;
    setAssets([]);
    setAsset("");
    if (source) void call("assets.listForSource", { sourceId: source }).then((rows) => { if (current) setAssets(rows); }, report);
    return () => { current = false; };
  }, [source]);
  useEffect(() => {
    let current = true;
    setPreview(null);
    setFailure(false);
    if (selection) void call("voiceLibrary.manual", selection).then((value) => { if (current) setPreview(value); }, (error) => {
      if (current) { setFailure(true); report(error); }
    });
    return () => { current = false; };
  }, [selection]);
  const onSample = (id: string) => {
    const row = samples.find((x) => x.id === id);
    if (row) {
      draft.save({ manual: { sampleId: row.id, sourceVersion: row.version, start: row.start, end: row.end } });
    }
  };
  const track = assets.find((x) => x.id === asset);
  return <section className={s.panel}>
    <h3>{t("voices.manual")}</h3>
    <Segmented value={mode} label={t("voices.manual")} onChange={setMode} options={[
      { id: "sample", label: t("voices.fromSample") }, { id: "source", label: t("voices.fromSource") },
    ]} />
    {mode === "sample" ? <>
      <div className={s.actions}>
        <TextField value={text} label={t("voices.scopeText")} onChange={setText} onSubmit={search} placeholder={t("voices.scopeText")} />
        <Button size="sm" onPress={search}>{t("voices.findSamples")}</Button>
      </div>
      <Select label={t("voices.fromSample")} value={selection?.sampleId ?? ""} testId="voice-library-sample" onChange={onSample} options={[
        { id: "", label: t("voices.chooseSample") }, ...samples.map((row) => ({ id: row.id, label: row.name })),
      ]} />
    </> : <>
      <ScopePicker label={t("voices.scopeSource")} placeholder={t("voices.findSource")} ids={source ? [source] : []}
        options={sources.map(sourceOption)} change={(ids) => setSource(ids[0] ?? "")} testId="voice-library-manual-source" />
      <Select label={t("voices.track")} value={asset} onChange={(id) => {
        setAsset(id);
        setStart(0);
        setEnd(Math.min(0.3, assets.find((x) => x.id === id)?.duration ?? 0.3));
      }} options={[{ id: "", label: t("voices.chooseTrack") }, ...assets.map((a) => ({
        id: a.id, label: a.stem_name ?? t("sources.trackN", { n: (a.stream_ordinal ?? 0) + 1 }),
      }))]} />
      <div className={s.actions}>
        <Button size="sm" onPress={() => {
          const app = useApp.getState();
          app.setVoiceSourcePage(page);
          if (source) void openSource({ sourceId: source, a: 0, b: 0, assetId: asset || undefined });
          else app.setPage("sources");
        }}>{t("voices.pickOnSource")}</Button>
        {track && <>
          <label>{t("voices.mark.start")}<NumberField value={start} minValue={0} maxValue={track.duration} step={0.01} label={t("voices.mark.start")} onChange={setStart} /></label>
          <label>{t("voices.mark.end")}<NumberField value={end} minValue={0} maxValue={track.duration} step={0.01} label={t("voices.mark.end")} onChange={setEnd} /></label>
          <Button size="sm" isDisabled={end <= start} onPress={() => draft.save({
            manual: { assetId: track.id, sourceVersion: track.version, start, end },
          })}>{t("voices.previewSelection")}</Button>
        </>}
      </div>
    </>}
    {failure && <Callout tone="warn">{t("voices.stale")}</Callout>}
    {selection && preview && <RecordingWave key={preview.id} raw={preview} revision={String(selection.sourceVersion)}
      draftKey={`${page}.manual.${preview.id}`} request={{ roleId, key: cell, manual: selection }} action={t("voices.retain")} disabled={disabled}
      save={async (marks) => {
        const ok = await edit({ op: "add", manual: selection, marks });
        if (ok) draft.clear();
        return ok;
      }} />}
  </section>;
}

function refOf(part: VoiceLibraryPartRef): VoiceLibraryPartRef {
  const { key, takeId, revision, gainDb, joinMs, marks } = part;
  return { key, takeId, revision, ...(gainDb != null && { gainDb }), ...(joinMs != null && { joinMs }), ...(marks && { marks }) };
}

export function AssemblyEditor({ roleId, cell, page, take, disabled, edit }: {
  roleId: string; cell: string; page: string; take: VoiceLibraryTake | null; disabled: boolean;
  edit: (p: Edit) => Promise<boolean>;
}) {
  const draft = useDraft<{ parts: VoiceLibraryPartRef[] }>(`${page}.assembly.${take?.id ?? "new"}`, String(take?.revision ?? 0), {
    parts: take?.parts.map(refOf) ?? [],
  });
  const parts = draft.value.parts;
  const [components, setComponents] = useState<VoiceLibraryComponent[]>([]);
  const [selected, setSelected] = useState("");
  const [heard, setHeard] = useState<VoiceLibraryPartRef[]>();
  const latest = useRef(parts);
  latest.current = parts;
  useEffect(() => { void call("voiceLibrary.components", { id: roleId }).then(setComponents, report); }, [roleId, take?.revision]);
  const current = components.find((c) => c.take.id === selected);
  const ref = { roleId, key: cell };
  const name = label(cell);
  const update = (next: VoiceLibraryPartRef[]) => {
    setHeard(undefined);
    draft.save({ parts: next });
  };
  const change = (index: number, patch: Partial<VoiceLibraryPartRef>) => update(parts.map((part, i) => i === index ? { ...part, ...patch } : part));
  const withKey = (k: string) => {
    const available = components.filter((c) => c.key === k && !c.take.stale && c.take.raw);
    return available[0];
  };
  const [front, target] = cell.includes(">") ? cell.split(">") as [string, string] : ["", cell];
  const phones = target.split(".");
  const templates = [
    ...(front ? [[front, target], ...(phones.length > 1 ? [[`${front}>${phones[0]}`, phones.slice(1).join(".")]] : [])] : []),
    ...(phones.length > 2 && !front ? [[phones.slice(0, -1).join("."), phones.at(-1)!]] : []),
    ...(phones.length > 1 ? [[...(front ? [front] : []), ...phones]] : []),
  ].filter((row) => row.every((k) => withKey(k)));
  const usable = draft.ready && parts.length >= 2;
  const drags = useVoiceDrag();
  const edited = !take || JSON.stringify(parts) !== JSON.stringify(take.parts.map(refOf));
  const clip = !usable || take?.stale ? null : edited ? { ...ref, parts } : { ...ref, takeId: take.id, revision: take.revision };
  useImperativeHandle(drags.editor, () => ({ id: take?.id ?? "", key: cell, revision: take?.revision, recording: clip }));
  return <section className={s.panel} aria-label={t("voices.compose")}>
    <h3>{t("voices.compose")}</h3>
    {!components.length && <Callout>{t("voices.needComponents")}</Callout>}
    {templates.length > 0 && <div className={s.actions}>
      {templates.map((row) => <Button size="sm" key={row.join("+")} onPress={() => update(row.map((key, i) => {
        const part = withKey(key)!.take;
        return { key, takeId: part.id, revision: part.revision, joinMs: i === 0 ? 0 : 5 };
      }))}>{row.map(label).join(" + ")}</Button>)}
    </div>}
    <div className={s.actions}>
      <Select label={t("voices.component")} value={selected} onChange={setSelected} options={[{ id: "", label: t("voices.chooseComponent") },
        ...components.filter((c) => !c.take.stale).map((c) => ({
          id: c.take.id, label: `${label(c.key)} · ${c.take.raw?.name ?? ""}`,
        }))]} testId="voice-library-component" />
      <Button size="sm" icon={<Plus />} isDisabled={!current || parts.length >= 8 || disabled} onPress={() => {
        if (current) update([...parts, { key: current.key, takeId: current.take.id, revision: current.take.revision, joinMs: parts.length ? 5 : 0 }]);
      }}>{t("voices.addPart")}</Button>
    </div>
    {parts.map((part, i) => {
      const raw = components.find((c) => c.take.id === part.takeId && c.take.revision === part.revision)?.take.raw
        ?? take?.parts.find((p) => p.takeId === part.takeId && p.revision === part.revision)?.raw;
      const currentMarks = raw && marks(raw, part.marks);
      return <div className={s.part} key={`${part.takeId}:${i}`}>
        <div className={s.actions}>
          <b data-user-data>{label(part.key)} · {raw?.name ?? part.takeId.slice(0, 8)}</b>
          <Button size="sm" variant="flat" aria-label={t("voices.removePart")} icon={<Trash2 />} isDisabled={disabled}
            onPress={() => update(parts.filter((_, j) => j !== i))} />
        </div>
        <div className={s.fields}>
          {raw && currentMarks && MARK_NAMES.map((side) => <label key={side}>{t(`voices.mark.${side}`)}<NumberField
            value={currentMarks[side]} minValue={raw.start} maxValue={raw.end}
            step={MARK_STEP} label={t(`voices.mark.${side}`)} isDisabled={disabled}
            onChange={(n) => {
              const next = marks(currentMarks, { [side]: n });
              if (next.end - next.start >= 0.002) change(i, { marks: next });
            }} /></label>)}
          <label>{t("voices.gain")}<NumberField value={part.gainDb ?? 0} minValue={-24} maxValue={24} step={0.5}
            label={t("voices.gain")} isDisabled={disabled} onChange={(gainDb) => change(i, { gainDb })} /></label>
          {i > 0 && <label>{t("voices.join")}<NumberField value={part.joinMs ?? 0} minValue={0} maxValue={100}
            label={t("voices.join")} isDisabled={disabled} onChange={(joinMs) => change(i, { joinMs })} /></label>}
        </div>
      </div>;
    })}
    <div className={s.mixActions}>
      <AudioButton legacyExport file={(drag) => exportVoice(clip, drag)} title={t(edited ? "voices.dragDraft" : "voices.dragHint")} isDisabled={!usable} onPress={() => {
        void playVoice(take && !edited ? { ...ref, takeId: take.id, revision: take.revision } : { ...ref, parts }, take?.id ?? name, name)
          .then((ok) => { if (ok && latest.current === parts) setHeard(parts); });
      }} data-testid="voice-library-play-assembly">{t("voices.listen")}</AudioButton>
      <AudioButton legacyExport file={audioFile(name, prepareVoiceAudio({ ...ref, parts, mode: "loop" }))} isDisabled={!usable} onPress={() => void playVoice({ ...ref, parts, mode: "loop" }, take?.id ?? name, name)}>{t("voices.loopJoin")}</AudioButton>
      <Button size="sm" variant="primary" isDisabled={!usable || disabled || heard !== parts} data-testid="voice-library-save-assembly" onPress={() =>
        void edit(take ? { op: "revise", takeId: take.id, parts } : { op: "assemble", parts }).then((ok) => { if (ok) draft.clear(); })
      }>{t(take ? "voices.saveRecording" : "voices.retainAssembly")}</Button>
    </div>
    {take && <Disclosure title={t("voices.provenance")}>{take.parts.map((p, i) => <div key={i} data-user-data>{label(p.key)} · {p.raw.name} · r{p.revision}</div>)}</Disclosure>}
  </section>;
}
