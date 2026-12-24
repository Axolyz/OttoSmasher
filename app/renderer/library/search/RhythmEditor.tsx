import { Minus, Plus, Play, Square, Redo2, Undo2, Trash2, CopyPlus } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { call, showFailure } from "../../api/core";
import { Button } from "../../components/Button";
import { Checkbox } from "../../components/Controls";
import { NumberField, Select } from "../../components/Fields";
import { t } from "../../i18n";
import { blockLabel, freshId, SpeechInspector, speechProblem, type SBlock, type SpeechDraft } from "./SpeechComposer";
import s from "./Search.module.css";

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const left = (bs: SBlock[]) => Math.min(...bs.map(b => b.a));
const right = (bs: SBlock[]) => Math.max(...bs.map(b => b.b));
const digits = (v: number) => String(+v.toFixed(6));
const time = (ms: number) => {
  const n = Math.round(ms);
  return Math.floor(n / 60000) + ":" + String(Math.floor(n / 1000) % 60).padStart(2, "0") + "." + String(n % 1000).padStart(3, "0");
};
const presets = [1, 2, 3, 4, 6, 8, 12, 16];
type Frame = Pick<SpeechDraft, "blocks" | "length">;
type Drag = { update: (beat: number) => SBlock[] | null; finish: (blocks: SBlock[]) => void };

// 使用采样详情已有的起音提示音。声音和游标共用音频时钟，编辑和收起面板都中止播放。
function usePreview(d: SpeechDraft, bpm: number | null, loop: boolean, cursor: React.RefObject<HTMLDivElement | null>) {
  const [playing, play] = useState(false);
  useEffect(() => {
    if (!playing || !bpm) return;
    const tempo = bpm;
    const ctx = new AudioContext();
    let disposed = false, raf = 0;
    async function start() {
      const [, cue] = await Promise.all([ctx.resume(), call("rhythm.click", {})]);
      if (disposed) return;
      const frames = cue.sampleRate * 60 / tempo;
      const buffer = ctx.createBuffer(1, Math.round(frames * d.length), cue.sampleRate);
      const data = buffer.getChannelData(0);
      for (const block of d.blocks) {
        const at = Math.round(frames * block.a);
        for (let i = 0; i < cue.samples.length && at + i < data.length; i++) data[at+i] = data[at+i]! + cue.samples[i]!;
      }
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.loop = loop;
      node.connect(ctx.destination);
      node.onended = () => { if (!disposed) play(false); };
      const t0 = ctx.currentTime;
      node.start(t0);
      const tick = () => {
        if (disposed || !cursor.current) return;
        cursor.current.style.left = ((ctx.currentTime - t0) % buffer.duration) / buffer.duration * 100 + "%";
        raf = requestAnimationFrame(tick);
      };
      tick();
    }
    void start().catch(e => { if (!disposed) { play(false); showFailure(e); } });
    return () => { disposed = true; cancelAnimationFrame(raf); void ctx.close(); };
  }, [playing, bpm, d.blocks, d.length, loop, cursor]);
  useEffect(() => play(false), [d.blocks, d.length, bpm]);
  return { playing, play };
}

