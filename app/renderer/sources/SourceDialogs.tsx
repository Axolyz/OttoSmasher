// 原片的两个确认框（UI_PLAN §5）：「作品与输入设置」（规格 05 §5.2，走可撤销编辑通道）与删除原片（写清删什么、不删什么）。
import { useEffect, useState } from "react";
import { messageOf, showFailure, call } from "../api/core";
import type { DeletePreview, IndependItem, RelocateItem, SampleRow, SourceDetail, SourceMediaPlan, SourceRow, SourceStream } from "../api/types";
import { Button } from "../components/Button";
import { Select, TextField, Switch } from "../components/Fields";
import { RemovalChoice } from "../components/Controls";
import { ConfirmDialog } from "../components/Overlay";
import { PagedTable } from "../components/PagedTable";
import { basename, seconds } from "../format";
import { t } from "../i18n";
import { useUndo } from "../shell/useUndo";
import { useApp } from "../state/store";
import { deleteImpact } from "./deleteImpact";
import { displayName } from "./rowInfo";
import { trackName } from "./TracksDialog";
import { analysisStreamOption, analysisStreams, parseOriginalBpm } from "./inputSettings";
import s from "./Sources.module.css";

export function InputSettingsDialog(props: {
  sourceId: string | null;
  onClose: () => void;
  onSaved: () => void;
  /** 原片文件夹里的原片：作品只读，按钮打开该作品的「作品设置…」（阶段 3.13） */
  onWorkSettings?: (rootId: string, work: string) => void;
}) {
  const toast = useApp((st) => st.toast);
  const undo = useUndo();
  const [d, setD] = useState<SourceDetail | null>(null);
  const [work, setWork] = useState("");
  const [episode, setEpisode] = useState("");
  const [type, setType] = useState("");
  const [subtitle, setSubtitle] = useState<string | null>(null);
  const [audio, setAudio] = useState(0);
  const [audioStreams, setAudioStreams] = useState<SourceStream[]>([]);
  const [candidateEnabled, setCandidateEnabled] = useState(false);
  const [candidateTrack, setCandidateTrack] = useState<string | null>(null);
  const [bpm, setBpm] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setD(null);
    setError(null);
    if (!props.sourceId) return;
    let live = true;
    void Promise.all([call("sources.get", { id: props.sourceId }), call("assets.listForSource", { sourceId: props.sourceId }), call("assets.tracks", { sourceId: props.sourceId })]).then(([x, assets, tracks]) => {
      if (!live) return;
      setD(x);
      setCandidateEnabled(x.subtitle_candidates != null);
      const track = tracks.tracks.find((tr) => tr.id === (x.subtitle_candidates?.assetId ?? tracks.defaults.vocal) && tr.roles.includes("vocal"));
      setCandidateTrack(track ? trackName(track, x) : null);
      setWork(x.work);
      setEpisode(x.episode);
      setType(x.source_type);
      setSubtitle(x.subtitle_path);
      setAudio(x.default_audio_stream);
      setBpm(x.original_bpm == null ? "" : String(x.original_bpm));
      setAudioStreams(analysisStreams(x, assets));
    }, (e) => live && setError(messageOf(e)));
    return () => { live = false; };
  }, [props.sourceId]);

  const save = async () => {
    if (!d) return;
    const fields: Record<string, unknown> = {};
    if (work.trim() !== d.work) fields.work = work;
    if (episode.trim() !== d.episode) fields.episode = episode;
    if (type.trim() !== d.source_type) fields.source_type = type;
    if (subtitle !== d.subtitle_path) fields.subtitle_path = subtitle;
    if (audio !== d.default_audio_stream) fields.default_audio_stream = audio;
    if (candidateEnabled !== Boolean(d.subtitle_candidates)) fields.subtitle_candidates = candidateEnabled;
    const originalBpm = parseOriginalBpm(bpm);
    if (originalBpm === undefined) {
      setError(t("sources.originalBpmInvalid"));
      return;
    }
    if (originalBpm !== d.original_bpm) fields.original_bpm = originalBpm;
    if (!Object.keys(fields).length) return props.onClose();
    try {
      await call("edits.apply", {
        batch: { label: { code: "source-settings", args: { name: displayName(d) } }, ops: [{ entity: "source", id: d.id, version: d.version, fields }] },
      });
      toast({ text: t("sources.settingsSaved"), action: { label: t("common.undo"), run: () => void undo() } });
      props.onSaved();
      props.onClose();
    } catch (e) {
      setError(messageOf(e));
    }
  };

  return (
    <ConfirmDialog
      isOpen={!!props.sourceId}
      title={t("sources.settings")}
      confirmLabel={t("common.save")}
      confirmDisabled={!d}
      onConfirm={() => void save()}
      onClose={props.onClose}
      testId="source-settings"
    >
      {d ? (
        <div className={s.form}>
          <span className={s.formLabel}>{t("sources.field.work")}</span>
          {d.root_id ? (
            // 原片文件夹里的原片：作品跟着文件夹走，改名用「作品设置…」（会改文件夹名）
            <div className={s.inline}>
              <span className={s.muted} data-testid="field-work-follows" data-user-data="">
                {t("sources.workFollows", { name: d.work || t("sources.noWork") })}
              </span>
              {d.work && props.onWorkSettings ? (
                <Button size="sm" variant="flat" onPress={() => props.onWorkSettings!(d.root_id!, d.work)}>
                  {t("workSettings.menu")}
                </Button>
              ) : null}
            </div>
          ) : (
            <TextField value={work} onChange={setWork} label={t("sources.field.work")} testId="field-work" />
          )}
          <span className={s.formLabel}>{t("sources.field.episode")}</span>
          <TextField value={episode} onChange={setEpisode} label={t("sources.field.episode")} testId="field-episode" />
          <span className={s.formLabel}>{t("sources.field.type")}</span>
          <TextField value={type} onChange={setType} label={t("sources.field.type")} placeholder={t("sources.field.typeHint")} />
          <span className={s.formLabel}>{t("sources.originalBpm")}</span>
          <TextField value={bpm} onChange={setBpm} label={t("sources.originalBpm")} placeholder={t("sources.originalBpmHint")} testId="source-original-bpm" />
          <span className={s.formLabel}>{t("sources.subtitleCandidates")}</span>
          <div>
            <Switch isSelected={candidateEnabled} onChange={setCandidateEnabled} label={t("sources.subtitleCandidates")} />
            {candidateEnabled ? <div className={s.muted}>{candidateTrack
              ? t("sources.subtitleCandidateTrack", { track: candidateTrack })
              : t("sources.subtitleCandidateNoTrack")}</div> : null}
          </div>
          <span className={s.formLabel}>{t("sources.field.subtitle")}</span>
          <div className={s.inline}>
            <span className={s.path} title={subtitle ?? ""}>
              {subtitle ? basename(subtitle) : t("common.none")}
            </span>
            <Button
              size="sm"
              onPress={async () => {
                const [p] = await window.otto.files.pick("subtitle");
                if (p) setSubtitle(p);
              }}
            >
              {t("sources.choose")}
            </Button>
            <Button size="sm" variant="flat" isDisabled={!subtitle} onPress={() => setSubtitle(null)}>
              {t("sources.clear")}
            </Button>
          </div>
          <span className={s.formLabel}>{t("sources.field.audio")}</span>
          <Select
            value={String(audio)}
            onChange={(v) => setAudio(Number(v))}
            label={t("sources.field.audio")}
            options={audioStreams.map(analysisStreamOption)}
          />
        </div>
      ) : null}
      <div>{t("sources.settingsNote")}</div>
      {error ? <div className={s.warn}>{error}</div> : null}
    </ConfirmDialog>
  );
}

