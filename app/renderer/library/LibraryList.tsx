import { describeQuery, describeScope } from "./search/resultScope";
import { Fragment, useState, type CSSProperties } from "react";
import { audioFile } from "../state/audition";
import { AudioButton } from "../components/AudioButton";
import { Beta } from "../components/Beta";
import { ArrowDown, ArrowUp, ChevronDown, ChevronLeft, ChevronRight, Crosshair, SquareStack, Star } from "lucide-react";
import { VideoDrag } from "./videoFiles";
import { MaterialLookup } from "./MaterialLookup";
import { useThumb } from "../api/thumbs";
import { RhythmGlyph, Sparkline } from "../components/Glyphs";
import type { PronunciationParams, ResultHit, SampleGlyph, SampleRow } from "../api/types";
import { BatchBar } from "../components/BatchBar";
import { Button } from "../components/Button";
import { CollectionList } from "../components/CollectionList";
import { ClosableTabs, EmptyState } from "../components/Controls";
import { Menu } from "../components/Menu";
import { NatureDot } from "../components/NaturePicker";
import { Thumb } from "../components/Thumb";
import { beginDragOut } from "../dragout";
import { clock, seconds } from "../format";
import { t } from "../i18n";
import { FindBar, ScopeRow } from "./FindBar";
import s from "./Library.module.css";
import { searchEntryLabel } from "./search/Composer";
import { HitChips, HitLine, hitDragLabel } from "./search/HitLine";
import { newMetricsDraft } from "./search/MetricsComposer";
import ss from "./search/Search.module.css";
import { BROWSE } from "./search/useResults";
import { PAGE_SIZES, SORTS, FIT_ROW_HEIGHT, HIT_CHIPS_HEIGHT, isSingle, Item, HUNT } from "./libraryModel";

import type { LibraryView } from "./LibraryPage";

