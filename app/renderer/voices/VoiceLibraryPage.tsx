import { Archive, ArrowLeft, Plus, Search, UsersRound } from "lucide-react";
import { useEffect, useState } from "react";
import { call, useCoreEvent, useGeneration } from "../api/core";
import type { JobSummary, VoiceLibraryCount, VoiceLibraryGridRow, VoiceLibraryOverview, VoiceLibraryRole, VoiceLibraryScope } from "../api/types";
import { Button } from "../components/Button";
import { Disclosure, EmptyState, Segmented } from "../components/Controls";
import { Select, TextField } from "../components/Fields";
import { PagedTable } from "../components/PagedTable";
import { t } from "../i18n";
import { Pronunciation } from "../library/search/Pronunciation";
import { useApp } from "../state/store";
import type { CandidateSettings } from "./CandidateFilters";
import { PeopleField, ScopeFields } from "./ScopeFields";
import { VoiceCell } from "./VoiceCell";
import { label, report } from "./voiceLibrary";
import s from "./VoiceLibrary.module.css";

type View = "pronunciations" | "transitions";
const phoneKey = /^[A-Za-z]{1,12}(?:\.[A-Za-z]{1,12}){0,3}$/u;
const vowels = ["a", "i", "u", "e", "o"];
const emptySettings: CandidateSettings = {};

export function VoiceLibraryPage({ active }: { active: boolean }) {
  const ready = useApp((st) => Boolean(st.hello));
  const [roles, setRoles] = useState<VoiceLibraryRole[]>([]);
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
  return <div className={s.page} data-testid="page-voices">
    {role ? <RoleLibrary id={role} close={() => setRole(null)} key={role} /> : <>
      <div className={s.toolbar}><h2>{t("voices.roles")}</h2><div className={s.actions}>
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
          { id: "archive", label: t("voices.archive"), render: (row) => <Button size="sm" icon={<Archive />} onPress={() => void call("voiceLibrary.updateRole", {
            id: row.id, version: row.version, archived: !row.archived,
          }).then(refresh, report)}>{t(row.archived ? "voices.restore" : "voices.archive")}</Button> },
        ]} />
    </>}
  </div>;
}

