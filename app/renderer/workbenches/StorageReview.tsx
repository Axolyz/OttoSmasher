// Selection keys come from a specific scan. Never construct paths or IDs in the UI.
import { useEffect, useState } from "react";
import { call, showFailure } from "../api/core";
import type { StorageEntry, StorageReviewParams } from "../api/types";
import { Button } from "../components/Button";
import { Checkbox, RemovalChoice, Segmented } from "../components/Controls";
import { Select } from "../components/Fields";
import { ConfirmDialog } from "../components/Overlay";
import { PagedTable } from "../components/PagedTable";
import { fileSize } from "../format";
import { hasKey, t } from "../i18n";
import { shortTime } from "../sources/TracksDialog";
import { useApp } from "../state/store";
import s from "./Settings.module.css";

type Area = StorageReviewParams["area"];
const areas: Area[] = ["backups", "jobs", "residuals"];
const kindLabel = (kind: string) => hasKey(`tasks.kind.${kind}`) ? t(`tasks.kind.${kind}`) : kind;

export function StorageReview({ onChange }: { onChange: () => void }) {
  const toast = useApp(st => st.toast);
  const [area, setArea] = useState<Area | null>(null);
  const [rows, setRows] = useState<StorageEntry[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [permanent, setPermanent] = useState(false);
  const [parts, setParts] = useState(false);
  const [old, setOld] = useState(false);
  const [kind, setKind] = useState("");
  const [status, setStatus] = useState("");
  const [sort, setSort] = useState("size");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!area) return;
    let active = true;
    setRows(null);
    setSelected(new Set());
    void call("storage.review", { area }).then(data => { if (active) setRows(data); }, e => {
      if (active) { setArea(null); showFailure(e); }
    });
    return () => { active = false; };
  }, [area, revision]);
  useEffect(() => setSelected(new Set()), [area, kind, status, old, parts]);

  const jobs = area === "jobs";
  const intermediate = jobs && parts;
  const bytes = (r: StorageEntry) => intermediate ? r.intermediate ?? 0 : r.bytes;
  const visible = (rows ?? []).filter(r => !jobs || ((!kind || r.kind === kind) && (!status || r.status === status)
    && (!old || Date.parse(r.date!) < Date.now() - 90 * 86400000) && (!parts || !!r.intermediateFiles)));
  if (jobs) visible.sort((a,b) => sort === "size" ? bytes(b) - bytes(a) : (b.date ?? "").localeCompare(a.date ?? ""));
  const chosen = visible.filter(r => selected.has(r.id));
  const summary = t("storage.selection", { n: chosen.length, size: fileSize(chosen.reduce((n,r) => n + bytes(r), 0)) });
  const run = async () => {
    if (!area || !chosen.length) return;
    setBusy(true);
    try {
      const p = { ids: chosen.map(r => r.id), permanent };
      const r = jobs ? await call("storage.cleanJobHistory", { ...p, intermediate })
        : area === "backups" ? await call("storage.cleanBackups", p) : await call("storage.cleanResiduals", p);
      toast({ text: t(permanent ? "storage.removed" : "storage.trashed", { n: r.files, size: fileSize(r.bytes) }) });
    } catch (e) {
      showFailure(e);
    } finally {
      setBusy(false);
      setConfirm(false);
      setRevision(v => v + 1);
      onChange();
    }
  };
  const label = area ? t(`storage.review.${area}`) : "";
  return <>
    <div className={s.btnRow}>
      {areas.map(a => <Button key={a} variant={area === a ? "secondary" : "flat"} isDisabled={busy}
        data-testid={`storage-review-${a}`} onPress={() => { setRows(null); setArea(area === a ? null : a); }}>
        {t(`storage.review.${a}`)}
      </Button>)}
    </div>
    {area && <div className={s.review} data-testid="storage-review">
      <div className={s.label}>{label}</div>
      <div className={s.hint}>{t(`storage.review.${area}.hint`)}</div>
      {!rows ? <p>{t("common.loading")}</p> : <>
        {jobs && <>
          <div className={s.storageActions}>
            <Select label={t("storage.allKinds")} value={kind} onChange={setKind} options={[
              { id: "", label: t("storage.allKinds") },
              ...[...new Set(rows.map(r => r.kind))].sort().map(id => ({ id, label: kindLabel(id) }))]} />
            <Select label={t("storage.allStatus")} value={status} onChange={setStatus} options={[
              { id: "", label: t("storage.allStatus") },
              ...[...new Set(rows.map(r => r.status!))].map(id => ({ id, label: t(`tasks.status.${id}`) }))]} />
            <Segmented label={t("storage.sort")} value={sort} onChange={setSort} options={[
              { id: "size", label: t("storage.largest") }, { id: "date", label: t("storage.newest") }]} />
          </div>
          <div className={s.storageActions}>
            <Checkbox label={t("storage.old")} isSelected={old} onChange={setOld}>{t("storage.old")}</Checkbox>
            <Checkbox label={t("storage.partsOnly")} isSelected={parts} onChange={setParts}>{t("storage.partsOnly")}</Checkbox>
          </div>
        </>}
        <PagedTable<StorageEntry> key={area} rows={visible} label={label} checked={selected} onChecked={setSelected}
          pageSize={10} testId="storage-review-table" empty={t("storage.noItems")} fadeUnselectable={false}
          isSelectable={r => intermediate ? !!r.intermediateFiles : r.reason === "eligible"} checkLabel={r => r.name}
          columns={[
            { id: "name", label: label, isRowHeader: true, render: r => <span title={r.path} data-user-data="">
              {jobs ? kindLabel(r.kind) : r.name}
              {r.date && <div className={s.hint}>{shortTime(r.date)} · {jobs ? t(`tasks.status.${r.status}`) : t("storage.version", { n: r.version! })}</div>}
            </span> },
            { id: "size", width: "92px", align: "end", label: t("storage.col.size"), render: r => fileSize(bytes(r)) },
            { id: "reason", width: "132px", label: t("storage.reason"), render: r => t(`storage.reason.${intermediate ? "eligible" : r.reason}`) },
            { id: "show", width: "76px", label: "", render: r => <Button size="sm" variant="flat"
              onPress={() => void window.otto.files.reveal(r.path)}>{t("storage.locate")}</Button> },
          ]}/>
        <div className={s.storageActions}>
          <Button variant="danger" data-testid="storage-review-remove" isDisabled={!chosen.length || busy}
            onPress={() => { setPermanent(false); setConfirm(true); }}>{t(intermediate ? "storage.partsOnly" : "storage.removeSelected")}</Button>
          {summary}
        </div>
        <ConfirmDialog isOpen={confirm} title={summary} testId="storage-review-confirm" busy={busy} danger
          confirmLabel={t(permanent ? "storage.permanent" : "storage.toTrash")} onConfirm={() => void run()} onClose={() => setConfirm(false)}>
          {t(intermediate ? "storage.partsOnly" : `storage.review.${area}.hint`)}
          <div className={s.reviewNames} data-user-data="">{chosen.map(r => <div key={r.id}>{r.name} · {fileSize(bytes(r))}</div>)}</div>
          <RemovalChoice permanent={permanent} onChange={setPermanent} />
        </ConfirmDialog>
      </>}
    </div>}
  </>;
}
