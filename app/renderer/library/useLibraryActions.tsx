import { Delivery, deliver, ExportCancelled } from "../state/delivery";
import { exportVideos } from "./videoFiles";
import { exportSound, renderSound, rhythmOptions, sampleSound } from "../state/sound";
import { usePageChanges } from "../api/pageRead";
import { navigate } from "../state/navigation";
import { type AudioFile } from "../components/AudioButton";
import { Folder, FolderCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { showFailure, call } from "../api/core";
import type { EffectiveTag, FacetCondition, SearchPitchParams, SpeechQueryInput, SampleRow, PronunciationParams, ResultHeader } from "../api/types";
import { Button } from "../components/Button";
import { type MenuItems, type MenuSpec, useContextMenu } from "../components/Menu";
import { NATURES, NATURE_KEYS } from "../components/NaturePicker";
import { t } from "../i18n";
import { useCommands } from "../state/commands";
import { type PaletteCommand, type PaletteSection, fromMenu } from "../components/CommandPalette";
import { useUndo } from "../shell/useUndo";

import { type AuditionVersion, startAudition, stopAudition } from "../state/audition";
import { useApp } from "../state/store";
import { EMPTY_FIND, normScope, scopeSize } from "./FindBar";
import { type BatchKind } from "./BatchDialogs";
import s from "./Library.module.css";
import { type VideoRequest } from "./VideoDialog";
import { type VisualTarget } from "../sources/VisualDialog";
import { pickReplacement, type ReplacementRequest } from "../sources/SourceDialogs";
import { searchEntryLabel } from "./search/Composer";
import { pronunciationQuery } from "./search/Pronunciation";
import { pitchBlocks, pitchParams } from "./search/PitchComposer";
import { speechQuery } from "./search/SpeechComposer";
import { PAGE, trackWords, PURPOSES, KEY_OF, isSingle, Item, AuditionOpts, facetValue } from "./libraryModel";

import { BROWSE } from "./search/useResults";
import type { useLibraryBrowse } from "./useLibraryBrowse";

export function useLibraryActions(collection: ReturnType<typeof useLibraryBrowse>) {
  const {
    ready, page, toast, purpose, setPurpose, bpm, composer, setComposer, pronDraft, speechDraft, pitchDraft,
    find, setFind, currentTag, projectFilter, filters, limit, setAnchor, offset, data, setData, focus,
    setFocus, checked, setChecked, playing, playingVer, stageRhythm, setFocusRow, focusRow, scope, metrics,
    query, load, reloadBrowse, loadFilters, refreshTick, reloadFocus, playRange, setResultPositions, results,
    inResult, resPage, resOffset, reloadActiveResult, rows,
  } = collection;
  const requestSpeech = useApp((st) => st.requestSpeech);
  const requestFlatten = useApp((st) => st.requestFlatten);
  const requestSeparation = useApp((st) => st.requestSeparation);
  const undo = useUndo();
  const tempoParams = bpm == null ? {} : { targetBpm: bpm };
  const [importPaths, setImportPaths] = useState<string[] | null>(null);
  const [promoteFor, setPromoteFor] = useState<SampleRow | null>(null);
  const [tagOpen, setTagOpen] = useState(false);
  const [tagDraft, setTagDraft] = useState("");
  const [drop, setDrop] = useState(false);
  const pickImport = async () => {
    const paths = await window.otto.files.pick("import");
    if (paths.length) setImportPaths(paths);
  };
  const [filterDialog, setFilterDialog] = useState<"save" | "manage" | "expr" | null>(null);
  const [batch, setBatch] = useState<{ kind: BatchKind; ids: string[] } | null>(null);
  const [visualFor, setVisualFor] = useState<VisualTarget | null>(null);
  const [replaceFor, setReplaceFor] = useState<ReplacementRequest | null>(null);
  const [sourceSettings, setSourceSettings] = useState<string | null>(null);
  const [videoFor, setVideoFor] = useState<VideoRequest | null>(null);
  const [independFor, setIndependFor] = useState<string[] | null>(null);
  const [picWide, setPicWide] = useState(false);
  const [deleteIds, setDeleteIds] = useState<string[] | null>(null);
  /** 试听一个采样（PB1：原声、卡拍都一步）：原声直接读绑定区间（R22.3）；卡拍与咔哒声先由 Core 渲染（方案按需计算）。
   *  再按一次同一个 = 停止。 */
  const audition = (r: SampleRow, version: AuditionVersion = "original", opts: AuditionOpts = {}) => {
    const sound = opts.sound ?? "voice";
    const key = `${version}:${sound}`;
    if (playing === r.id && playingVer === key) {
      return stopAudition();
    }
    if (version === "stretched" && isSingle(r.nature)) {
      toast({ text: t("error.rhythm-not-for-single-sound") });
      return;
    }
    if (version === "original" && sound === "voice") return playRange(r, r.start, r.end);
    return startAudition({ target: { kind: "sample", sampleId: r.id }, name: r.name, version, sound }, prepareSample(r, version, opts));
  };

  const prepareSample = (r: SampleRow, version: AuditionVersion, opts: AuditionOpts) => async () => {
    const sound = opts.sound ?? "voice";
    if (version === "original" && sound === "voice") return { assetId: r.asset_id, sampleId: r.id, start: r.start, end: r.end, content: r.name };
    if (version === "stretched" && r.nature === "music") return renderSound({ kind: "music", id: r.id, ...tempoParams });
    const audio = await renderSound(sampleSound(r.id, version, opts), sound);
    return { ...audio, assetStart: version === "original" ? r.start : undefined };
  };

  // 导出与交接（12 §12.1、§12.3）：舞台上的卡拍导出/交接用舞台的临时方案与纯 mora；列表、批量用默认（近快、原节奏）
  const setLastExport = useApp((st) => st.setLastExport);
  const reveal = (path: string, reused = false) => {
    setLastExport([path]);
    toast({
      text: t(reused ? "sources.exportReused" : "sources.exported", { name: path.split(/[\\/]/).pop() ?? path }),
      action: { label: t("sources.reveal"), run: () => void window.otto.files.reveal(path) },
    });
  };
  const fail = (e: unknown) => showFailure(e);
  const exportOriginal = async (ids: string[]) => {
    try {
      const paths: string[] = [];
      const session = new Delivery(ids.length > 1);
      for (const id of ids) {
        try {
          paths.push(...await session.run(opts => call("exports.samples", { ids: [id], words: trackWords(), ...opts })));
        } catch (error) {
          if (error instanceof ExportCancelled) break;
          fail(error);
        }
      }
      if (paths.length === 1) reveal(paths[0]!);
      else if (paths.length) {
        setLastExport(paths);
        toast({ text: t("library.exportedN", { n: paths.length }), action: { label: t("sources.reveal"), run: () => void window.otto.files.reveal(paths[0]!) } });
      }
    } catch (e) {
      fail(e);
    }
  };
  const exportStretched = async (ids: string[], opts: AuditionOpts = {}) => {
    const done: string[] = [];
    const session = new Delivery(ids.length > 1);
    for (const id of ids) {
      try {
        const r = await exportSound(rows.find(r => r.id === id)?.nature === "music" || (focusRow?.id === id && focusRow.nature === "music")
          ? { kind: "music", id, ...tempoParams } : sampleSound(id, "stretched", opts), false, session);
        done.push(r.path);
        if (ids.length === 1) reveal(r.path, r.reused);
      } catch (e) {
        fail(e);
      }
    }
    if (ids.length > 1 && done.length) {
      setLastExport(done);
      toast({ text: t("library.exportedN", { n: done.length }), action: { label: t("sources.reveal"), run: () => void window.otto.files.reveal(done[0]!) } });
    }
  };
  /** ``kind``：original = 原声 + 音头处的 1 倍速标记；fitted = 原声 + 卡拍拉伸标记（12 §12.3）；不给 = 按设置（⌘C） */
  const copyReaper = async (ids: string[], opts: AuditionOpts = {}, kind?: "original" | "fitted") => {
    const r = await window.otto.reaper.copy({ ids, words: trackWords(), ...rhythmOptions(opts), kind });
    if (!r.ok) return showFailure(r.e);
    toast({ text: t(r.r.count > 1 ? "reaper.copiedN" : "reaper.copied", { n: r.r.count }) });
  };
  const reaperTemplate = async (ids: string[], opts: AuditionOpts = {}) => {
    try {
      const r = await call("reaper.template", { ids, words: trackWords(), ...rhythmOptions(opts), kind: "fitted" });
      reveal(r.path);
    } catch (e) {
      fail(e);
    }
  };
  const musicTempoLabel = (r: SampleRow) => r.source_bpm == null ? t("error.music-original-bpm-required")
    : bpm == null ? t("error.music-target-bpm-required")
    : t("music.tempo", { source: r.source_bpm, target: bpm });
  /** 「交接」与右键里的导出项，按性质选择适用的动作。 */
  const [corpusIds, setCorpusIds] = useState<string[] | null>(null);
  const closeCorpus = useCallback(() => setCorpusIds(null), []);
  const corpusItem = (ids: string[]) => ({ id: "corpus", label: t("voicebank.direct"), run: () => setCorpusIds(ids) });
  const handoffItems = (r: SampleRow, opts: AuditionOpts = {}): MenuItems =>
    r.nature === "music"
      ? [
          { id: "wav", label: t("handoff.wav"), run: () => void exportOriginal([r.id]) },
          corpusItem([r.id]),
          { id: "music-tempo", label: t("music.export", { tempo: musicTempoLabel(r) }), disabled: r.source_bpm == null || bpm == null, run: () => void exportStretched([r.id]) },
          { id: "video", label: t("video.menu"), run: () => setVideoFor({ sample: r, ...opts }) },
        ]
      : isSingle(r.nature)
      ? [
          { id: "wav", label: t("handoff.wav"), run: () => void exportOriginal([r.id]) },
          corpusItem([r.id]),
          { id: "video", label: t("video.menu"), run: () => setVideoFor({ sample: r, ...opts }) },
        ]
      : [
          { id: "wav", label: t("handoff.wav"), run: () => void exportOriginal([r.id]) },
          corpusItem([r.id]),
          { id: "stretched", label: t("handoff.stretchedWav"), run: () => void exportStretched([r.id], opts) },
          { id: "video", label: t("video.menu"), run: () => setVideoFor({ sample: r, ...opts }) },
          "-",
          { id: "reaperOriginal", label: t("handoff.reaperOriginal"), run: () => void copyReaper([r.id], opts, "original") },
          { id: "reaperFitted", label: t("handoff.reaperFitted"), run: () => void copyReaper([r.id], opts, "fitted") },
          { id: "rtt", label: t("handoff.rtt"), run: () => void reaperTemplate([r.id], opts) },
        ];

  const edit = async (ids: string[], fields: Record<string, unknown>, label: string) => {
    const targets = rows.filter((r) => ids.includes(r.id));
    const missing = ids.filter((id) => !targets.some((r) => r.id === id));
    const extra = await Promise.all(missing.map((id) => call("samples.get", { id })));
    const all = [...targets, ...extra];
    try {
      await call("edits.apply", {
        batch: { label: { code: label, args: { n: all.length } }, ops: all.map((r) => ({ entity: "sample", id: r.id, version: r.version, fields })) },
      });
      // 就地更新，不重排（改完该行留在原位，刷新后按新条件归位）
      setData((d) => d && { ...d, rows: d.rows.map((r) => (ids.includes(r.id) ? { ...r, ...fields, version: r.version + 1 } : r)) });
      reloadActiveResult();
      setFocusRow((f) => (f && ids.includes(f.id) ? { ...f, ...fields, version: f.version + 1 } : f));
      toast({ text: t("library.edited", { n: all.length }), action: { label: t("common.undo"), run: () => void undo() } });
    } catch (e) {
      showFailure(e);
      reloadFocus();
    }
  };

  // 舞台跟着资料变化（撤销、提升、原片属性、文本层的段与区段标签、读到的分析）重读焦点采样；列表不自动重排（P8：底部提示“刷新浏览列表”）
  usePageChanges("library", (d) => {
    const c = d;
    if (focus && (c.sample?.includes(focus) || c.measure?.includes(focus) || c.segment || c.range_tag || c.source || c.asset)) {
      reloadFocus();
    }
  });

  const addLocalTag = () => {
    const v = tagDraft.trim();
    if (!v || !focusRow) return;
    const local = (focusRow.tags ?? []).filter((x) => x.provenance === "local").map((x) => x.tag);
    if (!local.includes(v)) void edit([focusRow.id], { local_tags: [...local, v] }, "sample-tags");
    setTagOpen(false);
    setTagDraft("");
  };
  // 舞台标签的菜单（UI_PLAN §3、§8）：加入范围；继承的去来源（07 §7.4：继承标签点一下跳到来源）；本地的移除
  const tagMenu = useContextMenu("tag-menu");
  const tagAt = useRef<{ clientX: number; clientY: number } | null>(null);
  const goSource = (ref: { sourceId: string | null; start?: number; end?: number }) => {
    if (!ref.sourceId) return;
    void navigate({ page: "sources", sourceId: ref.sourceId, a: ref.start ?? 0, b: ref.end ?? 0 });
  };
  const openTagMenu = (r: SampleRow, tg: EffectiveTag) => {
    const at = tagAt.current ?? (() => {
      const b = document.querySelector('[data-testid="stage-tags"]')?.getBoundingClientRect();
      return { clientX: b?.left ?? 0, clientY: b?.bottom ?? 0 };
    })();
    tagAt.current = null;
    tagMenu.open(at, {
      head: t("menu.on", { name: tg.tag }),
      items: [
        {
          id: "to-scope",
          label: t("tag.toScope"),
          run: () =>
            setFind((f) => {
              const v = facetValue(tg);
              const i = f.tags.facets.findIndex((x) => x.facet === tg.facet);
              const facets =
                i < 0
                  ? [...f.tags.facets, { facet: tg.facet as FacetCondition["facet"], values: [v], single: false }]
                  : f.tags.facets.map((x, k) => (k === i && !x.values.includes(v) ? { ...x, values: [...x.values, v] } : x));
              return { ...f, tags: { ...f.tags, facets } };
            }),
        },
        ...(tg.provenance === "local"
          ? [{ id: "remove", label: t("tag.removeLocal"), run: () => void edit([r.id], { local_tags: (r.tags ?? []).filter((x) => x.provenance === "local" && x.tag !== tg.tag).map((x) => x.tag) }, "sample-tags") }]
          : [
              {
                id: "go-source",
                label: t(`tag.goSource.${tg.provenance}`),
                run: () =>
                  void call("tags.ofSamples", { ids: [r.id] }).then((xs) => {
                    const src = xs.find((x) => x.tag === tg.tag)?.sources[0];
                    if (src) goSource(src);
                  }, fail),
              },
            ]),
      ],
    });
  };
  const checkAllMatching = async () => {
    if (!inResult) {
      const available = new Set(await call("samples.ids", query));
      setChecked(query.orderedIds ? new Set(query.orderedIds.filter(id => available.has(id))) : available);
      return;
    }
    // 固定结果：全部成员（跨页），失效的不勾
    const ids: string[] = [];
    for (let off = 0; ; off += PAGE) {
      const p = await call("results.page", { id: results.active, offset: off, limit: PAGE });
      ids.push(...p.rows.filter((r) => r.state !== "deleted" && r.state !== "changed" && r.sample && r.sampleId).map((r) => r.sampleId!));
      if (off + PAGE >= p.total) break;
    }
    setChecked(new Set(ids));
  };

  const total = inResult ? (resPage?.total ?? 0) : (data?.total ?? 0);
  const filtered = !!(find.text || find.legacyExpr || find.starred || projectFilter || find.source || scopeSize(find.tags) || purpose !== "all" || metrics);
  /** 「更新」：把范围行写回当前选用的筛选器（可撤销） */
  const updatePreset = async () => {
    const f = filters.find((x) => x.id === find.preset);
    if (!f || find.legacyExpr) return;
    try {
      await call("edits.apply", {
        batch: { label: { code: "filter-update", args: { name: f.name } }, ops: [{ entity: "saved_filter", id: f.id, version: f.version, fields: { conditions: find.tags } }] } as never,
      });
      toast({ text: t("scope.updated", { name: f.name }), action: { label: t("common.undo"), run: () => void undo() } });
    } catch (e) {
      fail(e);
    }
    loadFilters();
  };
  const curOffset = inResult ? resOffset : offset;
  const pages = Math.max(1, Math.ceil(total / limit));
  const pageNo = Math.floor(curOffset / limit) + 1;
  const goto = (p: number) => {
    const off = (Math.max(1, Math.min(pages, p)) - 1) * limit;
    if (results.activeTemporary) return results.moveTemporary(off);
    if (inResult) {
      setResultPositions((positions) => ({ ...positions, [results.active]: off }));
      return;
    }
    setAnchor(off);
    void load(off);
  };

  // ---- 检索
  const runSearch = async () => {
    if (composer === "pronunciation") await results.pronounce({ ...pronunciationQuery(pronDraft), scope: { filters: scope } });
    else if (composer === "speech") await results.start(() => call("search.speech", { query: speechQuery(speechDraft), scope }), "speech");
    else if (composer === "pitch")
      await results.start(() => call("search.pitch", { blocks: pitchBlocks(pitchDraft), params: pitchParams(pitchDraft), mode: pitchDraft.mode, scope }), "pitch");
  };
  // Re-run the saved query even if the composer draft or current BPM has changed.
  const again = async () => {
    const h = results.activeResult;
    if (!h) return;
    if (h.kind === "pronunciation") await results.pronounce(h.query as PronunciationParams);
    else if (h.kind === "speech") await results.start(() => call("search.speech", { query: h.query as SpeechQueryInput, scope, bpm: h.stats.bpm }), "speech");
    else await results.start(() => call("search.pitch", { ...(h.query as SearchPitchParams), scope }), "pitch");
  };
  const resultTitle = (h: ResultHeader) =>
    h.kind === "pronunciation"
      ? t("search.tab.pronunciation", { phones: (h.query as PronunciationParams).phones, n: h.stats.samples })
      : t(h.kind === "speech" ? "search.tab.speech" : "search.tab.pitch", { time: new Date(h.createdAt).toTimeString().slice(0, 5), n: h.stats.samples });

  const removeConfirmed = async () => {
    if (!deleteIds) return;
    try {
      const r = await call("samples.delete", { ids: deleteIds });
      toast({ text: t("library.deleted", { n: r.deleted }) });
      setChecked((c) => new Set([...c].filter((id) => !deleteIds.includes(id))));
      if (focus && deleteIds.includes(focus)) setFocus(null);
    } catch (e) {
      showFailure(e);
    } finally {
      setDeleteIds(null);
      reloadBrowse();
      reloadActiveResult();
    }
  };

  // 「返回原素材」（所有者 2026-10-12）：每次都换到采样来自的整轨（沿加工链往上第一条整轨），跳到它的原素材起止，在“采样”车道上突出它
  const backToSource = (r: SampleRow) => {
    if (r.media_state === "released" || r.source_start == null || r.source_end == null) return;
    void navigate({ page: "sources", sourceId: r.source_id, assetId: r.back_asset_id ?? undefined, a: r.source_start, b: r.source_end, highlight: r.id });
  };

  // 菜单（UI_PLAN §6.1、§8）：右键、舞台 ⋯、批量操作 ▾ 共用同一组动作
  const natureItems = (ids: string[]): MenuItems =>
    NATURES.map((n) => ({ id: `nature-${n}`, label: t(`nature.${n}`), shortcut: ids.length === 1 ? KEY_OF[n] : undefined, run: () => void edit(ids, { nature: n }, "sample-nature") }));
  // 批量局部分离（所有者 2026-11-03）：同一条音轨上的采样并成一个任务（模型只加载一次）；每个声部照旧建一个采样
  const separateMany = async (ids: string[]) => {
    const all = await Promise.all(ids.map(async (id) => rows.find((r) => r.id === id) ?? call("samples.get", { id })));
    const byAsset = new Map<string, number[][]>();
    for (const x of all) byAsset.set(x.asset_id, [...(byAsset.get(x.asset_id) ?? []), [x.start, x.end]]);
    const jobs = [...byAsset].map(([assetId, ranges]) => ({ assetId, ranges }));
    requestSeparation({ assetId: jobs[0]!.assetId, trackLabel: "", duration: 0, selection: null, scope: "sel", batch: { kind: "samples", n: ids.length, jobs } });
  };
  const [members, setMembers] = useState<{ tag: string; ids: Set<string> }>();
  const [projectRevision, setProjectRevision] = useState(0);
  usePageChanges("library", (event) => {
    if (currentTag && (event as Record<string, string[]>).sample) setProjectRevision((n) => n + 1);
  });
  useEffect(() => {
    if (!ready || !currentTag) return;
    let live = true;
    void call("samples.ids", { projectTag: currentTag }).then(
      (ids) => { if (live) setMembers({ tag: currentTag, ids: new Set(ids) }); },
      (e) => { if (live) { setMembers(undefined); showFailure(e); } },
    );
    return () => { live = false; };
  }, [ready, currentTag, projectRevision, refreshTick, toast]);
  const changeProject = async (ids: string[], remove = false) => {
    if (!currentTag) return;
    try {
      const fields = remove ? { removeTags: [currentTag] } : { addTags: [currentTag] };
      const { batch } = await call("samples.batchEdit", { ids, fields });
      const n = batch.ops.length;
      if (!n) return remove ? undefined : toast({ text: t("project.already") });
      const code = remove ? "batch-tags-remove" : "batch-tags-add";
      await call("edits.apply", { batch: { ...batch, label: { code, args: { n, tag: currentTag } } } });
      toast({ text: t("batch.done", { n }), action: { label: t("common.undo"), run: () => void undo() } });
    } catch (e) {
      showFailure(e);
    }
  };
  const projectItems = (ids: string[]): MenuItems => currentTag ? [{
    id: "project-add", label: t("project.add"), run: () => changeProject(ids),
  }] : [];
  const projectButton = (r: SampleRow, detail = false) => {
    if (!currentTag) return null;
    const joined = members?.tag === currentTag && members.ids.has(r.id);
    return <span className={detail ? undefined : s.projectButton} data-joined={joined || undefined}>
      <Button variant="flat" size="sm" title={t(joined ? "project.remove" : "project.add")}
        data-testid={detail ? "stage-project" : "row-project"} aria-pressed={joined}
        icon={joined ? <FolderCheck className={s.joined} /> : <Folder />}
        isDisabled={members?.tag !== currentTag} onPress={() => void changeProject([r.id], joined)} />
    </span>;
  };
  const groupItems = (ids: string[]): MenuItems => [
    ...projectItems(ids),
    { id: "tags-add", label: t("library.addTags"), run: () => setBatch({ kind: "tags-add", ids }) },
    { id: "tags-remove", label: t("library.removeTags"), run: () => setBatch({ kind: "tags-remove", ids }) },
    { id: "nature", label: t("library.setNature"), items: natureItems(ids) },
    { id: "star", label: t("library.starOn"), run: () => void edit(ids, { starred: true }, "sample-star") },
    { id: "unstar", label: t("library.starOff"), run: () => void edit(ids, { starred: false }, "sample-star") },
    { id: "edit", label: t("library.editInfo"), run: () => setBatch({ kind: "edit", ids }) },
    { id: "independ", label: t("indep.menuN", { n: ids.length }), run: () => setIndependFor(ids) },
    "-",
    { id: "speech", label: t("speech.menuN", { n: ids.length }), run: () => requestSpeech({ entry: "samples", ids }) },
    { id: "flatten", label: t("flatten.menuN", { n: ids.length }), run: () => requestFlatten({ kind: "batch", ids }) },
    { id: "separate", label: t("sep.menuSamplesN", { n: ids.length }), run: () => void separateMany(ids) },
    "-",
    {
      id: "export",
      label: t("handoff.export"),
      items: [
        corpusItem(ids),
        { id: "wav", label: t("handoff.wavN", { n: ids.length }), run: () => void exportOriginal(ids) },
        { id: "stretched", label: t("handoff.stretchedWavN", { n: ids.length }), run: () => void exportStretched(ids) },
        { id: "video", label: t("video.menuN", { n: ids.length }), run: () => void exportVideos(ids) },
      ],
    },
    {
      id: "reaper",
      label: t("handoff.reaperMenu"),
      items: [
        { id: "reaperOriginal", label: t("handoff.reaperOriginalN", { n: ids.length }), run: () => void copyReaper(ids, {}, "original") },
        { id: "reaperFitted", label: t("handoff.reaperFittedN", { n: ids.length }), run: () => void copyReaper(ids, {}, "fitted") },
        { id: "rtt", label: t("handoff.rttN", { n: ids.length }), run: () => void reaperTemplate(ids) },
      ],
    },
    "-",
    { id: "delete", label: t("library.deleteDots"), danger: true, run: () => setDeleteIds(ids) },
  ];
  /** 舞台上的临时选择（方案、纯 mora）只作用于舞台上的试听与交接（所有者 2026-10-08） */
  const stageOpts = (id: string): AuditionOpts =>
    stageRhythm.sampleId === id ? { plan: stageRhythm.plan, mora: stageRhythm.mora, longVowel: stageRhythm.longVowel } : {};

  const sampleFile = (ids: string[], source: "list" | "stage" | "batch"): AudioFile => {
    const words = trackWords();
    const stage = ids.length === 1 ? stageOpts(ids[0]!) : {};
    return async (dragOut, e) => {
      // Right-drag follows the corresponding audition. Legacy modifier drags keep the stage plan.
      const opts = source === "batch" || (source === "list" && e?.right) ? {} : stage;
      const params = { ids, words, ...rhythmOptions(opts) };
      if (e?.altKey && (e.metaKey || e.ctrlKey)) return [(await call("reaper.template", { ...params, dragOut })).path];
      const version = e?.right || (e?.altKey && e.shiftKey) ? "stretched" : "original";
      const versions = Object.fromEntries(ids.map((id) => [id, version] as const));
      return deliver(dragOut, dest => call("exports.samples", { ...params, versions, ...tempoParams, dragOut, ...dest }));
    };
  };
  /** ``entry``：命令面板沿用采样详情的拉平默认值，列表右键用其他单个入口的默认值（11 §11.2）。详情 ⋯ 用 compact，拉平在波形下方。 */
  const sampleMenu = (r: SampleRow, ids: string[], multi: boolean, entry: "detail" | "single" = "single", compact = false): MenuSpec =>
    multi
      ? { head: t("menu.checkedN", { n: ids.length }), items: groupItems(ids) }
      : {
          head: t("menu.on", { name: r.name }),
          items: [
            ...(compact ? [] : [
              { id: "audition", label: t("library.auditionOriginal"), shortcut: "Space", run: () => void audition(r) },
              ...(isSingle(r.nature) ? [] : [{ id: "auditionStretched", label: t(r.nature === "music" ? "music.audition" : "library.auditionStretched"), shortcut: "B", run: () => void audition(r, "stretched") }]),
              "-" as const,
              ...projectItems([r.id]),
              { id: "tags-add", label: t("library.addTags"), run: () => setBatch({ kind: "tags-add", ids: [r.id] }) },
              { id: "tags-remove", label: t("library.removeTags"), run: () => setBatch({ kind: "tags-remove", ids: [r.id] }) },
              { id: "nature", label: t("library.setNature"), items: natureItems([r.id]) },
              { id: "star", label: r.starred ? t("library.starOff") : t("library.starOn"), shortcut: "S", run: () => void edit([r.id], { starred: !r.starred }, "sample-star") },
            ]),
            { id: "edit", label: t("library.editInfo"), run: () => setBatch({ kind: "edit", ids: [r.id] }) },
            { id: "visual", label: t("visual.menu"), run: () => setVisualFor({ ownerType: "sample", id: r.id, name: r.name }) },
            { id: "independ", label: t("indep.menu"), disabled: r.independent, run: () => setIndependFor([r.id]) },
            "-",
            ...(compact ? [] : [
              { id: "back", label: t("library.backToSource"), disabled: r.source_start == null || r.media_state === "released", run: () => backToSource(r) },
              { id: "speech", label: t("speech.menu"), run: () => requestSpeech({ entry: "samples", ids: [r.id] }) },
              { id: "flatten", label: t("flatten.menu"), run: () => requestFlatten({ kind: "single", assetId: r.asset_id, start: r.start, end: r.end, entry, sampleId: r.id }) },
              "-" as const,
            ]),
            ...(compact ? [{ id: "handoff", label: t("handoff.menu"), items: handoffItems(r, stageOpts(r.id)) }] : handoffItems(r)),
            ...(entry === "detail" && r.media_state === "available" && r.source_id ? [
              { id: "replace-media", label: t("sources.replaceMedia"), run: () => void pickReplacement(r.source_id, setReplaceFor) },
            ] : []),
            "-",
            { id: "delete", label: t("library.deleteDots"), danger: true, shortcut: "⌫", run: () => setDeleteIds([r.id]) },
          ],
        };

  // 命令面板（⌘K）：作用对象 = 已勾选集，没有勾选就是当前查看的采样（菜单与右键同一份）；再加本页的检索、用途视图、筛选器、导入
  useCommands("library", "library", () => {
    const out: PaletteSection[] = [];
    if (checked.size) {
      const title = t("menu.checkedN", { n: checked.size });
      out.push({ id: "library-target", title, items: fromMenu("library-target", title, groupItems([...checked])) });
    } else if (focusRow) {
      const title = t("cmd.currentSample", { name: focusRow.name });
      out.push({ id: "library-target", title, items: fromMenu("library-target", title, sampleMenu(focusRow, [focusRow.id], false, "detail").items) });
    }
    const g = t("nav.library");
    const items: PaletteCommand[] = [
      ...(["speech", "pronunciation", "pitch", "timbre", "transient"] as const).map((k) => ({
        key: `library/search-${k}`, label: t("cmd.search", { kind: searchEntryLabel(k) }), group: g, run: () => setComposer(k),
      })),
      ...PURPOSES.map((x) => ({
        key: `library/purpose-${x}`, label: t("cmd.purpose", { name: x === "all" ? t("library.all") : t(`nature.${x}`) }), group: g, disabled: results.active === BROWSE && purpose === x,
        run: () => {
          if (results.active !== BROWSE) results.setActive(BROWSE);
          setPurpose(x);
        },
      })),
      { key: "library/starred", label: find.starred ? t("cmd.starredOff") : t("library.starredOnly"), group: g, run: () => setFind((f) => ({ ...f, starred: !f.starred })) },
      ...filters.map((f) => ({
        key: `library/filter-${f.id}`, label: t("cmd.filter", { name: f.name }), group: g, disabled: results.active === BROWSE && find.preset === f.id,
        run: () => setFind((x) => ({ ...x, preset: f.id, tags: normScope(f.conditions), legacyExpr: undefined })),
      })),
      { key: "library/scope-clear", label: t("scope.clear"), group: g, disabled: !scopeSize(find.tags), run: () => setFind((f) => ({ ...f, preset: null, tags: EMPTY_FIND.tags, legacyExpr: undefined })) },
      { key: "library/scope-expr", label: t("cmd.scopeExpr"), group: g, run: () => setFilterDialog("expr") },
      { key: "library/scope-save", label: t("scope.saveAsDots"), group: g, disabled: !!find.legacyExpr || !scopeSize(find.tags), run: () => setFilterDialog("save") },
      { key: "library/scope-manage", label: t("scope.manageDots"), group: g, disabled: !filters.length, run: () => setFilterDialog("manage") },
      { key: "library/import", label: t("cmd.import"), group: g, run: () => void pickImport() },
    ];
    out.push({ id: "library", title: g, items });
    return out;
  });

  // ⌘C（所有者 2026-10-08 选丙）：采样库里复制 REAPER 交接——只复制当前采样；哪种按设置「导出」。
  // macOS 上应用菜单的「拷贝」先接走按键、变成页面的 copy 事件；按键直接到页面时（Windows 或没有菜单时）听 keydown。两路去重。
  // 输入框里、或页面上选中了文字时照常复制文字；舞台上的方案与临时纯 mora 只作用于当前采样（勾选集用默认）。
  const lastCopy = useRef(0);
  useEffect(() => {
    if (page !== "library") return;
    const run = (ev: Event): void => {
      const el = document.activeElement as HTMLElement | null;
      if (el?.closest("input, textarea, [contenteditable=true], [role=dialog]") || (window.getSelection()?.toString() ?? "") !== "") return;
      const ids = focusRow ? [focusRow.id] : [];
      if (!ids.length) return;
      ev.preventDefault();
      if (performance.now() - lastCopy.current < 500) return;
      lastCopy.current = performance.now();
      void copyReaper(ids, ids.length === 1 ? stageOpts(ids[0]!) : {});
    };
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "c") run(e);
    };
    document.addEventListener("copy", run);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("copy", run);
      window.removeEventListener("keydown", onKey);
    };
  });

  const onKey = (e: React.KeyboardEvent, it: Item | null): boolean => {
    if (it?.other || it?.dead) return false;
    if (e.metaKey || e.ctrlKey || e.altKey || window.getSelection()?.toString()) return false;
    const ids = it ? [it.id] : [];
    if (e.key === " ") {
      if (it) void audition(it);
      return true;
    }
    if (e.key === "b" || e.key === "B") {
      if (it) void audition(it, "stretched");
      return true;
    }
    if (e.key in NATURE_KEYS) {
      if (ids.length) void edit(ids, { nature: NATURE_KEYS[e.key] }, "sample-nature");
      return true;
    }
    if (e.key === "s" || e.key === "S") {
      if (it) void edit(ids, { starred: !it.starred }, "sample-star");
      return true;
    }
    return false;
  };
  return {
    requestFlatten, importPaths, setImportPaths, promoteFor, setPromoteFor, tagOpen, setTagOpen, tagDraft,
    setTagDraft, drop, setDrop, pickImport, filterDialog, setFilterDialog, batch, setBatch, visualFor,
    setVisualFor, replaceFor, setReplaceFor, sourceSettings, setSourceSettings, videoFor, setVideoFor,
    independFor, setIndependFor, picWide, setPicWide, deleteIds, setDeleteIds, audition, prepareSample,
    reveal, fail, musicTempoLabel, corpusIds, closeCorpus, requestSpeech, edit, addLocalTag, tagMenu, tagAt,
    openTagMenu, checkAllMatching, total, filtered, updatePreset, pages, pageNo, goto, runSearch, again,
    resultTitle, removeConfirmed, backToSource, natureItems, members, projectButton, groupItems, stageOpts,
    sampleFile, sampleMenu, onKey,
  };
}
