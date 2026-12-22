// 调 Core 的公开命令（经 preload 白名单）。失败统一抛 CoreFailure（错误码 + 参数）。
import { useEffect, useRef } from "react";
import { errorText } from "../i18n";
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

export function messageOf(error: unknown) {
  return error instanceof CoreFailure ? errorText(error.wire) : String(error);
}

export function showFailure(error: unknown) {
  useApp.getState().toast({ text: messageOf(error), tone: "error" });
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

/** 请求代次：只采纳最新一次请求的结果（规格 17 §17.1 #3：旧响应不能覆盖新选择）。 */
export function useGeneration(): () => () => boolean {
  const gen = useRef(0);
  return () => {
    const mine = ++gen.current;
    return () => mine === gen.current;
  };
}
