import { Beta } from "../components/Beta";
import { Archive, ArrowLeft, ChevronDown, ChevronUp, Plus, Ellipsis, UsersRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { call, useCoreEvent, useGeneration } from "../api/core";
import type { JobSummary, VoiceLibraryOverview, VoiceLibraryRole, VoiceLibraryScope } from "../api/types";
import { ConfirmDialog, DialogBox, Tip } from "../components/Overlay";
import { Button } from "../components/Button";
import { Disclosure, EmptyState, Segmented } from "../components/Controls";
import { TextField } from "../components/Fields";
import { AnchoredPanel } from "../components/Panel";
import { PagedTable } from "../components/PagedTable";
import { t } from "../i18n";
import { Menu } from "../components/Menu";
import { SplitPane } from "../components/SplitPane";
import { useApp } from "../state/store";
import type { CandidateSettings } from "./CandidateFilters";
import { PeopleField, ScopeFields } from "./ScopeFields";
import { CellButton, MatrixLegend, VoiceMatrix } from "./VoiceMatrix";
import { VoiceDragContext, useVoiceDrags } from "./VoiceDrag";
import { VoiceCell } from "./VoiceCell";
import { report } from "./voiceLibrary";
import s from "./VoiceLibrary.module.css";

type View = "pronunciations" | "transitions";
const phoneKey = /^[A-Za-z]{1,12}(?:\.[A-Za-z]{1,12}){0,3}$/u;
const COMPACT_HEIGHT = 474;
const emptySettings: CandidateSettings = {};

export function VoiceLibraryPage({ active }: { active: boolean }) {
  const ready = useApp((st) => Boolean(st.hello));
  const [roles, setRoles] = useState<VoiceLibraryRole[]>([]);
  const [deleting, setDeleting] = useState<VoiceLibraryRole | null>(null);
  const [creating, setCreating] = useState(false);
  const [archived, setArchived] = useState(false);
  const [role, setRole] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<VoiceLibraryScope>({});
  const [busy, setBusy] = useState(false);
  const next = useGeneration();
  const refresh = () => {
    const current = next();
    void call("voiceLibrary.roles").then((rows) => { if (current()) setRoles(rows); }, report);
  };
  useEffect(() => { if (active && ready && !role) refresh(); }, [active, ready, role]); // eslint-disable-line react-hooks/exhaustive-deps
  useCoreEvent("voiceLibrary.changed", () => { if (active && !role) refresh(); });
  const create = () => {
    if (busy || !name.trim()) return;
    setBusy(true);
    void call("voiceLibrary.create", { name, scope }).then((created) => {
      setCreating(false);
      setRole(created.id);
      setName("");
    }, report).finally(() => setBusy(false));
  };
  return <div className={role ? s.workspacePage : s.page} data-testid="page-voices">
    {role ? <RoleLibrary id={role} close={() => setRole(null)} key={role} /> : <>
      <div className={s.toolbar}><h2>{t("voices.roles")}<Beta feature="voices" /></h2><div className={s.actions}>
        <Button variant="flat" onPress={() => setArchived(!archived)}>{t(archived ? "voices.hideArchived" : "voices.showArchived")}</Button>
        <Button variant="primary" icon={<Plus />} data-testid="voice-library-new" onPress={() => {
          setScope({});
          setCreating(true);
        }}>{t("voices.new")}</Button>
      </div></div>
      {creating && <section className={s.panel} aria-label={t("voices.new")}>
        <div className={s.fields}>
          <label>{t("voices.name")}<TextField value={name} label={t("voices.name")} onChange={setName} autoFocus testId="voice-library-name" /></label>
          <PeopleField scope={scope} change={setScope} />
        </div>
        <Disclosure title={t("voices.defaultScope")}><ScopeFields scope={scope} change={setScope} hidePeople /></Disclosure>
        <div className={s.actions}>
          <Button onPress={() => setCreating(false)}>{t("common.cancel")}</Button>
          <Button variant="primary" isDisabled={busy || !name.trim()} onPress={create} data-testid="voice-library-create">{t("voices.create")}</Button>
        </div>
      </section>}
      <PagedTable rows={roles.filter((row) => archived || !row.archived)} pageSize={20} label={t("voices.roles")}
        empty={<EmptyState icon={<UsersRound />} size="inline" title={t("voices.empty")} />}
        columns={[
          { id: "name", label: t("voices.name"), isRowHeader: true, render: (row) => <Button variant="flat" data-testid="voice-library-open" onPress={() => setRole(row.id)}>{row.name}</Button> },
          { id: "character", label: t("voices.character"), render: (row) => <span data-user-data>{row.character?.slice(10) ?? row.scope?.filters?.tags?.facets?.find((facet) => facet.facet === "person")?.values.join(" · ") ?? t("voices.anyCharacter")}</span> },
          { id: "archive", label: t("voices.archive"), render: (row) => <div className={s.actions}>
            <Button size="sm" icon={<Archive />} onPress={() => void call("voiceLibrary.updateRole", {
              id: row.id, version: row.version, archived: !row.archived,
            }).then(refresh, report)}>{t(row.archived ? "voices.restore" : "voices.archive")}</Button>
            {row.archived && <Button size="sm" variant="danger" onPress={() => setDeleting(row)}>{t("voices.delete")}</Button>}
          </div> },
        ]} />
      <ConfirmDialog isOpen={!!deleting} title={t("voices.deleteTitle", { name: deleting?.name ?? "" })}
        confirmLabel={t("voices.delete")} danger busy={busy} onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (!deleting || busy) return;
          setBusy(true);
          void call("voiceLibrary.deleteRole", { id: deleting.id, version: deleting.version }).catch(report).finally(() => {
            setBusy(false);
            setDeleting(null);
            refresh();
          });
        }}>
        {t("voices.deleteBody")}
      </ConfirmDialog>
    </>}
  </div>;
}

