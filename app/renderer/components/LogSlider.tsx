// 等距刻度代表相同的倍率变化。可关闭时，0 到首个正刻度单独线性过渡。
import { t } from "../i18n";
import s from "./Fields.module.css";

const STEPS = 56; // 每翻倍的步数，±18 步落在常用的 0.8× / 1.25×（三位小数）。
const ticks = {
  weight: [0, .25, .5, 1, 2, 4],
  speed: [.5, Math.SQRT1_2, 1, Math.SQRT2, 2],
};

export function LogSlider(props: {
  scale: keyof typeof ticks;
  value: number;
  onChange: (value: number) => void;
  label: string;
  testId?: string;
}) {
  const { scale, value, onChange } = props;
  const weight = scale === "weight";
  const position = weight && value < .25 ? value * 4 - 3 : Math.log2(value);
  const format = (n: number) => n === 0 ? t("common.off") : n + "×";
  return (
    <div className={s.logSlider}>
      <input type="range" aria-label={props.label} aria-valuetext={format(value)} data-testid={props.testId}
        min={(weight ? -3 : -1) * STEPS} max={(weight ? 2 : 1) * STEPS} value={Math.round(position * STEPS)}
        onChange={e => {
          const p = e.currentTarget.valueAsNumber / STEPS;
          onChange(+(p < -2 ? (p + 3) / 4 : 2 ** p).toFixed(3));
        }} />
      <div className={s.logTicks} aria-hidden="true">
        {ticks[scale].map(n => <span key={n}>{format(+n.toFixed(3))}</span>)}
      </div>
    </div>
  );
}
