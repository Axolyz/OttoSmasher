import { openSample as showSample } from "../state/navigation";
import { navigate } from "../state/navigation";
import { ChevronDown, Plus } from "lucide-react";
import { Button } from "../components/Button";
import { Segmented } from "../components/Controls";
import { Menu } from "../components/Menu";
import { NatureDot } from "../components/NaturePicker";
import { ConfirmDialog } from "../components/Overlay";
import { SplitPane } from "../components/SplitPane";
import { t } from "../i18n";
import { ImportDialog } from "../shell/ImportDialog";
import { CorpusDialog } from "../tools/CorpusDialog";
import { TopSlot } from "../shell/TopSlot";
import { PromoteDialog } from "./PromoteDialog";
import { scopeExpression } from "./FindBar";
import { ManageFiltersDialog, SaveFilterDialog, ScopeExprDialog } from "./FilterDialogs";
import { BatchDialog } from "./BatchDialogs";
import s from "./Library.module.css";
import { VideoDialog } from "./VideoDialog";
import { IndependDialog } from "./IndependDialog";
import { VisualDialog } from "../sources/VisualDialog";
import { InputSettingsDialog, ReplaceMediaDialog } from "../sources/SourceDialogs";
import { Composer } from "./search/Composer";
import { Purpose, PURPOSES } from "./libraryModel";

import { useDesktop } from "./useDesktop";
import { useLibraryBrowse } from "./useLibraryBrowse";
import { useLibraryActions } from "./useLibraryActions";
import { useLibraryHits } from "./useLibraryHits";
import { LibraryList } from "./LibraryList";
import { LibraryDetail } from "./LibraryDetail";

