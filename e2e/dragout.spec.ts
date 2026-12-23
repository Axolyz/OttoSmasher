import { captureFileDrags } from "./fileDrag";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { launch } from "./helpers";

// 拖出（规格 12 §12.2、16 R21.8）：⌥ + 拖动越过 4 px 才生成，生成后交给系统拖拽。
// 在主进程截下系统拖拽的参数，核对文件及 macOS 原生拖出收到的 URL。
test("拖出：时间线选区、勾选集、未越过阈值不生成", async () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-drag-"));
  const wav = join(dir, "拖出 ♪.wav");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=duration=4", wav]);
  const { app, page, workspace } = await launch();
  const { drags, drag } = await captureFileDrags(app, page);
  await page.keyboard.press("ControlOrMeta+2");
  const sid = await page.evaluate(async (p) => {
    const r = (await window.otto.core.request<Array<{ sourceId: string }>>("sources.add", { paths: [p] })) as { r: Array<{ sourceId: string }> };
    return r.r[0]!.sourceId;
  }, wav);
  await page.getByTestId("source-group").first().click();
  await page.locator(`[data-testid="source-row"][data-id="${sid}"]`).click();
  await expect(page.getByTestId("source-viewer").getByTestId("timeline-status")).toHaveCount(0, { timeout: 15000 });
  const tl = (await page.getByTestId("source-viewer").getByTestId("timeline").boundingBox())!;
  const y = tl.y + tl.height / 2;
  await page.mouse.move(tl.x + tl.width * 0.25, y);
  await page.mouse.down();
  await page.mouse.move(tl.x + tl.width * 0.5, y, { steps: 5 });
  await page.mouse.up();

  // ⌥ 在选区内按下但只动 3 px：不生成
  await page.keyboard.down("Alt");
  await page.mouse.move(tl.x + tl.width * 0.35, y);
  await page.mouse.down();
  await page.mouse.move(tl.x + tl.width * 0.35 + 3, y);
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(await drags()).toEqual([]);

  // 越过 4 px：生成选区 WAV 并发起系统拖拽
  await page.mouse.down();
  await page.mouse.move(tl.x + tl.width * 0.35 + 30, y, { steps: 4 });
  await expect.poll(async () => (await drags()).length).toBe(1);
  await page.mouse.up();
  await page.keyboard.up("Alt");
  const [first] = await drags();
  expect(first).toHaveLength(1);
  expect(existsSync(first![0]!)).toBe(true);
  expect(first![0]!.startsWith(join(workspace, "Library", "DragOut"))).toBe(true);
  // 选区没被这次拖动改掉（⌥ 拖动不是普通选区拖动）
  await expect(page.getByTestId("readout")).toHaveAttribute("data-a", /\d/);

  // A bounded source selection also becomes the last successful audition.
  await page.getByTestId("play-selection").click();
  await expect(page.getByTestId("dock-stop")).toBeVisible();
  await expect(page.getByTestId("dock-replay")).toBeVisible();
  await page.getByTestId("dock-replay").click();
  await expect(page.getByTestId("dock-stop")).toBeVisible();
  await page.getByTestId("dock-stop").click();

  // 采样库：两个采样都勾选，拖批量栏取勾选集，行上 ⌥ 拖仍只取本行
  await page.evaluate(async (s) => {
    const a = (await window.otto.core.request<Array<{ id: string }>>("assets.listForSource", { sourceId: s })) as { r: Array<{ id: string }> };
    await window.otto.core.request("samples.create", { assetId: a.r[0]!.id, start: 0.5, end: 1.0, name: "か\u3099 #一" });
    await window.otto.core.request("samples.create", { assetId: a.r[0]!.id, start: 1.5, end: 2.0, name: "二" });
  }, sid);
  await page.keyboard.press("ControlOrMeta+1");
  const rows = page.getByTestId("sample-row");
  await expect(rows).toHaveCount(2);
  for (const i of [0, 1]) await rows.nth(i).locator("label").first().click();
  const rb = (await page.getByTestId("batch-actions").boundingBox())!;
  await page.mouse.move(rb.x + rb.width * 0.5, rb.y + rb.height / 2);
  await page.mouse.down();
  await page.mouse.move(rb.x + rb.width * 0.5 + 40, rb.y + rb.height / 2, { steps: 4 });
  await expect.poll(async () => (await drags()).length).toBe(2);
  await page.mouse.up();
  const second = (await drags())[1]!;
  expect(second).toHaveLength(2);
  expect(second.map((p) => basename(p).split("__")[0]).sort()).toEqual(["が #一", "二"]);
  if (process.platform === "darwin") {
    const nativeDrags = await app.evaluate(() => (globalThis as unknown as { __dragUrls: string[][] }).__dragUrls);
    const urls = nativeDrags.at(-1)!;
    expect(urls.map((url) => fileURLToPath(url))).toEqual(second);
    expect(urls.find((url) => basename(fileURLToPath(url)).startsWith("が #一"))).toContain("%E3%81%8C%20%23");
  }
  await rows.first().click();
  const grip = page.getByTestId("stage-drag");
  await expect(page.getByTestId("stage").locator('[data-peaks="ready"]')).toBeVisible();
  await grip.hover();
  const handle = await grip.boundingBox();
  expect(handle).not.toBeNull();
  const hit = await page.evaluate(({ x, y, width, height }) => document.elementFromPoint(x + width / 2, y + height / 2)?.closest<HTMLElement>("[data-testid]")?.dataset.testid, handle!);
  expect(hit).toBe("stage-drag");
  await page.mouse.down();
  await page.mouse.move(handle!.x + handle!.width / 2 - 30, handle!.y + handle!.height / 2, { steps: 4 });
  await expect.poll(async () => (await drags()).length).toBe(3);
  await page.mouse.up();
  expect((await drags())[2]).toHaveLength(1);
  for (const [control, count] of [[rows.first().getByTestId("sample-play"), 1], [page.getByTestId("batch-actions"), 2]] as const) {
    const before = (await drags()).length;
    await control.hover();
    const box = (await control.boundingBox())!;
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 10, box.y + box.height / 2, { steps: 2 });
    await expect.poll(async () => (await drags()).length).toBe(before + 1);
    await page.mouse.up();
    const paths = (await drags())[before]!;
    expect(paths).toHaveLength(count);
    expect(paths.every((p) => second.includes(p))).toBe(true);
    await expect(page.getByTestId("dock-stop")).toHaveCount(0);
    await expect(page.getByTestId("library-checked")).toBeVisible();
  }
  const batch = page.getByTestId("batch-actions");
  await expect(page.getByTestId("batch-menu")).toHaveCount(0);
  await expect(page.getByTestId("dock-export")).toHaveCount(0);
  for (const button of ["left", "right"] as const) {
    await batch.click({ button });
    await expect(page.getByTestId("batch-menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("batch-menu")).toHaveCount(0);
  }
  await page.getByTestId("library-checked").screenshot({ path: ".cache/playwright-results/drag-batch.png" });
  await batch.hover();
  await page.mouse.down({ button: "right" });
  await page.keyboard.press("Escape");
  await page.mouse.up({ button: "right" });
  await expect(page.getByTestId("batch-menu")).toHaveCount(0);
  await expect(page.getByTestId("library-checked")).toBeVisible();
  await batch.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("batch-menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("dock-export")).toHaveCount(0);
  // The dock keeps the exact last audition and reuses the same single-item WAV.
  await rows.first().getByTestId("sample-play").click();
  const replay = page.getByTestId("dock-replay");
  await expect(replay).toBeVisible();
  await replay.hover();
  const pos = (await replay.boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(pos.x + pos.width / 2 + 8, pos.y + pos.height / 2);
  await expect.poll(async () => (await drags()).length).toBe(6);
  await page.mouse.up();
  expect((await drags())[5]).toEqual((await drags())[3]);
  await expect(page.getByTestId("dock-stop")).toHaveCount(0);
  const single = await drag(rows.filter({ hasText: "#一" }).getByText(/#一/).last(), "left", true);
  expect(single).toHaveLength(1);
  expect(basename(single[0]!)).toContain("が #一");
  const formal = await page.evaluate(async (id) => {
    const x = await window.otto.core.request<string[]>("exports.samples", { ids: [id] });
    return x.ok ? x.r[0] : "";
  }, await rows.first().getAttribute("data-id"));
  expect(formal).toContain("Exports");
  expect(first![0]).toContain("OT1-");
  await app.evaluate(({ dialog, shell }, folder) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as typeof dialog.showOpenDialog;
    dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as typeof dialog.showMessageBox;
    shell.showItemInFolder = () => {};
  }, dir);
  for (const n of [1, 2]) {
    await replay.click({button:"right"});
    await page.getByTestId("menu-export-reveal").click();
    await expect.poll(async () => (await import("node:fs")).readdirSync(dir).filter(p => p.includes("__OT1-")).length).toBe(n);
  }
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByTestId("palette-input").fill("存储");
  await page.keyboard.press("Enter");
  await page.getByTestId("storage-clean-drag").scrollIntoViewIfNeeded();
  await page.getByTestId("storage-panel").screenshot({ path: ".cache/playwright-results/storage-drag.png" });
  await page.getByTestId("storage-clean-drag").click();
  const confirm = page.getByTestId("storage-drag-confirm");
  await expect(confirm).toContainText("DAW");
  await confirm.getByTestId("confirm-ok").click();
  await expect(page.getByTestId("storage-clean-drag")).toBeDisabled();
  await expect(confirm).toHaveCount(0);
  expect(second.every((p) => !existsSync(p))).toBe(true);
  expect(existsSync(formal!)).toBe(true);
  await app.close();
});
