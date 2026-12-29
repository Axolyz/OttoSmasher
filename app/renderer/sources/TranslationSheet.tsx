import { useMemo, useRef, useState } from "react";
import { showFailure, call, useGeneration } from "../api/core";
import { useDialogRead, useDialogSubmit } from "../api/dialog";
import type { SourceRow } from "../api/types";
import { Button } from "../components/Button";
import { ConfirmDialog, Sheet } from "../components/Overlay";
import { PagedTable } from "../components/PagedTable";
import { basename } from "../format";
import { errorText, t } from "../i18n";
import { useApp } from "../state/store";
import { displayTitle } from "./rowInfo";
import s from "./Sources.module.css";

export function TranslationSheet({ sources, onClose }: { sources: SourceRow[]; onClose: () => void }) {
  const toast = useApp((st) => st.toast);
  const changedPath = useRef<string | null>(null);
  const [paths, setPaths] = useState<Record<string, string>>({});
  const nextPick = useGeneration(sources);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<"replace" | "remove" | null>(null);
  const input = useMemo(() => ({ sourceIds: sources.map(x => x.id), paths }), [sources, paths]);
  const { data: preview = [], pending, reload } = useDialogRead(input, params => call("translations.preview", params), {
    loaded: rows => {
      const changed = changedPath.current;
      setChecked(prev => new Set(rows.filter(r => (r.token || r.revision) &&
        (changed === null || changed === r.sourceId ? !!r.token : prev.has(r.sourceId))).map(r => r.sourceId)));
    },
  });
  const { busy: saving, submit } = useDialogSubmit(sources, onClose, e => {
    showFailure(e);
    setConfirm(null);
    changedPath.current = "";
    reload();
  });
  const busy = pending || saving;

  const names = new Map(sources.map((x) => [x.id, displayTitle(x)]));
  const rows = preview.map((r) => ({ ...r, id: r.sourceId }));
  const selected = rows.filter((r) => checked.has(r.id));
  const imports = selected.flatMap(({ sourceId, revision, path, manual, token }) =>
    path && token && manual != null ? [{ sourceId, revision, path, manual, token }] : []);
  const removals = selected.flatMap(({ sourceId, revision }) => revision ? [{ sourceId, revision }] : []);
  const replacements = imports.filter((item) => item.revision).length;
  const run = (remove: boolean) => submit(async () => {
    const result = remove ? await call("translations.clear", { items: removals }) : await call("translations.import", { items: imports });
    toast({ text: t(remove ? "translations.removed" : "translations.imported", { n: result.sourceIds.length }) });
  });
  const choose = (id: string, path: string) => {
    changedPath.current = id;
    setPaths({ ...paths, [id]: path });
  };
  const pick = async (id: string) => {
    const current = nextPick();
    const [path] = await window.otto.files.pick("subtitle");
    if (current() && path) choose(id, path);
  };

  return (
    <Sheet isOpen onClose={onClose} title={t("translations.title")} testId="translations"
      footer={<>
        <Button variant="flat" isDisabled={busy || !removals.length} onPress={() => setConfirm("remove")} data-testid="translations-remove">
          {t("translations.remove", { n: removals.length })}
        </Button>
        <span className={s.grow} />
        <Button variant="flat" onPress={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" isPending={saving} isDisabled={pending || !imports.length} onPress={() => replacements ? setConfirm("replace") : void run(false)} data-testid="translations-run">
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