function UtauExport({ role, count, close }: { role: VoiceLibraryRole; count: number; close: () => void }) {
  const [name, setName] = useState(role.name);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await call("voiceLibrary.exportUtau", { id: role.id, version: role.version, name });
      close();
      useApp.getState().setTasksOpen(true);
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  };
  return <DialogBox isOpen onClose={close} title={t("voices.utau")} mark={<Beta feature="utau" />} width={350}
    footer={<Button variant="primary" size="sm" isDisabled={busy || !name.trim() || !count}
      data-testid="voice-utau-submit" onPress={() => void submit()}>{t("voices.utauCount", { n: count })}</Button>}>
    <label>{t("voices.utauName")}<TextField label={t("voices.utauName")} value={name} onChange={setName} /></label>
    <p>{t("voices.utauHint")}</p>
  </DialogBox>;
}

function RoleLibrary({ id, close }: { id: string; close: () => void }) {
  const [submitting, setSubmitting] = useState(false);
  const [autoListen, setAutoListen] = useState(false);
  const [overview, setOverview] = useState<VoiceLibraryOverview | null>(null);
  const [view, setView] = useState<View>("pronunciations");
  const [scopePersonCleared, setScopePersonCleared] = useState(false);
  const [pronunciation, setPronunciation] = useState("a");
  const [transition, setTransition] = useState("i>k");
  const [restore, setRestore] = useState(false);
  const [draftScope, setDraftScope] = useState<VoiceLibraryScope | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const [folded, setFolded] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [matrixOpen, setMatrixOpen] = useState(false);
  const [height, setHeight] = useState(0);
  const [gridRatio, setGridRatio] = useState(0.32);
  const [listRatio, setListRatio] = useState(0.32);
  const [editingScope, setEditingScope] = useState(false);
  const [adding, setAdding] = useState(false);
  const [add, setAdd] = useState("");
  const [job, setJob] = useState<JobSummary | null>(null);
  const [filters, setFilters] = useState<Record<string, CandidateSettings>>({});
  const next = useGeneration();
  const [transitionVowel = "i", transitionTarget = "k"] = transition.split(">");
  // Read gaps from the grid so custom keys and restored selections follow the same rules.
  const gaps = new Set<string>();
  if (overview) {
    const { rows, extendedRows, vowels } = overview.grid;
    for (const row of [...rows, ...extendedRows]) row.cells.forEach((cell, i) => {
      if (cell === null) gaps.add((row.head + vowels[i]).replaceAll(".", ""));
    });
  }
  const removed = (sound: string) => gaps.has(sound.replaceAll(".", "").toLowerCase());
  const selected = view === "pronunciations" ? pronunciation : transition;
  const legacy = removed(view === "pronunciations" ? pronunciation : transitionTarget);
  const saved = legacy && overview?.entries.some((e) => e.key === selected && (e.raw || e.assembled));
  const key = legacy && !saved ? (view === "pronunciations" ? "a" : transitionVowel + ">k") : selected;
  const role = overview?.role;
  const rolePage = `voiceLibrary.${id}`;
  const drags = useVoiceDrags(rolePage);
  const filterScope = `main:${view}`;
  const settings = filters[filterScope] ?? emptySettings;
  const changeFilters = (value: CandidateSettings) => setFilters((previous) => ({ ...previous, [filterScope]: value }));
  const refresh = () => {
    const current = next();
    void call("voiceLibrary.overview", { id, ...settings }).then((v) => { if (current()) setOverview(v); }, report);
  };
  useEffect(() => {
    const timer = setTimeout(refresh, 120);
    return () => clearTimeout(timer);
  }, [id, settings]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let current = true;
    void call("ui.get", { page: rolePage }).then((state) => {
      if (!current) return;
      drags.restore(state);
      if (typeof state.gridRatio === "number") setGridRatio(state.gridRatio);
      if (typeof state.listRatio === "number") setListRatio(state.listRatio);
      setFolded(state.matrixFolded === true);
      if (state.view === "transitions") setView("transitions");
      if (typeof state.pronunciation === "string") setPronunciation(state.pronunciation);
      if (typeof state.transition === "string") setTransition(state.transition);
      if (state.criteria && typeof state.criteria === "object") {
        setFilters(state.criteria as Record<string, CandidateSettings>);
      } else if (state.candidateFilters && typeof state.candidateFilters === "object") {
        // Old settings stored per-field overrides. Resolve them once into independent cell settings.
        const old = state.candidateFilters as Record<string, CandidateSettings>;
        setFilters(Object.fromEntries(Object.entries(old).map(([k, v]) => [k, {
          filter: v.filter, cellFilters: Object.fromEntries(Object.entries(v.cellFilters ?? {})
            .map(([cell, own]) => [cell, { ...v.filter, ...own }])),
        }])));
      }
    }, report).finally(() => { if (current) setRestore(true); });
    return () => { current = false; };
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!restore) return;
    void call("ui.set", { page: rolePage, key: "view", value: view }).catch(report);
    void call("ui.set", { page: rolePage, key: "pronunciation", value: pronunciation }).catch(report);
    void call("ui.set", { page: rolePage, key: "transition", value: transition }).catch(report);
  }, [restore, rolePage, view, pronunciation, transition]);
  useEffect(() => {
    if (restore) void call("ui.set", { page: rolePage, key: "matrixFolded", value: folded }).catch(report);
  }, [restore, rolePage, folded]);
  useEffect(() => {
    if (restore) void call("ui.set", { page: rolePage, key: "criteria", value: filters }).catch(report);
  }, [restore, rolePage, filters]);
  useCoreEvent("voiceLibrary.changed", (value) => { if ((value as { id: string }).id === id) refresh(); });
  useCoreEvent("job.updated", (value) => {
    const update = value as JobSummary;
    if (update.kind !== "voiceLibrary.search" || !update.affects.voiceLibrary?.includes(id)) return;
    if (job?.id === update.id) setJob(update);
    if (update.finished_at || update.status === "queued") refresh();
  });
  const ready = !!role && restore;
  useEffect(() => {
    const el = content.current;
    if (!ready || !el) return;
    const observer = new ResizeObserver(([box]) => {
      if (box && box.contentRect.height) {
        setHeight(box.contentRect.height);
        if (box.contentRect.height >= COMPACT_HEIGHT) setMatrixOpen(false);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ready]);
  const resize = (part: "gridRatio" | "listRatio", value: number) => {
    if (part === "gridRatio") setGridRatio(value);
    else setListRatio(value);
    void call("ui.set", { page: rolePage, key: part, value }).catch(report);
  };
  if (!overview || !role || !restore) return <Button variant="flat" onPress={close}>{t("voices.back")}</Button>;
  const selectCell = view === "pronunciations" ? setPronunciation : setTransition;
  const canAdd = (v: string) => phoneKey.test(v.trim()) && !removed(v.trim());
  const listed = (v: string) => {
    if (!canAdd(v)) return;
    const cell = view === "pronunciations" ? v.trim() : `${transitionVowel}>${v.trim()}`;
    void call("voiceLibrary.entry", { roleId: id, key: cell }).then((entry) =>
      call("voiceLibrary.edit", { roleId: id, key: cell, version: entry.version, op: "list" })).then(() => {
      selectCell(cell);
      setAdding(false);
      setAdd("");
      refresh();
    }, report);
  };
  const busy = role.archived || submitting || job?.status === "running" || job?.status === "queued";
  const batchSearch = (batch: "initialize" | "refresh") => {
    setSubmitting(true);
    void call("voiceLibrary.search", { roleId: id, mode: view, batch }).then((v) => {
      setJob(v);
      refresh();
    }, report).finally(() => setSubmitting(false));
  };
  const prefix = view === "transitions" ? transitionVowel + ">" : "";
  const special = (sound: string) => {
    const cell = prefix + sound;
    return <CellButton overview={overview} cell={cell} item={overview.entries.find((item) => item.key === cell)}
      selected={key === cell} onPress={() => selectCell(cell)} />;
  };
  // Keep the user's manual fold preference independent of temporary height constraints.
  const compact = height < COMPACT_HEIGHT;
  const foldTitle = t(folded || compact ? "voices.expandGrid" : "voices.collapseGrid");
  const count = overview.entries.reduce((n, c) => n + c.raw + c.assembled, 0);
  const matrix = <VoiceMatrix overview={overview} selected={key} select={(cell) => {
    selectCell(cell);
    setMatrixOpen(false);
  }} />;
  return <VoiceDragContext.Provider value={drags}><div className={s.workbench}>
    <header className={s.matrixBar} data-testid="voice-matrix-tools">
      <div className={s.actions}>
        <Button size="sm" variant="flat" icon={<ArrowLeft />} onPress={close}>{t("voices.back")}</Button>
        <h2 title={role.name} data-user-data>{role.name}</h2>
      </div>
      <div className={s.actions}>
        <Segmented<View> value={view} onChange={setView} label={t("voices.views")} options={[
          { id: "pronunciations", label: t("voices.pronunciations") }, { id: "transitions", label: t("voices.transitions") },
        ]} testId="voice-library-views" />
        {prefix && <>
          <small>{t("voices.frontVowel")}</small>
          <Segmented value={transitionVowel} size="sm" label={t("voices.frontVowel")} testId="voice-front-vowel"
            options={overview.grid.vowels.map((v) => ({ id: v, label: v }))}
            onChange={(v) => selectCell(v + ">" + transitionTarget)} />
        </>}
      </div>
      <div className={s.actions}>
        {special("N")}{special("cl")}
        <AnchoredPanel isOpen={adding} onOpenChange={setAdding} width={320}
          title={t(prefix ? "voices.addTarget" : "voices.custom")}
          trigger={<Button icon={<Plus />} size="sm" isDisabled={role.archived} data-testid="voice-open-custom">{t("voices.customShort")}</Button>}>
          <div className={s.actions}>
            <TextField value={add} onChange={setAdd} onSubmit={() => listed(add)} autoFocus
              label={t(prefix ? "voices.addTarget" : "voices.custom")} placeholder="ts.a" testId="voice-library-custom" />
            <Button variant="primary" size="sm" isDisabled={role.archived || !canAdd(add)} onPress={() => listed(add)} data-testid="voice-library-add-key">{t("voices.add")}</Button>
          </div>
        </AnchoredPanel>
      </div>
      <div className={s.matrixActions}>
        <Menu head={role.name} placement="bottom end" trigger={
          <Button size="sm" variant="flat" icon={<Ellipsis />} data-testid="voice-role-menu">{t("voices.roleMenu")}</Button>
        } items={[
          { id: "voice-default-scope", label: t("voices.defaultScope"), run: () => setEditingScope(true) },
          { id: "voice-library-presearch", label: t("voices.initialize"), disabled: busy, run: () => batchSearch("initialize") },
          { id: "voice-library-refresh", label: t("voices.refreshSearched"),
            disabled: busy || !overview.searched.some((c) => c.includes(">") === (view === "transitions")), run: () => batchSearch("refresh") },
          "-",
          { id: "voice-utau", label: t("voices.utau"), mark: <Beta feature="utau" />, disabled: !count, run: () => setExporting(true) },
        ]} />
        <DialogBox isOpen={editingScope} onClose={() => setEditingScope(false)} title={t("voices.defaultScope")}
          width={540} testId="voice-scope-panel"
          footer={<Button size="sm" variant="primary" isDisabled={(!draftScope && !scopePersonCleared) || role.archived} onPress={() => {
            void call("voiceLibrary.updateRole", {
              id, version: role.version, ...(draftScope ? { scope: draftScope } : {}), ...(scopePersonCleared ? { character: null } : {}),
            }).then(() => { setDraftScope(null); setScopePersonCleared(false); setEditingScope(false); refresh(); }, report);
          }}>{t("voices.saveScope")}</Button>}>
          {role.character && !scopePersonCleared && <div className={s.actions}>
            <small data-user-data>{t("voices.fixedCharacter", { name: role.character.slice(10) })}</small>
            <Button size="sm" variant="flat" isDisabled={role.archived} onPress={() => setScopePersonCleared(true)}>{t("voices.clearCharacter")}</Button>
          </div>}
          <ScopeFields scope={draftScope ?? role.scope ?? {}} change={setDraftScope} />
        </DialogBox>
        {job && !job.finished_at && <Button size="sm" variant="flat" onPress={() => useApp.getState().setTasksOpen(true)}>{t("tasks.title")}</Button>}
        {exporting && <UtauExport role={role} count={count} close={() => setExporting(false)} />}
        <Tip content={foldTitle}>
          <Button size="sm" icon={folded || compact ? <ChevronDown /> : <ChevronUp />} aria-label={foldTitle}
            aria-expanded={compact ? matrixOpen : !folded} data-testid="voice-fold" onPress={() => compact ? setMatrixOpen(true) : setFolded(!folded)} />
        </Tip>
      </div>
    </header>
    <div className={s.workspaceBody} ref={content}>
      <DialogBox isOpen={matrixOpen} onClose={() => setMatrixOpen(false)} title={t(view === "transitions" ? "voices.transitions" : "voices.pronunciations")} width={1250}>
        {matrix}
      </DialogBox>
      <SplitPane stacked ratio={gridRatio} onRatio={(v) => resize("gridRatio", v)}
        min={compact ? 0 : 155 / height} max={compact ? 0 : Math.min(0.5, 285 / height, 1 - 310 / height)}
        label={t("voices.resizeGrid")} testId="voice-grid-split" leftHidden={folded || compact}
        left={matrix}
        right={<VoiceCell autoListen={autoListen} setAutoListen={setAutoListen} key={key} role={role} cell={key} retired={!!saved}
          suggestions={overview.entries.find((item) => item.key === key)?.suggestions}
          listRatio={listRatio} resizeList={(v) => resize("listRatio", v)}
          refresh={refresh} settings={settings} changeFilters={changeFilters}
          legend={!folded && !compact && <MatrixLegend entries={overview.entries} transitions={view === "transitions"} />} />} />
    </div>
  </div></VoiceDragContext.Provider>;
}
