import { t } from "../i18n";
import s from "./Controls.module.css";

// DECISIONS §13. Presentation only. Removing an entry graduates it everywhere.
const betaFeatures = new Set<string>(["lookup", "voices", "utau", "pitch", "timbre", "transient"]);

export function featureLabel(feature: string, label: string) {
  return betaFeatures.has(feature) ? label + " " + t("common.beta") : label;
}

export function Beta({ feature }: { feature: string }) {
  return betaFeatures.has(feature) ? <span className={s.beta}>{t("common.beta")}</span> : null;
}
