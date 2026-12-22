import { useEffect, useId, useState } from "react";
import logo from "../assets/logo-136.png";
import { Button } from "../components/Button";
import { t } from "../i18n";
import s from "./Shell.module.css";

// ottovideo V7.15, film/src/v2/Brand.tsx (followArrow), in seconds.
// Same two cubic-bezier curves as release/ui, evaluated without a Remotion runtime.
const step = (t: number, a: number, b: number) => Math.min(1, Math.max(0, (t - a) / (b - a)));
function ease(t: number, a: number, b: number) {
  const u = step(t, a, b);
  return u * u * u * (10 + u * (-15 + 6 * u));
}

function curve(x1: number, y1: number) {
  const cubic = (u: number, p: number, q: number) =>
    u * (3 * (1 - u) * ((1 - u) * p + u * q) + u * u);
  return (t: number, a: number, b: number) => {
    const x = step(t, a, b);
    if (x === 0 || x === 1) return x;
    let lo = 0, hi = 1;
    for (let i = 0; i < 16; i++) {
      const u = (lo + hi) / 2;
      if (cubic(u, x1, 0.16) < x) lo = u;
      else hi = u;
    }
    return cubic((lo + hi) / 2, y1, 1);
  };
}
const arc = curve(0.43, 0.02);
const land = curve(0.16, 0.76);

const arrow =
  "117.69,825.69 710.62,187.52 537.38,161.36 898,126 862.64,486.62 836.48,313.38 198.31,906.31 198.31,825.69";
const wheel = [
  "M137.52 199.13A242 242 0 0 1 -206.23 -126.62L-254.74 -175.13H-80.67V-67.93L-111.56 -94.19A146 146 0 0 0 56.67 134.55V199.13Z",
  "M-137.52 -199.13A242 242 0 0 1 206.23 126.62L254.74 175.13H80.67V67.93L111.56 94.19A146 146 0 0 0 -56.67 -134.55V-199.13Z",
];
// Direct geometry from brand/logo-transparent.svg. Rotating only the two
// wheel paths keeps the rider still and the brand's over/under masks intact.
function Emblem({ time: t }: { time: number }) {
  const enter = land(t, 0, 0.75);
  const beat = ease(t, 0.16, 0.98);
  const scale = ((293 - 17 * beat) / 276) * (1 - 0.21 * (1 - enter) + 0.014 * Math.sin(beat * Math.PI));
  const id = "otto" + useId().replace(/[^a-z0-9]/gi, "");
  const u = (s: string) => "url(#" + id + s + ")";
  const push = 1 - arc(t, 0.18, 0.64),
    spin = 1 - land(t, 0.18, 1.32);
  const kick = 6.8 * Math.sin(step(t, 0.36, 0.88) * Math.PI);
  const person = (shadow: boolean) => (
    <g
      transform={"translate(402 622) rotate(" + (8.214 - kick) + ")"}
      strokeLinejoin="round"
      strokeLinecap="round"
      fill={shadow ? "black" : "white"}
      stroke={shadow ? "black" : "white"}
      strokeWidth={shadow ? 40 : 0}
    >
      <g transform={"rotate(" + -248 * spin + ")"}>
        {wheel.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
      <path d="M-52.67 -234.20Q-26.67 -246.20 -4.67 -270.20L74.88 -343.68 197.76 -324.48Q224.64 -301.44 203.52 -272.64L142.23 -157.09 -38.67 -150.55Z" />
      <path
        d="M-103.7 -347.5L9.6 -437.8 178.6 -303.4"
        fill="none"
        strokeWidth={shadow ? 118 : 78}
      />
      <path
        d="M114.6 -176.2L331.2 -191.1 324.8 82.0"
        fill="none"
        strokeWidth={shadow ? 132 : 92}
      />
      <circle cx={276} cy={-410.9} r={74} />
    </g>
  );
  const line = (shadow: boolean) => (
    <polygon
      transform={"translate(" + -820 * push + " " + 820 * push + ")"}
      points={arrow}
      opacity={ease(t, 0.235, 0.355)}
      fill={shadow ? "black" : "white"}
      stroke={shadow ? "black" : "none"}
      strokeWidth={40}
      strokeMiterlimit={6}
    />
  );
  return (
    <svg
      viewBox="0 0 1024 1024"
      width="100%"
      height="100%"
      aria-hidden
      style={{ opacity: enter, transform: `translateY(${(20 / 276) * (1 - enter) * 100}%) scale(${scale})` }}
    >
      <defs>
        <clipPath id={id + "a"}>
          <polygon points="-901.2,1927.3 1927.3,-901.2 159.5,-2668.9 -2668.9,159.5" />
        </clipPath>
        <clipPath id={id + "b"}>
          <polygon points="-902.2,1926.2 1926.2,-902.2 3694,865.6 865.6,3694" />
        </clipPath>
        <mask id={id + "m"}>
          <rect width={1024} height={1024} fill="white" />
          {person(true)}
        </mask>
        {/* A single unbroken silhouette until the moving tip reaches it. */}
        <clipPath id={id + "tip"}>
          <rect
            x={-2400}
            y={-2100}
            width={2400 + (772 - 1640 * push) / Math.SQRT2}
            height={4200}
            transform="rotate(-45)"
          />
        </clipPath>
        <mask id={id + "moving"}>
          <rect width={1024} height={1024} fill="white" />
          <g clipPath={u("tip")} opacity={ease(t, 0.235, 0.355)}>
            <path d="M-101 1110 L1110 -101" stroke="black" strokeWidth={20.1} />
            <g clipPath={u("b")}>{line(true)}</g>
          </g>
        </mask>
      </defs>
      {t < 0.245 ? (
        person(false)
      ) : (
        <>
          <g clipPath={u("a")} mask={u("m")}>
            {line(false)}
          </g>
          <g mask={u("moving")}>{person(false)}</g>
          <g clipPath={u("b")}>{line(false)}</g>
        </>
      )}
    </svg>
  );
}

export function RailLogo() {
  const [time, setTime] = useState<number | null>(null);
  const playing = time != null;
  useEffect(() => {
    if (!playing) return;
    const start = performance.now();
    const tick = (now: number) => {
      const elapsed = (now - start) / 1000;
      if (elapsed >= 1.32) return setTime(null);
      setTime(elapsed);
      frame = requestAnimationFrame(tick);
    };
    let frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  return (
    <div className={s.logo}>
      <Button variant="flat" aria-label={t("nav.logo")} data-testid="nav-logo" onPress={() => !playing && setTime(0)}>
        {time == null ? <img src={logo} alt="" draggable={false} /> : <Emblem time={time} />}
      </Button>
    </div>
  );
}