export function RhythmEditor({ d, set, bpm }: { d: SpeechDraft; set: (d: SpeechDraft) => void; bpm: number | null }) {
  const [ids, select] = useState<number[]>([]);
  const [loop, setLoop] = useState(false);
  const [split, setSplit] = useState(2);
  const [zoom, setZoom] = useState(140);
  const [box, marquee] = useState<[number, number] | null>(null);
  const [ghost, preview] = useState<SBlock[] | null>(null);
  const [caret, seek] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const roll = useRef<HTMLDivElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const undo = useRef<Frame[]>([]), redo = useRef<Frame[]>([]);
  const clipboard = useRef<SBlock[]>([]);
  const anchor = useRef<{ beat: number; x: number } | null>(null);
  const { playing, play } = usePreview(d, bpm, loop, cursor);
  const chosen = d.blocks.filter(b => ids.includes(b.id));
  const display = [...(ghost ?? d.blocks)].sort((a,b) => a.a-b.a);
  const snap = (x: number) => Math.round(x * d.divisions) / d.divisions;
  const cell = 1 / d.divisions;
  const beatMs = bpm ? 60000 / bpm : null;
  const pos = (a: number) => {
    const whole = Math.floor(a + 1e-9);
    return Math.floor(whole / d.meter) + 1 + "." + (whole % d.meter + 1) +
      (a - whole > 1e-9 ? " + " + digits(a - whole) : "");
  };
  function commit(next: Frame, selection = ids) {
    undo.current.push({ blocks: d.blocks, length: d.length });
    if (undo.current.length > 100) undo.current.shift();
    redo.current = [];
    select(selection);
    set({ ...d, blocks: [...next.blocks].sort((a, b) => a.a - b.a), length: next.length });
  }
  function history(back: boolean) {
    const frame = (back ? undo : redo).current.pop();
    if (!frame) return;
    (back ? redo : undo).current.push({ blocks: d.blocks, length: d.length });
    set({ ...d, ...frame });
    select([]);
  }
  function replace(parts: SBlock[], keep = false) {
    const blocks = [...(keep ? d.blocks : d.blocks.filter(b => !ids.includes(b.id))), ...parts];
    const length = Math.max(d.length, Math.ceil(right(parts) - 1e-9));
    if (length > 64 || blocks.length > 64) return;
    commit({ blocks, length }, parts.map(b => b.id));
    if (parts.length) seek(right(parts));
  }
  function paste(parts: SBlock[], at: number) {
    if (!parts.length) return;
    const delta = at - left(parts);
    replace(parts.map(b => ({ ...b, id: freshId(), a: b.a + delta, b: b.b + delta })), true);
  }
  function transform(parts: SBlock[], origin: number, ratio: number) {
    return parts.map(b => ({ ...b, a: origin + (b.a-origin)*ratio, b: origin + (b.b-origin)*ratio }));
  }
  function divide() {
    replace(chosen.flatMap(b => Array.from({ length: split }, (_, i) => ({
      ...b, id: freshId(), a: b.a+(b.b-b.a)*i/split, b: b.a+(b.b-b.a)*(i+1)/split,
    }))));
  }
  function key(e: React.KeyboardEvent) {
    if (drag.current || (e.target as HTMLElement).closest("input,textarea,[contenteditable=true]")) return;
    if (e.target !== scroller.current && !(e.metaKey || e.ctrlKey)) return;
    const k = e.key.toLowerCase();
    if (e.metaKey || e.ctrlKey) {
      if (k === "a") select(d.blocks.map(b => b.id));
      else if (k === "z" || k === "y") history(k === "z" && !e.shiftKey);
      else if (k === "c" || k === "x") {
        clipboard.current = chosen;
        if (chosen.length) { seek(right(chosen)); if (k === "x") replace([]); }
      } else if (k === "v") paste(clipboard.current, caret);
      else if (k === "d") paste(chosen, right(chosen));
      else return;
    } else if (k === "delete" || k === "backspace") { if (chosen.length) replace([]); }
    else if (k === " " && e.target === scroller.current && bpm && !speechProblem(d)) play(!playing);
    else if (k === "escape" && ids.length) select([]);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  function zoomAt(factor: number, x = 0) {
    if (drag.current || !scroller.current) return;
    const next = clamp(zoom * factor, 40, 4096);
    if (next === zoom) return;
    anchor.current = { beat: (scroller.current.scrollLeft + x) / zoom, x };
    setZoom(next);
  }
  useLayoutEffect(() => {
    if (anchor.current && scroller.current) scroller.current.scrollLeft = anchor.current.beat * zoom - anchor.current.x;
    anchor.current = null;
  }, [zoom]);
  useEffect(() => {
    const el = scroller.current!;
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        e.preventDefault();
        zoomAt(Math.exp(-e.deltaY * .005), e.clientX - el.getBoundingClientRect().left);
      }
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });

  const beatAt = (x: number) => clamp((x - roll.current!.getBoundingClientRect().left) / zoom, 0, d.length);
  function down(e: React.PointerEvent<HTMLDivElement>) {
    if (drag.current || (e.button !== 0 && e.button !== 2)) return;
    e.preventDefault();
    scroller.current!.focus({ preventScroll: true });
    const x = beatAt(e.clientX);
    const target = e.target as HTMLElement;
    const block = d.blocks.find(b => b.id === Number(target.closest<HTMLElement>("[data-note]")?.dataset.note));
    if (target.closest("[data-ruler]")) { seek(Math.min(d.length,snap(x))); select([]); return; }
    play(false);
    e.currentTarget.setPointerCapture(e.pointerId);
    let selection: number[] = [];
    const finish = (blocks: SBlock[]) => {
      if (blocks !== d.blocks) commit({ blocks, length: d.length }, selection);
    };
    if (e.button === 2) {
      let lo = x, hi = x;
      select([]);
      drag.current = { update: v => {
        lo = Math.min(lo, v); hi = Math.max(hi, v);
        return d.blocks.filter(b => b.a > hi || b.b <= lo);
      }, finish };
    } else if (block && e.shiftKey) {
      select(ids.includes(block.id) ? ids.filter(i => i !== block.id) : [...ids, block.id]);
      return;
    } else if (!block && e.shiftKey) {
      drag.current = { update: v => {
        const a = Math.min(x,v), b = Math.max(x,v);
        marquee([a,b]); select(d.blocks.filter(note => note.b > a && note.a <= b).map(note => note.id));
        return null;
      }, finish };
    } else if (!block) {
      if (d.blocks.length >= 64) return;
      const a = Math.max(0, Math.min(d.length-cell, Math.floor(x*d.divisions)/d.divisions));
      const id = freshId();
      selection = [id];
      drag.current = { update: v => [...d.blocks, { id, a: Math.min(a,snap(v)), b: Math.min(d.length,Math.max(a+cell,snap(v))), c: {} }], finish };
    } else {
      let group = ids.includes(block.id) ? chosen : [block];
      const edge = target.dataset.edge;
      // 同一选区的外缘改变整组跨度，内缘只裁切自身。
      if (group.length > 1 && ((edge === "a" && block.a !== left(group)) || (edge === "b" && block.b !== right(group)))) {
        group = [block];
      }
      const copy = e.altKey && !edge;
      if (copy && d.blocks.length + group.length > 64) return;
      const parts = copy ? group.map(b => ({ ...b, id: freshId() })) : group;
      selection = parts.map(b => b.id);
      const rest = d.blocks.filter(b => !selection.includes(b.id));
      const a = left(parts), b = right(parts);
      drag.current = { update: v => {
        if (Math.abs(v-x)*zoom < 2) return d.blocks;
        const delta = v-x;
        if (edge) {
          const start = edge === "a";
          const pivot = start ? b : a;
          const end = clamp(snap((start ? a : b)+delta), 0, d.length);
          const ratio = (end-pivot)/((start ? a : b)-pivot);
          return ratio > 0 ? [...rest, ...transform(parts, pivot, ratio)] : d.blocks;
        }
        const shift = clamp(snap(block.a+delta)-block.a,-a,d.length-b);
        return [...rest, ...parts.map(p => ({ ...p, a: p.a+shift, b: p.b+shift }))];
      }, finish };
    }
    if (selection.length) select(selection);
    preview(drag.current.update(x));
  }
  function end(e: React.PointerEvent, cancelled = false) {
    if (!drag.current) return;
    if (!cancelled) {
      const next = drag.current.update(beatAt(e.clientX));
      if (next) drag.current.finish(next);
    }
    preview(null); marquee(null); drag.current = null;
  }

  const marks = [];
  const step = Math.ceil(70 / zoom);
  for (let k = 0; k < d.length; k++) {
    const bar = k % d.meter === 0;
    const label = bar || ((k % d.meter) % step === 0 && d.meter - k % d.meter >= step);
    marks.push(<div key={k} className={s.gl} data-bar={bar || undefined} style={{ left: k * zoom }}>
      {label && <div className={s.bn}><span>{pos(k)}</span>{beatMs && <small>{time(k*beatMs)}</small>}</div>}
    </div>);
  }
  const picked = display.filter(b => ids.includes(b.id));
  const count = chosen.length;
  const preset = presets.includes(d.divisions);
  const label = (v: number) => v % 3 === 0 ? "1/" + v/3*8 + " T" : "1/" + v*4;
  const canAdd = count > 0 && d.blocks.length + count <= 64 && 2*right(chosen)-left(chosen) <= 64;
  return <>
    <div className={s.row}>
      <span className={s.muted}>{t("search.speech.meter")}</span>
      <NumberField label={t("search.speech.meter")} value={d.meter} step={1} minValue={1} onChange={meter => set({ ...d, meter })} />
      <span className={s.muted}>/ 4</span>
      <span className={s.muted}>{t("search.speech.divisions")}</span>
      <NumberField label={t("search.speech.divisions")} value={d.divisions} step={1} minValue={1} onChange={divisions => set({ ...d, divisions })} />
      <Select label={t("search.speech.grid")} value={String(d.divisions)}
        options={(preset ? presets : [...presets, d.divisions]).map(v => ({ id: String(v), label: presets.includes(v) ? label(v) : "1/" + v*4 }))}
        onChange={v => set({ ...d, divisions: Number(v) })} />
      <span className={s.muted} data-testid="cell-ms">{beatMs && t("search.speech.cellMs", { ms: +(beatMs * cell).toFixed(3) })}</span>
      <span className={s.grow} />
      <span className={s.muted}>{t("search.speech.length")}</span>
      <NumberField label={t("search.speech.length")} value={d.length} step={.5} minValue={.5} maxValue={64}
        onChange={length => commit({ length, blocks: d.blocks })} />
      <Button size="sm" variant="flat" icon={<Minus />} aria-label={t("search.speech.zoomOut")} onPress={() => zoomAt(.8)} />
      <Button size="sm" variant="flat" icon={<Plus />} aria-label={t("search.speech.zoomIn")} onPress={() => zoomAt(1.25)} />
    </div>
    <div className={s.cv} onKeyDown={key}>
      <div className={s.editor}>
        <div className={s.row}>
          <Button size="sm" icon={playing ? <Square /> : <Play />} data-testid="rhythm-preview"
            isDisabled={!bpm || !!speechProblem(d)} onPress={() => play(!playing)}
            title={t(!bpm ? "search.speech.needBpm" : playing ? "search.speech.stop" : "search.speech.preview")} />
          <Checkbox label={t("search.speech.loop")} isSelected={loop} onChange={setLoop}>{t("search.speech.loop")}</Checkbox>
          <Button size="sm" variant="flat" icon={<Undo2 />} aria-label={t("search.speech.undo")} isDisabled={!undo.current.length} onPress={() => history(true)} />
          <Button size="sm" variant="flat" icon={<Redo2 />} aria-label={t("search.speech.redo")} isDisabled={!redo.current.length} onPress={() => history(false)} />
          <Button size="sm" variant="flat" icon={<CopyPlus />} aria-label={t("search.duplicate")} isDisabled={!canAdd} onPress={() => paste(chosen,right(chosen))} />
          <Button size="sm" variant="flat" icon={<Trash2 />} aria-label={t("search.delete")} isDisabled={!count} onPress={() => replace([])} />
          <Button size="sm" variant="flat" isDisabled={!count} onPress={() => replace(transform(chosen,left(chosen),.5))}>0.5×</Button>
          <Button size="sm" variant="flat" isDisabled={!count || 2*right(chosen)-left(chosen)>64} onPress={() => replace(transform(chosen,left(chosen),2))}>2×</Button>
          <NumberField value={split} minValue={2} maxValue={64} step={1} label={t("search.speech.split")} onChange={setSplit} />
          <Button size="sm" data-testid="rhythm-split" isDisabled={!count || d.blocks.length+count*(split-1)>64} onPress={divide}>{t("search.speech.split")}</Button>
          <span className={s.grow} />
          <Button size="sm" variant="flat" isDisabled={!d.blocks.length} onPress={() => commit({blocks: [],length:d.length},[])}>{t("search.speech.clear")}</Button>
        </div>
        <div className={s.canvas} ref={scroller} tabIndex={0} data-testid="speech-canvas">
          <div className={s.roll} ref={roll} data-testid="speech-roll" style={{ width: d.length * zoom }}
            onPointerDown={down} onPointerMove={e => { if (drag.current) preview(drag.current.update(beatAt(e.clientX))); }}
            onPointerUp={e => end(e)} onPointerCancel={e => end(e,true)} onContextMenu={e => e.preventDefault()}>
            <div className={s.ruler} data-ruler />
            {zoom * cell >= 5 && <div className={s.subgrid} style={{ backgroundSize: zoom * cell + "px 100%" }} />}
            {marks}
            {display.map((b,i) => <div key={b.id} className={s.blk} data-note={b.id} data-testid="speech-block"
              data-sel={ids.includes(b.id) || undefined} data-bad={b.b>d.length+1e-9 || (i>0 && b.a<display[i-1]!.b-1e-9) || undefined}
              style={{ left: b.a * zoom, width: Math.max(1,(b.b-b.a)*zoom-1) }}>
              <span className={s.bt}>{i+1}</span><span lang="ja">{blockLabel(b.c)}</span>
              <div className={s.rs} data-edge="a" /><div className={s.rs} data-edge="b" />
            </div>)}
            {box && <div className={s.marquee} style={{ left: box[0]*zoom, width:(box[1]-box[0])*zoom }} />}
            {playing ? <div ref={cursor} className={s.cursor} data-testid="rhythm-cursor" /> : <div className={s.cursor} style={{ left: Math.min(caret,d.length)*zoom }} />}
          </div>
        </div>
        <div className={s.hint} data-testid="rhythm-selection">
          {picked.length ? t("search.speech.selection", { n: picked.length, pos: pos(left(picked)), length: digits(right(picked)-left(picked)) })
            + (beatMs ? " · " + time(left(picked)*beatMs) + " – " + time(right(picked)*beatMs) : "")
            : t("search.speech.shortcuts")}
        </div>
      </div>
      <SpeechInspector d={d} set={next => commit(next)} sel={count === 1 ? chosen[0]!.id : null} setSel={id => select(id == null ? [] : [id])} />
    </div>
  </>;
}
