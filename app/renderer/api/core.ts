// 调 Core 的公开命令（经 preload 白名单）。失败统一抛 CoreFailure（错误码 + 参数）。
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { errorText, t } from "../i18n";
import { useApp } from "../state/store";
import type { CoreErrorWire, CoreEvent } from "../../shared/protocol";
import type { CommandName, Commands, Events } from "./generated";

export class CoreFailure extends Error {
  constructor(public wire: CoreErrorWire) {
    super(wire.code);
  }
}

type Params<M extends CommandName> = Commands[M]["params"];
export type Result<M extends CommandName> = Commands[M]["result"];
/** 参数全部可选的命令可以不传参数。 */
type Args<M extends CommandName> = {} extends Params<M> ? [params?: Params<M>] : [params: Params<M>];

/** 调一条 Core 命令；参数与返回类型按命令名从命令目录推断（generated.ts，ROADMAP L2）。 */
export async function call<M extends CommandName>(method: M, ...args: Args<M>): Promise<Result<M>> {
  const res = await window.otto.core.request<Result<M>>(method, args[0] as Record<string, unknown> | undefined);
  if (!res.ok) throw new CoreFailure(res.e);
  return res.r;
}

function failureWire(error: unknown): CoreErrorWire | undefined {
  if (error instanceof CoreFailure) return error.wire;
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string"
      && "args" in error && error.args && typeof error.args === "object") {
    return { code: error.code, args: error.args as Record<string, unknown> };
  }
}

export function messageOf(error: unknown) {
  const wire = failureWire(error);
  return wire ? errorText(wire) : String(error);
}

// Only offer destinations identified by the error itself. Never infer a target from current focus.
export function recoveryAction({ code, args }: CoreErrorWire) {
  const settings = (group: string) => ({
    label: t(`settings.group.${group}`),
    run: () => {
      useApp.getState().setTasksOpen(false);
      useApp.getState().openSettings(group);
    },
  });
  const reveal = (path: unknown) => typeof path === "string" && path
    ? { label: t("sources.reveal"), run: () => void window.otto.files.reveal(path) } : undefined;
  switch (code) {
    case "output-directory": return reveal(args.reveal);
    case "source-changed": case "visual-changed": case "export-modified":
    case "export-exists": case "reaper-file-conflict": return reveal(args.path);
    case "model-file-missing": case "model-sha-mismatch": case "model-download-failed":
    case "onnx-runtime-missing": case "native-missing": case "tool-missing": return settings("models");
    case "onnx-ep-missing": return settings("inference");
    case "studio-not-found": case "studio-cli-missing": case "studio-no-runtime":
    case "studio-model-missing": case "sep-model-changed": return settings("studio");
    case "source-media-active-jobs": case "source-has-active-jobs": case "sample-has-active-jobs":
    case "storage-busy": return { label: t("nav.tasks"), run: () => useApp.getState().setTasksOpen(true) };
    case "edit-conflict": case "speech-edit-conflict": case "sample-not-found":
      return { label: t("dock.refresh"), run: () => useApp.getState().refreshLists() };
    case "rhythm-no-analysis": {
      const id = args.id;
      if (typeof id === "string" && id) return {
        label: t("tasks.kind.speech.analyze"),
        run: () => useApp.getState().requestSpeech({ entry: "samples", ids: [id] }),
      };
    }
  }
  return reveal(args.log);
}

export function showFailure(error: unknown) {
  if (error instanceof Error && error.name === "ExportCancelled") return;
  const wire = failureWire(error);
  useApp.getState().toast({ text: messageOf(error), tone: "error", action: wire && recoveryAction(wire) });
}

// 每种事件只挂一个 preload 监听器，最后一个消费者离开时释放。
type Listener = (event: CoreEvent) => void;
const channels = new Map<keyof Events, { listeners: Set<Listener>; stop: () => void }>();
export function useCoreEvent<K extends keyof Events>(name: K, cb: (data: Events[K], event: CoreEvent) => void): void {
  const ref = useRef(cb);
  ref.current = cb;
  useEffect(() => {
    let channel = channels.get(name);
    if (!channel) {
      const listeners = new Set<Listener>();
      const stop = window.otto.core.onEvent(event => {
        if (event.e !== name) return;
        for (const listener of listeners) {
          try { listener(event); } catch (error) { reportError(error); }
        }
      });
      channel = { listeners, stop };
      channels.set(name, channel);
    }
    const listener = (event: CoreEvent) => ref.current(event.d as Events[K], event);
    channel.listeners.add(listener);
    return () => {
      channel.listeners.delete(listener);
      if (!channel.listeners.size) {
        channels.delete(name);
        channel.stop();
      }
    };
  }, [name]);
}

/** 手动发起的请求只采纳最后一次。切换对象、关窗或卸载时，未返回的结果也失效。 */
export function useGeneration(owner?: unknown): () => () => boolean {
  const gen = useRef(0);
  useLayoutEffect(() => () => { gen.current++; }, [owner]);
  return useCallback(() => {
    const mine = ++gen.current;
    return () => mine === gen.current;
  }, []);
}
