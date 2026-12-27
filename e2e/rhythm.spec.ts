import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { captureFileDrags } from "./fileDrag";
import { launch, refreshLists } from "./helpers";

// 节奏与卡拍（规格 09 §9.3–§9.5、12 §12.1、§12.3、UI_PLAN §1、§3）：顶栏 BPM → 舞台「节奏与卡拍」面板（方案、映射图、试听：原声/卡拍 ×
// 仅音频/音频＋起音提示/仅起音提示）→ 全局播放条显示版本 → 分组与停顿（切分/合并，可撤销）→ 手动调整时值 → 临时纯 mora 与「保存为手动时值」→ ⋯ → 交接
// （导出卡拍 WAV、复制 REAPER 交接：剪贴板 REAPERMedia）→ 列表播放按钮右键 = 卡拍；单音没有卡拍。
const MODELS = resolve("dev-workspace/Models");
const ONSETS = [1.0, 1.25, 1.5, 1.75, 2.5, 2.75];

async function rhythmFixture() {
  test.skip(!existsSync(join(MODELS, "pydomino", "phoneme_transition_model.onnx")), "dev models missing");
  test.setTimeout(180_000);
  const base = mkdtempSync(join(tmpdir(), "otto-rhythm-"));
  const workspace = join(base, "工作区 rhythm");
  mkdirSync(workspace);
  symlinkSync(MODELS, join(workspace, "Models"));
  const wav = join(base, "v.wav");
  const gate = ONSETS.map((o) => `between(t\\,${o}\\,${(o + 0.2).toFixed(2)})`).join("+"); // 表达式里的逗号要转义
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `aevalsrc=0.3*sin(2*PI*220*t)*(${gate})+0.002*sin(2*PI*90*t):s=44100:d=4`, wav]);
  const { app, page } = await launch({ workspace });
  // 资料：一句「かかかかかか」（语音分析用真实模型，再存一个人工时间版本让音块确定），一个有音高单音
  const sid = await page.evaluate(async (p) => {
    const req = window.otto.core.request;
    const add = (await req<Array<{ sourceId: string; assets: Array<{ assetId: string }> }>>("sources.add", { paths: [p] })) as { r: Array<{ sourceId: string; assets: Array<{ assetId: string }> }> };
    const aid = add.r[0]!.assets[0]!.assetId;
    const c = (await req("samples.create", { assetId: aid, start: 0.9, end: 3.1, name: "かかかかかか", nature: "speech" })) as { r: { id: string; version: number } };
    await req("segments.add", { sourceId: add.r[0]!.sourceId, start: 0.9, end: 3.1, text: "かかかかかか" }); // 台词 = 文本层的段（采样读判定区间里的段）
    await req("samples.create", { assetId: aid, start: 1.0, end: 1.2, name: "単音", nature: "pitched" });
    await req("speech.submit", { entry: "samples", ids: [c.r.id], rerunFresh: false });
    return c.r.id;
  }, wav);
  await expect
    .poll(async () => page.evaluate(async () => ((await window.otto.core.request("jobs.list", {})) as { r: Array<{ status: string }> }).r[0]?.status), { timeout: 60000 })
    .toBe("succeeded");
  await page.evaluate(
    async ({ id, onsets }) => {
      const req = window.otto.core.request;
      // 人工时间改的是这段在这条轨上的分析（整段的音素，不是采样范围里合成的那份）
      const v = (await req("speech.sample", { id })) as { r: { units: Array<{ unitId: string; headVersion: number; head: { result: { phones: Array<{ label: string }> } } }> } };
      const u = v.r.units[0]!;
      let i = 0;
      const lines = u.head.result.phones.map((p) => {
        const o = onsets[Math.floor(i / 2)]!;
        const line = p.label === "k" ? `${(o - 0.04).toFixed(3)}\t${o.toFixed(3)}\tk` : `${o.toFixed(3)}\t${(o + 0.2).toFixed(3)}\t${p.label}`;
        i += 1;
        return line;
      });
      const r = await req("speech.saveManual", { unitId: u.unitId, version: u.headVersion, text: lines.join("\n") });
      if (!r.ok) throw new Error(JSON.stringify(r.e));
    },
    { id: sid, onsets: ONSETS },
  );

  await page.getByTestId("nav-library").click();
  await refreshLists(page);
  const rows = page.getByTestId("sample-row");
  await expect(rows).toHaveCount(2);
  await rows.filter({ hasText: "かかかかかか" }).click();

  return { app, page, sid, base, rows };
}

