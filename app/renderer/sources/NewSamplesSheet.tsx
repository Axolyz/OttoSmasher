import { openSample } from "../state/navigation";
// 批量建采样（所有者 2026-10-09：建采样是一个动作——单条用动作条上的小面板，批量用这个整页表格；背后同一个 samples.plan，规则与产物完全相同）。
// 来源：文本层的段（默认人声轨，或当前查看的轨）/ 音效提示（默认音效轨，或当前查看的轨）/ 整段原片。
// 缺默认轨时就地指定（同一个工作台里，不开第二层、不回退混音；选没有该角色的整轨 = 同时赋予角色并设为默认，一次可撤销）
// → 大数字（待创建 / OP/ED 排除 / 其他）→ 起止秒 +「预览范围」→ 表格（段与提示默认一项都不勾，整段默认全勾；表头跨页全选）→「创建 N 项」。
import { useMemo, useState } from "react";
import { useDialogRead, useDialogSubmit } from "../api/dialog";
import { messageOf, showFailure, CoreFailure, call } from "../api/core";
import type { Nature, SamplePlanItem, SamplePlanSource } from "../api/types";
import { Button } from "../components/Button";
import { Callout, EmptyState, Segmented, Stats } from "../components/Controls";
import { Select, TimeField } from "../components/Fields";
import { Sheet } from "../components/Overlay";
import { PagedTable } from "../components/PagedTable";
import { clock, seconds } from "../format";
import { t } from "../i18n";
import { type NewSamplesRequest, useApp } from "../state/store";
import s from "./Sources.module.css";
import { trackName } from "./TracksDialog";

type Row = SamplePlanItem & { id: string };
const NATURES: Array<Nature | "auto"> = ["auto", "speech", "pitched", "unpitched", "music", "unclassified"];

export function NewSamplesSheet() {
  const req = useApp((st) => st.newSamplesRequest);
  return req ? <NewSamplesForm key={JSON.stringify(req)} req={req} /> : null;
}