export type ReplacementRequest = { id: string; path: string };

export async function pickReplacement(id: string, setRequest: (request: ReplacementRequest) => void) {
  const [path] = await window.otto.files.pick("media-one");
  if (path) setRequest({ id, path });
}

export function ReplaceMediaDialog({ request, onClose }: { request: ReplacementRequest | null; onClose: () => void }) {
  const toast = useApp((st) => st.toast);
  const [plan, setPlan] = useState<SourceMediaPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fail = (e: unknown) => setError(messageOf(e));
  useEffect(() => {
    setPlan(null);
    setError(null);
    if (!request) return;
    let live = true;
    void call("sources.replaceMediaPreview", request).then((p) => live && setPlan(p), (e) => live && fail(e));
    return () => { live = false; };
  }, [request]);
  const confirm = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      await call("sources.replaceMedia", { id: plan.sourceId, path: plan.path, token: plan.token });
      toast({ text: t("sources.mediaReplaced") });
      onClose();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const track = (ordinal: number, label: string | null, codec: string | null) =>
    [t("sources.trackN", { n: ordinal + 1 }), label, codec].filter(Boolean).join(" · ");
  const ready = !!plan && plan.path === request?.path && plan.sourceId === request.id;
  return (
    <ConfirmDialog isOpen={!!request} title={t("sources.replaceMedia")} confirmLabel={t("sources.replaceMediaApply")}
      confirmDisabled={!ready || busy} onConfirm={() => void confirm()} onClose={busy ? () => {} : onClose} testId="replace-media">
      <p>{t("sources.replaceMediaNote")}</p>
      {plan && ready ? (
        <PagedTable label={t("sources.replaceMedia")} rows={plan.tracks.map((row) => ({ ...row, id: String(row.ordinal) }))}
          columns={[
            { id: "old", label: basename(plan.oldPath), isRowHeader: true, render: (row) => track(row.ordinal, row.oldLabel, row.oldCodec) },
            { id: "new", label: basename(plan.path), render: (row) => track(row.ordinal, row.newLabel, row.newCodec) },
          ]} />
      ) : error ? null : <p>{t("sources.replaceMediaChecking")}</p>}
      {error ? <div className={s.warn} role="alert">{error}</div> : null}
    </ConfirmDialog>
  );
}

