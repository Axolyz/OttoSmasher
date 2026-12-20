import { useEffect, useState } from "react";
import { call, CoreFailure, useCoreEvent } from "../api/core";
import type { PhonemeVersion, SpeechSwitchParams } from "../api/types";
import { Button } from "../components/Button";
import { Callout, Disclosure } from "../components/Controls";
import { TextArea } from "../components/Fields";
import { ConfirmDialog, DialogBox } from "../components/Overlay";
import { assetLabel } from "./assetLabel";
import { clock } from "../format";
import { errorText, t } from "../i18n";

// 两个入口都先换到资产局部秒。打开时固定选区，版本列表显示原片秒。
type Range = { sourceId: string; assetId: string; start: number; end: number };

export function PhonemeGroups({ range, disabled }: { range: Range | null; disabled: boolean }) {
  const [target, setTarget] = useState<Range>();
  return <>
    <Button variant="flat" size="sm" isDisabled={disabled || !range} onPress={() => range && setTarget(range)} data-testid="phoneme-groups">
      {t("speech.groups")}
    </Button>
    {target && <Versions target={target} close={() => setTarget(undefined)} />}
  </>;
}

// 采样版本下拉和音素组列表共用。确认时仍使用第一次请求的版本号。
export function usePhonemeSwitch(refresh: () => void, fail: (e: unknown) => void) {
  const [pending, setPending] = useState<{ params: SpeechSwitchParams; message: string }>();
  const [switching, setSwitching] = useState(false);
  async function activate(params: SpeechSwitchParams, checkConflict = true) {
    setSwitching(true);
    setPending(undefined);
    try {
      await call("speech.switchHead", { ...params, checkConflict });
      refresh();
    } catch (e) {
      if (checkConflict && e instanceof CoreFailure && e.wire.code === "speech-group-overlap") {
        setPending({ params, message: errorText(e.wire) });
      } else {
        fail(e);
        refresh();
      }
    } finally {
      setSwitching(false);
    }
  }
  const dialog = pending && <ConfirmDialog isOpen title={t("speech.groups.conflict")} testId="phoneme-conflict"
    confirmLabel={t("speech.groups.continue")} onClose={() => setPending(undefined)} onConfirm={() => void activate(pending.params, false)}>
    {pending.message}
  </ConfirmDialog>;
  return { activate, switching, dialog };
}

function Versions({ target, close }: { target: Range; close: () => void }) {
  const { sourceId, assetId, start, end } = target;
  const [names, setNames] = useState(new Map<string, string>());
  const [rows, setRows] = useState<PhonemeVersion[]>();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [queued, setQueued] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((v) => v + 1);
  const fail = (e: unknown) => setError(e instanceof CoreFailure ? errorText(e.wire) : String(e));
  const { activate, switching, dialog } = usePhonemeSwitch(refresh, fail);
  useCoreEvent("data.changed", (d) => {
    const changes = d as Record<string, string[]>;
    if (changes.asset || changes.measure || changes.segment) refresh();
  });
  useEffect(() => {
    let live = true;
    void Promise.all([
      call("speech.groups", { assetId, start, end }),
      call("assets.listForSource", { sourceId }),
    ]).then(([r, assets]) => {
      if (!live) return;
      setNames(new Map(assets.map((a) => [a.id, assetLabel(a)])));
      setRows(r);
    }, (e) => live && fail(e));
    return () => { live = false; };
  }, [sourceId, assetId, start, end, revision]);

  async function apply(row?: PhonemeVersion) {
    setError("");
    if (row && !row.active) {
      const { unitId, runId, version } = row;
      return activate({ unitId, runId, version });
    }
    setBusy(true);
    try {
      if (row) {
        await call("speech.archive", { unitId: row.unitId, version: row.version });
      } else {
        await call("speech.annotate", { assetId, start, end, text });
        setText("");
        setQueued(true);
      }
    } catch (e) {
      fail(e);
    } finally {
      refresh();
      setBusy(false);
    }
  }

  const groups = new Map<string, PhonemeVersion[]>();
  for (const row of rows ?? []) {
    if (!groups.has(row.unitId)) groups.set(row.unitId, []);
    groups.get(row.unitId)!.push(row);
  }
  const renderVersion = (v: PhonemeVersion) => (
    <div key={v.runId} style={{ display: "flex", gap: 12, alignItems: "center", paddingBlock: 6 }}>
      <div style={{ flex: 1, overflowWrap: "anywhere" }}>
        <div>
          {t(v.manual ? "speech.versionManual" : "speech.versionModel")} · {clock(v.start)}–{clock(v.end)} · {v.createdAt.replace("T", " ").slice(0, 19)}
        </div>
        <div>{t("speech.unit.measuredOn", { track: names.get(v.measuredOn) || v.measuredOn })} · {t("speech.groups.links", { n: v.segmentIds.length })}</div>
        <div>{t(`speech.by.${v.createdBy}`)} {v.createdSession}</div>
        <div>{t(`speech.review.${v.review}`)} · <span data-user-data="" lang={v.language}>{v.text}</span></div>
      </div>
      <Button size="sm" isDisabled={busy || switching} onPress={() => void apply(v)} data-testid={v.active ? "phoneme-archive" : "phoneme-use"}>
        {t(v.active ? "speech.groups.archive" : "speech.groups.use")}
      </Button>
    </div>
  );

  return <DialogBox isOpen onClose={close} title={t("speech.groups")} width={590} testId="phoneme-versions"
    sub={t("speech.groups.range", { a: clock(target.start), b: clock(target.end) })}
    footer={<Button onPress={close}>{t("common.close")}</Button>}>
    <Callout>{t("speech.groups.help")}</Callout>
    <TextArea value={text} onChange={setText} label={t("speech.groups.text")} rows={2} testId="phoneme-text" />
    <Button variant="primary" isDisabled={busy || switching || !text.trim()} onPress={() => void apply()} data-testid="phoneme-create">
      {t("speech.groups.create")}
    </Button>
    {queued && <Callout>{t("speech.groups.queued")}</Callout>}
    {error && <Callout tone="warn">{error}</Callout>}
    {rows?.length === 0 && <Callout>{t("speech.groups.empty")}</Callout>}
    {[...groups.values()].map((group, i) => {
      const latest = group[0]!;
      const head = group.find((v) => v.runId === v.headRunId);
      const primary = head ?? latest;
      const history = group.filter((v) => v !== primary);
      const status = latest.archived ? "archived" : head ? "active" : latest.headRunId ? "outside" : "pending";
      return <section key={latest.unitId} data-testid="phoneme-group" style={{ borderTop: "1px solid var(--line)", paddingTop: 8 }}>
        <strong>{t("speech.groups.number", { n: i + 1 })} · {t(`speech.groups.${status}`)}</strong>
        {renderVersion(primary)}
        {history.length > 0 && <Disclosure title={t("speech.groups.history", { n: history.length })} testId="phoneme-history">
          {history.map(renderVersion)}
        </Disclosure>}
      </section>;
    })}
    {dialog}
  </DialogBox>;
}
