import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { PlayerState } from "../app/shared/protocol";
import { launch } from "./helpers";

test("台词相接时从下方把手单独拖短上一句", async () => {
  const directory = mkdtempSync(join(tmpdir(), "otto-segment-edges-"));
  const wav = join(directory, "dialogue.wav");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=duration=2", wav]);
  const { app, page } = await launch();
  try {
    // Keep the whole editor visible while dragging, including the save controls.
    await page.setViewportSize({ width: 1536, height: 864 });
    const sourceId = await page.evaluate(async (path) => {
      const req = window.otto.core.request;
      const result = await req<Array<{ sourceId: string }>>("sources.add", { paths: [path] });
      if (!result.ok) throw new Error(result.e.code);
      const id = result.r[0]!.sourceId;
      for (const [start, end, text] of [[0.25, 1, "まえ"], [1, 1.75, "あと"]] as const) {
        const added = await req("segments.add", { sourceId: id, start, end, text });
        if (!added.ok) throw new Error(added.e.code);
      }
      return id;
    }, wav);
    await page.keyboard.press("ControlOrMeta+2");
    await page.getByTestId("source-group").click();
    await page.getByTestId("source-row").click();
    const timeline = page.getByTestId("source-viewer").getByTestId("timeline");
    await expect(timeline).toHaveAttribute("data-peaks", "ready");
    await page.getByTestId("edit-bounds").click();
    await expect(page.getByTestId("edit-save")).toBeVisible();
    await timeline.scrollIntoViewIfNeeded();
    const [start, end] = (await timeline.getAttribute("data-view"))!.split(",").map(Number);
    const box = (await timeline.boundingBox())!;
    const x = (t: number) => box.x + (t - start!) / (end! - start!) * box.width;
    const y = box.y + 123;
    await page.mouse.move(x(1), y);
    await page.mouse.down();
    await page.mouse.move(x(0.8), y, { steps: 4 });
    await page.mouse.up();
    await page.getByTestId("edit-save").click();
    const segments = await page.evaluate(async (id) => {
      const result = await window.otto.core.request<{ segments: Array<{ start: number; end: number }> }>("textLayer.list", { sourceId: id });
      if (!result.ok) throw new Error(result.e.code);
      return result.r.segments;
    }, sourceId);
    expect(segments[0]!.end).toBeCloseTo(0.8, 2);
    expect(segments[1]!.start).toBe(1);
  } finally {
    await app.close();
  }
});

test("外部等长音轨和替换原素材保留采样绑定", async () => {
  const directory = mkdtempSync(join(tmpdir(), "otto-media-replace-"));
  const source = join(directory, "original.wav");
  const voice = join(directory, "voice.wav");
  const replacement = join(directory, "replacement.flac");
  for (const path of [source, voice, replacement]) {
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=sample_rate=48000:duration=2", path]);
  }
  const { app, page } = await launch();
  try {
    const { sid, aid, sample } = await page.evaluate(async (path) => {
      const req = window.otto.core.request;
      const added = await req<Array<{ sourceId: string; assets: Array<{ assetId: string }> }>>("sources.add", { paths: [path] });
      if (!added.ok) throw new Error(added.e.code);
      const sid = added.r[0]!.sourceId;
      const aid = added.r[0]!.assets[0]!.assetId;
      const sample = await req<{ id: string }>("samples.create", { assetId: aid, start: 0.25, end: 1, nature: "music" });
      if (!sample.ok) throw new Error(sample.e.code);
      return { sid, aid, sample: sample.r.id };
    }, source);
    await app.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [paths.shift()!] })) as typeof dialog.showOpenDialog;
    }, [voice, replacement]);
    await page.keyboard.press("ControlOrMeta+2");
    await page.getByTestId("source-group").click();
    await page.getByTestId("source-row").click();
    await page.getByTestId("source-add-track").click();
    await expect(page.getByTestId("audio-source")).toContainText("voice.wav");
    await page.getByTestId("viewer-menu").click();
    await page.getByRole("menuitem", { name: "替换原素材文件…" }).click();
    const dialog = page.getByTestId("replace-media");
    await expect(dialog.getByText("replacement.flac")).toBeVisible();
    await expect(dialog.getByText("第 1 条音轨 · flac")).toBeVisible();
    await dialog.getByTestId("confirm-ok").click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("audio-source")).toContainText("voice.wav");
    await expect.poll(() => page.evaluate(async ({ sid, aid, sample }) => {
      const req = window.otto.core.request;
      const src = await req<{ path: string }>("sources.get", { id: sid });
      const row = await req<{ asset_id: string; start: number }>("samples.get", { id: sample });
      return src.ok && row.ok && src.r.path.endsWith("replacement.flac") && row.r.asset_id === aid && row.r.start === 0.25;
    }, { sid, aid, sample })).toBe(true);
    await page.keyboard.press("ControlOrMeta+1");
    await page.getByTestId("sample-row").click();
    const tempo = page.getByTestId("stage-music-tempo");
    await expect(tempo).toHaveText("请先在原素材设置里填写原曲 BPM");
    await tempo.click();
    await page.getByTestId("source-original-bpm").fill("120");
    await page.getByTestId("source-settings").getByTestId("confirm-ok").click();
    await page.getByTestId("bpm").fill("150");
    await page.getByTestId("bpm").press("Enter");
    await expect(tempo).toHaveText("原曲 120 → 目标 150 BPM");
    await page.getByTestId("stage-stretched").click();
    await expect(page.getByTestId("stage-stretched")).toHaveText("停止");
  } finally {
    await app.close();
  }
});