test("右拖缩略图和舞台画面导出同步卡拍视频", async () => {
  const { app, page, sid, base, rows } = await rhythmFixture();
  try {
    const path = join(base, "picture.png");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=160x90:d=0.1", "-frames:v", "1", path]);
    await page.evaluate(async ({ id, path }) => {
      const r = await window.otto.core.request("visuals.bind", { ownerType: "sample", ownerId: id, path });
      if (!r.ok) throw new Error(JSON.stringify(r.e));
    }, { id: sid, path });
    const picture = page.getByTestId("stage-picture").locator("img");
    await expect(picture).toBeVisible({ timeout: 15000 });
    await page.getByTestId("bpm").fill("180");
    await page.getByTestId("bpm").press("Enter");
    await page.getByTestId("rhythm-plan-near_slow").click();
    const { drag } = await captureFileDrags(app, page);
    const [stretched] = await drag(picture, "right");
    expect(stretched).toContain("卡拍-180BPM");
    const [defaultPlan] = await drag(rows.filter({ hasText: "かかかかかか" }).getByTestId("sample-thumb"), "right");
    expect(defaultPlan).toContain("卡拍-180BPM");
    expect(defaultPlan).not.toBe(stretched);
    const box = (await picture.boundingBox())!;
    await picture.hover();
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 14, box.y + box.height / 2);
    await page.mouse.up();
    await expect(page.getByTestId("dock-export")).not.toContainText("卡拍", { timeout: 15000 });
    const [original] = await drag(page.getByTestId("dock-reveal"));
    expect(original).not.toContain("卡拍");
    expect(original).toMatch(/\.mp4$/);
    const wav = await page.evaluate(async id => {
      const response = await window.otto.core.request("exports.samples", { ids: [id] });
      if (!response.ok) throw new Error(JSON.stringify(response.e));
      return (response.r as string[])[0]!;
    }, sid);
    await page.getByTestId("hunt").click();
    await page.getByTestId("menu-lookup").click();
    await page.getByTestId("lookup-text").fill(wav);
    await page.getByTestId("lookup-run").click();
    await page.getByTestId("lookup-show").click();
    await page.getByTestId("lookup-cut").click();
    const [cut] = await drag(page.getByTestId("cut-video-drag"), "right");
    expect(cut).toContain("卡拍-180BPM");
  } finally { await app.close(); }
});

