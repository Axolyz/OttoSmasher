import { beforeEach, expect, test, vi } from "vitest";
import { Playback } from "./playback";

const { invoke, created, command } = vi.hoisted(() => ({
  invoke: vi.fn(),
  created: vi.fn(),
  command: vi.fn(),
}));
vi.mock("electron", () => ({ ipcRenderer: { invoke } }));
vi.mock("./player", () => {
  class Player {
    constructor() { created(); }
    observe() {}
    on() {}
    set() {}
    destroy() {}
    command = command;
  }
  return { CanvasPlayer: Player, AudioPlayer: Player };
});

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = "<canvas data-otto-video></canvas><canvas data-otto-stage-video></canvas>";
});

test("语言重载时旧页面卸载后才恢复原片，不能重新创建播放器", async () => {
  const playback = new Playback();
  playback.destroy();
  expect(playback.attachVideo()).toBe(false);
  await expect(playback.openSource("source")).rejects.toMatchObject({ code: "player-not-attached" });
  await expect(playback.audition("asset", 0, 1)).rejects.toMatchObject({ code: "player-not-attached" });
  await playback.picture.show("sample");
  expect(invoke).not.toHaveBeenCalled();
  expect(created).not.toHaveBeenCalled();
  const next = new Playback();
  expect(next.attachVideo()).toBe(true);
  expect(created).toHaveBeenCalledOnce();
  next.destroy();
});

test("卸载后返回的原片、试听和舞台画面解析结果不会调用旧播放器", async () => {
  const playback = new Playback();
  invoke.mockResolvedValue({ ok: true, r: {
    path: "movie.mkv", aid: 1, fileStart: 0, fileEnd: 1,
    binding: { mode: "sync", state: "ok", path: "movie.mkv", ordinal: 0, offset: 0 },
  } });
  const pending = [playback.openSource("source"), playback.audition("asset", 0, 1), playback.picture.show("sample")];
  expect(invoke).toHaveBeenCalledTimes(3);
  playback.destroy();
  await Promise.all(pending);
  expect(created).toHaveBeenCalledTimes(2);
  expect(command).not.toHaveBeenCalled();
});