export type LibraryView = {
  collection: ReturnType<typeof useLibraryBrowse>;
  actions: ReturnType<typeof useLibraryActions>;
  hits: ReturnType<typeof useLibraryHits>;
};
// 采样库（UI_PLAN §2；阶段 2 最小版 + 阶段 3.0 组件对齐）：顶栏用途切换、查找栏（文字 + ★）、结果头（浏览、分页）与状态行、
// 统一列表（CollectionList：UI_PLAN §6.1 的全部集合规则）、批量条、可拖动的分栏、右侧舞台。
// 本页自己的键（集合区）：Space 试听焦点的原声 · B 试听默认卡拍（近快；单音没有）· 1/2/3/4/0 设性质（焦点，可撤销；改完留在原位，刷新后归位）·
// S 星标 · ⌘F 聚焦查找栏的文字。条件变化清空勾选并提示；翻页保留勾选。
export function LibraryPage() {
  const collection = useLibraryBrowse();
  const actions = useLibraryActions(collection);
  const hits = useLibraryHits(collection, actions);
  const view = { collection, actions, hits };
  useDesktop(view);
  const {
    purpose, setPurpose, bpm, composer, setComposer, pronDraft, setPronDraft, speechDraft,
    setSpeechDraft, pitchDraft, setPitchDraft, metricsDraft, setMetricsDraft, find, setFind, filters,
    split, setSplit, scope, reloadBrowse, loadFilters, reloadFocus, results,
  } = collection;
  const {
    pickImport, importPaths, setImportPaths, promoteFor, setPromoteFor, drop, setDrop, filterDialog, setFilterDialog,
    batch, setBatch, visualFor, setVisualFor, replaceFor, setReplaceFor, sourceSettings, setSourceSettings,
    videoFor, setVideoFor, independFor, setIndependFor, deleteIds, setDeleteIds, corpusIds, closeCorpus,
    tagMenu, runSearch, removeConfirmed,
  } = actions;
  const {
    hitMenu,
  } = hits;
  return (
    <div
      className={s.page}
      data-testid="page-library"
      data-drop={drop || undefined}
      onDragOver={(e) => {
        // 拖文件/文件夹进采样库 = 导入（06 §6.6）；页面内的拖拽不接
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDrop(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDrop(false);
        const paths = [...e.dataTransfer.files].map((f) => window.otto.files.pathOf(f)).filter(Boolean);
        if (paths.length) setImportPaths(paths);
      }}
    >
      <TopSlot page="library">
        <Button size="sm" icon={<Plus />} onPress={() => void pickImport()} title={t("library.importSamples")} data-testid="library-import">
          <span className={s.importLabel}>{t("library.importSamples")}</span>
        </Button>
        {!collection.tracks && <>
          <div className={s.purposeWide}>
            <Segmented<Purpose>
              variant="lens"
              value={purpose}
              onChange={setPurpose}
              label={t("library.purpose")}
              options={PURPOSES.map((p) => ({
                id: p,
                label: p === "all" ? t("library.all") : t(`nature.${p}`),
                mark: p !== "all" ? <NatureDot nature={p} /> : undefined,
                data: { "data-testid": `purpose-${p}` },
              }))}
            />
          </div>
          <div className={s.purposeNarrow}>
            <Menu head={t("library.purpose")} items={PURPOSES.map((id) => ({
              id: "purpose-" + id, label: id === "all" ? t("library.all") : t(`nature.${id}`),
              mark: id === "all" ? undefined : <NatureDot nature={id} />, run: () => setPurpose(id),
            }))} trigger={
              <Button size="sm" data-testid="purpose-menu" title={t("library.purpose")}>
                {purpose !== "all" && <NatureDot nature={purpose} />}
                {purpose === "all" ? t("library.all") : t(`nature.${purpose}`)} <ChevronDown size={12} />
              </Button>
            } />
          </div>
        </>}
      </TopSlot>
      <VisualDialog target={visualFor} onClose={() => setVisualFor(null)} />
      <InputSettingsDialog sourceId={sourceSettings} onClose={() => setSourceSettings(null)} onSaved={reloadFocus} />
      <ReplaceMediaDialog request={replaceFor} onClose={() => setReplaceFor(null)} />
      <IndependDialog ids={independFor} onClose={() => setIndependFor(null)} />
      <VideoDialog
        req={videoFor}
        onClose={() => setVideoFor(null)}
        onBind={(r) => {
          setVideoFor(null);
          setVisualFor({ ownerType: "sample", id: r.id, name: r.name });
        }}
      />
      <BatchDialog
        kind={batch?.kind ?? null}
        ids={batch?.ids ?? []}
        onClose={() => setBatch(null)}
        onDone={reloadFocus}
        onGoSource={(ref) => {
          setBatch(null);
          if (ref.sourceId && ref.start != null && ref.end != null) {
            void navigate({ page: "sources", sourceId: ref.sourceId, a: ref.start, b: ref.end });
          } else if (ref.sourceId) {
            void navigate({ page: "sources", sourceId: ref.sourceId, a: 0, b: 0 });
          }
        }}
      />
      <SaveFilterDialog
        isOpen={filterDialog === "save"}
        scope={find.tags}
        filters={filters}
        onClose={() => setFilterDialog(null)}
        onSaved={(id) => {
          loadFilters();
          setFind((f) => ({ ...f, preset: id }));
        }}
      />
      <ManageFiltersDialog isOpen={filterDialog === "manage"} filters={filters} onClose={() => setFilterDialog(null)} onChanged={loadFilters} />
      <ScopeExprDialog
        isOpen={filterDialog === "expr"}
        value={scopeExpression(find.tags, find.legacyExpr)}
        onClose={() => setFilterDialog(null)}
        onApply={(expr) => setFind((f) => ({ ...f, tags: { ...f.tags, expr }, legacyExpr: undefined }))}
      />
      <PromoteDialog sample={promoteFor} onClose={() => setPromoteFor(null)} onDone={reloadFocus} />
      <ImportDialog
        paths={importPaths}
        defaultWhole
        defaultNature={collection.importPurpose === "all" ? "unclassified" : collection.importPurpose}
        onClose={() => setImportPaths(null)}
        onRefresh={reloadBrowse}
        onImported={(r) => {
          if (r.sampleIds[0]) void showSample(r.sampleIds[0]);
        }}
      />
      {composer ? (
        <Composer
          mode={composer}
          setMode={setComposer}
          pronunciation={pronDraft}
          setPronunciation={setPronDraft}
          speech={speechDraft}
          setSpeech={setSpeechDraft}
          pitch={pitchDraft}
          setPitch={setPitchDraft}
          trackResult={collection.tracks}
          metrics={metricsDraft}
          setMetrics={setMetricsDraft}
          scope={scope}
          origin={results.origin}
          bpm={bpm}
          running={!!results.running}
          onFind={() => void runSearch()}
          onCancel={results.cancel}
          onClose={() => setComposer(null)}
        />
      ) : null}
      {hitMenu.node}
      {tagMenu.node}
      <SplitPane left={<LibraryList {...view} />} right={<LibraryDetail {...view} />} ratio={split} onRatio={setSplit} label={t("library.splitter")} />
      {corpusIds && <CorpusDialog ids={corpusIds} close={closeCorpus} />}
      <ConfirmDialog
        isOpen={!!deleteIds}
        title={t("library.deleteTitle", { n: deleteIds?.length ?? 0 })}
        confirmLabel={t("library.delete")}
        danger
        onConfirm={() => void removeConfirmed()}
        onClose={() => setDeleteIds(null)}
        testId="sample-delete"
      >
        <div>{t("library.deleteWill")}</div>
        <div className={s.keep}>{t("library.deleteKeeps")}</div>
      </ConfirmDialog>
    </div>
  );
}
