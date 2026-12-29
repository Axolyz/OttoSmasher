// 列表缩略图（规格 16 R22.11、ARCHITECTURE §10.2）：行挂载时登记，16 ms 内攒成一批向 Core 要（thumbs.get），
// JPEG 字节转成 blob 地址缓存在页面里；Core 先回 pending 的，等 thumbs.ready 事件再要一次。
// 原片 / 采样改动（data.changed）后对应的缩略图作废、重新要（采样范围变了中点就变了；键由 Core 按文件与时间算）。
import { useEffect, useState } from "react";
import type { CoreEvent } from "../../shared/protocol";
import { call } from "./core";
import type { ThumbRequest, ThumbResult } from "./generated";

export type ThumbKind = ThumbRequest["kind"];
/** list = 列表行（88×50 / 56×32）；poster = 查看器的画面（320×180） */
export type ThumbSize = NonNullable<ThumbRequest["size"]>;
type State = { state: ThumbResult["state"]; url?: string };

const cache = new Map<string, State>();
const listeners = new Map<string, Set<() => void>>();
const BATCH = 200;
const idle = new Set<string>(); // retain at most two batches of recently unmounted rows
const queue = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;
let subscribed = false;

const keyOf = (kind: ThumbKind, id: string, size: ThumbSize = "list") => `${kind}:${size}:${id}`;

function notify(key: string): void {
  for (const fn of listeners.get(key) ?? []) fn();
}

function set(key: string, st: State): void {
  const old = cache.get(key);
  if (old?.url && old.url !== st.url) URL.revokeObjectURL(old.url);
  cache.set(key, st);
  notify(key);
}

function invalidate(key: string) {
  if (listeners.has(key)) return request(key);
  const url = cache.get(key)?.url;
  if (url) URL.revokeObjectURL(url);
  cache.delete(key);
  queue.delete(key);
  idle.delete(key);
}

function request(key: string): void {
  // The entry itself identifies this generation, including a queued replacement.
  cache.set(key, { state: "pending", url: cache.get(key)?.url });
  queue.add(key);
  timer ??= setTimeout(() => void flush(), 16);
}

async function flush(): Promise<void> {
  timer = null;
  const keys = [...queue].slice(0, BATCH);
  if (!keys.length) return;
  const entries = new Map(keys.map(k => [k, cache.get(k)!]));
  const current = (key: string) => entries.has(key) && entries.get(key) === cache.get(key);
  for (const k of keys) queue.delete(k);
  if (queue.size) timer = setTimeout(() => void flush(), 16);
  const items = keys.map((k) => {
    const [kind, size] = k.split(":", 2);
    return { kind: kind as ThumbKind, size: size as ThumbSize, id: k.slice(kind!.length + size!.length + 2) };
  });
  let res: ThumbResult[];
  try {
    res = await call("thumbs.get", { items });
  } catch {
    for (const k of keys) if (current(k)) set(k, { state: "failed" });
    return;
  }
  for (const r of res) {
    const k = keyOf(r.kind, r.id, r.size);
    if (!current(k)) continue;
    if (r.state === "ready" && r.data) {
      const bytes = new Uint8Array(r.data.byteLength);
      bytes.set(r.data);
      set(k, { state: "ready", url: URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" })) });
    } else if (r.state !== "pending" || !cache.get(k)?.url) {
      // pending 时保留旧图（改动后重新生成期间不闪成空白）
      set(k, { state: r.state, url: undefined });
    }
  }
}

function subscribe(): void {
  if (subscribed) return;
  subscribed = true;
  window.otto.core.onEvent((ev: CoreEvent) => {
    if (ev.e === "thumbs.ready") {
      for (const it of (ev.d as { items: Array<{ kind: ThumbKind; id: string; size: ThumbSize }> }).items) {
        const k = keyOf(it.kind, it.id, it.size);
        invalidate(k);
      }
    } else if (ev.e === "data.changed") {
      const d = ev.d as Record<string, string[]>;
      // 原片改了（例如原片的画面绑定）：它的采样也可能跟着变（采样继承原片的画面）→ 采样的缩略图都重新要
      if (d.source?.length) {
        for (const k of [...cache.keys()]) {
          if (!k.startsWith("sample:")) continue;
          invalidate(k);
        }
      }
      for (const kind of ["source", "sample"] as const) {
        for (const id of d[kind] ?? []) {
          for (const size of ["list", "poster"] as const) {
            const k = keyOf(kind, id, size);
            if (!cache.has(k)) continue;
            invalidate(k);
          }
        }
      }
    }
  });
}

/** 一行的缩略图地址；没有视频 / 还在生成 / 失败时为 null。 */
export function useThumb(kind: ThumbKind, id: string, size: ThumbSize = "list"): string | null {
  const key = keyOf(kind, id, size);
  const [, bump] = useState(0);
  useEffect(() => {
    if (!id) return;
    subscribe();
    const fn = () => bump((n) => n + 1);
    let set = listeners.get(key);
    if (!set) listeners.set(key, (set = new Set()));
    set.add(fn);
    idle.delete(key);
    if (!cache.has(key)) request(key);
    return () => {
      set.delete(fn);
      if (set.size) return;
      listeners.delete(key);
      idle.add(key);
      if (idle.size > 2 * BATCH) invalidate(idle.values().next().value!);
    };
  }, [key, id]);
  return cache.get(key)?.url ?? null;
}
