import { useEffectEvent, useLayoutEffect, useReducer, useRef, useState } from "react";
import { showFailure } from "./core";
import { useSnapshot } from "./useSnapshot";

// target 是打开时保存的对象或稳定的键。关闭传 null，再开同一对象也要重新读取。
// 换对象时立即隐藏旧值，同一对象刷新时保留已显示的内容，直到最近一次读取完成。
export function useDialogRead<K, T>(
  target: K | null,
  read: (key: K) => Promise<T>,
  options: { delayMs?: number; loaded?: (value: T) => void; failed?: (error: unknown) => void } = {},
) {
  const { data: current, replace } = useSnapshot<{ revision: number; value?: T; error?: unknown }>(target);
  const [revision, reload] = useReducer((n: number) => n + 1, 0);
  const load = useEffectEvent(read);
  const loaded = useEffectEvent((value: T) => options.loaded?.(value));
  const failed = useEffectEvent(options.failed ?? showFailure);
  const delay = options.delayMs ?? 0;
  useLayoutEffect(() => {
    if (target === null) return;
    let live = true;
    const start = () => void load(target).then(value => {
      if (!live) return;
      replace({ revision, value });
      loaded(value);
    }, error => {
      if (!live) return;
      replace({ revision, error });
      failed(error);
    });
    const timer = delay ? setTimeout(start, delay) : undefined;
    if (!delay) start();
    return () => { live = false; clearTimeout(timer); };
  }, [target, revision, delay, replace]);
  const pending = target !== null && current?.revision !== revision;
  return { data: current?.value, error: pending ? undefined : current?.error, pending, reload };
}

// 一次打开只允许一个提交在途。关窗不取消已经发出的写入，也不吞掉它的错误。
// 保存成功后的通知、刷新等由 save 完成。只有原窗口还开着，才能关窗或在框内报错。
export function useDialogSubmit<T = void>(target: unknown, onSuccess: (result: T) => void, failed = showFailure) {
  const [busy, setBusy] = useState(false);
  const pending = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    setBusy(false);
    return () => { pending.current = null; };
  }, [target]);
  const submit = async (save: () => Promise<T>) => {
    if (target == null || pending.current) return;
    const ticket = Symbol();
    pending.current = ticket;
    setBusy(true);
    try {
      const result = await save();
      if (pending.current === ticket) onSuccess(result);
    } catch (e) {
      if (pending.current === ticket) failed(e);
      else showFailure(e);
    } finally {
      if (pending.current === ticket) {
        pending.current = null;
        setBusy(false);
      }
    }
  };
  return { busy, submit };
}
