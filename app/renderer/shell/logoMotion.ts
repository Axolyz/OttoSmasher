// DECISIONS §13. Times are performance.now() milliseconds, distances are turns.
const period = 1320;
const grace = 200; // 5 taps/s still loop, shorter than one 220 ms turn at 6x
const minLanding = 800;
const maxSpeed = 6;
const sustain = 2000;
const hitWindow = 1000;
const hitsNeeded = 7;
const flight = 700;
const brake = 0.12;

type Direction = 1 | -1;
// easing weights the single-click speed variation. At 6x both tracks run uniformly.
type Pose = { phase: number; arrowPhase: number; lean: number; easing: number };
export type LogoFrame = Pose & { jump: number; direction: Direction };
const rest: Pose = { phase: 0, arrowPhase: 0, lean: 0, easing: 1 };
type Start = { start: number; direction: Direction };
type Run = Start & { from: Pose; speed: number };
type Loop = Run & { kind: "loop"; atStop: Pose; slowdownMs: number; seatedMs: number };
type Motion = (Start & { kind: "single" }) | Loop;
type Jump = Start & { from: Pose };

export function smooth(x: number) {
  const u = Math.max(0, Math.min(1, x));
  return u * u * (3 - 2 * u);
}

const wrap = (turns: number) => turns - Math.floor(turns);

function single(ms: number, direction: Direction): Pose {
  // Symmetric ramps keep a right click the exact reverse of a left click.
  let travel = (ms / period) * (1 + 2 * brake) - brake;
  if (travel < brake) travel = (travel + brake) ** 2 / (4 * brake);
  if (1 - travel < brake) travel = 1 - (1 - travel + brake) ** 2 / (4 * brake);
  const phase = wrap(direction * travel);
  return { ...rest, phase, arrowPhase: phase };
}

function loop(start: number, direction: Direction, from: Pose, speed: number): Loop {
  const run = { start, direction, from, speed };
  // Evaluate the exact end of the input window, even if a frame gets skipped.
  const atStop = running(run, grace);
  const rate = speed / period;
  const left = wrap(-direction * atStop.arrowPhase);
  const seatedMs = (left + Math.min(brake, left)) / rate;

  // The wheel may be out of sync with the arrow after resuming mid-landing.
  // Leave time for the rider to settle after the arrow seats. Average speed
  // during braking is half the initial rate, ending on a whole turn.
  const wheel = atStop.phase * direction;
  const end = Math.ceil(wheel + Math.max(minLanding, seatedMs + 250) * rate / 2);
  const slowdownMs = 2 * (end - wheel) / rate;
  return { kind: "loop", ...run, atStop, slowdownMs, seatedMs };
}

function running({ from, speed, direction }: Run, ms: number): Pose {
  // A tap changes the rate, not the pose. Blend the easing weight as well:
  // switching curves instantly would displace the arrow even at the same phase.
  const travel = ms * speed / period;
  const easing = 1 - smooth((speed - 1) / (maxSpeed - 1));
  const blend = smooth(Math.max(ms / grace, travel * 3));
  return {
    phase: wrap(from.phase + direction * travel),
    arrowPhase: wrap(from.arrowPhase + direction * travel),
    lean: from.lean * (1 - blend),
    easing: from.easing + (easing - from.easing) * blend,
  };
}

function landing(motion: Loop, ms: number): Pose {
  const { speed, direction, slowdownMs, atStop, seatedMs } = motion;
  const rate = speed / period;
  const u = ms / slowdownMs;
  // Integral of 1 - smooth(u), ending at zero speed and acceleration.
  const coast = rate * slowdownMs * (u - u ** 3 + 0.5 * u ** 4);
  const phase = wrap(atStop.phase + direction * coast);

  // Only finish the pass in progress. Brake over its last fraction of a turn.
  const left = wrap(-direction * atStop.arrowPhase);
  const ramp = Math.min(brake, left);
  let remaining = left - ms * rate;
  if (remaining <= -ramp) remaining = 0;
  else if (remaining < ramp) remaining = (remaining + ramp) ** 2 / (4 * ramp);
  const arrowPhase = wrap(-direction * remaining);
  const settle = smooth((ms - seatedMs) / (slowdownMs - seatedMs));
  return { phase, arrowPhase, lean: 5 * Math.sin(Math.PI * settle) ** 2, easing: atStop.easing };
}

export class LogoMotion {
  private motion: Motion | null = null;
  private jump: Jump | null = null;
  private hits: number[] = [];
  private fullSpeedSince: number | null = null;

  press(now: number, direction: Direction, allowJump: boolean) {
    if (this.jump && now < this.jump.start + flight) {
      // Continue at full speed on landing only if the user is still tapping.
      const resume = this.jump.start + flight;
      if (resume - now <= grace) {
        this.fullSpeedSince = resume;
        this.motion = loop(resume, direction, { ...rest, easing: 0 }, maxSpeed);
      }
      return;
    }
    this.jump = null;
    const from = this.frame(now);
    const previous = this.motion;
    const gap = previous ? now - previous.start : Infinity;
    const speed = previous?.kind === "loop" ? previous.speed * (1 - smooth((gap - grace) / previous.slowdownMs)) : 1;
    const nextSpeed = from ? Math.min(maxSpeed, Math.max(1, speed) + 0.75) : 1;

    if (gap > grace || nextSpeed < maxSpeed) this.fullSpeedSince = null;
    if (nextSpeed === maxSpeed) this.fullSpeedSince ??= now;
    this.hits.push(now);
    if (this.hits.length > hitsNeeded) this.hits.shift();
    if (from && allowJump && this.fullSpeedSince !== null && now - this.fullSpeedSince >= sustain &&
        this.hits.length === hitsNeeded && now - this.hits[0]! < hitWindow) {
      this.jump = { start: now, from, direction };
      this.hits = [];
      this.fullSpeedSince = null;
      this.motion = null;
      return;
    }
    this.motion = from ? loop(now, direction, from, nextSpeed) : { kind: "single", start: now, direction };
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
        easing: from.easing, jump, direction,
      };
    }
    const motion = this.motion;
    if (!motion) return null;
    const ms = now - motion.start;
    const direction = motion.direction;
    if (motion.kind === "single") {
      return ms < period ? { ...single(ms, direction), jump: 0, direction } : null;
    }
    if (ms >= grace + motion.slowdownMs) return null;
    const pose = ms <= grace ? running(motion, ms) : landing(motion, ms - grace);
    return { ...pose, jump: 0, direction };
  }
}

// Both ends and the mask stroke clear the viewBox before the arrow wraps.
export function arrowOffset(phase: number, easing: number) {
  const travel = phase - (easing * 0.78 * Math.sin(2 * Math.PI * phase)) / (2 * Math.PI);
  return 1920 * (travel < 0.5 ? travel : travel - 1);
}