export function LibraryList({ collection, actions, hits }: LibraryView) {
  const [lookup, setLookup] = useState(false);
  const {
    candidates, openTemporary, toast, purpose, bpm, composer, setComposer, metricsDraft, setMetricsDraft, pad, setPad, find, setFind,
    currentTag, projectOnly, setProjectOnly, sort, setSort, direction, setDirection, pageSize, setPageSize, filters, facets, plusRef,
    sampleGrid, data, glyphs, focus, setFocus, checked, setChecked, playing, playingVer, stageRhythm, metrics,
    loadFacets, results, hitPlaying, inResult, resPage, fit, items,
    checkAllMatching, total, filtered, pages, pageNo, goto,
  } = collection;
  const {
    setFilterDialog, setDeleteIds, audition, edit,
    updatePreset, again, resultTitle, members, projectButton, groupItems, sampleFile,
    sampleMenu, onKey,
  } = actions;
  const {
    hitRef, locate, playHit, prepareHit, planFile, openHitMenu, hitIndex, stageHit,
  } = hits;
  const fixed = results.activeResult;
  const pronunciation = resPage?.result.kind === "pronunciation" ? resPage.result.query as PronunciationParams : undefined;
  const originalCount = candidates?.length ?? fixed?.stats.samples;
  const rangeText = fixed && describeScope(collection.scope, collection.tracks, results.origin);
  const queryText = fixed && describeQuery(fixed);
  const huntPurpose = collection.scope.natures?.length === 1 ? collection.scope.natures[0]! : "all";
  return (
    <section className={s.left}>
      <div className={s.resultHead}>
        <div className={s.resultTabs}>
          <ClosableTabs
            label={t("search.results")}
            closeLabel={t("search.closeResult")}
            value={results.active}
            onChange={results.setActive}
            onClose={(id) => void results.close(id)}
            items={[
              { id: BROWSE, label: t("library.browse"), count: results.active === BROWSE ? total : undefined, testId: "tab-browse" },
              ...results.tabs.map((h) => "ids" in h ? {
                id: h.id, label: t(h.kind === "agent" ? "library.temporary" : "library.lookupResults", { n: h.number }),
                closable: true, testId: h.kind + "-tab",
              } : { id: h.id, label: resultTitle(h), closable: true, testId: "result-tab" }),
            ]}
          />
        </div>
        <span className={ss.hunt}>
          {huntPurpose !== "music" ? (
          <Button
            size="sm"
            variant={composer ? "primary" : "secondary"}
            icon={<Crosshair />}
            title={searchEntryLabel(HUNT[huntPurpose]!, "hunt")}
            onPress={() => setComposer((c) => (c ? null : HUNT[huntPurpose]!))}
            data-testid="hunt-open"
          >
            <span className={s.toolbarLabel}>{t(`search.hunt.${HUNT[huntPurpose]}`)}<Beta feature={HUNT[huntPurpose]!} /></span>
          </Button>
          ) : null}
          <Menu
            head={t("search.kindMenu")}
            items={[
              ...(["speech", "pronunciation", "pitch", "timbre", "transient"] as const).map((k) => ({
                id: k, label: t(`search.kind.${k}`), mark: <Beta feature={k} />, run: () => setComposer(k),
              })),
              "-",
              { id: "lookup", label: t("lookup.title"), mark: <Beta feature="lookup" />, disabled: !results.restored,
                run: () => { setComposer(null); setLookup(true); } },
            ]}
            placement="bottom end"
            trigger={<Button size="sm" variant={composer ? "primary" : "secondary"} icon={<ChevronDown />} aria-label={t("search.kindMenu")} data-testid="hunt" />}
          />
        </span>
      </div>
      {lookup && <MaterialLookup onClose={() => setLookup(false)} show={(ids, snapshot) => openTemporary("lookup", ids, snapshot)} />}
      {!collection.tracks && (
        <Fragment key={results.active}>
          <FindBar grid={sampleGrid} local={results.active !== BROWSE} find={find} setFind={setFind} project={currentTag ? {
            active: projectOnly,
            toggle: () => setProjectOnly(!projectOnly),
          } : undefined} />
          <ScopeRow
            find={find}
            setFind={setFind}
            filters={filters}
            facets={facets}
            loadFacets={loadFacets}
            onSaveAs={() => setFilterDialog("save")}
            onUpdate={() => void updatePreset()}
            onManage={() => setFilterDialog("manage")}
            onEditExpr={() => setFilterDialog("expr")}
            plusRef={plusRef}
          />
        </Fragment>
      )}
      {fixed && <div className={s.fixedSummary}>
        <span data-testid="result-scope" title={rangeText}>{rangeText}</span>
        <span data-testid="result-query" title={queryText}>{queryText}</span>
        <Button size="sm" variant="flat" onPress={() => void again()} isDisabled={!!results.running}
          title={t("search.againHint")} aria-label={t("search.again")} data-testid="search-again">
          {t("search.again")}
        </Button>
      </div>}
      <div className={s.status}>
        {filtered && originalCount != null && (inResult ? resPage : data) && <span data-testid="tab-filter-count">
          {t("library.filteredCount", { n: total, m: originalCount })}
        </span>}
        {inResult ? resPage && (
          <>
            <span data-testid="result-status">
              {t("search.status", { n: resPage.result.stats.samples, m: resPage.result.stats.hits, ms: resPage.result.stats.ms, k: resPage.result.stats.noAnalysis })}
            </span>
            {resPage.result.stats.stale ? <span className={ss.approx}>· {t(resPage.result.kind === "pronunciation" ? "search.statusChanged" : "search.statusStale", { n: resPage.result.stats.stale })}</span> : null}
            {resPage.result.kind === "speech" && resPage.result.stats.bpm != null ? <span>· {t("search.statusBpm", { bpm: resPage.result.stats.bpm })}</span> : null}
          </>
        ) : (
          <>
            {(!candidates || !filtered) && <span data-testid="library-total">{t("library.total", { n: total })}</span>}
            <span>·</span>
            {candidates ? <span title={t("library.candidates")}>{t(results.activeTemporary?.kind === "agent" ? "library.recommendedOrder" : "library.lookupOrder")}</span> : <Menu
              head={t("library.sortHead")}
              items={[
                ...SORTS.map((k) => ({ id: `sort-${k}`, label: `${sort === k ? "✓ " : ""}${t(`library.sort.${k}`)}`, run: () => setSort(k) })),
                "-",
                ...(["asc", "desc"] as const).map(k => ({ id: k, label: `${direction === k ? "✓ " : ""}${t(`library.sort.${k}`)}`, run: () => setDirection(k) })),
                "-",
                ...PAGE_SIZES.map((k) => ({ id: `size-${k}`, label: `${pageSize === k ? "✓ " : ""}${k === "fit" ? t("library.pageFit") : t("library.pageN", { n: k })}`, run: () => setPageSize(k) })),
              ]}
              trigger={
                <Button size="sm" variant="flat" data-testid="library-sort">
                  {t(`library.sort.${sort}`)} {direction === "desc" ? <ArrowDown size={12} /> : <ArrowUp size={12} />}
                  <ChevronDown size={12} />
                </Button>
              }
            />}
          </>
        )}
        {metrics && <>
          <span data-testid="metrics-active">· {t("search.metrics.active", { kind: t(`search.kind.${metrics.mode}`), n: metrics.conditions.length })}</span>
          <Button size="sm" variant="flat" onPress={() => setMetricsDraft(newMetricsDraft(metricsDraft.mode))}>
            {t("search.metrics.clear")}
          </Button>
        </>}
        <div className={s.pager} data-testid="library-pager">
          <Button size="sm" variant="flat" icon={<ChevronLeft />} isDisabled={pageNo <= 1} onPress={() => goto(pageNo - 1)} aria-label={t("pager.prev")} />
          <span className="num">
            {pageNo} / {pages}
          </span>
          <Button size="sm" variant="flat" icon={<ChevronRight />} isDisabled={pageNo >= pages} onPress={() => goto(pageNo + 1)} aria-label={t("pager.next")} />
        </div>
      </div>
      <div className={s.listBox} data-fit={fit || undefined} data-results={inResult || undefined}
        style={{ "--hit-chips-height": `${HIT_CHIPS_HEIGHT}px` } as CSSProperties}>
      <CollectionList<Item> overlayCheck
        label={t("library.listLabel")}
        items={items}
        textValue={(r) => r.name}
        focus={focus}
        onFocus={setFocus}
        checked={checked}
        onChecked={setChecked}
        onCheckAll={() => void checkAllMatching()}
        onPrimary={(id) => {
          const r = items.find((x) => x.id === id);
          if (r?.other || r?.dead) return r._res?.asset ? locate(r, 0) : toast({ text: t("search.row.deletedKeep") });
          if (r) void audition(r);
        }}
        onDelete={setDeleteIds}
        onKey={onKey}
        menu={(r, target) => (r.other || r.dead ? null : sampleMenu(r, target.ids, target.multi))}
        checkLabel={(r) => t("library.check", { name: r.name })}
        testId="sample-list"
        listRef={sampleGrid}
        fixedRowHeight={fit ? FIT_ROW_HEIGHT : undefined}
        rowTestId="sample-row"
        // 行里的试听按钮跟着这些状态变（所有者 2026-10-30：播完按钮停在“停止”，因为行被缓存、没重画）
        renderDeps={[candidates, glyphs, purpose, playing, playingVer, hitPlaying, bpm, pad, stageRhythm, currentTag, members]}
        rowData={(r): Record<string, string> => (r.other ? { "data-top": "" } : r._res ? { "data-nature": r.nature, "data-top": "" } : { "data-nature": r.nature })}
        onRowPointerDown={(e, r) => {
          if (!e.altKey || e.button !== 0 || r.dead || r.other) return;
          const target = e.target as Element;
          if (target.closest("button, input, label, [data-file-drag]")) return;
          const ids = [r.id];
          const firstHit = r._res && resPage?.result.kind === "speech" && (e.shiftKey || e.metaKey || e.ctrlKey);
          const file = firstHit ? planFile(r._res!, 0) : sampleFile(ids, "list");
          beginDragOut(e, () => file(true, e));
        }}
        empty={
          inResult || candidates ? (
            (inResult ? resPage : data) && <EmptyState icon={<SquareStack />} title={t(filtered ? "library.noMatch" : inResult ? "search.emptyResult" : "library.candidatesEmpty")} />
          ) : data ? (
            <EmptyState
              icon={<SquareStack />}
              title={t(total || filtered ? "library.noMatch" : "library.empty.title")}
              body={total || filtered ? undefined : t("library.empty.body")}
            />
          ) : null
        }
        renderItem={(r, state) =>
          r.other ? (
            <div className={ss.assetRow}>
              <span className={s.name} data-user-data="">
                {r._res.asset ? r.name : t("search.row.deleted")}
              </span>
              {r._res.asset ? (
                <span className={s.meta}>
                  {r._res.asset.stemName ?? t(`track.origin.${r._res.asset.origin}`)} · {t("search.row.sourceHits")}
                </span>
              ) : (
                <span className={ss.dead}>{t("search.row.deletedKeep")}</span>
              )}
              {r._res.asset ? (
                <HitLine hits={r._res.hits} kind="pitch" start={0} duration={Math.max(...r._res.hits.map((h) => h.end), 1)} focusIndex={null}
                  onLocate={(i) => locate(r, i)} onMenu={(i, e) => openHitMenu(r, i, e)} />
              ) : null}
            </div>
          ) : (
          <>
            <VideoDrag row={r} onMenu={state.openMenu} disabled={r.dead}
              onBind={() => actions.setVisualFor({ ownerType: "sample", id: r.id, name: r.name })}>
              <SampleThumb id={r.id} />
            </VideoDrag>
            <AudioButton round file={sampleFile([r.id], "list")} playing={playing === r.id}
              onPress={() => void audition(r)}
              secondary={isSingle(r.nature) ? undefined : () => void audition(r, "stretched")}
              aria-label={playing === r.id ? t("library.stop") : t(r.nature === "music" ? "music.auditionBoth" : isSingle(r.nature) ? "library.audition" : "library.auditionBoth")}
              data-testid="sample-play" />
            <div className={s.body} data-nature={r.nature} data-translated={r.translations?.length ? "" : undefined}>
              <div className={s.nameLine}>
                <NatureDot nature={r.nature} />
                <span className={s.name} lang={r.language ?? "ja"} title={r.name} data-user-data="">
                  {r.name}
                </span>
                {r.subtitle_candidate && <span className={s.badge}>{t("library.subtitleShort")}</span>}
                {projectButton(r)}
                <button
                  type="button"
                  className={s.star}
                  data-on={r.starred || undefined}
                  onClick={() => void edit([r.id], { starred: !r.starred }, "sample-star")}
                  aria-label={t("library.star")}
                  title={t(r.starred ? "library.starOff" : "library.starOn")}
                  aria-pressed={r.starred}
                >
                  <Star size={14} />
                </button>
              </div>
              {r.translations?.length ? (
                <div className={s.translation} title={r.translations.join("\n")} data-user-data="" data-testid="sample-translation">
                  {r.translations.join(" · ")}
                </div>
              ) : null}
              <div className={s.meta}>
                {purpose !== "all" && r.nature !== purpose && !candidates && !r._res ? (
                  // 用途视图里一步归类后：就地写“已归类为…”，不立即消失（R8.10），刷新或翻页后移出
                  <span className={s.reclass} data-testid="row-reclassified">
                    {t("library.reclassified", { nature: t(`nature.${r.nature}`) })}
                  </span>
                ) : null}
                {r.people.length ? (
                  <span className={s.who} lang="ja" data-user-data="">
                    {r.people.join(t("settings.subtitle.speakerSep"))}
                  </span>
                ) : null}
                {!!results.activeTemporary?.groups?.[r.id]?.length && <span className={s.badge}>
                  {t("lookup.count", { n: results.activeTemporary.groups[r.id]!.length })}
                </span>}
                <RowExtra r={r} g={glyphs[r.id]} />
                {r.independent && <span className={s.badge}>{t("indep.badge")}</span>}
                <span className={s.src} data-user-data="">
                  {r.source_name} · {clock(r.source_start)}
                </span>
                <span className={`${s.dur} num`}>{t("format.sec", { v: seconds(r.duration) })}</span>
              </div>
              {r._res ? (
                <>
                  <div className={ss.summary}>
                    <HitLine
                      hits={r._res.hits}
                      kind={resPage?.result.kind ?? "speech"}
                      pronunciation={pronunciation}
                      start={r.start}
                      duration={r.duration}
                      focusIndex={focus === r.id && stageHit ? hitIndex : null}
                      disabled={r._res.state !== "ok"}
                      planFile={resPage?.result.kind === "speech" && r._res.state === "ok" ? (i) => planFile(r._res!, i) : undefined}
                      onLocate={(i) => locate(r, i)}
                      onMenu={(i, e) => openHitMenu(r, i, e)}
                    />
                    {r._res.state !== "ok" ? <span className={ss.dead} data-testid="row-state">{t(`search.row.${r._res.state}`)}</span>
                      : resPage?.result.kind === "speech" && r._res.hits[0] && <DragPlan hits={r._res.hits} start={r.start} />}
                  </div>
                  {focus === r.id && r._res.state === "ok" ? (
                    <HitChips
                      hits={r._res.hits}
                      kind={resPage?.result.kind ?? "speech"}
                      pronunciation={pronunciation}
                      start={r.start}
                      focusIndex={focus === r.id && stageHit ? hitIndex : null}
                      playing={hitPlaying?.rank === r._res.rank ? hitPlaying.index : null}
                      pad={pad}
                      onPad={setPad}
                      planFile={resPage?.result.kind === "speech" ? (i) => planFile(r._res!, i) : undefined}
                      file={(i) => (dragOut, e) => audioFile(r.name, prepareHit(hitRef(r._res!, i), e?.right ? "stretched" : "original"))(dragOut)}
                      onPlay={(i, v) => void playHit(r, i, v)}
                      onLocate={(i) => locate(r, i)}
                      onMenu={(i, e) => openHitMenu(r, i, e)}
                    />
                  ) : null}
                </>
              ) : null}
            </div>

          </>
          )
        }
        footer={
          <BatchBar
            count={checked.size}
            file={sampleFile([...checked], "batch")}
            beatFit
            total={total}
            onCheckAll={() => void checkAllMatching()}
            items={groupItems([...checked])}
            onClear={() => setChecked(new Set())}
            testId="library-checked"
          />
        }
      />
      </div>
    </section>
  );
}

