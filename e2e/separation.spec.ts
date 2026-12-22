import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { captureFileDrags } from "./fileDrag";
import { launch } from "./helpers";

// 分离（规格 05 §5.5、14 §14.6、R18）：伪 Studio（core/tests/fake_studio.py）——确认框、任务、结果
test("分离：确认框选模型、排队、任务结果里的声部", async () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-sep-"));
  const wav = join(dir, "[Group] Sep Show [01].wav");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=f=330:sample_rate=48000:duration=3", "-ac", "2", "-c:a", "pcm_s16le", wav]);
  const out = execFileSync(resolve(process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python"), ["-c", `import sys, json; sys.path.insert(0, 'core/tests'); from fake_studio import make_fake_studio; print(json.dumps(make_fake_studio(__import__('pathlib').Path(${JSON.stringify(join(dir, "studio"))}))))`]).toString();
  const [appPath, dataDir] = JSON.parse(out) as [string, string];
  const { app, page } = await launch();
  await page.evaluate(
    async ([a, d]) => {
      await window.otto.core.request("edits.apply", { batch: { ops: [
        { entity: "setting", id: "studio.app_path", version: 0, fields: { value: a } },
        { entity: "setting", id: "studio.data_dir", version: 0, fields: { value: d } },
      ] } });  // prettier-ignore
    },
    [appPath, dataDir] as const,
  );
  await page.keyboard.press("ControlOrMeta+2");
  await page.evaluate(async (p) => window.otto.core.request("sources.add", { paths: [p] }), wav);
  await page.keyboard.press("Escape");
  await page.getByTestId("source-group").first().click();
  await page.getByTestId("source-row").first().click();
  await page.getByTestId("separate").click();
  const dlg = page.getByTestId("sep-dialog");
  await expect(dlg).toContainText("整片连续音轨 0–3.000 s");
  const models = dlg.getByTestId("sep-models");
  await expect(models).toContainText("fake_vocals · Vocals | Instrumental", { timeout: 20000 });
  await expect(models).toContainText("fake_3track");
  await expect(models).toContainText("fake_rhythm · Bass | Drums");
  await expect(models).not.toContainText("half_downloaded");
  await models.getByText("fake_vocals").click();
  await expect(dlg).toContainText("Vocals → 人声");
  await page.screenshot({ path: ".cache/playwright-results/separation.png" });
  await dlg.getByTestId("sep-submit").click();
  await expect(page.getByText(/已排队分离/)).toBeVisible();
  await expect
    .poll(async () => page.evaluate(async () => ((await window.otto.core.request<Array<{ kind: string; status: string }>>("jobs.list")) as { r: Array<{ kind: string; status: string }> }).r.find((j) => j.kind === "separate")?.status), { timeout: 30000 })
    .toBe("succeeded");
  await page.keyboard.press("ControlOrMeta+j");
  const job = page.getByTestId("job").filter({ hasText: "分离" }).first();
  await job.getByTestId("job-results").click();
  const results = job.getByTestId("sep-results");
  await expect(results).toContainText("Vocals");
  await expect(results).toContainText("Instrumental");
  await expect(results).toContainText("人声");
  await page.screenshot({ path: ".cache/playwright-results/separation-results.png" });
  const { drag } = await captureFileDrags(app, page);
  const stems = await drag(results.getByTestId("sep-drag-all"));
  expect(stems).toHaveLength(2);
  expect(stems[0]).toContain("Vocals");
  expect(stems[1]).toContain("Instrumental");
  expect(await drag(results.getByTestId("sep-play").first())).toEqual([stems[0]]);
  const vocals = results.getByTestId("sep-play").first();
  for (let i = 0; i < 2; i++) {
    await vocals.click();
    await expect(vocals).toHaveAccessibleName("停止");
    await expect(page.getByTestId("dock-now")).toContainText("Vocals");
    await expect(vocals).toHaveAccessibleName("试听");
    await expect(page.getByTestId("dock-replay")).toBeVisible();
  }
  // 再提交同一模型 → 再跑一次
  await page.keyboard.press("Escape");
  await page.getByTestId("separate").click();
  await expect(models).toContainText("fake_vocals");
  await models.getByText("fake_vocals").click();
  await dlg.getByTestId("sep-submit").click();
  // 不做自动复用（DECISIONS §9）：再点一次就再排一个任务
  await expect.poll(async () => page.evaluate(async () => ((await window.otto.core.request("jobs.list")) as { r: Array<{ kind: string; status: string }> }).r.filter((j) => j.kind === "separate" && j.status === "succeeded").length), { timeout: 60000 }).toBe(2);

  // 和选区分离一样，整片可以用没有人声输出的模型，只保留所选声部。
  await page.getByTestId("separate").click();
  await models.getByText("fake_rhythm").click();
  await dlg.getByRole("checkbox", { name: "Drums" }).press("Space");
  await dlg.getByTestId("sep-submit").click();
  await expect.poll(async () => page.evaluate(async () => {
    const req = window.otto.core.request;
    const jobs = (await req("jobs.list")) as { r: Array<{ id: string; kind: string; status: string }> };
    const done = jobs.r.filter((j) => j.kind === "separate" && j.status === "succeeded");
    if (done.length !== 3) return [];
    const results = await Promise.all(done.map(async (job) =>
      ((await req("separation.results", { jobId: job.id })) as { r: Array<{ stem_name: string; input_start: number; input_end: number }> }).r,
    ));
    return results.find((stems) => stems.some((stem) => stem.stem_name === "Drums"))
      ?.map((stem) => [stem.stem_name, stem.input_start, stem.input_end]) ?? [];
  }), { timeout: 30000 }).toEqual([["Drums", 0, 3]]);
  await app.close();
});
