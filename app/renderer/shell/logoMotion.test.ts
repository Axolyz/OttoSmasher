import { describe, expect, it } from "vitest";
import { arrowOffset, LogoMotion, type LogoFrame } from "./logoMotion";

const position = (frame: LogoFrame) => arrowOffset(frame.arrowPhase, frame.easing);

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
    expect(arrowOffset(0, 1)).toBe(0);
    expect(arrowOffset(1, 1)).toBe(0);
    expect(arrowOffset(0.499, 1)).toBeGreaterThan(930);
    expect(arrowOffset(0.501, 1)).toBeLessThan(-930);
    for (let t = 10; t < 660; t += 10) {
      expect(reverse.frame(t)!.phase).toBeCloseTo(forward.frame(1320 - t)!.phase);
      expect(position(forward.frame(t)!)).toBeCloseTo(-position(reverse.frame(t)!));
    }
  });

  it.each([1, -1] as const)("slows continuously to rest in direction %i", (dir) => {
    // Release at different points in the turn, including just before the seam.
    for (const interval of [80, 110, 137, 165, 190]) {
      const motion = new LogoMotion();
      const last = interval * 10;
      for (let t = 0; t <= last; t += interval) motion.press(t, dir, false);
      let phase = motion.frame(last)!.phase;
      let speed = 6;
      let elapsed = 0;
      for (elapsed = 10; elapsed <= 1450; elapsed += 10) {
        const frame = motion.frame(last + elapsed);
        if (!frame) break;
        const nextSpeed = (((frame.phase - phase) * dir + 1) % 1) * 132;
        expect(nextSpeed).toBeLessThanOrEqual(speed + 1e-8);
        // No sudden braking, even when the next resting pose is very close.
        expect(speed - nextSpeed).toBeLessThan(0.12);
        speed = nextSpeed;
        phase = frame.phase;
      }
      expect(elapsed).toBeGreaterThanOrEqual(1000);
      expect(elapsed).toBeLessThanOrEqual(1440);
      expect(speed).toBeLessThan(0.01);
      expect(motion.frame(last + elapsed - 10)!.lean).toBeLessThan(0.01); // degrees
    }
  });

  it.each([1, -1] as const)("keeps moving through every seam at 6x in direction %i", (dir) => {
    const patterns = [5, 6, 7, 8, 9, 10].map((hz) => [1000 / hz]);
    patterns.push([103, 161, 132, 188, 79, 151]);
    for (const intervals of patterns) {
      const motion = new LogoMotion();
      let time = 0;
      for (let i = 0; i < 40; i++) {
        const interval = intervals[i % intervals.length]!;
        const before = motion.frame(time);
        motion.press(time, dir, false);
        const start = motion.frame(time)!;
        if (before) expect(position(start)).toBeCloseTo(position(before), 7);
        if (i >= 10) {
          // Test the rendered displacement, including the speed curve and the
          // offscreen jump from +960 to -960. Each full turn takes 220 ms.
          for (let dt = 5; dt < interval; dt += 5) {
            const delta = dir * (position(motion.frame(time + dt)!) - position(start));
            expect((delta + 1920) % 1920).toBeCloseTo(dt * 1920 / 220, 6);
          }
        }
        time += interval;
      }
    }
  });

  it.each([1, -1] as const)("finishes only the current pass after the grace period in direction %i", (dir) => {
    // Sample stop positions around the whole cycle, including either side of the seam.
    for (let taps = 8; taps <= 28; taps++) {
      const motion = new LogoMotion();
      const last = (taps - 1) * 143;
      for (let t = 0; t <= last; t += 143) motion.press(t, dir, false);
      let wraps = 0;
      let previous = position(motion.frame(last + 200)!);
      let seated = false;
      for (let ms = 205; ms <= 1450; ms += 5) {
        const frame = motion.frame(last + ms);
        if (!frame) break;
        const offset = position(frame);
        if (seated || ms >= 450) expect(offset).toBe(0);
        if (offset === 0) seated = true;
        const step = (offset - previous) * dir;
        if (step < -1000) wraps++;
        else expect(step).toBeGreaterThanOrEqual(0);
        previous = offset;
      }
      expect(wraps).toBeLessThanOrEqual(1);
      expect(motion.frame(last + 500)!.phase).not.toBeCloseTo(motion.frame(last + 600)!.phase);
      expect(motion.frame(last + 750)!.lean).toBeGreaterThan(0);
    }
  });

  it.each([1, -1] as const)("resumes mid-landing without resetting the pose in direction %i", (dir) => {
    const motion = new LogoMotion();
    for (let t = 0; t <= 1000; t += 100) motion.press(t, 1, true);
    const before = motion.frame(1700)!;
    expect(before.arrowPhase).toBe(0);
    expect(before.lean).toBeGreaterThan(0);
    motion.press(1700, dir, true);
    expect(motion.frame(1700)).toEqual({ ...before, direction: dir });
    expect(position(motion.frame(1710)!) * dir).toBeGreaterThan(0);
  });

  it("keeps the pose on reversal, shares acceleration and caps it at 6x", () => {
    const motion = new LogoMotion();
    motion.press(0, 1, true);
    for (let n = 1; n <= 10; n++) {
      const t = 100 * n;
      const before = motion.frame(t)!;
      const dir = n % 2 ? -1 : 1;
      motion.press(t, dir, false);
      expect(motion.frame(t)).toEqual({ ...before, direction: dir });
      const change = motion.frame(t + 1)!.phase - before.phase;
      expect(((change * dir + 1) % 1) * 1320).toBeCloseTo(Math.min(6, 1 + 0.75 * n));
    }
    expect(motion.frame(2440)).toBeNull();
  });

  it("does not stop at the seam when tapped just before completion", () => {
    const motion = new LogoMotion();
    motion.press(0, 1, true);
    motion.press(1300, 1, true);
    expect(motion.frame(1400)!.phase).toBeLessThan(0.2);
    expect(motion.frame(2700)).toBeNull();
  });

  it("waits two full seconds at 6x, counting both directions", () => {
    const motion = new LogoMotion();
    // At 8 taps/s the eighth tap reaches 6x at 875 ms.
    for (let i = 0; i < 23; i++) {
      motion.press(i * 125, i % 2 ? -1 : 1, true);
      expect(motion.frame(i * 125 + 100)?.jump).toBe(0);
    }
    motion.press(2874, -1, true);
    expect(motion.frame(2875)?.jump).toBe(0);
    motion.press(2875, 1, true);
    expect(motion.frame(3225)?.jump).toBeCloseTo(0.5);
    expect(motion.frame(3575)).toBeNull();
  });

  it("resumes at 6x after landing and charges another two seconds on continued taps", () => {
    const motion = new LogoMotion();
    for (let t = 0; t <= 2700; t += 100) motion.press(t, 1, true);
    expect(motion.frame(3050)?.jump).toBeCloseTo(0.5);
    for (let t = 3100; t < 3400; t += 100) motion.press(t, -1, true);
    expect(motion.frame(3400)).toEqual({ phase: 0, arrowPhase: 0, lean: 0, easing: 0, jump: 0, direction: -1 });
    expect(motion.frame(3455)?.phase).toBeCloseTo(0.75);
    for (let t = 3500; t < 5400; t += 100) {
      motion.press(t, -1, true);
      expect(motion.frame(t + 50)?.jump).toBe(0);
    }
    motion.press(5400, -1, true);
    expect(motion.frame(5750)?.jump).toBeCloseTo(0.5);
    expect(motion.frame(6100)).toBeNull();
  });

  it("requires seven taps in the last second even after reaching 6x", () => {
    const motion = new LogoMotion();
    for (let t = 0; t <= 3960; t += 180) {
      motion.press(t, 1, true);
      expect(motion.frame(t + 40)?.jump).toBe(0);
    }
    motion.press(4030, 1, true);
    expect(motion.frame(4380)?.jump).toBeCloseTo(0.5);
  });

  it("restarts the two seconds after coasting even when the next tap restores 6x", () => {
    const motion = new LogoMotion();
    for (let t = 0; t <= 2500; t += 100) motion.press(t, 1, true);
    for (let t = 2701; t < 4701; t += 100) {
      motion.press(t, 1, true);
      expect(motion.frame(t + 40)?.jump).toBe(0);
    }
    motion.press(4701, 1, true);
    expect(motion.frame(5051)?.jump).toBeCloseTo(0.5);
  });

  it("skips the jump for reduced motion even with sustained rapid taps", () => {
    const motion = new LogoMotion();
    for (let t = 0; t < 5000; t += 80) {
      motion.press(t, -1, false);
      expect(motion.frame(t + 50)?.jump).toBe(0);
    }
  });
});
