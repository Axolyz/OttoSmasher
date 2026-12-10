import { ArrowLeft, Archive, LibraryBig, Plus, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { CoreFailure, call, useCoreEvent, useGeneration } from "../api/core";
import type { JobSummary } from "../api/types";
import { Button } from "../components/Button";
import { Callout, EmptyState, Segmented } from "../components/Controls";
import { TextField } from "../components/Fields";
import { PagedTable } from "../components/PagedTable";
import { errorText, t } from "../i18n";
import { useApp } from "../state/store";
import { CorpusCoverage, CorpusWorkbench } from "./CorpusWorkbench";
import { ProbePanel } from "./ProbePanel";
import { Specimen } from "./Specimen";
import { UtauWorkbench } from "./UtauWorkbench";
import { VoicebankExport } from "./VoicebankExport";
import { VoicebankScope } from "./VoicebankScope";
import { reportError, type ProjectKind, type ProjectPatch, type ProjectSummary, type TrainingTarget, type UtauSearchOptions, type VoicebankProject } from "./VoicebankTypes";
import s from "./Tools.module.css";

type Stage = "setup" | "review" | "export";

export function ToolsPage({ active }: { active: boolean }) {
  const dev = useApp((state) => state.hello?.dev ?? false);
  const ready = useApp((state) => Boolean(state.hello));
  const setTasksOpen = useApp((state) => state.setTasksOpen);
  const [list, setList] = useState<ProjectSummary[] | null>(null);
  const [project, setProject] = useState<VoicebankProject | null>(null);
  const [stage, setStage] = useState<Stage>("setup");
  const [target, setTarget] = useState<TrainingTarget>("diffsinger");
  const [busy, setBusy] = useState(false);
  const [archived, showArchived] = useState(false);
  const [newKind, setNewKind] = useState<ProjectKind | null>(null);
  const [name, setName] = useState("");
  const [searchJob, setSearchJob] = useState<JobSummary | null>(null);
  const currentId = useRef<string | null>(null);
  const restored = useRef(false);
  const nextList = useGeneration();

  const loadList = () => {
    const latest = nextList();
    void call("voicebanks.list").then((result) => { if (latest()) setList(result); }, reportError);
  };
  const remember = (id: string | null, stage: Stage) => {
    void call("ui.set", { page: "tools", key: "voicebank", value: { id, stage } }).catch(reportError);
  };
  const show = (next: VoicebankProject) => {
    if (currentId.current === next.id) setProject((old) => !old || old.id !== next.id || next.version >= old.version ? next : old);
  };
  const reload = (id: string) => void call("voicebanks.get", { id }).then(show, reportError);
  const open = async (id: string, nextStage: Stage = "setup") => {
    currentId.current = id;
    setStage(nextStage);
    setSearchJob(null);
    setNewKind(null);
    try {
      const next = await call("voicebanks.get", { id });
      if (currentId.current !== id) return;
      show(next);
      remember(id, nextStage);
    } catch (error) {
      currentId.current = null;
      reportError(error);
    }
  };
  useEffect(() => {
    if (!active || !ready) return;
    loadList();
    if (restored.current) return;
    restored.current = true;
    void call("ui.get", { page: "tools" }).then(({ voicebank }) => {
      const saved = voicebank as { id?: unknown; stage?: unknown } | undefined;
      if (typeof saved?.id === "string" && !currentId.current) void open(saved.id, saved.stage === "review" || saved.stage === "export" ? saved.stage : "setup");
    }, reportError);
  }, [active, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  useCoreEvent("voicebanks.changed", (data) => {
    const { id } = data as { id: string };
    if (restored.current) loadList();
    if (id === currentId.current) reload(id);
  });
  useCoreEvent("job.updated", (data) => {
    const job = data as JobSummary;
    if (searchJob?.id !== job.id) return;
    setSearchJob(job);
    if (currentId.current && job.status === "succeeded") reload(currentId.current);
  });

  const mutate = async (operation: () => Promise<VoicebankProject>) => {
    if (busy) return null;
    setBusy(true);
    try {
      const next = await operation();
      show(next);
      return next;
    } catch (error) {
      reportError(error);
      if (currentId.current) reload(currentId.current);
      return null;
    } finally {
      setBusy(false);
    }
  };
  const create = () => {
    if (!newKind || !name.trim()) return;
    void mutate(async () => {
      const next = await call("voicebanks.create", { name: name.trim(), kind: newKind });
      currentId.current = next.id;
      setStage("setup");
      setSearchJob(null);
      setTarget("diffsinger");
      setName("");
      setNewKind(null);
      remember(next.id, "setup");
      loadList();
      return next;
    });
  };
  const close = () => {
    currentId.current = null;
    setProject(null);
    setSearchJob(null);
    remember(null, "setup");
  };
  const search = async (current: VoicebankProject, options: UtauSearchOptions) => {
    const { id } = current;
    setBusy(true);
    try {
      const saved = JSON.stringify(current.searchOptions) === JSON.stringify(options) ? current :
        await call("voicebanks.update", { id, version: current.version, searchOptions: options });
      if (id !== currentId.current) return;
      show(saved);
      const job = await call("voicebanks.search", { id, version: saved.version });
      if (id !== currentId.current) return;
      setSearchJob(job);
      const latest = await call("jobs.get", { id: job.id });
      if (id === currentId.current) {
        setSearchJob((old) => old?.id === latest.id && old.finished_at ? old : latest);
        if (latest.status === "succeeded") reload(id);
      }
    } catch (error) {
      reportError(error);
      if (id === currentId.current) reload(id);
    } finally {
      setBusy(false);
    }
  };

  const searching = searchJob?.status === "running" || searchJob?.status === "queued";
  return <div className={s.page} data-testid="page-tools">
    {project ? <div className={s.workspace} key={project.id}>
      <div className={s.toolbar}>
        <div className={s.btns}>
          <Button variant="flat" icon={<ArrowLeft />} onPress={close} data-testid="voicebank-home">{t("voicebank.projects")}</Button>
          <h2 data-user-data className={s.projectName} data-testid="voicebank-project-title">{project.name}</h2>
        </div>
        <div className={s.btns}>
          <Button size="sm" icon={<RotateCcw />} isDisabled={busy || searching || !project.canUndo || project.archived} onPress={() => void mutate(() => call("voicebanks.undo", { id: project.id, version: project.version }))} data-testid="voicebank-undo">{t("voicebank.undo")}</Button>
          <Button size="sm" icon={<Archive />} isDisabled={busy || searching} onPress={() => void mutate(() => call("voicebanks.archive", { id: project.id, version: project.version, archived: !project.archived }))}>{t(project.archived ? "voicebank.restoreProject" : "voicebank.archiveProject")}</Button>
        </div>
      </div>
      <div>
        <Segmented<Stage> value={stage} label={t("voicebank.stages")} onChange={(next) => { setStage(next); remember(project.id, next); }} testId="voicebank-steps" options={[
          { id: "setup", label: t("voicebank.setup") }, { id: "review", label: t("voicebank.review") }, { id: "export", label: t("voicebank.export") },
        ]} />
      </div>
      {project.archived ? <Callout>{t("voicebank.projectArchived")}</Callout> : null}
      {searchJob?.status === "failed" ? <Callout tone="bad"><div className={s.row}>
        {t("voicebank.searchFailed")} <Button size="sm" onPress={() => setTasksOpen(true)}>{t("tasks.title")}</Button>
      </div></Callout> : null}
      {searching ? <Callout>{t("voicebank.searching")}</Callout> : null}
      {stage === "export" ? <VoicebankExport project={project} target={target} onTarget={setTarget} disabled={busy || searching || project.archived} /> : (
        <Workbench project={project} stage={stage} target={target} onTarget={setTarget}
          busy={busy || searching || project.archived}
          update={(patch, version = project.version) => mutate(() => call("voicebanks.update", { id: project.id, version, ...patch }))}
          search={(options) => void search(project, options)}
          collect={() => void mutate(() => call("voicebanks.collect", { id: project.id, version: project.version }))} />
      )}
    </div> : <>
      <div className={s.cards}>
        <section className={s.card}>
          <h3>{t("voicebank.utauTitle")}</h3>
          <p>{t("voicebank.utauIntro")}</p>
          <Button icon={<Plus />} onPress={() => { setNewKind("utau"); setName(""); }} data-testid="voicebank-new-utau">{t("voicebank.newUtau")}</Button>
        </section>
        <section className={s.card}>
          <h3>{t("voicebank.corpusTitle")}</h3>
          <p>{t("voicebank.corpusIntro")}</p>
          <Button icon={<Plus />} onPress={() => { setNewKind("corpus"); setName(""); }} data-testid="voicebank-new-corpus">{t("voicebank.newCorpus")}</Button>
        </section>
      </div>
      {newKind ? <section className={s.section}>
        <h3>{t(newKind === "utau" ? "voicebank.newUtau" : "voicebank.newCorpus")}</h3>
        <div className={s.btns}>
          <TextField autoFocus label={t("voicebank.projectName")} value={name} onChange={setName} onSubmit={create} testId="voicebank-project-name" />
          <Button variant="primary" isDisabled={busy || !name.trim()} onPress={create} data-testid="voicebank-create">{t("voicebank.create")}</Button>
          <Button variant="flat" onPress={() => setNewKind(null)}>{t("common.cancel")}</Button>
        </div>
      </section> : null}
      <section className={s.section}>
        <div className={s.toolbar}>
          <h3>{t("voicebank.projects")}</h3>
          <Button size="sm" variant="flat" onPress={() => showArchived((value) => !value)}>{t(archived ? "voicebank.hideArchived" : "voicebank.showArchived")}</Button>
        </div>
        {list ? <PagedTable testId="voicebank-projects" label={t("voicebank.projects")} rows={list.filter((project) => archived || !project.archived)} pageSize={20}
          empty={<EmptyState size="inline" icon={<LibraryBig />} title={t("voicebank.noProjects")} />} columns={[
            { id: "name", label: t("voicebank.projectName"), isRowHeader: true, render: (project) => <Button variant="flat" size="sm" onPress={() => void open(project.id)} data-testid="voicebank-open"><span data-user-data>{project.name}</span></Button> },
            { id: "kind", label: t("voicebank.workflow"), render: (project) => t(project.kind === "utau" ? "voicebank.utauTitle" : "voicebank.corpusTitle") },
            { id: "status", label: t("voicebank.status"), render: (project) => project.archived ? t("voicebank.archived") : t("voicebank.active") },
          ]} /> : null}
      </section>
      {dev ? <DeveloperTools /> : null}
    </>}
  </div>;
}

function Workbench(props: {
  project: VoicebankProject; stage: Stage; target: TrainingTarget; onTarget: (target: TrainingTarget) => void;
  busy: boolean; update: (patch: ProjectPatch, version?: number) => Promise<VoicebankProject | null>;
  search: (options: UtauSearchOptions) => void; collect: () => void;
}) {
  if (props.project.kind === "utau") return <UtauWorkbench {...props} review={props.stage === "review"} />;
  if (props.stage === "review") return <CorpusWorkbench {...props} />;
  return <><VoicebankScope {...props} /><CorpusCoverage project={props.project} /></>;
}

function DeveloperTools() {
  const toast = useApp((st) => st.toast);
  const setTasksOpen = useApp((st) => st.setTasksOpen);
  const [showSpecimen, setShowSpecimen] = useState(false);
  const [crash, setCrash] = useState(false);
  if (crash) throw new Error("selftest: render crash");
  const submit = async (kind: string, params: Record<string, unknown>) => {
    try {
      await call("jobs.submit", { kind, params });
      setTasksOpen(true);
    } catch (e) {
      if (e instanceof CoreFailure) toast({ text: errorText(e.wire), tone: "error" });
    }
  };
  return (
    <>
      <div className={s.cards}>
        <section className={s.card}>
          <h3>{t("tools.scripts")}</h3>
          <p>{t("tools.scripts.body")}</p>
        </section>
        <section className={s.card}>
          <h3>{t("tools.specimen")}</h3>
          <p>{t("tools.specimen.body")}</p>
          <Button onPress={() => setShowSpecimen((v) => !v)} data-testid="specimen-toggle">
            {t("tools.specimen")}
          </Button>
        </section>
        {(
          <section className={s.card}>
            <h3>{t("tools.selftest")}</h3>
            <div className={s.btns}>
              <Button size="sm" onPress={() => void submit("selftest.sleep", { seconds: 5 })}>
                {t("tools.selftest.sleep", { s: 5 })}
              </Button>
              <Button size="sm" onPress={() => void submit("selftest.sleep_model", { seconds: 5 })}>
                {t("tools.selftest.sleepModel", { s: 5 })}
              </Button>
              <Button size="sm" onPress={() => void submit("selftest.sleep", { seconds: 60, children: 2 })}>
                {t("tools.selftest.tree")}
              </Button>
              <Button size="sm" variant="danger" onPress={() => void submit("selftest.fail", { reason: "demo" })}>
                {t("tools.selftest.fail")}
              </Button>
              <Button size="sm" variant="danger" onPress={() => setCrash(true)} data-testid="selftest-crash">
                {t("tools.selftest.crash")}
              </Button>
            </div>
          </section>
        )}
        <ProbePanel />
      </div>
      {showSpecimen ? <Specimen /> : null}
    </>
  );
}