export function DeleteDialog(props: { ids: string[] | null; rows: SourceRow[]; onClose: () => void; onDeleted: (ids: string[]) => void }) {
  const toast = useApp((st) => st.toast);
  const [permanent, setPermanent] = useState(false);
  const [previews, setPreviews] = useState<DeletePreview[] | null>(null);
  const [busy, setBusy] = useState(false);
  // 只删一个原片时可以先勾选要独立化的采样（规格 04 §4.8；原型 delSrcModal）
  const one = props.ids?.length === 1 ? props.rows.find((r) => r.id === props.ids![0]) ?? null : null;
  const canIndepend = !!one && one.media_state === "available";
  const [samples, setSamples] = useState<SampleRow[]>([]);
  const [keep, setKeep] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  const [plan, setPlan] = useState<IndependItem[]>([]);

  useEffect(() => {
    setPermanent(false);
    setPreviews(null);
    setKeep(new Set());
    setQ("");
    setSamples([]);
    if (!props.ids?.length) return;
    let active = true;
    void Promise.all(props.ids.map((id) => call("sources.deletePreview", { id })))
      .then((rows) => { if (active) setPreviews(rows); })
      .catch((e) => { if (active) showFailure(e); });
    if (props.ids.length === 1) void call("samples.list", { sourceId: props.ids[0], limit: 500, sort: "created" })
      .then((r) => { if (active) setSamples(r.rows); }, () => {});
    return () => { active = false; };
  }, [props.ids, toast]);
  // 勾选的采样：切片大小与要不要生成画面片段
  useEffect(() => {
    if (!keep.size) return setPlan([]);
    const id = setTimeout(() => void call("samples.independPlan", { ids: [...keep] }).then(setPlan, () => {}), 150);
    return () => clearTimeout(id);
  }, [keep]);

  const impact = deleteImpact(previews ?? [], canIndepend ? keep.size : 0);
  const blocked = previews?.some((p) => p.activeJobs.length > 0);
  const releasing = impact.release.length > 0;
  const mixed = releasing && impact.remove.length > 0;
  const action = mixed ? t("sources.deleteMixed") : releasing
    ? keep.size ? t("indep.andDelete", { n: keep.size }) : t("indep.releaseAction")
    : impact.released ? t("indep.deleteRecords") : t("sources.deleteAction");
  const shown = samples.filter((r) => !q.trim() || r.name.toLowerCase().includes(q.trim().toLowerCase()));
  const bytes = plan.reduce((n, x) => n + x.bytes, 0);

  const run = async () => {
    if (!props.ids) return;
    setBusy(true);
    const done: string[] = [];
    let released = 0;
    try {
      if (canIndepend && keep.size) {
        // 切片与释放媒体在同一任务中生效。
        await call("samples.independ", { ids: [...keep], deleteSource: props.ids[0], permanent });
        toast({ text: t("indep.queuedDelete", { n: keep.size }) });
      } else {
        for (const id of props.ids) {
          const result = await call("sources.delete", { id, permanent });
          if (result.released) released++;
          done.push(id);
        }
        toast({ text: released ? t("sources.releaseDone", { n: released, removed: done.length - released }) : t("sources.deleted", { n: done.length }) });
      }
    } catch (e) {
      showFailure(e);
    } finally {
      setBusy(false);
      props.onDeleted(done);
    }
  };

  return (
    <ConfirmDialog
      isOpen={!!props.ids?.length}
      title={one ? t("sources.deleteOne", { name: displayName(one) }) : t("sources.deleteN", { n: props.ids?.length ?? 0 })}
      confirmLabel={action}
      danger
      busy={busy}
      confirmDisabled={!previews || blocked}
      onConfirm={() => void run()}
      onClose={props.onClose}
      testId="source-delete"
    >
      {previews ? (
        <>
          {releasing && <div className={s.keep} data-testid="delete-release">
            {t("indep.releaseNote", { n: impact.kept, count: impact.release.length })}
            {mixed && <div>{impact.release.map(p => basename(p.path)).join(t("agent.preview.sep"))}</div>}
          </div>}
          <div>{t("sources.deleteWill")}</div>
          <ul className={s.impact}>
            {impact.remove.length > 0 && <>
              <li>{t("sources.deleteSources", { n: impact.remove.length })}
                {mixed && <div>{impact.remove.map(p => basename(p.path)).join(t("agent.preview.sep"))}</div>}
              </li>
              {impact.released > 0 && <li>{t("indep.deleteReleased", { n: impact.released })}</li>}
              <li>{t("sources.deleteTextLayer", impact.text)}</li>
              {impact.tracks > 0 && <li>{t("sources.deleteGenerated", { n: impact.tracks })}</li>}
            </>}
            <li>{t("sources.deleteSamples", { n: impact.samples })}</li>
            {releasing && <li>{t("indep.releaseFiles")}</li>}
          </ul>
          <div className={s.keep}>{t("sources.deleteKeeps")}</div>
          {impact.remove.some(p => p.rootId) && <div className={s.warn}>{t("sources.deleteRescan")}</div>}
          <RemovalChoice permanent={permanent} onChange={setPermanent} />
          {canIndepend && samples.length ? (
            <div className={s.indepBox} data-testid="delete-independ">
              <div className={s.indepHead}>{t("indep.pickTitle")}</div>
              <div className={s.muted}>{t("indep.pickSay")}</div>
              <TextField value={q} onChange={setQ} label={t("indep.filter")} placeholder={t("indep.filter")} />
              <PagedTable<SampleRow>
                label={t("indep.pickTitle")}
                rows={shown}
                pageSize={6}
                checked={keep}
                onChecked={setKeep}
                isSelectable={(r) => !r.independent}
                checkLabel={(r) => r.name}
                columns={[
                  { id: "name", label: t("batch.col.sample"), isRowHeader: true, render: (r) => <span lang="ja" data-user-data="">{r.name}</span> },
                  { id: "dur", label: "", width: "70px", align: "end", render: (r) => <span className="num">{seconds(r.duration)}</span> },
                ]}
              />
              <div className={s.muted} data-testid="indep-size">
                {keep.size ? t("indep.size", { n: keep.size, mb: (bytes / 1048576).toFixed(1), v: plan.filter((x) => x.picture).length }) : t("indep.none")}
              </div>
            </div>
          ) : null}
          {previews.some((p) => p.activeJobs.length) ? <div className={s.warn}>{t("error.source-has-active-jobs")}</div> : null}
        </>
      ) : (
        <div>{t("common.loading")}</div>
      )}
    </ConfirmDialog>
  );
}

