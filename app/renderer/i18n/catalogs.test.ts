import { expect, it } from "vitest";
import { catalogs, systemLanguage } from "./catalogs";

it.each([
  ["ja", "ja"], ["ja-JP", "ja"], ["JA_jp", "ja"], ["zh-Hant", "zh-CN"], ["en-US", "en"], ["fr", "en"],
])("selects a bundled language for %s", (system, expected) => {
  expect(systemLanguage(system)).toBe(expected);
  expect(catalogs[expected]).toBeDefined();
});

it("distinguishes dialogue timing, music tempo and voice material", () => {
  const ja = catalogs.ja!;
  expect(ja["library.auditionBoth"]).toContain("セリフ合わせ");
  expect(ja["music.auditionBoth"]).toContain("テンポ");
  expect(ja["music.auditionBoth"]).not.toContain("セリフ合わせ");
  expect(ja["nav.voices"]).toBe("人力素材");
  expect(ja["agentPanel.prompt"]).toContain("guide --lang en");
});
