import { useEffect, useRef, useState } from "react";
import { call, CoreFailure } from "../api/core";
import type { SourceRow, TranslationPreviewRow } from "../api/types";
import { Button } from "../components/Button";
import { ConfirmDialog, Sheet } from "../components/Overlay";
import { PagedTable } from "../components/PagedTable";
import { basename } from "../format";
import { errorText, t } from "../i18n";
import { useApp } from "../state/store";
import { displayTitle } from "./SourceList";
import s from "./Sources.module.css";

export function TranslationSheet({ sources, onClose }: { sources: SourceRow[]; onClose: () => void }) {
  const toast = useApp((st) => st.toast);
  const changedPath = useRef<string | null>(null);
  const [paths, setPaths] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<TranslationPreviewRow[]>([]);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<"replace" | "remove" | null>(null);
  const fail = (e: unknown) => toast({ text: e instanceof CoreFailure ? errorText(e.wire) : String(e), tone: "error" });

  useEffect(() => {
    let live = true;
    setBusy(true);
    void call("translations.preview", { sourceIds: sources.map((x) => x.id), paths }).then((rows) => {
      if (!live) return;
      setPreview(rows);
      const changed = changedPath.current;
      setChecked((prev) => new Set(rows.filter((r) => (r.token || r.revision) &&
        (changed === null || changed === r.sourceId ? !!r.token : prev.has(r.sourceId))).map((r) => r.sourceId)));
    }, (e) => {
      if (live) {
        setPreview([]);
        fail(e);
      }
    }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [sources, paths, toast]);

  const names = new Map(sources.map((x) => [x.id, displayTitle(x)]));
  const rows = preview.map((r) => ({ ...r, id: r.sourceId }));
  const selected = rows.filter((r) => checked.has(r.id));
  const imports = selected.flatMap(({ sourceId, revision, path, manual, token }) =>
    path && token && manual != null ? [{ sourceId, revision, path, manual, token }] : []);
  const removals = selected.flatMap(({ sourceId, revision }) => revision ? [{ sourceId, revision }] : []);
  const replacements = imports.filter((item) => item.revision).length;
  const run = async (remove: boolean) => {
    setBusy(true);
    try {
      const result = remove ? await call("translations.clear", { items: removals }) : await call("translations.import", { items: imports });
      toast({ text: t(remove ? "translations.removed" : "translations.imported", { n: result.sourceIds.length }) });
      onClose();
    } catch (e) {
      fail(e);
      setConfirm(null);
      changedPath.current = "";
      setPaths({ ...paths });
    } finally {
      setBusy(false);
    }
  };
  const choose = (id: string, path: string) => {
    changedPath.current = id;
    setPaths({ ...paths, [id]: path });
  };
  const pick = async (id: string) => {
    const [path] = await window.otto.files.pick("subtitle");
    if (path) choose(id, path);
  };

  return (
    <Sheet isOpen onClose={onClose} title={t("translations.title")} testId="translations"
      footer={<>
        <Button variant="flat" isDisabled={busy || !removals.length} onPress={() => setConfirm("remove")} data-testid="translations-remove">
          {t("translations.remove", { n: removals.length })}
        </Button>
        <span className={s.grow} />
        <Button variant="flat" onPress={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" isDisabled={busy || !imports.length} onPress={() => replacements ? setConfirm("replace") : void run(false)} data-testid="translations-run">
          {t("translations.import", { n: imports.length })}
        </Button>
      </>}>
      <div className={s.sheetMain}>
        <div className={s.sheetNote}>{t("translations.hint")}</div>
        <div className={s.sheetTable}>
          <PagedTable label={t("translations.title")} rows={rows} fadeUnselectable={false} checked={checked} onChecked={setChecked}
            isSelectable={(r) => !!r.token || !!r.revision} checkLabel={(r) => names.get(r.id)!}
            columns={[
              { id: "source", label: t("subimport.col.source"), isRowHeader: true, render: (r) => <span data-user-data="">{names.get(r.id)}</span> },
              { id: "current", label: t("translations.current"), render: (r) =>
                <span title={r.importedPath ?? undefined} data-user-data="">{r.importedPath ? t("translations.file", { file: basename(r.importedPath), n: r.imported }) : "—"}</span> },
              { id: "file", label: t("translations.next"), render: (r) => r.error ? <span className={s.warn}>{errorText(r.error)}</span> :
                r.path && r.count ? <span title={r.path} data-user-data="">{t("translations.file", { file: basename(r.path), n: r.count })}</span> : <span className={s.muted}>{t("translations.missing")}</span> },
              { id: "example", label: t("translations.example"), render: (r) => <span data-user-data="">{r.example}</span> },
              { id: "path", label: t("subimport.col.file"), render: (r) => <>
                <Button size="sm" variant="flat" isDisabled={busy} onPress={() => void pick(r.id)}>{t("subimport.pick")}</Button>
                {r.manual && <Button size="sm" variant="flat" isDisabled={busy} onPress={() => choose(r.id, "")}>{t("translations.auto")}</Button>}
              </> },
            ]} />
        </div>
      </div>
      <ConfirmDialog isOpen={!!confirm} onClose={() => setConfirm(null)} title={t("translations.title")} danger busy={busy}
        testId="translations-confirm" onConfirm={() => void run(confirm === "remove")}
        confirmLabel={confirm === "remove" ? t("translations.remove", { n: removals.length }) : t("translations.import", { n: imports.length })}>
        {confirm === "remove" ? t("translations.confirmRemove", { n: removals.length }) : t("translations.confirmReplace", { n: replacements })}
      </ConfirmDialog>
    </Sheet>
  );
}