// 原素材页（UI_PLAN §4、§6.1、§6.2）：分组折叠、打开、时间线选区与缩放、播放选区（引擎截停）、导出 WAV、作品与输入设置、删除。
test("原素材页：列表、时间线、导出、设置、删除", async () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-src-"));
  const mkv = join(dir, "[Group] Test Show [01].mkv");
  const wav = join(dir, "效果音 が♪.wav");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=24:duration=8",
    "-f", "lavfi", "-i", "sine=f=330:sample_rate=48000:duration=8", "-f", "lavfi", "-i", "sine=f=660:sample_rate=48000:duration=8",
    "-map", "0", "-map", "1", "-map", "2", "-c:v", "libx264", "-c:a", "flac", "-metadata:s:a:1", "language=jpn", mkv]);  // prettier-ignore
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=f=440:duration=2", wav]);
  const { app, page } = await launch();
  await page.keyboard.press("ControlOrMeta+2");
  await expect(page.getByTestId("page-sources")).toBeVisible();
  await expect(page.getByTestId("sources-add-empty")).toBeVisible();

  await page.evaluate(async (paths) => window.otto.core.request("sources.add", { paths }), [mkv, wav]);
  const groups = page.getByTestId("source-group");
  await expect(groups).toHaveCount(2);
  await expect(groups.nth(0)).toContainText("Test Show");
  await expect(groups.nth(1)).toContainText("未指定作品");
  await expect(page.getByTestId("source-row")).toHaveCount(0); // 默认折叠
  const search = page.getByTestId("sources-search");
  await search.fill("か\u3099♪");
  await expect(page.getByTestId("source-row")).toHaveCount(1);
  await expect(page.getByTestId("source-row")).toContainText("效果音");
  await search.clear();
  await expect(groups).toHaveCount(2);
  await groups.nth(0).click();
  await page.getByTestId("source-row").first().click();
  const viewer = page.getByTestId("source-viewer");
  await expect(page.getByTestId("source-header")).toContainText("Test Show · 01");
  await expect(viewer).toContainText("第 2 条音轨 · jpn"); // 默认分析音轨 = 日语那条

  // 波形生成后状态提示消失
  await expect(page.getByTestId("source-viewer").getByTestId("timeline-status")).toHaveCount(0, { timeout: 15000 });

  await page.getByTestId("prep").click();
  const candidates = page.getByTestId("prep-candidates");
  await expect(candidates).toContainText("未开启");
  await candidates.getByRole("button").click();
  await expect(page.getByTestId("source-settings").getByRole("switch")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("source-settings")).toHaveCount(0);

  // 分隔条（所有者 2026-11-05）：原素材列表、视频与台词栏都能拖宽窄并记住；收起列表时查看器不重建（播放器留在原处）
  const list = page.getByTestId("source-list");
  const w0 = (await list.boundingBox())!.width;
  const sp = (await page.getByTestId("list-splitter").boundingBox())!;
  await page.mouse.move(sp.x + sp.width / 2, sp.y + 100);
  // 丢失捕获后在别处松开，再从一侧经过，不能推着分隔条走。
  const splitter = page.getByTestId("list-splitter");
  await splitter.evaluate((el) => el.addEventListener("gotpointercapture", (e) => {
    el.releasePointerCapture((e as PointerEvent).pointerId);
  }, { once: true }));
  await page.mouse.down();
  await page.mouse.move(sp.x + 3, sp.y + 101);
  await page.mouse.move(sp.x + 100, sp.y + 101);
  await page.mouse.up();
  for (let x = 10; x >= -10; x--) await page.mouse.move(sp.x + x, sp.y + 101);
  expect((await list.boundingBox())!.width).toBeCloseTo(w0, 0);
  await page.mouse.move(sp.x + sp.width / 2, sp.y + 100);
  await page.mouse.down();
  await page.mouse.move(sp.x + sp.width / 2 + 120, sp.y + 100, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await list.boundingBox())!.width).toBeGreaterThan(w0 + 80);
  const stageSp = page.getByTestId("stage-splitter");
  const v0 = Number(await stageSp.getAttribute("aria-valuenow"));
  await stageSp.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(stageSp).toHaveAttribute("aria-valuenow", String(v0 - 2));
  await expect
    .poll(async () => page.evaluate(async () => (await window.otto.core.request("ui.get", { page: "sources" })) as { ok: boolean; r: Record<string, unknown> }).then((x) => [typeof x.r.listSplit, Math.round(Number(x.r.stageSplit) * 100)]))
    .toEqual(["number", v0 - 2]);
  const viewerWidth = (await viewer.boundingBox())!.width;
  await viewer.evaluate((el) => ((el as unknown as { __mark: number }).__mark = 1));
  await page.getByTestId("list-toggle").click();
  await expect(list).toHaveCount(0);
  await expect(page.getByTestId("list-splitter")).toBeHidden();
  expect((await viewer.boundingBox())!.width).toBeCloseTo((await page.getByTestId("page-sources").boundingBox())!.width, 0);
  await expect(viewer.getByTestId("timeline")).toBeVisible();
  expect(await viewer.evaluate((el) => (el as unknown as { __mark?: number }).__mark)).toBe(1);
  await page.getByTestId("list-toggle").click();
  await expect(list).toBeVisible();
  expect((await viewer.boundingBox())!.width).toBeCloseTo(viewerWidth, 0);
  await page.screenshot({ path: ".cache/playwright-results/sources-split.png" });

  // 拖出选区（20% → 40% ≈ 1.6–3.2 秒）
  const tl = page.getByTestId("source-viewer").getByTestId("timeline");
  const box = (await tl.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.3, y, { steps: 4 });
  await page.mouse.move(box.x + box.width * 0.4, y, { steps: 4 });
  await page.mouse.up();
  const readout = page.getByTestId("readout");
  await expect(readout).toHaveAttribute("data-a", /\d/);
  const [a, b] = [Number(await readout.getAttribute("data-a")), Number(await readout.getAttribute("data-b"))];
  // 选区起止输入框显示同一区间
  await expect(page.getByTestId("sel-start")).toHaveValue(/^0:0\d\.\d{3}$/);
  expect(a).toBeGreaterThan(1.4);
  expect(b).toBeLessThan(3.4);

  // 播放选区：引擎在终点截停（静音输出）
  await page.evaluate(() => {
    (window as unknown as { __st: PlayerState[] }).__st = [];
    window.otto.player.onState((s) => (window as unknown as { __st: PlayerState[] }).__st.push(s));
  });
  await page.getByTestId("play-selection").click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __st: PlayerState[] }).__st.some((s) => s.player === "source" && s.ended)), { timeout: 8000 })
    .toBe(true);

  // 缩放：Z 放大选区、F 适合窗口
  await viewer.focus();
  await page.keyboard.press("z");
  const zoomed = (await tl.getAttribute("data-view"))!.split(",").map(Number);
  expect(zoomed[1]! - zoomed[0]!).toBeLessThan(3);
  // 同一原片切容器音轨 / 外挂音轨：保留播放头、选区与缩放，画布不重建。
  await page.evaluate(async (path) => {
    const rows = await window.otto.core.request("sources.list", {});
    if (!rows.ok) throw rows.e;
    const source = rows.r.find((r) => r.has_video)!;
    const assets = await window.otto.core.request("assets.listForSource", { sourceId: source.id });
    if (!assets.ok) throw assets.e;
    const r = await window.otto.core.request("reimport.commit", { assetId: assets.r[0]!.id, start: 2, path });
    if (!r.ok) throw r.e;
    window.otto.player.seek(2.5);
  }, wav);
  await expect.poll(() => page.evaluate(() => window.otto.player.position("source"))).toBeCloseTo(2.5, 1);
  const viewBefore = await tl.getAttribute("data-view");
  const selectionBefore = [await readout.getAttribute("data-a"), await readout.getAttribute("data-b")];
  const canvas = viewer.locator("canvas[data-otto-video]");
  await canvas.evaluate((el) => el.setAttribute("data-track-test", "same"));
  for (const index of [0, 2, 1, 2, 0]) {
    await page.getByTestId("audio-source").getByRole("button").click();
    await page.getByRole("option").nth(index).click();
    await expect(page.getByTestId("open-error")).toHaveCount(0);
    await expect(tl).toHaveAttribute("data-view", viewBefore!);
    expect([await readout.getAttribute("data-a"), await readout.getAttribute("data-b")]).toEqual(selectionBefore);
    await expect(canvas).toHaveAttribute("data-track-test", "same");
    if (index === 2) {
      await expect(viewer.getByTestId("outside-track")).toBeVisible();
      for (const id of ["play-selection", "clip", "flatten", "separate"]) {
        await expect(viewer.getByTestId(id)).toBeDisabled();
      }
      await expect(viewer.getByTestId("sel-start")).toBeEnabled();
    } else {
      await expect(viewer.getByTestId("play-selection")).toBeEnabled();
      await expect(viewer.getByTestId("outside-track")).toHaveCount(0);
    }
    await expect.poll(() => page.evaluate(() => window.otto.player.position("source"))).toBeCloseTo(2.5, 1);
  }
  await page.getByTestId("play-pause").click();
  await expect.poll(() => page.evaluate(() => window.otto.player.position("source"))).toBeGreaterThan(2.7);
  await page.getByTestId("audio-source").getByRole("button").click();
  await page.getByRole("option").nth(2).click();
  await expect(page.getByTestId("play-pause")).toContainText("暂停");
  await expect.poll(() => page.evaluate(() => window.otto.player.position("source"))).toBeGreaterThan(2.9);
  await page.getByTestId("play-pause").click();
  await expect(page.getByTestId("open-error")).toHaveCount(0);
  // 回到原混音，后面的导出检查沿用原有断言。
  await page.getByTestId("audio-source").getByRole("button").click();
  await page.getByRole("option").nth(0).click();
  await viewer.focus();
  await page.keyboard.press("f");
  await expect(tl).toHaveAttribute("data-view", /^0\.000,8\.0/);
  await page.screenshot({ path: ".cache/playwright-results/sources-page.png" });

  // 正式导出选择目录，文件名包含界面语言的前缀和固定的 OT1 标识。
  const exports = mkdtempSync(join(dir, "exports-"));
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as typeof dialog.showOpenDialog;
  }, exports);
  await page.getByTestId("export-menu").click();
  await page.getByRole("menuitem", { name: "导出 WAV" }).click();
  await expect(page.getByText(/已导出：/)).toBeVisible();
  const files = readdirSync(exports);
  expect(files).toHaveLength(1);
  const match = files[0]!.match(/^Test Show 01 0_0\d\.\d{3}–0_0\d\.\d{3} · 片段__Test Show 01__原混音__OT1-R[0-9a-f]{8}_(\d+)-(\d+)_E[0-9a-f]{12}\.wav$/);
  expect(match).toBeTruthy();
  expect(Math.abs(Number(match![1]) - a * 1000)).toBeLessThanOrEqual(1);
  expect(Math.abs(Number(match![2]) - b * 1000)).toBeLessThanOrEqual(1);

  // 作品与输入设置：改作品名 → 分组跟着变；可撤销
  await page.getByTestId("viewer-menu").click();
  await page.getByRole("menuitem", { name: "作品与输入设置…" }).click();
  const dlg = page.getByTestId("source-settings");
  await expect(dlg.getByTestId("field-work").locator("input").or(dlg.getByTestId("field-work"))).toHaveValue("Test Show");
  await dlg.getByTestId("field-work").fill("Renamed Show");
  await dlg.getByTestId("confirm-ok").click();
  await expect(groups.nth(0)).toContainText("Renamed Show");
  await expect(page.getByTestId("source-header")).toContainText("Renamed Show · 01");

  // 删除纯音频原素材：确认框写清删什么、不删什么；文件保留
  await groups.nth(1).click();
  const wavRow = page.getByTestId("source-row").filter({ hasText: "效果音" });
  await wavRow.click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除原素材…" }).click();
  const del = page.getByTestId("source-delete");
  await expect(del).toContainText("不会删除：磁盘上的原素材文件");
  await del.getByTestId("confirm-ok").click();
  await expect(page.getByTestId("source-row").filter({ hasText: "效果音" })).toHaveCount(0);
  expect(existsSync(wav)).toBe(true);
  await app.close();
});

test("短窗口的原素材长菜单可滚动到末项", async () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-menu-"));
  const wav = join(dir, "Menu Show 01.wav");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=f=330:duration=2", wav]);
  const { app, page } = await launch();
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(900, 600));
    await page.evaluate(async (path) => {
      const r = await window.otto.core.request("sources.add", { paths: [path] });
      if (!r.ok) throw new Error("source setup failed");
    }, wav);
    await page.getByTestId("nav-sources").click();
    await page.getByTestId("source-group").first().click();
    await page.getByTestId("source-row").first().click({ button: "right" });
    const menu = page.getByRole("menu").first();
    await expect(menu).toBeVisible();
    const bounds = await menu.boundingBox();
    expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(await page.evaluate(() => innerHeight));
    const last = menu.getByRole("menuitem").last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  } finally {
    await app.close();
  }
});