function RoleLibrary({ id, close }: { id: string; close: () => void }) {
  const [overview, setOverview] = useState<VoiceLibraryOverview | null>(null);
  const [view, setView] = useState<View>("pronunciations");
  const [scopePersonCleared, setScopePersonCleared] = useState(false);
  const [pronunciation, setPronunciation] = useState("a");
  const [transition, setTransition] = useState("i>k");
  const [restore, setRestore] = useState(false);
  const [draftScope, setDraftScope] = useState<VoiceLibraryScope | null>(null);
  const [add, setAdd] = useState("");
  const [job, setJob] = useState<JobSummary | null>(null);
  const [filters, setFilters] = useState<Record<string, CandidateSettings>>({});
  const next = useGeneration();
  const transitionVowel = transition.split(">")[0] ?? "i";
  const key = view === "pronunciations" ? pronunciation : transition;
  const role = overview?.role;
  const rolePage = `voiceLibrary.${id}`;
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
    if (restore) void call("ui.set", { page: rolePage, key: "criteria", value: filters }).catch(report);
  }, [restore, rolePage, filters]);
  useCoreEvent("voiceLibrary.changed", (value) => { if ((value as { id: string }).id === id) refresh(); });
  useCoreEvent("job.updated", (value) => {
    const update = value as JobSummary;
    if (update.kind !== "voiceLibrary.search" || !update.affects.voiceLibrary?.includes(id)) return;
    if (job?.id === update.id) setJob(update);
    if (update.finished_at) refresh();
  });
  if (!overview || !role || !restore) return <Button variant="flat" onPress={close}>{t("voices.back")}</Button>;
  const found = new Map(overview.entries.map((row) => [row.key, row]));
  const transitions = overview.entries.filter((row) => row.key.startsWith(`${transitionVowel}>`) && (row.listed || row.suggestions));
  const watched = overview.entries.filter((row) => row.listed && row.key.includes(">"));
  const extras = overview.grid.extras;
  const listed = (v: string) => {
    if (!phoneKey.test(v.trim())) return;
    const cell = view === "pronunciations" ? v.trim() : `${transitionVowel}>${v.trim()}`;
    void call("voiceLibrary.entry", { roleId: id, key: cell }).then((entry) =>
      call("voiceLibrary.edit", { roleId: id, key: cell, version: entry.version, op: "list" })).then(() => {
      (view === "pronunciations" ? setPronunciation : setTransition)(cell);
      setAdd("");
      refresh();
    }, report);
  };
  const presearch = () => {
    void call("voiceLibrary.search", { roleId: id, mode: view }).then(setJob, report);
  };
  const selectCell = (key: string) => {
    (view === "pronunciations" ? setPronunciation : setTransition)(key);
  };
  const gridKeys = new Set([...overview.grid.vowels, ...[...overview.grid.rows, ...overview.grid.extendedRows].flatMap((row) => [row.head, ...row.cells])]);
  const cell = (key_: string) => <CellButton key={key_} item={found.get(key_)} cell={key_} selected={view === "pronunciations" ? key_ === pronunciation : key_ === transition}
    onPress={() => selectCell(key_)} />;
  const rows = (items: VoiceLibraryGridRow[]) => items.map((row) => <tr key={row.head}><th scope="row">{cell(row.head)}</th>
    {row.cells.map((key, i) => <td key={i}>{key ? cell(key) : null}</td>)}</tr>);
  return <div className={s.workbench}>
    <header className={s.toolbar}>
      <div className={s.actions}><Button variant="flat" icon={<ArrowLeft />} onPress={close}>{t("voices.back")}</Button><h2 data-user-data>{role.name}</h2></div>
      <Segmented<View> value={view} onChange={setView} label={t("voices.views")} options={[
        { id: "pronunciations", label: t("voices.pronunciations") }, { id: "transitions", label: t("voices.transitions") },
      ]} testId="voice-library-views" />
    </header>
    <Disclosure title={t("search.kind.pronunciation")} testId="role-pron">
      <small>{t("pron.saveHint")}</small>
      <Pronunciation key={role.version} roleId={id} onSave={role.archived ? undefined : async (dest, pronunciation) => {
        try {
          const ref = { roleId: id, key: dest };
          const entry = await call("voiceLibrary.entry", ref);
          await call("voiceLibrary.edit", { ...ref, version: entry.version, op: "adopt", pronunciation });
          if (dest.includes(">")) { setView("transitions"); setTransition(dest); }
          else { setView("pronunciations"); setPronunciation(dest); }
          useApp.getState().toast({ text: t("pron.saved", { key: label(dest) }) });
          refresh();
        } catch (err) { report(err); }
      }} />
    </Disclosure>
    <div className={s.layout}>
      <aside className={s.navigator}>
        {view === "pronunciations" ? <>
          <table className={s.grid} aria-label={t("voices.pronunciations")}>
            <thead><tr><td />{overview.grid.vowels.map((v) => <th scope="col" key={v}>{cell(v)}</th>)}</tr></thead>
            <tbody>{rows(overview.grid.rows)}</tbody>
            <tbody>
              <tr><th colSpan={6} scope="rowgroup" className={s.gridHeading}>{t("voices.extensions")}</th></tr>
              {rows(overview.grid.extendedRows)}
            </tbody>
          </table>
          {extras.length > 0 && <div className={s.extensions}>{extras.map(cell)}</div>}
        </> : <>
          <h3>{t("voices.frontVowel")}</h3>
          <Segmented value={transitionVowel} label={t("voices.frontVowel")} options={vowels.map((v) => ({ id: v, label: v }))}
            onChange={(v) => selectCell(`${v}>${transition.split(">")[1] ?? "k"}`)} />
          <div className={s.summary}>{(["raw", "assembled", "pending", "missing"] as const).map((state, i) => {
            const counts = watched.filter((v) => (v.raw ? 0 : v.assembled ? 1 : v.suggestions ? 2 : 3) === i).length;
            return <span key={state}>{t(`voices.${state}`)} <b className="num">{counts}</b></span>;
          })}</div>
          <Select label={t("voices.transitionTarget")} value={transition.split(">")[1] ?? "k"}
            onChange={(key) => selectCell(`${transitionVowel}>${key}`)}
            options={[...new Set([...gridKeys, ...extras, transition.split(">")[1]])].flatMap((key) => key ? [{ id: key, label: label(key) }] : [])} />
          <div className={s.extensions}>{[...new Set([transition, ...transitions.map((v) => v.key)])].map(cell)}</div>
        </>}
        <div className={s.actions}>
          <TextField value={add} onChange={setAdd} onSubmit={() => listed(add)} label={t(view === "transitions" ? "voices.addTarget" : "voices.custom")} placeholder="ts.a" testId="voice-library-custom" />
          <Button icon={<Plus />} size="sm" isDisabled={role.archived || !phoneKey.test(add.trim())} onPress={() => listed(add)} data-testid="voice-library-add-key">{t("voices.add")}</Button>
        </div>
        <div className={s.actions}>
          <Button icon={<Search />} isDisabled={role.archived || job?.status === "running" || job?.status === "queued"} onPress={presearch} data-testid="voice-library-presearch">{t("voices.presearch")}</Button>
          {job && !job.finished_at && <Button variant="flat" onPress={() => useApp.getState().setTasksOpen(true)}>{t("tasks.title")}</Button>}
        </div>
        <Disclosure title={t("voices.defaultScope")}>
          {role.character && !scopePersonCleared && <div className={s.actions}>
            <small data-user-data>{t("voices.fixedCharacter", { name: role.character.slice(10) })}</small>
            <Button size="sm" variant="flat" isDisabled={role.archived} onPress={() => setScopePersonCleared(true)}>{t("voices.clearCharacter")}</Button>
          </div>}
          <ScopeFields scope={draftScope ?? role.scope ?? {}} change={setDraftScope} />
          <Button size="sm" isDisabled={(!draftScope && !scopePersonCleared) || role.archived} onPress={() => {
            void call("voiceLibrary.updateRole", {
              id, version: role.version, ...(draftScope ? { scope: draftScope } : {}), ...(scopePersonCleared ? { character: null } : {}),
            }).then(() => { setDraftScope(null); setScopePersonCleared(false); refresh(); }, report);
          }}>{t("voices.saveScope")}</Button>
        </Disclosure>
      </aside>
      <div className={s.detail}>
        <VoiceCell key={key} role={role} cell={key} refresh={refresh}
          settings={settings} changeFilters={changeFilters} />
      </div>
    </div>
  </div>;
}

function CellButton({ item, cell, selected, onPress }: {
  item?: VoiceLibraryCount; cell: string; selected: boolean; onPress: () => void;
}) {
  const state = item?.raw ? "raw" : item?.assembled ? "assembled" : item?.suggestions ? "pending" : "missing";
  return <Button onPress={onPress} variant={selected ? "primary" : "flat"} size="sm" aria-pressed={selected}
    aria-label={`${label(cell)}, ${t(`voices.${state}`)}`} title={t(`voices.${state}`)} data-status={state} data-testid={`voice-cell-${cell}`}><span data-user-data>{label(cell)}</span></Button>;
}