test("节奏与卡拍：BPM、面板、试听、分组与停顿、手动调整时值、交接", async () => {
  const { app, page, rows, base } = await rhythmFixture();
  // ---- 面板：没填 BPM = 原速卡拍；三个方案；映射图
  const panel = page.getByTestId("rhythm-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("rhythm-bpm")).toContainText("原速卡拍");
  await expect(panel.getByTestId("rhythm-plan-near_fast")).toContainText("1.00×");
  await expect(panel.getByTestId("rhythm-plan-near_slow").locator("[title]")).toHaveAttribute("title", /近快.*一半/);
  await expect(panel.getByTestId("rhythm-sound-voice")).toHaveText("仅音频");
  await expect(panel.getByTestId("rhythm-play-original")).toContainText("原声");
  await expect(panel.getByTestId("rhythm-map")).toBeVisible();
  await expect(panel.getByTestId("rhythm-map-text")).toContainText("同比例秒数轴");

  // ---- 顶栏 BPM：越界拒绝；180 → 面板与方案跟着变
  const bpm = page.getByTestId("bpm");
  await bpm.fill("500");
  await bpm.press("Enter");
  await expect(page.getByText("BPM 范围 20–400")).toBeVisible();
  await expect(bpm).toHaveValue("");
  await bpm.fill("180");
  await bpm.press("Enter");
  await expect(panel.getByTestId("rhythm-bpm")).toHaveText("BPM 180");
  await expect(panel.getByTestId("rhythm-plan-near_fast")).toContainText("份/拍");
  await page.waitForTimeout(300);
  await page.screenshot({ path: ".cache/playwright-results/rhythm-panel.png" });
  await panel.scrollIntoViewIfNeeded();
  await panel.screenshot({ path: ".cache/playwright-results/rhythm-panel-card.png" });

  // ---- 试听：舞台「♩ 卡拍」→ 播放条显示卡拍与方案；面板：不卡拍 + 音频＋起音提示
  await page.getByTestId("stage-stretched").click();
  await expect(page.getByTestId("dock-version")).toHaveText("卡拍 · 180 BPM · 近快");
  await panel.getByTestId("rhythm-sound-voice+click").click();
  await panel.getByTestId("rhythm-play-original").click();
  await expect(page.getByTestId("dock-version")).toHaveText("原声 · 音频＋起音提示");
  await panel.getByTestId("rhythm-plan-near_slow").click();
  await panel.getByTestId("rhythm-sound-click").click();
  await panel.getByTestId("rhythm-play-stretched").click();
  await expect(page.getByTestId("dock-version")).toHaveText("卡拍 · 180 BPM · 近慢 · 仅起音提示");
  await page.getByTestId("dock-stop").click();
  await expect(page.getByTestId("dock-replay")).toBeVisible();

  // Changing BPM must not re-render the retained click-only audition.
  await app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.startDrag = (item) => {
      (globalThis as unknown as { dragged: string }).dragged = item.file || item.files![0]!;
    };
  });
  const dragClick = async () => {
    await app.evaluate(() => { (globalThis as unknown as { dragged: string }).dragged = ""; });
    const button = page.getByTestId("dock-replay");
    await button.hover();
    const box = (await button.boundingBox())!;
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 10, box.y + box.height / 2);
    const path = () => app.evaluate(() => (globalThis as unknown as { dragged: string }).dragged);
    await expect.poll(path).toContain("DragOut");
    await page.mouse.up();
    return path();
  };
  const clickPath = await dragClick();
  await page.getByTestId("bpm").fill("140");
  await page.getByTestId("bpm").press("Enter");
  await expect(panel.getByTestId("rhythm-bpm")).toHaveText("BPM 140");
  await page.getByTestId("dock-replay").click();
  await expect(page.getByTestId("dock-stop")).toBeVisible();
  await expect(page.getByTestId("dock-version")).toHaveText("卡拍 · 180 BPM · 近慢 · 仅起音提示");
  await page.getByTestId("dock-stop").click();
  expect(await dragClick()).toBe(clickPath);
  await page.getByTestId("bpm").fill("180");
  await page.getByTestId("bpm").press("Enter");
  await expect(panel.getByTestId("rhythm-bpm")).toHaveText("BPM 180");

  // ---- 分组与停顿：一处停顿切出两个语段；单击自动切口 = 合并（可撤销）
  await page.getByTestId("rhythm-grouping").click();
  const grouping = page.getByTestId("rhythm-grouping-panel");
  await expect(grouping).toContainText("1 处停顿");
  await expect(grouping).toContainText("2 个语段");
  await grouping.screenshot({ path: ".cache/playwright-results/rhythm-grouping.png" });
  await grouping.getByTestId("rhythm-cut-block").nth(4).click();
  await expect(grouping).toContainText("1 个语段");
  await page.keyboard.press("Escape");
  await page.getByTestId("undo").click();
  await page.getByTestId("rhythm-grouping").click();
  await expect(page.getByTestId("rhythm-grouping-panel")).toContainText("2 个语段");
  await page.keyboard.press("Escape");

  // ---- 手动调整时值：改即保存；面板里看得到
  await expect(panel.getByTestId("rhythm-cells")).toHaveText("手动调整时值");
  await expect(panel.getByTestId("rhythm-cells")).toHaveAttribute("title", /停顿另计/);
  await panel.getByTestId("rhythm-cells").click();
  const cells = page.getByTestId("rhythm-cells-panel");
  await expect(cells).toContainText("相对时值");
  const first = cells.getByRole("textbox").first();
  await first.fill("3");
  await first.press("Enter");
  await expect(cells.getByRole("button", { name: "自动" })).toHaveCount(1);
  await cells.screenshot({ path: ".cache/playwright-results/rhythm-cells.png" });
  await page.keyboard.press("Escape");

  // ---- 临时纯 mora → 保存为手动时值
  await panel.getByTestId("rhythm-mora").click();
  await panel.getByTestId("rhythm-mora-save").click();
  await expect(page.getByText("已将音拍推算的相对时值保存为手动值")).toBeVisible();

  // ---- ⋯ → 交接：导出卡拍 WAV（文件名带“卡拍-180BPM”）；复制 REAPER 交接 → 剪贴板 REAPERMedia
  const before = await app.evaluate(async ({ clipboard }) => clipboard.readText());
  await page.getByTestId("stage-analyze").click();
  await expect(page.getByTestId("speech-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByTestId("stage-more").click();
  for (const item of ["speech", "tags-add", "tags-remove", "flatten"]) await expect(page.getByTestId(`menu-${item}`)).toHaveCount(0);
  await page.getByTestId("menu-handoff").click();
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dir] })) as typeof dialog.showOpenDialog;
  }, base);
  await page.getByRole("menuitem", { name: "导出卡拍 WAV" }).click();
  await expect(page.getByText(/卡拍-180BPM/).first()).toBeVisible();
  await page.getByTestId("stage-more").click();
  await page.getByTestId("menu-handoff").click();
  await page.getByRole("menuitem", { name: "复制 REAPER 交接（卡拍效果，用拉伸标记实现）" }).click();
  await expect(page.getByText("已复制 · 在 REAPER 选择轨道和光标位置后粘贴")).toBeVisible();
  const clip = await app.evaluate(async ({ clipboard }) => {
    const fmt = 'electron application/osclipboard;format="REAPERMedia"';
    for (const item of await clipboard.read()) {
      if (item.types.includes(fmt)) return Buffer.from(await ((await item.getType(fmt)) as Blob).arrayBuffer()).toString("utf8");
    }
    return null;
  });
  // ⌘C（所有者选丙）：采样库里复制 REAPER 交接，默认“卡拍效果”。真实的 ⌘C 走应用菜单的「拷贝」= webContents.copy（Playwright 的合成按键不经过原生菜单）
  const readClip = () =>
    app.evaluate(async ({ clipboard }) => {
      const fmt = 'electron application/osclipboard;format="REAPERMedia"';
      for (const item of await clipboard.read()) {
        if (item.types.includes(fmt)) return Buffer.from(await ((await item.getType(fmt)) as Blob).arrayBuffer()).toString("utf8");
      }
      return "";
    });
  await app.evaluate(({ clipboard }) => clipboard.clear());
  await page.getByTestId("stage-title").click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.copy());
  await expect.poll(readClip, { timeout: 15000 }).toContain("<ITEM");
  expect(clip).not.toBeNull();
  expect(clip!.startsWith("<ITEM\0")).toBe(true);
  expect(clip!.endsWith("\0\0")).toBe(true);
  expect(clip).toContain("PLAYRATE 1 1 0 -1 0 0.0025");
  // 只写秒：写了按采样 BPM 算的节拍位置，REAPER 粘贴时会整体缩放条目、改 Playback rate（所有者 2026-11-04）
  // 两个菜单项（所有者 2026-11-04）：用同一份未卡拍的原声；卡拍效果有非 1 倍速的标记，原声的标记全是 1 倍速
  const markersOf = (text: string) =>
    /\0SM ([^\0]+)\0/.exec(text)![1]!.split(" + ").map((m) => m.split(" ").map(Number) as [number, number]);
  const fileOf = (text: string) => /\0FILE [^\0]+/.exec(text)![0];
  expect(fileOf(clip!)).not.toContain("卡拍");
  expect(markersOf(clip!).some(([t, src]) => Math.abs(t - src) > 1e-6)).toBe(true);
  expect(markersOf(await readClip()).some(([t, src]) => Math.abs(t - src) > 1e-6)).toBe(true); // ⌘C 默认也是卡拍效果
  await app.evaluate(({ clipboard }) => clipboard.clear()); // 先清掉才算测到菜单项
  await page.getByTestId("stage-more").click();
  await page.getByTestId("menu-handoff").click();
  await page.getByRole("menuitem", { name: "复制 REAPER 交接（原声，音头带拉伸标记）" }).click();
  await expect.poll(readClip, { timeout: 15000 }).toContain("<ITEM");
  const originalClip = await readClip();
  expect(fileOf(originalClip)).toBe(fileOf(clip!));
  expect(markersOf(originalClip).length).toBeGreaterThan(2);
  expect(markersOf(originalClip).every(([t, src]) => t === src)).toBe(true);
  expect(clip).toMatch(/\0LENGTH [\d.]+\0/);
  expect(clip).toMatch(/\0SM [\d.]+ [\d.]+( \+ [\d.]+ [\d.]+)*\0/);
  await app.evaluate(async ({ clipboard }, text) => clipboard.writeText(text), before); // 还原所有者的剪贴板（文字）

  // ---- ⌥⌘ 拖出 = REAPER 条目文件（只有 ITEM，能拖进已有的轨道，带拉伸标记）；系统拖拽本身人工验收
  await app.evaluate(({ BrowserWindow }) => {
    const g = globalThis as unknown as { __drags: string[][] };
    g.__drags = [];
    for (const w of BrowserWindow.getAllWindows())
      w.webContents.startDrag = (item: { files?: string[]; file: string }) => {
        g.__drags.push(item.files ?? [item.file]);
      };
  });
  const dragged = () => app.evaluate(() => (globalThis as unknown as { __drags: string[][] }).__drags);
  const rb = (await rows.filter({ hasText: "かかかかかか" }).boundingBox())!;
  await page.keyboard.down("Alt");
  await page.keyboard.down("ControlOrMeta");
  await page.mouse.move(rb.x + rb.width * 0.5, rb.y + rb.height / 2);
  await page.mouse.down();
  await page.mouse.move(rb.x + rb.width * 0.5 + 40, rb.y + rb.height / 2, { steps: 4 });
  await expect.poll(async () => (await dragged()).length, { timeout: 15000 }).toBe(1);
  await page.mouse.up();
  await page.keyboard.up("ControlOrMeta");
  await page.keyboard.up("Alt");
  const [rtt] = (await dragged())[0]!;
  expect(rtt).toMatch(/\.RTrackTemplate$/);
  const rttText = readFileSync(rtt!, "utf8").replace(/\r\n/g, "\n"); // Windows 上是 CRLF
  expect(rttText.startsWith("<ITEM\n")).toBe(true);
  expect(rttText).not.toContain("<TRACK");
  expect(rttText).toContain("\nSM ");

  // ---- 列表播放按钮：右键 = 卡拍（近快）；单音没有节奏面板、没有 ♩ 卡拍
  await rows.filter({ hasText: "かかかかかか" }).getByTestId("sample-play").click({ button: "right" });
  await expect(page.getByTestId("dock-version")).toHaveText("卡拍 · 180 BPM · 近快");
  await page.getByTestId("dock-stop").click();
  await rows.filter({ hasText: "単音" }).click();
  await expect(page.getByTestId("stage-title")).toHaveText("単音");
  await expect(page.getByTestId("rhythm-panel")).toHaveCount(0);
  await expect(page.getByTestId("stage-stretched")).toHaveCount(0);
  await app.close();
});
