// All times use performance.now() in milliseconds. One turn is a complete logo.
const period = 1320;
const hold = 200;
const coast = 600;
const maxSpeed = 6;
const sustain = 2000;
const hitWindow = 1000;
const hitsNeeded = 8;
const flight = 700;
const brake = 0.12; // turns needed to coast smoothly to rest

export type LogoFrame = { phase: number; jump: number; direction: 1 | -1 };

export function smooth(x: number) {
  const u = Math.max(0, Math.min(1, x));
  return u * u * (3 - 2 * u);
}

// Integrate the extra speed analytically so reversing or missing a frame
// doesn't change the distance travelled. Hold briefly, then coast back to 1x.
function distance(ms: number, extra: number) {
  const ramp = Math.min(coast, Math.max(0, ms - hold));
  return (ms + extra * (Math.min(ms, hold) + ramp * (1 - ramp / (2 * coast)))) / period;
}

export class LogoMotion {
  private start = -Infinity;
  private from = 0;
  private direction: 1 | -1 = 1;
  private extra = 0;
  private target = 1;
  private hits: number[] = [];
  private fullSpeedSince: number | null = null;
  private jump: { start: number; from: number; direction: 1 | -1 } | null = null;

  press(now: number, direction: 1 | -1, allowJump: boolean) {
    if (this.jump && now < this.jump.start + flight) {
      // Keep the flight uninterrupted. Only ongoing tapping at landing
      // carries the speed into the next turn, in the last direction tapped.
      const landing = this.jump.start + flight;
      if (landing - now <= hold) {
        this.fullSpeedSince = landing;
        this.roll(landing, 0, direction, maxSpeed - 1);
      }
      return;
    }
    this.jump = null;
    const current = this.frame(now);
    const gap = now - this.start;
    const remaining = Math.max(0, 1 - Math.max(0, gap - hold) / coast);
    const extra = current ? Math.min(maxSpeed - 1, this.extra * remaining + 0.75) : 0;
    // Even a short coast breaks the streak, including when this tap restores 6x.
    if (gap > hold || extra < maxSpeed - 1) this.fullSpeedSince = null;
    if (extra === maxSpeed - 1) this.fullSpeedSince ??= now;

    this.hits.push(now);
    if (this.hits.length > hitsNeeded) this.hits.shift();
    const from = current?.phase ?? 0;
    if (allowJump && this.fullSpeedSince !== null && now - this.fullSpeedSince >= sustain &&
        this.hits.length === hitsNeeded && now - this.hits[0]! < hitWindow) {
      this.jump = { start: now, from, direction };
      this.hits = [];
      this.fullSpeedSince = null;
      this.start = -Infinity;
      return;
    }
    this.roll(now, from, direction, extra);
  }

  private roll(start: number, from: number, direction: 1 | -1, extra: number) {
    this.start = start;
    this.from = from;
    this.extra = extra;
    this.direction = direction;
    // A tap near the seam should still produce visible motion. Never queue clicks.
    const next = direction > 0 ? 1 - this.from : this.from;
    const minimum = distance(hold, this.extra) + brake;
    this.target = next + Math.ceil(minimum - next);
  }

  frame(now: number): LogoFrame | null {
    if (this.jump && now < this.jump.start + flight) {
      const { start, from, direction } = this.jump;
      const jump = (now - start) / flight;
      const end = direction > 0 ? 1 : 0;
      return { phase: from + (end - from) * smooth(jump / 0.68), jump, direction };
    }
    const ms = Math.max(0, now - this.start);
    const direction = this.direction;
    // A single turn has symmetric launch and landing ramps, still within 1.32 s.
    // Repeated taps keep the wheel moving until the final landing ramp.
    let travel = this.extra ? distance(ms, this.extra) : (ms / period) * (1 + 2 * brake) - brake;
    if (travel >= this.target + brake) return null;
    if (!this.extra && travel < brake) travel = (travel + brake) ** 2 / (4 * brake);
    const remaining = this.target - travel;
    if (remaining < brake) travel = this.target - (remaining + brake) ** 2 / (4 * brake);
    const phase = this.from + direction * travel;
    return { phase: phase - Math.floor(phase), jump: 0, direction };
  }
}

// The arrow travels along (+x, -y). Wrap only once both ends and the
// mask stroke are outside the 1024-unit viewBox, including in reverse.
export function arrowOffset(phase: number) {
  const travel = phase - (0.78 * Math.sin(2 * Math.PI * phase)) / (2 * Math.PI);
  return 1920 * (travel < 0.5 ? travel : travel - 1);
}
