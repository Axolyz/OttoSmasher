import { useEffect, useId, useRef, useState } from "react";
import logo from "../assets/logo-136.png";
import { Button } from "../components/Button";
import { t } from "../i18n";
import s from "./Shell.module.css";
import { arrowOffset, LogoMotion, smooth, type LogoFrame } from "./logoMotion";

const arrow =
  "117.69,825.69 710.62,187.52 537.38,161.36 898,126 862.64,486.62 836.48,313.38 198.31,906.31 198.31,825.69";
const wheel = [
  "M137.52 199.13A242 242 0 0 1 -206.23 -126.62L-254.74 -175.13H-80.67V-67.93L-111.56 -94.19A146 146 0 0 0 56.67 134.55V199.13Z",
  "M-137.52 -199.13A242 242 0 0 1 206.23 126.62L254.74 175.13H80.67V67.93L111.56 94.19A146 146 0 0 0 -56.67 -134.55V-199.13Z",
];
// Geometry from brand/logo-transparent.svg. Both directions sample the same
// pose (DECISIONS §13), including the two moving edges of the arrow mask.
function Emblem({ phase, arrowPhase, lean, easing, jump, direction }: LogoFrame) {
  const id = "otto" + useId().replace(/[^a-z0-9]/gi, "");
  const u = (s: string) => "url(#" + id + s + ")";
  const offset = arrowOffset(arrowPhase, easing);
  const angle = 2 * Math.PI * phase;
  const stride = Math.sin(2 * Math.PI * arrowPhase);
  const kick = 6.8 * stride ** 2 - 3 * stride + lean;
  // The rim is nested in the rider's rotating group. Cancel that extra
  // rotation at high speed so the kick doesn't pulse the wheel every turn.
  const spin = 360 * phase - easing * 24 * Math.sin(angle) + (1 - easing) * kick
    + direction * 720 * smooth(jump);
  // Brief anticipation, fast launch, then a much slower return and recoil.
  const out = smooth((jump - 0.1) / 0.17);
  const back = smooth((jump - 0.41) / 0.47);
  const reach = out - back;
  const airborne = reach > 0;
  const squash = -0.18 * Math.sin(Math.PI * Math.min(1, jump / 0.1))
    - 0.12 * Math.sin(Math.PI * Math.max(0, (jump - 0.88) / 0.12));
  const tilt = direction * reach * (12 - 20 * smooth((jump - 0.24) / 0.37));

  const outline = "#1263cf";
  const person = (layer: "mask" | "outline" | "fill") => {
    const shadow = layer !== "fill";
    const color = layer === "mask" ? "black" : layer === "outline" ? outline : "white";
    return (
      <g
        transform={`translate(402 622) scale(${1 + squash}) rotate(${8.214 - kick})`}
        strokeLinejoin="round"
        strokeLinecap="round"
        fill={color}
        stroke={color}
        strokeWidth={shadow ? 40 : 0}
      >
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
        {/* The rim passes in front of the rider. Outline both arrows over the
            torso before filling them so neither tip merges into the seat. */}
        {layer !== "outline" && (
          <g transform={`rotate(${spin})`}>
            {airborne && wheel.map((d) => (
              <path key={"rim" + d} d={d} fill="none" stroke={outline} strokeWidth={40} />
            ))}
            {wheel.map((d) => <path key={d} d={d} />)}
          </g>
        )}
      </g>
    );
  };
  const line = (shadow: boolean) => (
    <polygon
      transform={`translate(${offset} ${-offset})`}
      points={arrow}
      fill={shadow ? "black" : "white"}
      stroke={shadow ? "black" : "none"}
      strokeWidth={40}
      strokeMiterlimit={6}
    />
  );
  return (
    <>
      <svg viewBox="0 0 1024 1024" width="100%" height="100%" aria-hidden>
        <defs>
          <clipPath id={id + "a"}>
            <polygon points="-901.2,1927.3 1927.3,-901.2 159.5,-2668.9 -2668.9,159.5" />
          </clipPath>
          <clipPath id={id + "b"}>
            <polygon points="-902.2,1926.2 1926.2,-902.2 3694,865.6 865.6,3694" />
          </clipPath>
          <mask id={id + "m"}>
            <rect width={1024} height={1024} fill="white" />
            {!airborne && person("mask")}
          </mask>
          {/* Limit the seam to the shaft: the rider closes up behind the tail. */}
          <clipPath id={id + "shaft"}>
            <rect
              x={(-708 + 2 * offset) / Math.SQRT2}
              y={-100}
              width={1480 / Math.SQRT2}
              height={1700}
              transform="rotate(-45)"
            />
          </clipPath>
          <mask id={id + "moving"}>
            <rect width={1024} height={1024} fill="white" />
            <g clipPath={u("shaft")}>
              <path d="M-101 1110 L1110 -101" stroke="black" strokeWidth={20.1} />
              <g clipPath={u("b")}>{line(true)}</g>
            </g>
          </mask>
        </defs>
        {airborne ? line(false) : (
          <>
            <g clipPath={u("a")} mask={u("m")}>{line(false)}</g>
            <g mask={u("moving")}>{person("fill")}</g>
            <g clipPath={u("b")}>{line(false)}</g>
          </>
        )}
      </svg>
      {airborne && (
        <svg
          className={s.logoFlight}
          viewBox="0 0 1024 1024"
          aria-hidden
          style={{
            left: `calc(anchor(center) * ${1 - reach} + ${50 * reach}vw)`,
            top: `calc(anchor(center) * ${1 - reach} + ${50 * reach}vh)`,
            width: `calc(anchor-size(width) * ${1 - reach} + ${76 * reach}vmin)`,
            transform: `translate(-50%, -50%) rotate(${tilt}deg)`,
          }}
        >
          {person("outline")}
          {person("fill")}
        </svg>
      )}
    </>
  );
}

export function RailLogo() {
  const motion = useRef(new LogoMotion());
  const [frame, setFrame] = useState<LogoFrame | null>(null);
  const playing = frame !== null;
  useEffect(() => {
    if (!playing) return;
    let request: number;
    const tick = () => {
      const next = motion.current.frame(performance.now());
      setFrame(next);
      if (next) request = requestAnimationFrame(tick);
    };
    request = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(request);
  }, [playing]);

  function play(direction: 1 | -1) {
    const now = performance.now();
    motion.current.press(now, direction, !window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    setFrame(motion.current.frame(now));
  }

  return (
    <div
      className={s.logo}
      onMouseDownCapture={(e) => e.preventDefault()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        play(-1);
      }}
    >
      <Button variant="flat" aria-label={t("nav.logo")} data-testid="nav-logo" preventFocusOnPress onPress={() => play(1)}>
        {frame ? <Emblem {...frame} /> : <img src={logo} alt="" draggable={false} />}
      </Button>
    </div>
  );
}
