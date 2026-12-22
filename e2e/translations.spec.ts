import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { launch } from "./helpers";

test("独立导入参考译文，台本和采样库共用匹配，显示和检索各自生效", async () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-translations-"));
  const base = "[Group] Translation Show [01]";
  const wav = join(dir, base + ".wav");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=duration=6", wav]);
  writeFileSync(join(dir, base + ".srt"), "1\n00:00:01,000 --> 00:00:02,000\nそんなこと\n\n2\n00:00:02,000 --> 00:00:03,000\nできないよ\n");
  mkdirSync(join(dir, "Translations"));
  const translation = "那种事情我做不到啊";
  writeFileSync(join(dir, "Translations", base + ".srt"), "1\n00:00:01,000 --> 00:00:03,000\n" + translation);
  const { app, page } = await launch();
  try {
    await page.keyboard.press("ControlOrMeta+2");
    await page.evaluate(async (path) => {
      const req = window.otto.core.request;
      const added = await req<Array<{ sourceId: string; assets: Array<{ assetId: string }> }>>("sources.add", { paths: [path] });
      if (!added.ok) throw new Error(added.e.code);
      const src = added.r[0]!;
      const sub = await req("subtitles.importDefault", { sourceId: src.sourceId });
      if (!sub.ok) throw new Error(sub.e.code);
      const sample = await req("samples.create", { assetId: src.assets[0]!.assetId, start: 1.8, end: 2.1, name: "こと（そんなことできないよ）".repeat(6) });
      if (!sample.ok) throw new Error(sample.e.code);
    }, wav);
    await page.keyboard.press("Escape");
    await page.getByTestId("source-group").first().click();
    const source = page.getByTestId("source-row").first();
    await source.click();
    const lines = page.getByTestId("transcript-row");
    await expect(lines).toHaveCount(2);
    await expect(lines.first()).not.toContainText(translation);
    const listen = lines.first().getByTestId("transcript-play");
    const bounds = await lines.first().boundingBox();
    await lines.first().hover();
    await expect(listen).toHaveCSS("opacity", "1");
    expect(await lines.first().boundingBox()).toEqual(bounds);
    await listen.click();
    await expect(page.getByTestId("dock-stop")).toBeVisible();
    await page.getByTestId("dock-stop").click();
    await expect(page.getByTestId("dock-replay")).toBeVisible();
    await source.click({ button: "right" });
    await page.getByTestId("menu-translations").click();
    await expect(page.getByTestId("translations")).toContainText(translation);
    await page.getByTestId("translations-run").click();
    await expect(lines.filter({ hasText: translation })).toHaveCount(2);
    await page.getByTestId("transcript-search").fill("做不到");
    await expect(page.getByTestId("transcript-search-count")).toHaveText("2 处");
    await page.getByTestId("sources-search").fill("做不到");
    await expect(page.getByTestId("line-search-count")).toContainText("2 处");
    await page.getByTestId("sources-search").clear();
    await page.keyboard.press("ControlOrMeta+1");
    await page.getByTestId("library-search").fill("做不到");
    const row = page.getByTestId("sample-row");
    await expect(row).toHaveCount(1);
    await expect(row.getByTestId("sample-translation")).toHaveText(translation);
    const thumb = row.getByTestId("sample-thumb");
    const play = row.getByTestId("sample-play");
    const check = row.locator("label").first();
    await expect(thumb).toHaveCSS("width", "88px");
    await expect(play).toHaveCSS("width", "32px");
    const thumbBefore = (await thumb.boundingBox())!;
    expect((await play.boundingBox())!.x).toBeGreaterThanOrEqual(thumbBefore.x + thumbBefore.width);
    await row.hover();
    const corner = (await check.boundingBox())!;
    expect(corner.x).toBeGreaterThanOrEqual(thumbBefore.x);
    expect(corner.x + corner.width).toBeLessThan(thumbBefore.x + thumbBefore.width);
    await row.getByTestId("sample-translation").click();
    await expect(page.getByTestId("stage-translation")).toContainText(translation);
    expect(await row.evaluate((el) => el.clientHeight === 72 && el.scrollHeight <= el.clientHeight)).toBeTruthy();
    await page.screenshot({ path: ".cache/playwright-results/translation-library.png" });
    const toggle = async (key: string) => {
      await page.keyboard.press("ControlOrMeta+,");
      await page.getByTestId("settings-group-subtitle").click();
      const field = page.getByTestId("setting-subtitle.translation_" + key).getByRole("switch");
      await expect(field).toBeChecked();
      await field.press("Space");
      await expect(field).not.toBeChecked();
      await page.keyboard.press("Escape");
    };
    await toggle("display");
    await expect(row).toHaveCount(1);
    await expect(page.getByTestId("sample-translation")).toHaveCount(0);
    await expect(page.getByTestId("stage-translation")).toHaveCount(0);
    expect(await row.evaluate((el) => el.clientHeight === 72 && el.scrollHeight <= el.clientHeight)).toBeTruthy();
    await row.screenshot({ path: ".cache/playwright-results/sample-two-lines.png" });
    await toggle("search");
    await expect(row).toHaveCount(0);
    await page.getByTestId("library-search").fill("そんな");
    await expect(row).toHaveCount(1);
    await page.keyboard.press("ControlOrMeta+2");
    await source.click({ button: "right" });
    await page.getByTestId("menu-translations").click();
    await page.getByTestId("translations-remove").click();
    await page.getByTestId("translations-confirm").getByTestId("confirm-ok").click();
    await expect(page.getByTestId("translations")).toHaveCount(0);
    await expect(lines).toHaveCount(2);
  } finally {
    await app.close();
  }
});

