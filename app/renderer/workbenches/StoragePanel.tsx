// DECISIONS §11
import { StorageReview } from "./StorageReview";
import { useEffect, useState } from "react";
import { showFailure, call } from "../api/core";
import type { StorageReport, UnusedAsset } from "../api/types";
import { Button } from "../components/Button";
import { Callout, Checkbox, RemovalChoice } from "../components/Controls";
import { ConfirmDialog } from "../components/Overlay";
import { PagedTable } from "../components/PagedTable";
import { fileSize } from "../format";
import { t } from "../i18n";
import { shortTime } from "../sources/TracksDialog";
import { useApp } from "../state/store";
import s from "./Settings.module.css";

export function StoragePanel() {
  const revealOutput = (area: "exports" | "reaper") => call("storage.outputFolder", { area }).then(path => window.otto.files.reveal(path)).catch(showFailure);
  const toast = useApp((st) => st.toast);
  const [rep, setRep] = useState<StorageReport | null>(null);
  const [derived, setDerived] = useState(false);
  const [busy, setBusy] = useState(false);
  const [unused, setUnused] = useState<UnusedAsset[]>([]);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [clearIndex, setClearIndex] = useState(false);
  const [confirmingDrag, setConfirmingDrag] = useState<string | false>(false);
  const cleanDrag = async (media: "audio" | "video") => {
    setBusy(true);
    try {
      const result = await call("storage.cleanDragOut", { permanent, media });
      toast({ text: t("storage.dragCleaned", { n: result.files, size: fileSize(result.bytes), skipped: result.skipped }),
        tone: result.skipped ? "error" : undefined });
    } catch (e) {
      showFailure(e);
    } finally {
      setBusy(false);
      setConfirmingDrag(false);
      load();
    }
  };
  const [permanent, setPermanent] = useState(false);
  const [action, setAction] = useState<"clean" | "compact" | null>(null);
  const choice = <RemovalChoice permanent={permanent} onChange={setPermanent} />;
  const load = () => {
    void call("storage.report", {}).then(setRep, showFailure);
    void call("assets.unused", {}).then(setUnused, showFailure);
  };
  useEffect(load, []);
  const clean = async () => {
    setBusy(true);
    try {
      if (action === "compact") {
        setRep(await call("storage.compact"));
        toast({ text: t("storage.compacted") });
        return;
      }
      const r = await call("storage.clean", { derived, permanent });
      toast({ text: t("storage.cleaned", { n: r.files, size: fileSize(r.bytes), rows: r.rows }) });
    } catch (e) {
      showFailure(e);
    } finally {
      setBusy(false);
      setAction(null);
      load();
    }
  };
  const deleteUnused = async () => {
    setBusy(true);
    try {
      const r = await call("assets.delete", { ids: [...checked], permanent });
      toast({ text: t("storage.unusedDeleted", { n: r.deleted, size: fileSize(r.bytes) }) + (r.filesLeft ? ` ${t("storage.unusedLeft", { n: r.filesLeft })}` : "") });
      setChecked(new Set());
    } catch (e) {
      showFailure(e);
    } finally {
      setBusy(false);
      setConfirming(false);
      load();
    }
  };
  if (!rep) return <div>{t("common.loading")}</div>;
  const selectedRows = unused.filter((u) => checked.has(u.assetId));
  const drags = rep.categories.filter(c => c.key === "dragOut" || c.key === "dragVideo");
  return (
    <div className={s.itemWide} data-testid="storage-panel">
      <div className={s.label}>{t("storage.title")} · {fileSize(rep.total)}</div>
      <div className={s.hint}>{t("storage.reusable", { size: fileSize(rep.reusable) })}</div>
      <div className={s.hint}>{t("storage.hint")}</div>
      <PagedTable<StorageReport["categories"][number] & { id: string }>
        label={t("storage.title")}
        rows={rep.categories.map((c) => ({ ...c, id: c.key }))}
        pageSize={12}
        columns={[
          { id: "k", label: t("storage.col.category"), isRowHeader: true, render: (c) => <span title={t(`storage.cat.${c.key}.hint`)}>{t(`storage.cat.${c.key}`)}</span> },
          { id: "b", label: t("storage.col.size"), width: "90px", align: "end", render: (c) => <span className="num">{fileSize(c.bytes)}</span> },
          { id: "c", label: t("storage.col.cleanable"), width: "90px", align: "end", render: (c) => <span className="num">{c.key === "dragOut" || c.key === "dragVideo" || c.key === "cache" || c.key === "searchIndex" || c.key === "jobs" ? fileSize(c.cleanable) : c.key === "backups" || c.key === "measurements" ? t("storage.scan") : t("storage.never")}</span> },
          { id: "folder", label: "", width: "72px", render: c => rep.folders[c.key] &&
            <Button size="sm" variant="flat" onPress={() => void window.otto.files.reveal(rep.folders[c.key]!)}>{t("storage.locate")}</Button> },
          { id: "r", label: t("storage.col.recent"), width: "90px", align: "end", render: (c) => <span className="num">{c.recent || ""}</span> },
        ]}
      />
      <div className={s.storageActions}>
        <Button variant="secondary" onPress={() => { setPermanent(false); setAction("clean"); }} isDisabled={busy} data-testid="storage-clean">
          {t("storage.clean")}
        </Button>
        <Checkbox isSelected={derived} onChange={setDerived} label={t("storage.derived")}>
          {t("storage.derived")}
        </Checkbox>
      </div>
      <div className={s.storageActions}>
        <Button variant="secondary" onPress={() => setAction("compact")} isDisabled={busy} data-testid="storage-compact">
          {t("storage.compact")}
        </Button>
        <Button variant="flat" onPress={() => void revealOutput("exports")} data-testid="storage-open-exports">
          {t("storage.openExports")}
        </Button>
        <Button variant="flat" onPress={() => void revealOutput("reaper")} data-testid="storage-open-reaper">
          {t("storage.openReaper")}
        </Button>
      </div>
      <ConfirmDialog isOpen={!!action} title={t(action === "compact" ? "storage.compact" : "storage.clean")}
        confirmLabel={t(action === "compact" ? "storage.compact" : "storage.clean")} danger={action !== "compact"}
        busy={busy} onConfirm={() => void clean()} onClose={() => setAction(null)} testId="storage-clean-confirm">
        {action === "compact" ? t("storage.compactHint") : <>
          {t("storage.cleanHint", { size: fileSize(rep.categories.filter(c => ["cache", "jobs"].includes(c.key)).reduce((v,c) => v + c.cleanable, 0)) })}
          {derived && <div>{t("storage.derived")}</div>}{choice}
        </>}
      </ConfirmDialog>
      <StorageReview onChange={load} />
      <div className={s.storageActions}>
        {t("storage.origins", { n: rep.originCount })}
        <Button variant="danger" isDisabled={busy || !rep.originCount} onPress={() => setClearIndex(true)}>{t("storage.clearOrigins")}</Button>
      </div>
      <ConfirmDialog isOpen={clearIndex} title={t("storage.clearOrigins")} confirmLabel={t("storage.clearOrigins")} danger busy={busy}
        onClose={() => setClearIndex(false)} onConfirm={() => {
          setBusy(true);
          void call("storage.clearOrigins").catch(showFailure).finally(() => { setBusy(false); setClearIndex(false); load(); });
        }}>
        {t("storage.originWarning")}
      </ConfirmDialog>
      {drags.map(drag => <div key={drag.key}>
        <div className={s.label}>{t(drag.key === "dragOut" ? "storage.dragSummary" : "storage.videoSummary", { n: drag.files, size: fileSize(drag.bytes) })}</div>
        <Callout tone="warn">{t("storage.dragWarning")}</Callout>
        <div className={s.storageActions}>
          <Button variant="flat" isDisabled={!drag.files} onPress={() => void window.otto.files.reveal(rep.folders.dragOut!)}>
            {t("storage.openDrag")}
          </Button>
          <Button variant="danger" isDisabled={busy || !drag.files} data-testid={drag.key === "dragOut" ? "storage-clean-drag" : "storage-clean-video"} onPress={() => { setPermanent(false); setConfirmingDrag(drag.key); }}>
            {t("storage.cleanDrag")}
          </Button>
        </div>
        <ConfirmDialog isOpen={confirmingDrag === drag.key} title={t(drag.key === "dragOut" ? "storage.dragSummary" : "storage.videoSummary", { n: drag.files, size: fileSize(drag.bytes) })}
          confirmLabel={t("storage.cleanDrag")} danger busy={busy} onConfirm={() => void cleanDrag(drag.key === "dragOut" ? "audio" : "video")}
          onClose={() => setConfirmingDrag(false)} testId="storage-drag-confirm">
          {t("storage.dragWarning")}{choice}
        </ConfirmDialog>
      </div>)}
      {rep.sources.length ? (
        <>
          <div className={s.label}>{t("storage.perSource")}</div>
          <PagedTable<StorageReport["sources"][number] & { id: string }>
            label={t("storage.perSource")}
            rows={rep.sources.map((r) => ({ ...r, id: r.sourceId }))}
            pageSize={8}
            columns={[
              { id: "n", label: t("storage.col.source"), isRowHeader: true, render: (r) => <span data-user-data="">{r.name}</span> },
              { id: "f", label: t("storage.col.files"), width: "70px", align: "end", render: (r) => <span className="num">{r.files}</span> },
              { id: "b", label: t("storage.col.size"), width: "90px", align: "end", render: (r) => <span className="num">{fileSize(r.bytes)}</span> },
            ]}
          />
        </>
      ) : null}
      <div className={s.label}>{t("storage.unused")}</div>
      <div className={s.hint}>{t("storage.unusedHint")}</div>
      {unused.length ? (
        <>
          <PagedTable<UnusedAsset & { id: string }>
            label={t("storage.unused")}
            rows={unused.map((u) => ({ ...u, id: u.assetId }))}
            checked={checked}
            onChecked={setChecked}
            checkLabel={(u) => t("storage.unusedCheck", { name: [u.sourceName, u.model, u.stem].filter(Boolean).join(" · ") })}
            pageSize={12}
            testId="storage-unused"
            columns={[
              { id: "s", label: t("storage.col.source"), isRowHeader: true, render: (u) => <span data-user-data="">{u.sourceName}</span> },
              {
                id: "w",
                label: t("storage.col.track"),
                render: (u) => <span data-user-data="">{[u.model ?? t(`track.origin.${u.origin}`), u.stem ?? "", shortTime(u.createdAt)].filter(Boolean).join(" · ")}{u.fileMissing ? ` · ${t("storage.fileMissing")}` : ""}</span>,
              },
              { id: "b", label: t("storage.col.size"), width: "90px", align: "end", render: (u) => <span className="num">{fileSize(u.bytes)}</span> },
            ]}
          />
          <div className={s.storageActions}>
            <Button variant="danger" onPress={() => { setPermanent(false); setConfirming(true); }} isDisabled={!checked.size || busy} data-testid="storage-unused-delete">
              {t("storage.unusedDelete", { n: checked.size })}
            </Button>
          </div>
        </>
      ) : (
        <div className={s.hint} data-testid="storage-unused-empty">{t("storage.unusedEmpty")}</div>
      )}
      <ConfirmDialog
        isOpen={confirming}
        title={t("storage.unusedConfirmTitle", { n: selectedRows.length })}
        confirmLabel={t("storage.unusedConfirmRun")}
        danger
        busy={busy}
        onConfirm={() => void deleteUnused()}
        onClose={() => setConfirming(false)}
        testId="storage-unused-confirm"
      >
        {choice}
        {t("storage.unusedConfirmBody", { size: fileSize(selectedRows.reduce((a, u) => a + u.bytes, 0)), n: selectedRows.filter((u) => u.analyses).length,
          active: selectedRows.reduce((a, u) => a + u.activeGroups, 0), manual: selectedRows.reduce((a, u) => a + u.manualVersions, 0) })}
      </ConfirmDialog>
      <Callout>{t("storage.never.note")}</Callout>
    </div>
  );
}
