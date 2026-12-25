import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Timeline } from "./Timeline";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([1, 1.25])("resizes both layers on a height-only change at scale %s", scale => {
  let observe: () => void, frame: () => void, height = 150;
  vi.stubGlobal("otto", { core: { onEvent: () => () => {} } });
  vi.stubGlobal("devicePixelRatio", scale);
  vi.stubGlobal("ResizeObserver", class {
    constructor(fn: () => void) { observe = fn; }
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("requestAnimationFrame", (fn: () => void) => { frame = fn; return 1; });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(801);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => height);
  const ctx = new Proxy({}, { get: () => () => {} }) as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ctx);
  const view = render(<Timeline assetId={null} duration={10} playhead={() => null} playing={false}
    selection={null} onSelection={() => {}} onSeek={() => {}} onPlayFrom={() => {}} />);
  const sizes = () => Array.from(view.container.querySelectorAll("canvas"), c => [c.width, c.height]);
  act(() => frame());
  height = 270;
  act(() => observe());
  act(() => frame());
  const expected = [Math.floor(801 * scale), Math.floor(height * scale)];
  expect(sizes()).toEqual([expected, expected]);
});
