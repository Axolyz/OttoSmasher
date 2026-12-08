import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { CoreFailure, call } from "../api/core";
import type { SampleRow } from "../api/types";
import { Button } from "../components/Button";
import { Callout, Segmented } from "../components/Controls";
import { TextField } from "../components/Fields";
import { DialogBox } from "../components/Overlay";
import { PagedTable } from "../components/PagedTable";
import { clock, seconds } from "../format";
import { hasKey, t } from "../i18n";
import { reportError } from "./VoicebankTypes";
import s from "./Tools.module.css";

const LIMIT = 15;

type PickerRow = { id: string; sample: SampleRow | null };
type PickerPage = { rows: PickerRow[]; total: number };

export function VoicebankSamplePicker({ selected, onApply, onClose }: {
  selected: string[];
  onApply: (ids: string[]) => void;
  onClose: () => void;
}) {
  const [checked, setChecked] = useState(() => new Set(selected));
  const [view, setView] = useState<"library" | "checked">("library");
  const [text, setText] = useState("");
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<PickerPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const checkedIds = view === "checked" ? checked : null;
  const start = checkedIds ? Math.min(offset, Math.max(0, Math.ceil(checkedIds.size / LIMIT) - 1) * LIMIT) : offset;

  useEffect(() => {
    let current = true;
    setPage(null);
    setFailed(false);
    const load = async () => {
      try {
        if (checkedIds) {
          const rows = await Promise.all([...checkedIds].slice(start, start + LIMIT).map(async (id): Promise<PickerRow> => {
            try {
              return { id, sample: await call("samples.get", { id }) };
            } catch (error) {
              if (error instanceof CoreFailure && error.wire.code === "sample-not-found") return { id, sample: null };
              throw error;
            }
          }));
          if (current) setPage({ rows, total: checkedIds.size });
        } else {
          const result = await call("samples.list", { text: text.trim(), sort: "source", offset: start, limit: LIMIT });
          const last = Math.max(0, Math.ceil(result.total / LIMIT) - 1) * LIMIT;
          if (current && start > last) setOffset(last);
          else if (current) setPage({ rows: result.rows.map((sample) => ({ id: sample.id, sample })), total: result.total });
        }
      } catch (error) {
        if (current) {
          setFailed(true);
          reportError(error);
        }
      }
    };
    const timer = window.setTimeout(() => void load(), checkedIds ? 0 : 140);
    return () => { current = false; window.clearTimeout(timer); };
  }, [checkedIds, start, text, retry]);

  const pages = Math.max(1, Math.ceil((page?.total ?? 0) / LIMIT));
  const sampleName = (row: PickerRow) => row.sample?.name || row.id;
  return (
    <DialogBox isOpen onClose={onClose} title={t("voicebank.pickSamples")} width={760} testId="voicebank-sample-picker"
      sub={t("voicebank.pickSamplesHint")}
      footer={<>
        <Button variant="flat" onPress={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" isDisabled={!checked.size} onPress={() => onApply([...checked])} data-testid="voicebank-apply-samples">
          {t("voicebank.useSamples", { n: checked.size })}
        </Button>
      </>}>
      <div className={s.toolbar}>
        <Segmented value={view} label={t("voicebank.samplePickerView")} onChange={(next) => { setView(next); setOffset(0); }} options={[
          { id: "library", label: t("voicebank.samplePickerLibrary") },
          { id: "checked", label: t("voicebank.samplePickerChecked", { n: checked.size }) },
        ]} />
        {view === "library" ? <TextField label={t("voicebank.scopeText")} placeholder={t("voicebank.scopeText")} value={text}
          onChange={(next) => { setText(next); setOffset(0); }} testId="voicebank-sample-search" /> : null}
      </div>
      {failed ? <Callout tone="bad">
        <div className={s.row}>{t("voicebank.samplePickerFailed")} <Button size="sm" onPress={() => setRetry((value) => value + 1)}>{t("voicebank.retrySamples")}</Button></div>
      </Callout> : !page ? <p className={s.hint} role="status">{t("voicebank.samplesLoading")}</p> : (
        <PagedTable label={t("voicebank.pickSamples")} rows={page.rows} pageSize={LIMIT} testId="voicebank-pick-table"
          checked={checked} onChecked={setChecked} checkLabel={sampleName} checkAllLabel={t("voicebank.samplePickerCheckPage")}
          empty={t(view === "checked" ? "voicebank.noCheckedSamples" : "voicebank.samplePickerEmpty")}
          footer={pages > 1 ? <div className={s.row}>
            <Button size="sm" variant="flat" icon={<ChevronLeft />} aria-label={t("pager.prev")} isDisabled={start === 0} onPress={() => setOffset(start - LIMIT)} />
            <span className="num">{start / LIMIT + 1} / {pages}</span>
            <Button size="sm" variant="flat" icon={<ChevronRight />} aria-label={t("pager.next")} isDisabled={start / LIMIT + 1 >= pages} onPress={() => setOffset(start + LIMIT)} />
          </div> : null}
          columns={[
            { id: "sample", label: t("voicebank.sample"), isRowHeader: true, render: (row) => <span lang="ja" data-user-data>{sampleName(row)}</span> },
            { id: "source", label: t("voicebank.scopeSource"), render: ({ sample }) => sample ? <span lang="ja" data-user-data>{sample.source_name} {sample.source_start === null ? "" : clock(sample.source_start)}</span> : null },
            { id: "duration", label: t("voicebank.duration"), render: ({ sample }) => sample ? seconds(sample.duration) : null },
            { id: "status", label: t("voicebank.status"), render: ({ sample }) => {
              if (!sample) return t("voicebank.sampleUnavailable");
              const label = `library.analysis.${sample.analysis}`;
              return hasKey(label) ? t(label) : t("voicebank.sampleNoUsableSpeech");
            } },
          ]} />
      )}
    </DialogBox>
  );
}
