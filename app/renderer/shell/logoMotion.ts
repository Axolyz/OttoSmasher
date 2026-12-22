// All times use performance.now() in milliseconds. One turn is a complete logo.
const period = 1320;
const hold = 200;
const minLanding = 800;
const maxSpeed = 6;
const sustain = 2000;
const hitWindow = 1000;
const hitsNeeded = 7;
const flight = 700;
const brake = 0.12; // easing distance in turns

// Both phases run from 0 to 1. The wheel can coast through multiple turns,
// while the arrow stops at its first resting pose after a tap.
type Pose = { phase: number; arrowPhase: number; lean: number };
const rest: Pose = { phase: 0, arrowPhase: 0, lean: 0 };
export type LogoFrame = Pose & { jump: number; direction: 1 | -1 };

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
  private from = rest;
  private direction: 1 | -1 = 1;
  private speed = 1;
  private slowdownMs = 0;
  private hits: number[] = [];
  private fullSpeedSince: number | null = null;
  private jump: { start: number; from: Pose; direction: 1 | -1 } | null = null;

  press(now: number, direction: 1 | -1, allowJump: boolean) {
    if (this.jump && now < this.jump.start + flight) {
      // Keep the flight uninterrupted. Only ongoing tapping at landing
      // carries the speed into the next turn, in the last direction tapped.
      const landing = this.jump.start + flight;
      if (landing - now <= hold) {
        this.fullSpeedSince = landing;
        this.roll(landing, rest, direction, maxSpeed);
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
    const from = current ?? rest;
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

  private roll(start: number, from: Pose, direction: 1 | -1, speed: number) {
    this.start = start;
    this.from = from;
    this.speed = speed;
    this.direction = direction;
    this.slowdownMs = 0;
    if (speed === 1) return;

    // In the direction of travel, choose the first whole turn that leaves
    // at least minLanding milliseconds to slow down after the last tap.
    const rate = speed / period;
    const afterHold = from.phase * direction + hold * rate;
    const end = Math.ceil(afterHold + minLanding * rate / 2);
    this.slowdownMs = 2 * (end - afterHold) / rate;
  }

  frame(now: number): LogoFrame | null {
    if (this.jump && now < this.jump.start + flight) {
      const { start, from, direction } = this.jump;
      const jump = (now - start) / flight;
      const end = direction > 0 ? 1 : 0;
      const progress = smooth(jump / 0.68);
      return {
        phase: from.phase + (end - from.phase) * progress,
        arrowPhase: from.arrowPhase === 0 ? 0 : from.arrowPhase + (end - from.arrowPhase) * progress,
        lean: from.lean * (1 - progress),
        jump, direction,
      };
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
    const wheel = this.from.phase + direction * travel;
    const phase = wheel - Math.floor(wheel);
    if (!this.slowdownMs) return { phase, arrowPhase: phase, lean: 0, jump: 0, direction };

    // A tap only powers the current arrow pass. Don't wait for the wheel's
    // 200 ms grace period: at 6x that's almost another full turn.
    const left = (direction > 0 ? 1 - this.from.arrowPhase : this.from.arrowPhase) || 1;
    const ramp = Math.min(brake, left);
    const rate = this.speed / period;
    const remaining = left - ms * rate;
    const eased = remaining >= ramp ? remaining : Math.max(0, remaining + ramp) ** 2 / (4 * ramp);
    const arrowPhase = (direction > 0 ? 1 - eased : eased) % 1;

    // Once the arrow seats, lean back once and settle as the wheel slows.
    // A new tap picks up this pose and blends out the residual lean.
    const seated = Math.max(hold, (left + ramp) / rate);
    const settle = smooth((ms - seated) / (hold + this.slowdownMs - seated));
    const lean = this.from.lean * (1 - smooth(ms / 160)) + 5 * Math.sin(Math.PI * settle);
    return { phase, arrowPhase, lean, jump: 0, direction };
  }
}

// The arrow travels along (+x, -y). Wrap only once both ends and the
// mask stroke are outside the 1024-unit viewBox, including in reverse.
export function arrowOffset(phase: number) {
  const travel = phase - (0.78 * Math.sin(2 * Math.PI * phase)) / (2 * Math.PI);
  return 1920 * (travel < 0.5 ? travel : travel - 1);
}
