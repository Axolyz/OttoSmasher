// All times use performance.now() in milliseconds. One turn is a complete logo.
const period = 1320;
const hold = 200;
const minLanding = 800;
const maxSpeed = 6;
const sustain = 2000;
const hitWindow = 1000;
const hitsNeeded = 7;
const flight = 700;
const brake = 0.12; // symmetric ramps for a single click

export type LogoFrame = { phase: number; jump: number; direction: 1 | -1 };

export function smooth(x: number) {
  const u = Math.max(0, Math.min(1, x));
  return u * u * (3 - 2 * u);
}

// Integrate 1 - smooth(u) so both speed and acceleration reach zero at
// the resting pose. The average speed over the whole ramp is half the entry speed.
function landingDistance(u: number) {
  return u - u ** 3 + 0.5 * u ** 4;
}

export class LogoMotion {
  private start = -Infinity;
  private from = 0;
  private direction: 1 | -1 = 1;
  private speed = 1;
  private slowdownMs = 0;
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
        this.roll(landing, 0, direction, maxSpeed);
      }
      return;
    }
    this.jump = null;
    const current = this.frame(now);
    const gap = now - this.start;
    const elapsed = this.slowdownMs ? smooth((gap - hold) / this.slowdownMs) : 0;
    const speed = current ? Math.min(maxSpeed, Math.max(1, this.speed * (1 - elapsed)) + 0.75) : 1;
    // Even a short coast breaks the streak, including when this tap restores 6x.
    if (gap > hold || speed < maxSpeed) this.fullSpeedSince = null;
    if (speed === maxSpeed) this.fullSpeedSince ??= now;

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
    this.roll(now, from, direction, speed);
  }

  private roll(start: number, from: number, direction: 1 | -1, speed: number) {
    this.start = start;
    this.from = from;
    this.speed = speed;
    this.direction = direction;
    this.slowdownMs = 0;
    if (speed === 1) return;

    // In the direction of travel, choose the first whole turn that leaves
    // at least minLanding milliseconds to slow down after the last tap.
    const rate = speed / period;
    const afterHold = from * direction + hold * rate;
    const end = Math.ceil(afterHold + minLanding * rate / 2);
    this.slowdownMs = 2 * (end - afterHold) / rate;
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
    let travel: number;
    if (this.slowdownMs) {
      if (ms >= hold + this.slowdownMs) return null;
      const u = Math.max(0, ms - hold) / this.slowdownMs;
      travel = (Math.min(ms, hold) + this.slowdownMs * landingDistance(u)) * this.speed / period;
    } else {
      if (ms >= period) return null;
      travel = (ms / period) * (1 + 2 * brake) - brake;
      if (travel < brake) travel = (travel + brake) ** 2 / (4 * brake);
      if (1 - travel < brake) travel = 1 - (1 - travel + brake) ** 2 / (4 * brake);
    }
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