function NewSamplesForm({ req }: { req: NewSamplesRequest }) {
  const close = useApp((st) => st.requestNewSamples);
  const toast = useApp((st) => st.toast);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [track, setTrack] = useState<"default" | "current">("default");
  const [from, setFrom] = useState<number | null>(null);
  const [to, setTo] = useState<number | null>(null);
  const [range, setRange] = useState<{ a: number | null; b: number | null }>({ a: null, b: null });
  const [nature, setNature] = useState<Nature | "auto">("auto");
  const [error, setError] = useState<string | null>(null);
  const kind = req.kind;
  // 多个原素材一起建：各用各的默认轨，没有轨道选择、范围，表格多一列原素材
  const many = kind !== "whole" && "sourceIds" in req;
  const role = kind === "hints" ? "sfx" : "vocal";

  // 来源、预览令牌与勾选必须属于同一次试算，不能用旧计划提交新范围。
  const source = useMemo<SamplePlanSource>(() => {
    if ("sourceIds" in req) return { kind, sourceIds: req.sourceIds };
    return {
      kind, sourceId: req.sourceId, track,
      assetId: track === "current" ? (req.currentAsset?.id ?? null) : null,
      start: range.a, end: range.b,
    };
  }, [req, kind, range, track]);
  const { data: plan, pending, reload } = useDialogRead(source, async from => {
    const pv = await call("samples.plan", { from });
    if (!from.sourceId) return { from, pv };
    const [tracks, detail] = await Promise.all([
      call("assets.tracks", { sourceId: from.sourceId }), call("sources.get", { id: from.sourceId }),
    ]);
    return { from, pv, tracks, detail };
  }, {
    loaded: ({ pv }) => {
      setError(null);
      // 段与提示默认一项都不勾，整段原素材默认全勾。
      setChecked(new Set(kind === "whole" ? pv.items.filter(x => x.status === "pending").map(x => x.key) : []));
    },
    failed: e => setError(messageOf(e)),
  });
  const { pv, tracks, detail } = plan ?? {};
  const rows = useMemo<Row[]>(() => (pv?.items ?? []).map((x) => ({ ...x, id: x.key })), [pv]);
  const n = rows.filter((x) => checked.has(x.id) && x.status === "pending").length;
  const counts = useMemo(() => {
    const c = { pending: 0, oped: 0, other: 0 };
    for (const x of rows) {
      if (x.status === "pending") c.pending += 1;
      else if (x.status === "oped") c.oped += 1;
      else c.other += 1;
    }
    return c;
  }, [rows]);

  // 就地指定默认轨：没有该角色的整轨 = 同时赋予角色并设为默认（一次编辑，可撤销）
  const pickTrack = async (assetId: string) => {
    if (req.kind === "whole" || !("sourceId" in req) || !tracks) return;
    const tr = tracks.tracks.find((x) => x.id === assetId);
    if (!tr) return;
    try {
      await call("tracks.setDefault", { sourceId: req.sourceId, role, assetId: tr.id });
      toast({ text: t("tracks.defaultSet", { role: t(`role.${role}`), track: trackName(tr, detail) }) });
      reload();
    } catch (e) {
      showFailure(e);
    }
  };

  const { busy, submit } = useDialogSubmit(req, () => close(null), e => {
    if (e instanceof CoreFailure && e.wire.code === "sample-plan-stale") {
      toast({ text: t("newsamples.stale"), tone: "error" });
      reload();
    } else showFailure(e);
  });
  const run = () => {
    if (pending || !plan || !pv || !n || pv.missingDefault) return;
    return submit(async () => {
      const keys = rows.filter((x) => checked.has(x.id) && x.status === "pending").map((x) => x.key);
      const r = await call("samples.createPlanned", { from: plan.from, token: pv.token, keys, nature: nature === "auto" ? null : nature });
      const first = r.ids[0];
      toast({
        text: t("newsamples.done", { n: r.created }),
        action: first ? { label: t("sources.openInLibrary"), run: () => void openSample(first) } : undefined,
      });
    });
  };

  const trackRow = pv?.track ? tracks?.tracks.find((x) => x.id === pv.track!.assetId) : null;
  const current = "sourceId" in req ? req.currentAsset : undefined;
  const title = t(`newsamples.title.${kind}`);
  const showRange = kind !== "whole" && !many;
  return (
    <Sheet
      isOpen
      onClose={() => close(null)}
      title={title}
      sub={kind === "whole" ? t("newsamples.subWhole", { n: rows.length }) : "sourceIds" in req ? t("newsamples.subMany", { n: req.sourceIds.length }) : undefined}
      testId="new-samples"
      footer={
        <>
          <span className={s.sheetNote}>
            {kind === "whole"
              ? t("newsamples.noteWhole")
              : many
                ? t(`newsamples.noteMany.${kind}`, { a: pv?.pads?.[0] ?? 0, b: pv?.pads?.[1] ?? 0 })
              : pv && pv.track && pv.pads
                ? t(`newsamples.note.${kind}`, { a: pv.pads[0], b: pv.pads[1], track: trackRow ? trackName(trackRow, detail) : (current?.label ?? "") })
                : t("newsamples.noteNoTrack")}
          </span>
          <span className={s.grow} />
          <Button variant="flat" onPress={() => close(null)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" isPending={busy || (pending && !!pv)} isDisabled={!n || !pv || !!pv.missingDefault} onPress={() => void run()} data-testid="newsamples-run">
            {t("newsamples.run", { n })}
          </Button>
        </>
      }
    >
      <div className={s.sheetMain}>
        {kind !== "whole" && !many ? (
          <div className={s.sheetBar}>
            <span className={s.groupLabel}>{t("newsamples.track")}</span>
            <Segmented<"default" | "current">
              size="sm"
              label={t("newsamples.track")}
              value={track}
              onChange={setTrack}
              options={[
                { id: "default", label: t(`newsamples.trackDefault.${role}`) },
                ...(current ? [{ id: "current" as const, label: t("newsamples.trackCurrent", { track: current.label }) }] : []),
              ]}
              testId="newsamples-track"
            />
          </div>
        ) : null}
        {pv?.missingDefault && tracks ? (
          <Callout tone="warn" testId="newsamples-missing">
            <div className={s.sheetBar}>
              <span>{t(`subsample.missing.${role}`)}</span>
              <Select
                value=""
                onChange={(v) => v && void pickTrack(v)}
                label={t(`tracks.default.${role}`)}
                options={[
                  { id: "", label: t("subsample.pickTrack") },
                  ...tracks.tracks.map((tr) => ({
                    id: tr.id,
                    label: tr.roles.includes(role) ? trackName(tr, detail) : t("subsample.withRole", { track: trackName(tr, detail), role: t(`role.${role}`) }),
                  })),
                ]}
              />
            </div>
          </Callout>
        ) : null}
        {pv?.missingSources?.length ? (
          <Callout tone="warn" testId="newsamples-missing-many">
            {t(`newsamples.missingMany.${role}`, { n: pv.missingSources.length })}
          </Callout>
        ) : null}
        {error ? <Callout tone="bad">{error}</Callout> : null}
        {pv && !rows.length ? (
          <EmptyState title={t(`newsamples.empty.${kind}`)} body={t(`newsamples.emptyBody.${kind}`)} />
        ) : pv ? (
          <>
            <Stats
              items={[
                { n: counts.pending, label: t("subsample.stat.pending"), testId: "stat-pending" },
                ...(kind !== "whole" ? [{ n: counts.oped, label: t("subsample.stat.oped"), tone: "warn" as const, testId: "stat-oped" }] : []),
                ...(kind !== "whole" ? [{ n: counts.other, label: t("subsample.stat.other"), tone: "muted" as const, testId: "stat-other" }] : []),
              ]}
            />
            <div className={s.sheetBar}>
              {showRange ? (
                <>
                  <span className={s.groupLabel}>{t("subimport.range")}</span>
                  <TimeField value={from} onCommit={(v) => (setFrom(v), true)} label={t("subimport.rangeFrom")} />
                  <span className={s.arrow}>→</span>
                  <TimeField value={to} onCommit={(v) => (setTo(v), true)} label={t("subimport.rangeTo")} />
                  <Button
                    size="sm"
                    variant="flat"
                    isDisabled={from === range.a && to === range.b}
                    onPress={() => setRange({ a: from, b: to })}
                  >
                    {t("subsample.previewRange")}
                  </Button>
                </>
              ) : null}
              <span className={s.grow} />
              <span className={s.groupLabel}>{t("nature.label")}</span>
              <Select
                value={nature}
                onChange={(v) => setNature(v as Nature | "auto")}
                label={t("nature.label")}
                options={NATURES.map((x) => ({ id: x, label: x === "auto" ? t(`newsamples.natureAuto.${kind}`) : t(`nature.${x}`) }))}
                testId="newsamples-nature"
              />
            </div>
            <div className={s.sheetTable}>
              <PagedTable
                label={title}
                rows={rows}
                checked={checked}
                onChecked={setChecked}
                isSelectable={(x) => x.status === "pending"}
                checkLabel={(x) => t("subsample.check", { name: x.name })}
                pageSize={200}
                testId="newsamples-table"
                columns={[
                  ...(many ? [{ id: "source", label: t("subimport.col.source"), width: "190px", render: (x: Row) => <span data-user-data="">{x.sourceName}</span> }] : []),
                  { id: "name", label: t("subsample.col.name"), isRowHeader: true, render: (x) => (x.name ? <span lang="ja" data-user-data="">{x.name}</span> : <span>{t("subsample.noName")}</span>) },
                  ...(kind !== "whole"
                    ? [
                        {
                          id: "src",
                          label: t(`newsamples.col.src.${kind}`),
                          width: "130px",
                          render: (x: Row) => <span className="num">{x.sourceStart != null ? `${clock(x.sourceStart, 1)}` : ""}</span>,
                        },
                        {
                          id: "range",
                          label: t("subsample.col.range", { a: pv.pads?.[0] ?? 0, b: pv.pads?.[1] ?? 0 }),
                          width: "150px",
                          render: (x: Row) => <span className="num">{`${seconds(x.start)}–${seconds(x.end)}`}</span>,
                        },
                      ]
                    : [{ id: "dur", label: t("newsamples.col.duration"), width: "120px", render: (x: Row) => <span className="num">{t("format.sec", { v: seconds(x.end - x.start) })}</span> }]),
                  ...(kind === "segments"
                    ? [{ id: "who", label: t("subsample.col.speakers"), render: (x: Row) => <span lang="ja" data-user-data="">{(x.speakers ?? []).join(t("settings.subtitle.speakerSep"))}</span> }]
                    : []),
                  {
                    id: "status",
                    label: t("subimport.col.status"),
                    width: "130px",
                    render: (x) => (
                      <span className={s.lineStatus} data-status={x.status === "pending" ? "importable" : x.status === "oped" ? "oped" : "registered"}>
                        {t(`subsample.status.${x.status}`)}
                      </span>
                    ),
                  },
                ]}
              />
            </div>
          </>
        ) : null}
      </div>
    </Sheet>
  );
}

export type { NewSamplesRequest };
