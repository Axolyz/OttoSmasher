import { useEffect, useState } from "react";
import { call } from "../api/core";
import type {
  AssetInfo, SampleRow, SourceRow, VoiceLibraryEdit, VoiceLibraryManual,
  VoiceLibraryRaw, VoiceLibraryScope,
} from "../api/types";
import { Button } from "../components/Button";
import { Callout, Segmented } from "../components/Controls";
import { NumberField, Select, TextField } from "../components/Fields";
import { t } from "../i18n";
import { useApp } from "../state/store";
import { sourceOption } from "./ScopeFields";
import { ScopePicker } from "./ScopePicker";
import { report, useDraft } from "./voiceLibrary";
import { RecordingWave } from "./VoiceRecordingWave";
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
    void call("samples.list", { ...scope.filters, text: text || scope.filters?.text, limit: 60 }).then((data) => {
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
          if (source) app.setSourceJump({ sourceId: source, a: 0, b: 0, assetId: asset || undefined });
          app.setPage("sources");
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
      save={async (marks, usage) => {
        const ok = await edit({ op: "add", manual: selection, marks, ...usage });
        if (ok) draft.clear();
        return ok;
      }} />}
  </section>;
}
