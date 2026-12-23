import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { captureFileDrags } from "./fileDrag";
import { launch, refreshLists } from "./helpers";

// 画面绑定与舞台画面（规格 12 §12.4、16 S7.3；UI_PLAN §3）：原素材自带视频 → 舞台同步视频；采样绑定图片 → 静态图片；撤销回到原素材的画面。
const SHOTS = ".cache/compare/shots/stage9";

test("舞台画面：同步视频、绑定图片、撤销", async () => {
  test.setTimeout(120_000);
  mkdirSync(SHOTS, { recursive: true });
  const dir = mkdtempSync(join(tmpdir(), "otto-visual-"));
  const mkv = join(dir, "Show 01.mkv");
  const png = join(dir, "cover.png");
  // 只给两个采样的首帧着色；颜色变化不插关键帧。
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=red:size=320x180:rate=24:duration=6", "-f", "lavfi", "-i", "sine=f=330:sample_rate=48000:duration=6",
    "-vf", "drawbox=color=lime:t=fill:enable='eq(n,24)',drawbox=color=blue:t=fill:enable='eq(n,72)'",
    "-c:v", "libx264", "-g", "144", "-sc_threshold", "0", "-c:a", "flac", mkv]); // prettier-ignore
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=orange:s=160x90:d=0.1", "-frames:v", "1", png]);
  const { app, page } = await launch();
  await page.setViewportSize({ width: 1536, height: 864 });
  const { sid, nextId } = await page.evaluate(async (p) => {
    const req = window.otto.core.request;
    const add = (await req("sources.add", { paths: [p] })) as { r: Array<{ assets: Array<{ assetId: string }> }> };
    const assetId = add.r[0]!.assets[0]!.assetId;
    const create = async (start: number, end: number, name: string) => {
      const c = (await req("samples.create", { assetId, start, end, name, nature: "speech" })) as { r: { id: string } };
      return c.r.id;
    };
    return { sid: await create(1, 3, "画面テスト"), nextId: await create(3, 5, "次の画面") };
  }, mkv);
  await page.getByTestId("nav-library").click();
  await refreshLists(page);
  const row = (id: string) => page.getByTestId("sample-row").and(page.locator(`[data-id="${id}"]`));
  const video = page.locator("canvas[data-otto-stage-video]");
  const frameColor = async () => {
    const shot = await video.screenshot();
    return page.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const ctx = new OffscreenCanvas(1, 1).getContext("2d")!;
      ctx.drawImage(img, img.width / 2, img.height / 2, 1, 1, 0, 0, 1, 1);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3), (v) => v > 180);
    }, shot.toString("base64"));
  };
  await row(sid).getByTestId("sample-thumb").click();
  await expect(page.getByTestId("stage-picture")).toHaveAttribute("data-mode", "sync");
  await expect.poll(frameColor).toEqual([false, true, false]);
  await row(nextId).click();
  await expect.poll(frameColor).toEqual([false, false, true]);
  await row(sid).click();
  await expect.poll(frameColor).toEqual([false, true, false]);
  await page.getByTestId("stage-play").click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/01-stage-sync.png` });
  await page.getByTestId("stage-pic-wide").click();
  await page.screenshot({ path: `${SHOTS}/02-stage-wide.png` });
  await page.getByTestId("stage-pic-wide").click();

  // 绑定图片（编辑通道）→ 舞台显示静态图片；撤销 → 回到原素材的视频
  await page.evaluate(
    async ({ id, p }) => {
      const req = window.otto.core.request;
      const b = (await req("visuals.prepare", { ownerType: "sample", ownerId: id, path: p })) as { r: { bindingId: string } };
      const s = (await req("samples.get", { id })) as { r: { version: number } };
      await req("edits.apply", { batch: { label: { code: "visual-bind", args: { name: "x" } }, ops: [{ entity: "sample", id, version: s.r.version, fields: { visual_binding_id: b.r.bindingId } }] } });
    },
    { id: sid, p: png },
  );
  await expect(page.getByTestId("stage-picture")).toHaveAttribute("data-mode", "image");
  await expect(page.getByTestId("stage-picture").locator("img")).toBeVisible({ timeout: 15000 });
  // 「画面绑定…」对话框写明现在用的是采样自己的绑定
  await page.getByTestId("stage-visual").click();
  await expect(page.getByTestId("visual-current")).toContainText("采样自己的绑定 · 静态图片");
  await page.screenshot({ path: `${SHOTS}/03-visual-dialog.png` });
  await page.getByTestId("visual-unbind").click();
  await expect(page.getByTestId("stage-picture")).toHaveAttribute("data-mode", "sync");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByTestId("stage-picture")).toHaveAttribute("data-mode", "image");

  // 导出视频片段（S7.1）：⋯ → 交接 → 导出视频片段… → 任务 → 播放条出现 .mp4
  await page.keyboard.press("ControlOrMeta+z"); // 再撤销一次：回到原素材自带的视频
  await expect(page.getByTestId("stage-picture")).toHaveAttribute("data-mode", "sync");
  await page.getByTestId("stage-more").click();
  await page.getByTestId("menu-handoff").click();
  await page.getByTestId("menu-video").click();
  await expect(page.getByTestId("video-dialog")).toContainText("同步视频");
  await page.screenshot({ path: `${SHOTS}/04-video-dialog.png` });
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as typeof dialog.showOpenDialog;
    dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as typeof dialog.showMessageBox;
  }, dir);
  await page.getByTestId("video-go").click();
  await expect(page.getByTestId("dock-export")).toContainText(".mp4", { timeout: 60000 });

  const { drag, drags } = await captureFileDrags(app, page);
  const thumb = row(sid).getByTestId("sample-thumb");
  await thumb.click({ button: "right" });
  await expect(page.getByTestId("context-menu")).toBeVisible();
  await page.keyboard.press("Escape");
  const [original] = await drag(thumb);
  expect(original).toMatch(/\.mp4$/);
  expect(await drag(video)).toEqual([original]);
  await row(sid).locator("label").first().click();
  await row(nextId).locator("label").first().click();
  await thumb.click({ button: "right" });
  await page.getByTestId("menu-export").click();
  await page.getByTestId("menu-video").click();
  await expect(page.getByTestId("dock-export")).toContainText("已导出 2 个文件", { timeout: 30000 });
  await expect(page.getByTestId("context-menu")).toHaveCount(0);
  const group = await drag(page.getByTestId("dock-reveal"));
  expect(group).toHaveLength(2);
  expect(group).not.toContain(original);
  expect(group.some(p => p.includes(" (2)__"))).toBe(true);
  expect(group.every(p => p.startsWith(dir))).toBe(true);
  expect(group.every(path => path.endsWith(".mp4"))).toBeTruthy();
  expect(await drags()).toHaveLength(3);

  // 回导（S8）：动作条「回导」→ 弹窗写明起点 = 选区起点（选文件是系统对话框，Core 的流程见 test_reimport）
  await page.getByTestId("stage-reimport").click();
  await expect(page.getByTestId("reimport-dialog")).toContainText("起点 = 当前选区起点 1.000 秒");
  await expect(page.getByTestId("reimport-save")).toBeDisabled();
  await page.screenshot({ path: `${SHOTS}/05-reimport.png` });
  await page.keyboard.press("Escape");
  await app.close();
});

test("设置 → 存储与缓存：按类别列出、手动清理", async () => {
  const { app, page } = await launch();
  await page.setViewportSize({ width: 1536, height: 864 });
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByTestId("settings-group-storage").click();
  await expect(page.getByTestId("storage-panel")).toContainText("可重建缓存");
  await expect(page.getByTestId("storage-panel")).toContainText("测量结果");
  await page.getByTestId("storage-clean").click();
  await page.getByTestId("storage-clean-confirm").getByTestId("confirm-ok").click();
  await expect(page.getByText(/已清理 \d+ 个文件/)).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/09-storage.png` });
  await app.close();
});
