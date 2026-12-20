import { Play, Trash2 } from "lucide-react";
import { useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { call, CoreFailure, useCoreEvent } from "../api/core";
import type {
  VoiceLibraryComponent, VoiceLibraryEdit, VoiceLibraryPartRef, VoiceLibraryRender,
  VoiceLibraryTake, VoiceRegion, VoiceTiming,
} from "../api/types";
import { ActionList } from "../components/ActionList";
import { Button } from "../components/Button";
import { Callout, Disclosure, Segmented } from "../components/Controls";
import { NumberField, Select, TextField } from "../components/Fields";
import { errorText, t } from "../i18n";
import { stopAudition, useAudition } from "../state/audition";
import { defined, label, MARK_NAMES, MARK_STEP, marks, notes, report, runDetails, useDraft } from "./voiceLibrary";
import { sourceOption } from "./ScopeFields";
import { prepareVoice, useVoiceDrag, VoiceDrag } from "./VoiceDrag";
import { playVoice } from "./VoiceRecordingWave";
import { UsageFields, type UsageFilter } from "./VoiceRegions";
import s from "./VoiceLibrary.module.css";

type Part = VoiceLibraryPartRef;
export type Recipe = { parts: Part[]; timing?: VoiceTiming | null; template?: string[] };
type Donor = VoiceLibraryComponent & { source: string; id: string; region?: VoiceRegion; issue?: string };
type Edit = Omit<VoiceLibraryEdit, "roleId" | "key" | "version">;

function reference(key: string, take: VoiceLibraryTake, regionId?: string): Part {
  return defined({ key, takeId: take.id, revision: take.revision, regionId });
}

function initialRecipe(cell: string, take: VoiceLibraryTake | null, head?: { take: VoiceLibraryTake; id: string }): Recipe {
  if (head) return {
    parts: [reference(cell, head.take, head.id)],
    timing: { part: 0, takeId: head.take.id }, template: [cell, cell.split(".").at(-1)!],
  };
  if (!take) return { parts: [] };
  return {
    parts: take.parts.map((p, part) => defined({
      key: p.key, takeId: p.takeId, revision: p.revision, regionId: p.regionId,
      snapshot: { takeId: take.id, revision: take.revision, part },
      gainDb: p.gainDb, joinMs: p.joinMs, marks: marks(p.raw),
    })),
    ...(take.timing && { timing: take.timing }),
  };
}

function donorsFor(components: VoiceLibraryComponent[], sources: Map<string, string>) {
  return components.flatMap(({ key, take }): Donor[] => {
    const base = { id: take.id, key, take, source: sources.get(take.raw!.sourceId) ?? take.raw!.sourceId.slice(0, 8), issue: take.stale ? t("voices.stale") : undefined };
    return [base, ...(take.regions ?? []).map((region) => ({
      ...base, id: take.id + "/" + region.id, region,
      issue: base.issue ?? (!take.regionMarks?.[region.id] ? t("voices.invalidRegion") : undefined),
    }))];
  });
}

function brief({ take, key, region, source }: Donor) {
  const raw = take.raw!;
  const range = region ?? raw;
  return [label(key), t(`voices.use.${region?.use ?? "whole"}`), region?.vowel,
    t("voices.duration", { ms: Math.round(1000 * (range.end - range.start)) }),
    region && `${range.start.toFixed(3)}–${range.end.toFixed(3)}s`,
    source, raw.name === raw.assetId ? "" : raw.name, raw.sourceStart.toFixed(3) + "s", "#" + take.id.slice(0, 7),
  ].filter(Boolean).join(" · ");
}

function AssemblyWave({ render, seam, parts }: { render: VoiceLibraryRender; seam: number; parts: Part[] }) {
  const { tracks, frames, rate, beat, fixed } = render;
  if (!tracks?.length) return null;
  const left = tracks[seam - 1]!, right = tracks[seam]!;
  const overlap = left.offset + left.frames - right.offset;
  const x = (frame: number) => frame * 1000 / frames;
  const height = tracks.length * 52;
  const center = x(right.offset + overlap / 2);
  return <div className={s.mix} data-testid="voice-mix">
    <div className={s.summary}>
      <b>{t("voices.mixMarks", { beat: (beat * 1000).toFixed(1), fixed: (fixed * 1000).toFixed(1) })}</b>
      <span>{t("voices.mixSpan", { total: (1000 * frames / rate).toFixed(1), overlap: (overlap * 1000 / rate).toFixed(1) })}</span>
    </div>
    <svg viewBox={`0 0 1000 ${height}`} preserveAspectRatio="none" width="100%" height={height} role="img" aria-label={t("voices.mixWave")}>
      {tracks.map(({ peaks, offset, frames: length }, i) => {
        const y = 52 * i + 26;
        const color = i % 2 ? "var(--ok)" : "var(--accent2)";
        const path = peaks.map((peak, j) => {
          const h = Math.min(1, peak) * 21;
          return `M${x(offset + length * (j + 0.5) / peaks.length).toFixed(2)} ${(y - h).toFixed(2)}v${(2 * h).toFixed(2)}`;
        }).join("");
        return <g key={i}>
          <title>{i + 1} · {label(parts[i]!.key)}</title>
          <rect x={x(offset)} y={y-23} width={x(length)} height="46" fill={color} fillOpacity=".09" stroke={color} strokeOpacity=".65" />
          <path d={path} stroke={color} strokeWidth={Math.max(1, x(length) / peaks.length)} />
        </g>;
      })}
      <rect x={x(right.offset)} width={x(overlap)} height={height} fill="var(--gold)" opacity=".24" />
      <path d={`M${center} 0V${height}`} stroke="var(--gold)" strokeDasharray="5 3" strokeWidth="2" />
      <path d={`M${x(rate * fixed)} 0V${height}`} stroke="var(--text)" strokeDasharray="3 4" strokeWidth="2" />
      <path d={`M${x(rate * beat)} 0V${height}`} stroke="var(--text)" strokeWidth="3" />
    </svg>
    <small>{t("voices.mixLegend")}</small>
  </div>;
}

export function AssemblyEditor({ roleId, cell, page, take, head, disabled, edit }: {
  roleId: string; cell: string; page: string; take: VoiceLibraryTake | null; disabled: boolean;
  head?: { take: VoiceLibraryTake; id: string }; edit: (p: Edit) => Promise<boolean>;
}) {
  const id = take?.id ?? (head ? head.take.id + "." + head.id : "new");
  const draft = useDraft<Recipe>(`${page}.assembly.${id}`, String(take?.revision ?? head?.take.revision ?? 0), initialRecipe(cell, take, head));
  const recipe = draft.value;
  const { parts, timing, template } = recipe;
  const [components, setComponents] = useState<VoiceLibraryComponent[]>([]);
  const [reload, refresh] = useState(0);
  const [sources, setSources] = useState(new Map<string, string>());
  useEffect(() => {
    let current = true;
    void call("sources.list").then((rows) => {
      if (current) setSources(new Map(rows.map((r) => [r.id, sourceOption(r).label])));
    }, report);
    return () => { current = false; };
  }, []);
  const [selected, select] = useState("");
  const [query, search] = useState("");
  const [filter, setFilter] = useState<UsageFilter>({});
  const [slot, setSlot] = useState<number | null>(null);
  const [join, setJoin] = useState(1);
  const [previous, remember] = useState<Recipe>();
  const [listened, setListened] = useState<Recipe>();
  const [preview, setPreview] = useState<{ recipe: Recipe; render?: VoiceLibraryRender; error?: string }>();
  const serial = useRef(0);
  const playing = useAudition((st) => st.current?.request.target.kind === "voiceLibrary" && st.current.request.target.id === id);
  const ref = { roleId, key: cell };
  const name = label(cell);
  const seam = Math.max(1, Math.min(join, parts.length - 1));
  const anchor = timing === null ? -1 : timing?.part ?? parts.length - 1;
  const conflict = timing === null || (!!timing && parts[anchor]?.takeId !== timing.takeId);
  const ready = draft.ready && parts.length >= 2 && !conflict;
  const request = (r: Recipe) => ({ ...ref, parts: r.parts, ...(r.timing && { timing: r.timing }) });
  const stop = () => {
    serial.current++;
    const active = useAudition.getState().current?.request.target;
    if (active?.kind === "voiceLibrary" && active.id === id) stopAudition();
  };
  useEffect(() => () => stop(), [id]);
  useCoreEvent("voiceLibrary.changed", (e) => {
    if ((e as { id: string }).id === roleId) refresh((n) => n + 1);
  });
  useEffect(() => {
    let current = true;
    void call("voiceLibrary.components", { id: roleId }).then((rows) => { if (current) setComponents(rows); }, report);
    return () => { current = false; };
  }, [roleId, reload]);
  useEffect(() => {
    if (!ready) return;
    let current = true;
    const timer = setTimeout(() => {
      void call("voiceLibrary.audition", { ...request(recipe), waveform: true }).then(({ render }) => {
        if (current && render) setPreview({ recipe, render });
      }, (e) => {
        if (current) setPreview({ recipe, error: e instanceof CoreFailure ? errorText(e.wire) : String(e) });
      });
    }, 130);
    return () => { current = false; clearTimeout(timer); };
  }, [recipe, ready, reload]);
  const render = preview?.recipe === recipe ? preview.render : undefined;
  const drags = useVoiceDrag();
  const clip = render && !take?.stale ? request(recipe) : null;
  useImperativeHandle(drags.editor, () => ({ id, key: cell, revision: take?.revision, recording: clip }));
  const error = preview?.recipe === recipe ? preview.error : undefined;
  const update = (next: Recipe) => {
    stop();
    setListened(undefined);
    setPreview(undefined);
    if (render) remember(recipe);
    draft.save(defined(next));
  };
  const change = (index: number, patch: Partial<Part>) => update({
    ...recipe, parts: parts.map((p, i) => i === index ? { ...p, ...patch } : p),
  });
  const listen = async (r: Recipe, options: { solo?: number; mode?: "loop"; seam?: number } = {}) => {
    const seq = ++serial.current;
    const ok = await playVoice({ ...request(r), ...options }, id, name);
    if (ok && seq === serial.current && r === recipe && options.solo == null && !options.mode) setListened(r);
  };
  const save = (copy: boolean) => {
    if (listened !== recipe || !render || disabled) return;
    void edit({ op: copy || !take ? "assemble" : "revise", ...(!copy && take && { takeId: take.id }),
      parts, ...(timing && { timing }) }).then((ok) => { if (ok) draft.clear(); });
  };

  const donors = useMemo(() => donorsFor(components, sources), [components, sources]);
  const [front, target] = cell.includes(">") ? cell.split(">") as [string, string] : ["", cell];
  const phones = target.split(".");
  const templates = [
    ...(front ? [[front, target], ...(phones.length > 1 ? [[`${front}>${phones[0]}`, phones.slice(1).join(".")]] : [])] : []),
    ...(phones.length > 2 && !front ? [[phones.slice(0, -1).join("."), phones.at(-1)!]] : []),
    ...(phones.length > 1 ? [[...(front ? [front] : []), ...phones]] : []),
  ].filter((row) => row.every((k) => components.some((c) => c.key === k && !c.take.stale)));
  const at = Math.min(slot ?? parts.length, parts.length, 7);
  const wanted = template?.[at];
  const visible = donors.filter((d) => {
    const r = d.region;
    if (wanted && !(head && at === 1 ? (!r && d.key === wanted) || (r?.use === "vowel" && r.vowel === wanted)
      : d.key === wanted && (head && at === 0 ? r?.use === "head" : !r))) return false;
    if (filter.use && (r?.use ?? "whole") !== filter.use) return false;
    if (filter.vowel && (r?.vowel ?? d.key.split(/[.>]/).at(-1)) !== filter.vowel) return false;
    if (filter.whole && (d.take.whole ?? "unknown") !== filter.whole) return false;
    return !query || (brief(d) + " " + d.key + " " + d.id + " " + d.take.raw!.sourceId).toLowerCase().includes(query.toLowerCase());
  });
  const candidate = visible.find((d) => d.id === selected);
  const reset = () => { select(""); setFilter({}); search(""); };
  const pick = (d: Donor) => {
    select(d.id);
    if (!d.issue) void playVoice(defined({ roleId, key: d.key, takeId: d.take.id, revision: d.take.revision, regionId: d.region?.id }), id, brief(d));
  };
  const apply = (d: Donor) => {
    const prior = parts[at];
    const part = defined({ ...reference(d.key, d.take, d.region?.id), joinMs: prior?.joinMs ?? (at ? 5 : 0), gainDb: prior?.gainDb });
    const next = [...parts];
    next[at] = part;
    const replacingAnchor = prior && timing && anchor === at && (prior.takeId !== part.takeId ||
      prior.regionId !== part.regionId || prior.revision !== part.revision);
    const sameHead = head && d.region?.use === "head" && d.key === cell && at === 0;
    update({ ...recipe, parts: next, timing: replacingAnchor ? (sameHead ? { part: 0, takeId: part.takeId } : null) : timing });
    if (prior || (wanted && !template?.[at + 1])) setSlot(at);
    else reset();
  };
  const remove = (i: number) => {
    const next = parts.filter((_, j) => i !== j);
    update({ parts: next, timing: timing && (i === anchor ? null : { ...timing, part: anchor - Number(i < anchor) }) });
    setSlot(null);
    reset();
  };
  const chooseTiming = (part: number) => update({ ...recipe, timing: { part, takeId: parts[part]!.takeId } });
  const shift = (patch: Partial<VoiceTiming>) => update({ ...recipe, timing: { part: anchor, takeId: parts[anchor]!.takeId, ...timing, ...patch } });
  return <section className={s.panel} aria-label={t("voices.compose")} data-testid="voice-assembly">
    <div className={s.actions}>
      <h3>{t(head ? "voices.headTemplate" : "voices.compose")} · {name}</h3>
      {!parts.length && templates.map((row) => <Button size="sm" key={row.join("+")} onPress={() => {
        reset(); update({ parts: [], template: row });
      }}>{row.map(label).join(" + ")}</Button>)}
      {template && <Button size="sm" variant="flat" onPress={() => {
        reset(); update({ ...recipe, template: undefined });
      }}>{t("voices.freeChoice")}</Button>}
    </div>
    {render && <AssemblyWave render={render} parts={parts} seam={seam} />}
    {error && <Callout tone="warn">{error} · {t("voices.checkRecipe")}</Callout>}
    {conflict && <Callout tone="warn">{t("voices.anchorLost")}</Callout>}
    {parts.length >= 2 && <>
      <div className={s.actions}>
        <Button size="sm" icon={<Play />} isDisabled={!render} onPress={() => void listen(recipe)}
          data-testid="voice-library-play-assembly">{t("voices.listenMix")}</Button>
        <VoiceDrag testId="voice-mix-drag" draft={!take || JSON.stringify(recipe) !== JSON.stringify(initialRecipe(cell, take))}
          prepare={prepareVoice(clip)} />
        {parts.length > 2 && <Select label={t("voices.seam")} testId="voice-seam" value={String(seam)}
          options={parts.slice(1).map((_, i) => ({ id: String(i + 1), label: `${t("voices.seam")} ${i+1}–${i+2}` }))}
          onChange={(k) => { stop(); setJoin(Number(k)); }} />}
        <Button size="sm" data-testid="voice-loop" isDisabled={!render} onPress={() => void listen(recipe, { mode: "loop", seam })}>{t("voices.loopJoin")}</Button>
        {playing && <Button size="sm" onPress={stop}>{t("voices.stop")}</Button>}
        {previous && <Button size="sm" onPress={() => void listen(previous)}>{t("voices.listenPrevious")}</Button>}
        {previous && <Button size="sm" onPress={() => { update(previous); setSlot(null); }}>{t("voices.swapPrevious")}</Button>}
        <Button size="sm" variant="primary" isDisabled={!render || disabled || listened !== recipe} data-testid="voice-library-save-assembly" onPress={() => save(false)}>
          {t(take ? "voices.saveRecording" : "voices.retainAssembly")}</Button>
        {take && <Button size="sm" isDisabled={!render || disabled || listened !== recipe} data-testid="voice-copy-assembly" onPress={() => save(true)}>{t("voices.saveCopy")}</Button>}
      </div>
      <small>{t("voices.listenFirst")}</small>
    </>}
    {parts.length > 0 && <div className={s.fields}>
      <label>{t("voices.anchor")}<Select label={t("voices.anchor")} value={conflict ? "" : String(anchor)}
        testId="voice-anchor" onChange={(k) => { if (k) chooseTiming(Number(k)); }}
        options={[...(conflict ? [{ id: "", label: t("voices.chooseComponent") }] : []),
          ...parts.map((p, i) => ({ id: String(i), label: `${i+1} · ${label(p.key)}` }))]} /></label>
      {!conflict && (["beatMs", "fixedMs"] as const).map((k) => <label key={k}>{t(`voices.${k}`)}
        <NumberField label={t(`voices.${k}`)} value={timing?.[k] ?? 0} step={1} onChange={(n) => shift({ [k]: n })} /></label>)}
    </div>}
    {parts.map((part, i) => {
      const snapshot = part.snapshot && take?.parts[part.snapshot.part];
      const donor = donors.find((d) => d.take.id === part.takeId && d.take.revision === part.revision && d.region?.id === part.regionId);
      const raw = snapshot?.raw ?? donor?.take.raw;
      const region = snapshot?.region ?? donor?.region;
      const base = raw && marks(raw, !snapshot && region ? donor?.take.regionMarks?.[region.id] : undefined);
      const cut = base && marks(base, part.marks);
      return <div className={s.part} key={i} data-testid="voice-part">
        <div className={s.actions}>
          <b data-user-data>{i+1} · {label(part.key)} · {t(`voices.use.${region?.use ?? "whole"}`)} {region?.vowel} · {raw && (sources.get(raw.sourceId) ?? raw.sourceId.slice(0, 8))} {raw && raw.name !== raw.assetId && raw.name}</b>
          <small>#{part.takeId.slice(0, 7)} · r{part.revision} · {raw?.sourceStart.toFixed(3)}s</small>
          <Button size="sm" isDisabled={!render} onPress={() => void listen(recipe, { solo: i })}>{t("voices.solo")}</Button>
          <Button size="sm" aria-pressed={slot === i} onPress={() => { setSlot(i); reset(); }}>{t("voices.replace")}</Button>
          <Button size="sm" variant="flat" aria-label={t("voices.remove")} icon={<Trash2 />} isDisabled={disabled} onPress={() => remove(i)} />
        </div>
        {!snapshot && (!donor || donor.issue) && <small className={s.issue}>{donor?.issue ?? t("voices.donorChanged")}</small>}
        {region?.use === "head" && part.key !== cell && <small className={s.issue}>{t("voices.borrowHead", { key: label(part.key) })}</small>}
        <div className={s.fields}>
          {raw && cut && MARK_NAMES.map((side) => <label key={side}>{t(`voices.mark.${side}`)}<NumberField
            value={cut[side]} minValue={region?.start ?? (snapshot ? Math.min(raw.start, raw.contextStart) : raw.start)}
            maxValue={region?.end ?? (snapshot ? Math.max(raw.end, raw.contextEnd) : raw.end)}
            step={MARK_STEP} label={t(`voices.mark.${side}`)} isDisabled={disabled}
            onChange={(n) => {
              const next = marks(cut, { [side]: n });
              if (next.end - next.start >= MARK_STEP) change(i, { marks: next });
            }} /></label>)}
          <label>{t("voices.gain")}<NumberField value={part.gainDb ?? 0} minValue={-24} maxValue={24} step={0.5}
            label={t("voices.gain")} isDisabled={disabled} onChange={(gainDb) => change(i, { gainDb })} /></label>
          {i > 0 && <label>{t("voices.join")}<NumberField value={part.joinMs ?? 0} minValue={0} maxValue={100}
            label={t("voices.join")} isDisabled={disabled} onChange={(joinMs) => change(i, { joinMs })} /></label>}
        </div>
      </div>;
    })}
    <div className={s.part}>
      <Segmented label={t("voices.component")} value={String(at)} onChange={(k) => {
        setSlot(Number(k) === parts.length ? null : Number(k)); reset();
      }} wrap options={[...parts.map((p, i) => ({ id: String(i), label: `${t("voices.replace")} ${i+1} · ${label(p.key)}` })),
        ...(parts.length < 8 ? [{ id: String(parts.length), label: t("voices.addPart") }] : [])]} />
      {wanted && <small>{t("voices.wanted", { key: label(wanted) })}</small>}
      <div className={s.actions}>
        <TextField value={query} label={t("voices.findDonor")} onChange={search} placeholder={t("voices.findDonor")} testId="voice-donor-search" />
        <Button size="sm" variant="primary" data-testid="voice-use-donor" isDisabled={!candidate || !!candidate.issue || at >= 8 || disabled || !draft.ready}
          onPress={() => { if (candidate) apply(candidate); }}>{t("voices.useDonor", { n: at + 1 })}</Button>
      </div>
      <Disclosure title={t("voices.donorFilters")}><UsageFields value={filter} change={setFilter} /></Disclosure>
      <small>{t("voices.donorHint", { n: visible.length })}</small>
      <div className={s.donors}>
        <ActionList label={t("voices.component")} items={visible} textValue={brief} current={selected}
          rowTestId="voice-donor" testId="voice-library-component" empty={<small>{t(components.length ? "voices.noMatch" : "voices.needComponents")}</small>}
          onPress={(k) => { const d = visible.find((x) => x.id === k); if (d) pick(d); }}
          render={(d) => {
            const raw = d.take.raw!;
            return <div className={s.donor} data-user-data>
              <strong>{brief(d)}</strong>
              <small>{[t(`voices.whole.${d.take.whole ?? "unknown"}`), t("voices.wholeEvidence"),
                raw.midi == null ? t("voices.unknownPitch") : notes(raw.midi), runDetails(raw.voicedRun, raw.onset)].filter(Boolean).join(" · ")}</small>
              {d.issue && <small className={s.issue}>{d.issue}</small>}
            </div>;
          }} />
      </div>
    </div>
  </section>;
}
