import { describe, expect, it } from "vitest";
import { arrowOffset, LogoMotion } from "./logoMotion";

describe("rail logo", () => {
  it("plays one 1.32 s turn in either direction and wraps offscreen", () => {
    const forward = new LogoMotion();
    const reverse = new LogoMotion();
    expect(forward.frame(0)).toBeNull();
    forward.press(0, 1, true);
    reverse.press(0, -1, true);
    for (const motion of [forward, reverse]) {
      expect(motion.frame(0)?.phase).toBe(0);
      expect(motion.frame(1319)).not.toBeNull();
      expect(motion.frame(1320)).toBeNull();
    }
    expect(arrowOffset(0)).toBe(0);
    expect(arrowOffset(1)).toBe(0);
    expect(arrowOffset(0.499)).toBeGreaterThan(930);
    expect(arrowOffset(0.501)).toBeLessThan(-930);
    for (let t = 10; t < 660; t += 10) {
      expect(reverse.frame(t)!.phase).toBeCloseTo(forward.frame(1320 - t)!.phase);
      expect(arrowOffset(forward.frame(t)!.phase)).toBeCloseTo(-arrowOffset(reverse.frame(t)!.phase));
    }
  });

  it("coasts to the resting pose without skipping turns or queuing the burst", () => {
    const motion = new LogoMotion();
    for (let t = 0; t <= 800; t += 80) motion.press(t, 1, false);
    let phase = motion.frame(800)!.phase;
    let speed = 4;
    for (let t = 801; t <= 2600; t++) {
      const frame = motion.frame(t);
      if (!frame) {
        expect(phase).toBeGreaterThan(0.999);
        expect(speed).toBeLessThan(0.05);
        return;
      }
      const nextSpeed = ((frame.phase - phase + 1) % 1) * 1320;
      expect(nextSpeed).toBeLessThanOrEqual(speed + 1e-8);
      speed = nextSpeed;
      phase = frame.phase;
    }
    throw new Error("Logo did not settle");
  });

  it("keeps the pose on reversal, shares acceleration and caps it at 4x", () => {
    const motion = new LogoMotion();
    motion.press(0, 1, true);
    for (let n = 1; n <= 5; n++) {
      const t = 100 * n;
      const before = motion.frame(t)!.phase;
      const dir = n % 2 ? -1 : 1;
      motion.press(t, dir, false);
      expect(motion.frame(t)?.phase).toBeCloseTo(before);
      const change = motion.frame(t + 1)!.phase - before;
      expect(((change * dir + 1) % 1) * 1320).toBeCloseTo(Math.min(4, 1 + 0.75 * n));
    }
    expect(motion.frame(2000)).toBeNull();
  });

  it("does not stop at the seam when tapped just before completion", () => {
    const motion = new LogoMotion();
    motion.press(0, 1, true);
    motion.press(1300, 1, true);
    expect(motion.frame(1400)!.phase).toBeLessThan(0.2);
    expect(motion.frame(2700)).toBeNull();
  });

  it("triggers once per burst, returns in 700 ms and rearms after an idle second", () => {
    const motion = new LogoMotion();
    const hit = (t: number) => motion.press(t, 1, true);
    for (let t = 0; t <= 500; t += 100) hit(t);
    expect(motion.frame(850)?.jump).toBeCloseTo(0.5);
    hit(900);
    expect(motion.frame(1200)).toBeNull();
    for (let t = 1300; t <= 2600; t += 100) {
      hit(t);
      expect(motion.frame(t + 50)?.jump).toBe(0);
    }
    for (let t = 3600; t <= 4100; t += 100) hit(t);
    expect(motion.frame(4450)?.jump).toBeCloseTo(0.5);
  });

  it("skips the jump for spaced taps or reduced motion", () => {
    for (const reduced of [true, false]) {
      const motion = new LogoMotion();
      for (let i = 0; i < 10; i++) {
        const now = i * (reduced ? 80 : 220);
        motion.press(now, -1, !reduced);
        expect(motion.frame(now + 50)?.jump).toBe(0);
      }
    }
  });
});
