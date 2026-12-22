// All times use performance.now() in milliseconds. One turn is a complete logo.
const period = 1320;
const hold = 200;
const coast = 600;
const burst = 1000;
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
  private jumping = false;
  private lastJumpHit = -Infinity;

  press(now: number, direction: 1 | -1, allowJump: boolean) {
    const current = this.frame(now);
    const locked = now - this.lastJumpHit < burst;
    if (locked) this.lastJumpHit = now;
    if (current && this.jumping) return;

    this.hits = this.hits.filter((t) => now - t < burst);
    this.hits.push(now);
    this.jumping = allowJump && !locked && this.hits.length >= 6;
    if (this.jumping) this.lastJumpHit = now;
    if (this.hits.length >= 6) this.hits.shift();

    const remaining = Math.max(0, 1 - Math.max(0, now - this.start - hold) / coast);
    this.extra = current ? Math.min(3, this.extra * remaining + 0.75) : 0;
    this.start = now;
    this.from = current?.phase ?? 0;
    this.direction = direction;
    // A tap near the seam should still produce visible motion. Never queue clicks.
    const next = direction > 0 ? 1 - this.from : this.from;
    this.target = next < distance(hold, this.extra) + brake ? next + 1 : next;
  }

  frame(now: number): LogoFrame | null {
    const ms = Math.max(0, now - this.start);
    const direction = this.direction;
    if (this.jumping) {
      if (ms >= flight) return null;
      const jump = ms / flight;
      const end = direction > 0 ? 1 : 0;
      return { phase: this.from + (end - this.from) * smooth(jump / 0.68), jump, direction };
    }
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