/** 原片批量「重新定位」（ARCHITECTURE §4.10、UI_PLAN §8）：选一个新文件夹，按相对导入根文件夹的路径、再按唯一文件名一次找回；预览后应用 */
export function RelocateDialog(props: { req: { ids: string[]; folder: string } | null; rows: SourceRow[]; onClose: () => void; onDone: () => void }) {
  const toast = useApp((st) => st.toast);
  const [plan, setPlan] = useState<RelocateItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setPlan(null);
    if (props.req)
      void call("sources.relocatePlan", { ids: props.req.ids, folder: props.req.folder }).then(setPlan, (e) =>
        showFailure(e),
      );
  }, [props.req, toast]);
  const found = (plan ?? []).filter((x) => x.path);
  const apply = async () => {
    setBusy(true);
    try {
      const r = await call("sources.relocateMany", { items: found });
      const changed = r.filter((x) => x.streamsChanged).length;
      toast({ text: t(changed ? "relocate.doneChanged" : "relocate.done", { n: r.length, c: changed }), tone: changed ? "error" : "info" });
      props.onDone();
      props.onClose();
    } catch (e) {
      showFailure(e);
    } finally {
      setBusy(false);
    }
  };
  const nameOf = (id: string) => {
    const r = props.rows.find((x) => x.id === id);
    return r ? displayName(r) : id;
  };
  return (
    <ConfirmDialog
      isOpen={!!props.req}
      title={t("relocate.title", { n: props.req?.ids.length ?? 0 })}
      confirmLabel={t("relocate.apply", { n: found.length })}
      confirmDisabled={busy || !found.length}
      onConfirm={() => void apply()}
      onClose={props.onClose}
      testId="relocate-dialog"
    >
      <div className={s.muted}>{t("relocate.say", { folder: props.req?.folder ?? "" })}</div>
      {plan ? (
        <PagedTable<RelocateItem & { id: string }>
          label={t("relocate.title", { n: plan.length })}
          rows={plan.map((x) => ({ ...x, id: x.sourceId }))}
          pageSize={8}
          columns={[
            { id: "src", label: t("relocate.col.source"), width: "34%", isRowHeader: true, render: (r) => <span data-user-data="">{nameOf(r.sourceId)}</span> },
            { id: "how", label: t("relocate.col.result"), render: (r) => (r.path ? <span data-user-data="">{basename(r.path)}</span> : <span className={s.warn}>{t(`relocate.how.${r.how}`)}</span>) },
            { id: "via", label: "", width: "110px", render: (r) => (r.path ? <span className={s.muted}>{t(`relocate.how.${r.how}`)}</span> : null) },
          ]}
        />
      ) : (
        <div>{t("common.loading")}</div>
      )}
    </ConfirmDialog>
  );
}
