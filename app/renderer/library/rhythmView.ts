// 舞台上节奏视图的共享读取（节奏与卡拍面板、语音面板的「分组与停顿」用同一份）：
// 键 = 采样 + 版本 + 全局 BPM + 临时纯 mora；同一个键正在读时不重复请求。资料变了（data.changed 带这个采样）就重读。
import { useState } from "react";
import { usePageChanges, usePageRead } from "../api/pageRead";
import { call } from "../api/core";
import type { RhythmView } from "../api/types";
import { useApp } from "../state/store";

const inflight = new Map<string, Promise<RhythmView>>();

function fetchView(id: string, mora: boolean, longVowel: boolean, key: string): Promise<RhythmView> {
  let p = inflight.get(key);
  if (!p) {
    p = call("rhythm.view", { id, mora, longVowel }).finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

export function useRhythmView(sampleId: string, sampleVersion: number): { view: RhythmView | null; error: unknown; reload: () => void } {
  const bpm = useApp((st) => st.bpm);
  const sr = useApp((st) => st.stageRhythm);
  const mora = sr.sampleId === sampleId && sr.mora;
  const longVowel = sr.sampleId === sampleId && sr.longVowel;
  const [result, setResult] = useState<{ id: string; view: RhythmView | null; error: unknown }>();
  const [tick, setTick] = useState(0);
  const key = JSON.stringify([sampleId, sampleVersion, bpm, mora, longVowel, tick]);
  const reload = () => setTick(x => x + 1);
  usePageRead("library", key, () => fetchView(sampleId, mora, longVowel, key),
    view => setResult({ id: view.sampleId, view, error: null }),
    error => setResult({ id: sampleId, view: null, error }));
  usePageChanges("library", c => {
    if (c.sample?.includes(sampleId) || c.measure?.includes(sampleId) || c.setting) reload();
  });
  const current = result?.id === sampleId ? result : null;
  return { view: current?.view ?? null, error: current?.error ?? null, reload };
}
