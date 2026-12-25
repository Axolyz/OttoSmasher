import { expect, it } from "vitest";
import { reliableCurve } from "./pitch";

it("keeps the measurement clock and hides unreliable frames without mutating the input", () => {
  const bytes = (...values: number[]) => new Uint8Array(new Float32Array(values).buffer);
  const f0 = bytes(220, 230, 240, 0, -10);
  const curve = reliableCurve({
    t0: 3.2, step: 0.01, measured: 1, count: 5, f0,
    confidence: bytes(0.5, 0.49, 1, 1, 1), energy: bytes(1, 1, 0, 1, 1),
  });
  expect(curve.t0).toBe(3.2);
  expect(curve.step).toBe(0.01);
  expect([...curve.values]).toEqual([220, NaN, NaN, NaN, NaN]);
  expect(new Float32Array(f0.buffer)[1]).toBe(230);
});