test("作品组批量导入译文，手选缺少的 ASS 并整份替换", async () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-group-translations-"));
  mkdirSync(join(dir, "Translations"));
  const paths = ["01", "02"].map((episode) => {
    const wav = join(dir, `[Group] References [${episode}].wav`);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=duration=3", wav]);
    return wav;
  });
  const auto = join(dir, "Translations", "[Group] References [01].srt");
  const manual = join(dir, "manual.ass");
  writeFileSync(auto, "1\n00:00:00,000 --> 00:00:01,000\n原来的译文");
  writeFileSync(manual, "[Events]\nFormat: Start, End, Text\nDialogue: 0:00:00.00,0:00:01.00,手选的译文");
  const { app, page } = await launch();
  try {
    await app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog;
    }, manual);
    await page.keyboard.press("ControlOrMeta+2");
    await page.evaluate(async (paths) => {
      const added = await window.otto.core.request("sources.add", { paths });
      if (!added.ok) throw new Error(added.e.code);
    }, paths);
    await page.keyboard.press("Escape");
    const open = async () => {
      await page.getByTestId("source-group").first().click({ button: "right" });
      await page.getByTestId("menu-translations").click();
    };
    const sheet = page.getByTestId("translations");
    await open();
    await sheet.getByTestId("table-row").filter({ hasText: "未找到同名译文" }).getByText("选择字幕文件…").click();
    await expect(sheet).toContainText("手选的译文");
    await expect(sheet.getByTestId("translations-run")).toContainText("2");
    await sheet.getByTestId("translations-run").click();
    await expect(sheet).toHaveCount(0);
    writeFileSync(auto, "1\n00:00:00,000 --> 00:00:01,000\n更新的译文");
    await open();
    await expect(sheet).toContainText("更新的译文");
    await expect(sheet).toContainText("手选的译文");
    await sheet.getByTestId("translations-run").click();
    await page.getByTestId("translations-confirm").getByTestId("confirm-ok").click();
    await expect(sheet).toHaveCount(0);
  } finally {
    await app.close();
  }
});