/** 第二行的副信息（UI_PLAN §2.2）：语音 / 未分类 = 节奏字形 + 音块数；调谐 = 音名 + 音高曲线；非调谐 = 起音时间 + 包络；
 *  只提示例外状态，裁切用 ◐。 */
function RowExtra(props: { r: SampleRow; g: SampleGlyph | undefined }) {
  const { r, g } = props;
  const status = r.analysis === "ok" ? null : r.analysis === "partial"
    ? <span title={t("library.analysis.partial")}>◐</span> : t(`library.analysis.${r.analysis}`);
  return <span className={s.extra} data-testid="row-analysis" data-analysis={r.analysis}>
    {g && <RowGlyph r={r} g={g} />}{status}
  </span>;
}

function RowGlyph({ r, g }: { r: SampleRow; g: SampleGlyph }) {
  if (g.blocks)
    return (
      <span className={s.extra}>
        <span className={s.extraGlyph} data-nature={r.nature}>
          <RhythmGlyph blocks={g.blocks} label={t("library.blocks", { n: g.blocks.length })} />
        </span>
        <span>{t("library.blocks", { n: g.blocks.length })}</span>
      </span>
    );
  if (r.nature === "pitched")
    return (
      <span className={s.extra}>
        {g.note ? (
          <b className={s.note2} data-nature="pitched">
            {g.note}
          </b>
        ) : null}
        {g.curve ? (
          <span className={s.extraGlyph} data-nature="pitched">
            <Sparkline values={g.curve} minSpan={6} label={t("library.pitchCurve")} />
          </span>
        ) : null}
      </span>
    );
  return (
    <span className={s.extra}>
      {g.attackMs != null ? <span className="num">{t("library.attack", { ms: g.attackMs })}</span> : null}
      {g.envelope ? (
        <span className={s.extraGlyph} data-nature="unpitched">
          <Sparkline values={g.envelope} log label={t("library.envelope")} />
        </span>
      ) : null}
    </span>
  );
}

function DragPlan({ hits, start }: { hits: ResultHit[]; start: number }) {
  const plan = hitDragLabel(hits[0]!, start);
  const label = hits.length > 1 ? t("search.hit.dragFirst", { plan }) : plan;
  return <span className={ss.dragPlan} title={label} data-testid="hit-row-drag-plan">{label}</span>;
}

function SampleThumb(props: { id: string }) {
  return <Thumb url={useThumb("sample", props.id)} testId="sample-thumb" />;
}
