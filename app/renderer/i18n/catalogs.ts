// 首次启动和工作区内的语言切换共用同一套文案（ARCHITECTURE §7）。
import type { Catalog } from "../../shared/i18n";
import en from "./locales/en.json";
import ja from "./locales/ja.json";
import zhCN from "./locales/zh-CN.json";

export const catalogs: Record<string, Catalog> = { "zh-CN": zhCN, en, ja };

export function systemLanguage(locale: string) {
  const language = locale.toLowerCase().split(/[-_]/)[0];
  return language === "zh" ? "zh-CN" : language === "ja" ? "ja" : "en";
}
