import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { call, messageOf, useCoreEvent } from "../api/core";
import { errorText } from "../i18n";

export interface Peaks {
  start: number;
  step: number;
  min: Float32Array;
  max: Float32Array;
}

function toFloats(b: Uint8Array | undefined): Float32Array {
  if (!b) return new Float32Array(0);
  const copy = new Uint8Array(b.byteLength);
  copy.set(b);
  return new Float32Array(copy.buffer);
}

async function fetchPeaks(assetId: string, a: number, b: number, points: number): Promise<Peaks | "pending"> {
  const r = await call("peaks.get", { assetId, start: a, end: b, points: Math.max(1, Math.min(32000, Math.round(points))) });
  if (r.state !== "ready") return "pending";
  return { start: r.start!, step: r.step!, min: toFloats(r.min), max: toFloats(r.max) };
}

export function useTimelinePeaks(assetId: string | null, duration: number, assetDur: number,
                                 offset: number, width: number, view: [number, number]) {
  // 峰值按资产局部秒取，起点平移到原片秒
  const shifted = (p: Peaks): Peaks => ({ ...p, start: p.start + offset });
  const [whole, setWhole] = useState<Peaks | null>(null);
  const [detail, setDetail] = useState<Peaks | null>(null);
  const [status, setStatus] = useState("ok");
  // 视口可连续平移，同一资产在途的细峰值仍然可用。切轨或资产更新时才作废整批。
  const detailSeq = useRef({ sent: 0, applied: 0 });
  const reset = () => {
    detailSeq.current.applied = ++detailSeq.current.sent;
    setWhole(null);
    setDetail(null);
    setStatus("ok");
  };
  useLayoutEffect(reset, [assetId, duration, assetDur, offset]);
  const [nonce, setNonce] = useState(0);
  useCoreEvent("data.changed", (d) => {
    if (!assetId || !d.asset?.includes(assetId)) return;
    reset();
    setNonce((n) => n + 1);
  });
  useCoreEvent("peaks.ready", (d) => {
    if (assetId && d.assetIds.includes(assetId)) setNonce((n) => n + 1);
  });
  useCoreEvent("peaks.failed", (d) => {
    if (assetId && d.error && d.assetIds.includes(assetId)) setStatus(errorText(d.error));
  });
  useEffect(() => {
    if (!assetId || !width || duration <= 0) return;
    let live = true;
    fetchPeaks(assetId, 0, assetDur, width * Math.min(1, assetDur / duration))
      .then((p) => {
        if (!live) return;
        if (p === "pending") setStatus("pending");
        else {
          setWhole(shifted(p));
          setStatus("ok");
        }
      })
      .catch((e) => live && setStatus(messageOf(e)));
    return () => {
      live = false;
    };
  }, [assetId, duration, assetDur, offset, width, nonce]);
  // 细峰值：取视口左右各多一个视口宽的范围（平移时不用马上重取）；已有的细峰值覆盖视口且精度合适就不取；
  // 拖动中最多每 150 ms 取一次（不是等停下来才取）
  const lastDetailAt = useRef(0);
  const detailRef = useRef(detail);
  detailRef.current = detail;
  useEffect(() => {
    if (!assetId || !width || !whole) return;
    const dpr = window.devicePixelRatio || 1;
    const span = view[1] - view[0];
    const perPx = span / (width * dpr);
    const cur = detailRef.current;
    if (cur) {
      const c0 = cur.start;
      const c1 = cur.start + cur.step * cur.min.length;
      const vis0 = Math.max(view[0], offset);
      const vis1 = Math.min(view[1], duration, offset + assetDur);
      if (c0 <= vis0 + 1e-9 && c1 >= vis1 - 1e-9 && cur.step <= perPx * 1.5 && cur.step >= perPx / 3) return;
    }
    const run = () => {
      lastDetailAt.current = performance.now();
      const a = Math.max(view[0] - span, offset) - offset;
      const b = Math.min(view[1] + span, duration, offset + assetDur) - offset;
      if (!(b > a)) return setDetail(null);
      const my = ++detailSeq.current.sent;
      fetchPeaks(assetId, a, b, (b - a) / perPx)
        .then((p) => {
          if (p === "pending" || my < detailSeq.current.applied) return;
          detailSeq.current.applied = my;
          setDetail(shifted(p));
        })
        .catch(() => {});
    };
    const wait = Math.max(0, Math.min(60, 150 - (performance.now() - lastDetailAt.current)));
    const timer = setTimeout(run, wait);
    return () => clearTimeout(timer);
  }, [assetId, view, width, whole, duration, offset, assetDur]);

  return { whole, detail, status };
}
