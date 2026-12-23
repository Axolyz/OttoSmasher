// 性质四选一（规格 04 §4.2.7）：分段选择 + 性质色圆点；数字键 1/2/3/0 的顺序与这里一致。
import type { Nature } from "../api/types";
import { t } from "../i18n";
import { Segmented } from "./Controls";
import s from "./NaturePicker.module.css";

export const NATURES: Nature[] = ["speech", "pitched", "unpitched", "music", "unclassified"];
export const NATURE_KEYS: Record<string, Nature> = { "1": "speech", "2": "pitched", "3": "unpitched", "4": "music", "0": "unclassified" };

export function NatureDot({ nature }: { nature: Nature }) {
  return <span className={s.dot} data-nature={nature} title={t(`nature.${nature}`)} aria-hidden />;
}

export function NaturePicker(props: { value: Nature; onChange: (n: Nature) => void; testId?: string }) {
  return (
    <Segmented<Nature> wrap
      value={props.value}
      onChange={props.onChange}
      label={t("nature.label")}
      testId={props.testId}
      options={NATURES.map((n) => ({ id: n, label: t(`nature.${n}`), mark: <NatureDot nature={n} />, data: { "data-nature": n } }))}
    />
  );
}
