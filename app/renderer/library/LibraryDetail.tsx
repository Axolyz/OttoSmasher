import { cutLabel, evidenceLabel } from "./lookupSegments";
import { navigate } from "../state/navigation";
import { audioFile } from "../state/audition";
import { AudioButton } from "../components/AudioButton";
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, MoreHorizontal, Plus, Star } from "lucide-react";
import { Button } from "../components/Button";
import { Chips, EmptyState } from "../components/Controls";
import { TextField } from "../components/Fields";
import { Menu } from "../components/Menu";
import { NatureDot } from "../components/NaturePicker";
import { AnchoredPanel } from "../components/Panel";
import { clock, seconds } from "../format";
import { t } from "../i18n";
import { lastSampleAuditionPosition, sampleAuditionPosition, stopAudition } from "../state/audition";
import s from "./Library.module.css";
import { StageRhythm } from "./StageRhythm";
import { StageSpeech } from "./StageSpeech";
import { StageInfo } from "./StageInfo";
import { VideoDrag } from "./videoFiles";
import { StagePicture } from "./StagePicture";
import { PronunciationDetail } from "./search/Pronunciation";
import { isSingle, tagChip } from "./libraryModel";

import type { LibraryView } from "./LibraryPage";

export function LibraryDetail({ collection, actions, hits }: LibraryView) {
  const {
    setFocusHit, playing, playingVer, focusRow, playRange, results,
  } = collection;
  const {
    setVideoFor, setPromoteFor, tagOpen, setTagOpen, tagDraft, setTagDraft, setVisualFor, setSourceSettings, picWide,
    setPicWide, audition, prepareSample, musicTempoLabel, requestSpeech, edit, addLocalTag, tagAt, openTagMenu,
    backToSource, natureItems, projectButton, stageOpts, sampleFile, sampleMenu,
  } = actions;
  const {
    cuts, cut, range, clipTick, hitRef, locate, focusItem, focusedResult, hitIndex, stageHit, cutIndex, stageRange,
  } = hits;
  const hints = focusRow && results.activeTemporary?.lookupHints?.[focusRow.id];
  return (
    <section className={s.stage} data-testid="stage">
      {focusRow ? (
        <>
          <div className={s.stageHead}>
            <AudioButton file={sampleFile([focusRow.id], "stage")} playing={playing === focusRow.id}
              secondary={isSingle(focusRow.nature) ? undefined : () => void audition(focusRow, "stretched", stageOpts(focusRow.id))}
              aria-label={t(focusRow.nature === "music" ? "music.auditionBoth" : isSingle(focusRow.nature) ? "handoff.dragSample" : "library.auditionBoth")} data-testid="stage-drag" onPress={() => void audition(focusRow)} />
            <h2 className={s.stageTitle} lang={focusRow.language ?? "ja"} data-testid="stage-title" data-user-data="">
              {focusRow.name}
            </h2>
            {!focusItem && <span className={s.badge}>{t("library.outsidePage")}</span>}
            {focusRow.subtitle_candidate ? (
              <Button variant="flat" size="sm" onPress={() => void edit([focusRow.id], { candidate_state: 0 }, "sample-keep-candidate")}>
                {t("library.keepSubtitleCandidate")}
              </Button>
            ) : null}
            <Button size="sm" onPress={() => requestSpeech({ entry: "samples", ids: [focusRow.id] })} data-testid="stage-analyze">
              {t("speech.menu")}
            </Button>
            {projectButton(focusRow, true)}
            <Button
              variant="flat"
              size="sm"
              icon={<Star className={focusRow.starred ? s.starOn : undefined} />}
              onPress={() => void edit([focusRow.id], { starred: !focusRow.starred }, "sample-star")}
              aria-label={t("library.star")} title={t(focusRow.starred ? "library.starOff" : "library.starOn")}
              aria-pressed={focusRow.starred}
            />
            <Menu {...sampleMenu(focusRow, [focusRow.id], false, "detail", true)} placement="bottom end" trigger={<Button variant="flat" size="sm" icon={<MoreHorizontal />} data-testid="stage-more" aria-label={t("menu.more")} />} />
          </div>
          {focusRow.translations?.length ? (
            <div className={s.stageTranslation} data-testid="stage-translation">
              <span className={s.cardTitle}>{t("translations.original")}</span>
              <div data-user-data="">{focusRow.translations.join("\n")}</div>
            </div>
          ) : null}
          <div className={s.stageTop} data-wide={picWide || undefined}>
          <StagePicture
            sampleId={focusRow.id}
            row={focusRow}
            opts={stageOpts(focusRow.id)}
            wide={picWide}
            onWide={setPicWide}
            onToggle={() => void audition(focusRow)}
            onBind={() => setVisualFor({ ownerType: "sample", id: focusRow.id, name: focusRow.name })}
          />
          <div className={s.stageTopInfo}>
          <div className={s.stageMeta}>
            <Menu head={t("library.setNature")} items={natureItems([focusRow.id])} trigger={
              <Button variant="flat" size="sm" data-testid="stage-change-nature" icon={<NatureDot nature={focusRow.nature} />}>
                {t(`nature.${focusRow.nature}`)} <ChevronDown size={12} />
              </Button>
            } />
            <span className="num">{t("format.sec", { v: seconds(focusRow.duration) })}</span>
            <span>{t(`library.via.${focusRow.created_via}`)}</span>
            {focusRow.nature === "music" ? (
              <Button size="sm" variant="flat" onPress={() => setSourceSettings(focusRow.source_id)} title={t("sources.originalBpm")} data-testid="stage-music-tempo">
                {musicTempoLabel(focusRow)}
              </Button>
            ) : null}
            <span className={s.sourceLink} data-disabled={focusRow.source_start == null || focusRow.media_state === "released" || undefined}>
            <span className={s.stageSource} data-user-data="" data-testid="stage-source" onClick={() => {
              if (!window.getSelection()?.toString()) backToSource(focusRow);
            }}>
              {focusRow.source_name} · {clock(focusRow.source_start)}
            </span>
            <Button
              size="sm"
              variant="flat"
              icon={<ArrowUpRight />}
              onPress={() => backToSource(focusRow)}
              isDisabled={focusRow.source_start == null || focusRow.media_state === "released"}
              title={focusRow.media_state === "released" ? t("indep.noBack") : undefined}
              data-testid="back-to-source" aria-label={t("library.backToSource")}
            />
            </span>
            {focusRow.independent ? <span className={s.badge} data-testid="stage-independent">{t("indep.badge")}</span> : null}
            {focusRow.media_state === "released" ? <span className={s.mutedText}>{t("indep.released")}</span> : null}
          </div>
          {/* 标签行（03 §3.6）：有效标签，只有本地的可删；「+」加本地标签；「提升为区段标签…」（R5.6） */}
          <div className={s.tagRowWrap} onPointerDownCapture={(e) => (tagAt.current = { clientX: e.clientX, clientY: e.clientY })}>
          <Chips
            label={t("library.tags")}
            testId="stage-tags"
            items={(focusRow.tags ?? []).map((tg) => tagChip(tg))}
            onAction={(tag) => {
              const tg = (focusRow.tags ?? []).find((x) => x.tag === tag);
              if (tg) openTagMenu(focusRow, tg);
            }}
            onRemove={(tag) => {
              const local = (focusRow.tags ?? []).filter((x) => x.provenance === "local" && x.tag !== tag).map((x) => x.tag);
              void edit([focusRow.id], { local_tags: local }, "sample-tags");
            }}
            trailing={
              <>
                <AnchoredPanel
                  title={t("library.addTag")}
                  isOpen={tagOpen}
                  onOpenChange={(o) => {
                    setTagOpen(o);
                    setTagDraft("");
                  }}
                  width={300}
                  testId="add-tag-panel"
                  trigger={<Button size="sm" variant="flat" icon={<Plus />} aria-label={t("library.addTag")} data-testid="add-tag" />}
                  footer={
                    <Button size="sm" variant="primary" isDisabled={!tagDraft.trim()} onPress={addLocalTag}>
                      {t("library.addTagOk")}
                    </Button>
                  }
                >
                  <TextField value={tagDraft} onChange={setTagDraft} onSubmit={addLocalTag} autoFocus label={t("library.addTag")} placeholder={t("ann.tagHint")} testId="add-tag-input" />
                </AnchoredPanel>
                {(focusRow.tags ?? []).some((x) => x.provenance === "local") ? (
                  <Button size="sm" variant="flat" onPress={() => setPromoteFor(focusRow)} data-testid="promote">
                    {t("promote.menu")}
                  </Button>
                ) : null}
              </>
            }
          />
          </div>
          </div>
          </div>
          {!!hints?.length && <span className={s.badge}>{t("lookup.unknownRange")} · {evidenceLabel(hints)}</span>}
          {!!cuts.length && <div className={s.stageActions} style={{ maxHeight: "9rem", overflowY: "auto" }} data-testid="lookup-cuts">
            {cuts.map((part, i) => <Button key={i} size="sm" variant={i === hitIndex ? "primary" : "flat"}
              data-testid="lookup-cut" onPress={() => setFocusHit(prev => ({ id: focusRow.id, index: i, selection: (prev?.selection ?? 0) + 1 }))}>
              <span style={{ whiteSpace: "normal" }}>{cutLabel(part)} · {clock(part.start)} – {clock(part.end)}</span>
              {!!part.uses.length && " · " + t("lookup.times", { n: part.uses.length })}
            </Button>)}
            {cut && <Button size="sm" variant="flat" onPress={() => void navigate({ page: "sources", sourceId: cut.sourceId, a: cut.start, b: cut.end })}>
              {t("lookup.sourceOnly")}
            </Button>}
            {range && <AudioButton file={audioFile(focusRow.name, () => range)}
              onPress={() => void playRange(focusRow, range.start, range.end, false)}>{t("voices.listen")}</AudioButton>}
            {cut && range && <>
              <VideoDrag row={focusRow} opts={stageOpts(focusRow.id)} range={range}
                onBind={() => setVisualFor({ ownerType: "sample", id: focusRow.id, name: focusRow.name })}>
                {t("lookup.video")}
              </VideoDrag>
              <Button size="sm" variant="flat" data-testid="cut-video-menu"
                onPress={() => setVideoFor({ sample: focusRow, ...stageOpts(focusRow.id), segment: { ...range, uses: cut.uses } })}>
                {t("video.menu")}
              </Button>
            </>}
          </div>}
          {focusedResult && stageHit?.pronunciation && (
            <PronunciationDetail hit={stageHit.pronunciation} fixed={hitRef(focusedResult, hitIndex)}
              index={cutIndex} onSelect={(cut) => setFocusHit({ id: focusRow.id, index: hitIndex, cut })} />
          )}
          {focusItem?._res && stageHit ? (
            <div className={s.stageActions}>
              <span className={s.hitNav} data-testid="hit-nav">
                <Button size="sm" variant="flat" icon={<ChevronLeft />} isDisabled={hitIndex <= 0} onPress={() => locate(focusItem, hitIndex - 1)} aria-label={t("search.hit.prev")} />
                <span className="num">{t("search.hit.nav", { i: hitIndex + 1, n: focusItem._res.hits.length })}</span>
                <Button size="sm" variant="flat" icon={<ChevronRight />} isDisabled={hitIndex >= focusItem._res.hits.length - 1} onPress={() => locate(focusItem, hitIndex + 1)} aria-label={t("search.hit.next")} />
              </span>
            </div>
          ) : null}
          <StageSpeech
            sample={focusRow}
            playhead={() => sampleAuditionPosition(focusRow.id)}
            playing={playing === focusRow.id && !!playingVer?.startsWith("original:")}
            onPlayRange={(a, b, loop) => void playRange(focusRow, a, b, loop)}
            onStop={stopAudition}
            lastPlayed={() => lastSampleAuditionPosition(focusRow.id)}
            stretchedFile={audioFile(focusRow.name, prepareSample(focusRow, "stretched", stageOpts(focusRow.id)))}
            onStretched={isSingle(focusRow.nature) ? undefined : () => void audition(focusRow, "stretched", stageOpts(focusRow.id))}
            stretchedPlaying={playing === focusRow.id && playingVer === "stretched:voice"}
            hit={range ? { a: range.start, b: range.end, approx: cut?.precision !== "exact", key: [results.active, focusRow.id, hitIndex, collection.focusHit?.selection].join(":") } : stageHit && stageRange ? { a: stageRange.start, b: stageRange.end, approx: !!stageHit.evidence && !stageHit.evidence.strict, key: `${results.active}:${focusRow.id}:${hitIndex}:${cutIndex}` } : null}
            clipTick={clipTick}
          />
          {isSingle(focusRow.nature) || focusRow.nature === "music" ? null : (
            <StageRhythm
              sample={focusRow}
              playingKey={playing === focusRow.id ? playingVer : null}
              file={(version, sound) => audioFile(focusRow.name, prepareSample(focusRow, version, { ...stageOpts(focusRow.id), sound }))}
              onAudition={(version, sound) => void audition(focusRow, version, { ...stageOpts(focusRow.id), sound })}
            />
          )}
          <StageInfo
            sample={focusRow}
            onEdit={(fields, label) => void edit([focusRow.id], fields, label)}
            onOpen={(id) => void navigate({ page: "library", id })}
            onOpenStep={(st, assetId) => {
              void navigate({ page: "sources", sourceId: focusRow.source_id, assetId: assetId ?? undefined, a: st.sourceStart, b: st.sourceEnd, highlight: focusRow.id });
            }}
            extra={
              <div className={s.field}>
                <span className={s.fieldLabel}>{t("info.picture")}</span>
                <Button size="sm" variant="flat" onPress={() => setVisualFor({ ownerType: "sample", id: focusRow.id, name: focusRow.name })} data-testid="stage-visual">
                  {t("visual.menu")}
                </Button>
              </div>
            }
          />
        </>
      ) : (
        <EmptyState title={t("library.pickHint")} size="inline" />
      )}
    </section>
  );
}
