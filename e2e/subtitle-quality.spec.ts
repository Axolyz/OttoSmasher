import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { launch } from "./helpers";

test("台本质检等待人声、显式原混音、筛选、定位、听审和改后复验", async () => {
  const dir = mkdtempSync(join(resolve(".cache"), "qc-"));
  const audio = join(dir, "Check Show 01.wav");
  const srt = join(dir, "Check Show 01.srt");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=f=440:sample_rate=48000:duration=6", audio]);
  const original = "1\n00:00:01,000 --> 00:00:02,000\nあ\n\n2\n00:00:02,000 --> 00:00:03,000\nい\n";
  writeFileSync(srt, original);
  const { app, page } = await launch();
  try {
    await page.keyboard.press("ControlOrMeta+2");
    const sourceId = await page.evaluate(async (path) => {
      const add = await window.otto.core.request<{ sourceId: string }[]>("sources.add", { paths: [path] });
      if (!add.ok) throw Error(add.e.code);
      const id = add.r[0]!.sourceId;
      await window.otto.core.request("subtitles.importDefault", { sourceId: id });
      return id;
    }, audio);
    await page.keyboard.press("Escape");
    await page.getByTestId("source-group").first().click();
    await page.getByTestId("source-row").first().click();
    await page.getByTestId("open-quality").click();
    const coverage = page.getByTestId("qc-coverage");
    await expect(coverage).toHaveAttribute("data-status", "waiting");
    await expect(coverage).toContainText("0/4");
    await page.getByTestId("qc-track").getByRole("button").click();
    await page.getByRole("option", { name: /原混音/ }).click();
    await expect(coverage).toHaveAttribute("data-status", "ready");
    await expect(coverage).toContainText("声学 4/4");
    await expect(page.getByTestId("qc-row")).toHaveCount(2);
    // 双击的第二次单击也会定位。任何迟到的 seek 都不能清掉句末截停。
    await page.evaluate(() => {
      const states: { time: number | null; playing: boolean; ended: boolean }[] = [];
      Object.assign(window, { qcStates: states });
      window.otto.player.onState((s) => { if (s.player === "source") states.push(s); });
    });
    const states = () => page.evaluate(() =>
      (window as unknown as { qcStates: { time: number | null; playing: boolean; ended: boolean }[] }).qcStates);
    await page.getByTestId("qc-row").first().dblclick();
    await expect.poll(async () => (await states()).some((s) => s.playing)).toBe(true);
    await expect.poll(async () => (await states()).find((s) => s.ended)?.time).toBeCloseTo(2, 2);
    await expect.poll(async () => (await states()).at(-1)?.playing).toBe(false);
    await page.getByTestId("quality").screenshot({ path: ".cache/playwright-results/subtitle-quality.png" });
    await page.getByTestId("qc-head").click();
    await page.getByTestId("qc-tail").click();
    await page.getByTestId("qc-listened").click();
    await expect(page.getByTestId("qc-progress")).toContainText("1/2");
    await page.getByTestId("qc-filter").getByRole("button").click();
    await page.getByRole("option", { name: "全部台词" }).click();
    await page.evaluate(async (sourceId) => {
      const scan = await window.otto.core.request<{ rows: { id: string; version: number }[] }>("subtitleQuality.scan", { sourceId });
      if (!scan.ok) throw Error(scan.e.code);
      const { id, version } = scan.r.rows[0]!;
      const result = await window.otto.core.request("edits.apply", { batch: { label: { code: "segment-edit", args: {} },
        ops: [{ entity: "segment", id, version, fields: { end: 1.8 } }] } });
      if (!result.ok) throw Error(result.e.code);
    }, sourceId);
    await expect(page.getByTestId("qc-progress")).toContainText("0/2");
    await expect(coverage).toHaveAttribute("data-status", "ready");
    // 区间变更后立即更新，完全包含的第一句默认收起，跨出 OP 的第二句保留。
    await page.evaluate(async (sourceId) => {
      const result = await window.otto.core.request("oped.add", { sourceId, kind: "OP", start: 1, end: 2.5 });
      if (!result.ok) throw Error(result.e.code);
    }, sourceId);
    await expect(page.getByTestId("qc-row")).toHaveCount(1);
    await expect(page.getByTestId("qc-row")).toContainText("い");
    await expect(coverage).toContainText("声学 4/4");
    await page.getByTestId("qc-oped").click();
    await expect(page.getByTestId("qc-row")).toHaveCount(2);
    await expect(page.getByTestId("qc-row").first()).toContainText("OP");
    await page.getByTestId("qc-oped").click();
    await expect(page.getByTestId("qc-row")).toHaveCount(1);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(page.getByTestId("qc-row")).toHaveCount(2);
    await page.getByTestId("qc-close").click();
    await expect(page.getByTestId("transcript-row")).toHaveCount(2);
    expect(readFileSync(srt, "utf8")).toBe(original);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
