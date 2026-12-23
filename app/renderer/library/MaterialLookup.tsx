import { featureLabel } from "../components/Beta";
import { evidenceLabel, lookupGroups, type LookupSnapshot } from "./lookupSegments";
import { useState } from "react";
import { call, showFailure } from "../api/core";
import type { MaterialOrigin, MaterialReport } from "../api/types";
import { Button } from "../components/Button";
import { Callout } from "../components/Controls";
import { TextArea } from "../components/Fields";
import { DialogBox } from "../components/Overlay";
import { PagedTable } from "../components/PagedTable";
import { clock } from "../format";
import { t } from "../i18n";
import { navigate } from "../state/navigation";
import s from "./Library.module.css";

export function MaterialLookup({ onClose, show }: { onClose: () => void; show: (ids: string[], lookup: LookupSnapshot) => void }) {
  const [text, setText] = useState("");
  const [report, setReport] = useState<MaterialReport | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(paths?: string[]) {
    if (busy || (paths && !paths.length)) return;
    if (paths) setText("");
    setBusy(true);
    setReport(null);
    try {
      setReport(await call("materials.lookup", paths ? { paths } : { text }));
    } catch (e) { showFailure(e); }
    finally { setBusy(false); }
  }
  const rows = (report?.rows ?? []).flatMap((item, i) => {
    const options: (MaterialOrigin | null)[] = item.candidates.length ? item.candidates : [null];
    return options.flatMap((origin, j) => (origin?.segments ?? [null]).map((segment, k) => ({
      id: [i, j, k].join("-"), item, segment, origin,
    })));
  });
  const ids = [...new Set(rows.flatMap(r => r.origin?.sampleId ? [r.origin.sampleId] : []))];
  return <DialogBox isOpen title={featureLabel("lookup", t("lookup.title"))} onClose={onClose} width={830} testId="lookup-panel"
    footer={<>
      <Button variant="flat" isDisabled={busy} onPress={() => void window.otto.files.pick("lookup").then(run, showFailure)}>{t("lookup.pick")}</Button>
      <Button variant="secondary" isDisabled={busy || !text.trim()} onPress={() => void run()} data-testid="lookup-run">{t("lookup.run")}</Button>
      <Button variant="primary" isDisabled={!ids.length} onPress={() => { if (report) show(ids, lookupGroups(report)); onClose(); }} data-testid="lookup-show">{t("lookup.show", { n: ids.length })}</Button>
    </>}>
    <div className={s.lookup} onDragOver={e => { e.preventDefault(); e.stopPropagation(); }}
      onDrop={e => {
        e.preventDefault();
        e.stopPropagation();
        void run(Array.from(e.dataTransfer.files, f => window.otto.files.pathOf(f)).filter(Boolean));
      }}>
      <div>{t("lookup.hint")}</div>
      <TextArea value={text} onChange={v => { setText(v); setReport(null); }} label={t("lookup.text")} rows={3} testId="lookup-text" />
      {busy && <div>{t("common.loading")}</div>}
      {!!report?.errors.length && <Callout tone="warn">{t("lookup.unreadable", { files: report.errors.join(", ") })}</Callout>}
      {report && <PagedTable label={t("lookup.title")} testId="lookup-rows" rows={rows} pageSize={6} empty={t("lookup.empty")}
        columns={[
          { id: "input", label: t("lookup.input"), isRowHeader: true, render: ({ item }) =>
            <span data-user-data="" title={item.input}>{item.input.split("/").pop()}</span> },
          { id: "method", label: t("lookup.method"), width: "120px", render: ({ item, segment }) =>
            <><span>{segment ? evidenceLabel([item]) : t(`lookup.${item.evidence}`)}{item.candidates.length > 1 && " · " + t("lookup.multiple", { n: item.candidates.length })}</span>
              {!!segment?.uses.length && <div>{t(segment.precision === "exact" ? "lookup.exact" :
                segment.precision === "export" ? "lookup.export" : "lookup.unknownRange")}</div>}</> },
          { id: "sample", label: t("lookup.sample"), render: ({ origin }) => origin?.sampleId ?
            <Button variant="flat" size="sm" onPress={() => { onClose(); void navigate({ page: "library", id: origin.sampleId! }); }}>
              <span data-user-data="" title={origin.sampleId}>{origin.name || origin.sampleId.slice(0, 8)}</span>
            </Button> : origin?.online && origin.sampleRange ?
            <Button variant="flat" size="sm" onPress={() => { onClose(); void navigate({ page: "sources", sourceId: origin.sourceId,
              a: origin.sampleRange![0]!, b: origin.sampleRange![1]! }); }}>
              <span data-user-data="" title={origin.originalSampleId ?? undefined}>{origin.originalName || t("lookup.fullRange")}</span>
            </Button> : origin?.name },
          { id: "source", label: t("lookup.source"), width: "200px", render: ({ origin, segment }) => origin && segment && (origin.online ?
            <Button variant="flat" size="sm" onPress={() => { onClose(); void navigate({ page: "sources", sourceId: origin.sourceId, a: segment.start, b: segment.end }); }}>
              <span className="num">{clock(segment.start)} – {clock(segment.end)}</span>
            </Button> : <span title={origin.sourceId}>{t("lookup.offline")}</span>) },
        ]} />}
    </div>
  </DialogBox>;
}
