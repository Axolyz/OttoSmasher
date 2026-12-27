import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { captureFileDrags } from "./fileDrag";
import { launch, refreshLists } from "./helpers";

// 三大搜索（规格 09 §9.6–§9.7、10 §10.2–§10.3、UI_PLAN §2.1、§2.4、§6.3）：检索浮层（覆盖预检 →「准备节奏数据」）→ 语音检索 → 固定结果标签与状态行 →
// 行下命中时间线 → 当前行命中小卡（▶ 左键原声 / 右键卡拍）→ 定位（舞台命中导航）→ 按相似度排序（证据）→ 音高检索（采样模式）→ 单音指标 → 关闭结果。
const MODELS = resolve("dev-workspace/Models");
const ONSETS = [1.0, 1.25, 1.5, 1.75, 2.5, 2.75];
const SHOTS = ".cache/compare/shots/stage7";

test("三大搜索：浮层、准备索引、固定结果、命中、音高、单音指标", async () => {
  test.skip(!existsSync(join(MODELS, "pydomino", "phoneme_transition_model.onnx")), "dev models missing");
  test.setTimeout(240_000);
  const base = mkdtempSync(join(tmpdir(), "otto-search-"));
  const workspace = join(base, "工作区 search");
  mkdirSync(workspace);
  symlinkSync(MODELS, join(workspace, "Models"));
  const wav = join(base, "v.wav");
  const gate = ONSETS.map((o) => `between(t\\,${o}\\,${(o + 0.2).toFixed(2)})`).join("+");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `aevalsrc=0.3*sin(2*PI*220*t)*(${gate})+0.002*sin(2*PI*90*t):s=44100:d=4`, wav]);
  const { page, app } = await launch({ workspace });
  await page.setViewportSize({ width: 1536, height: 864 });
  const sid = await page.evaluate(async (p) => {
    const req = window.otto.core.request;
    const add = (await req("sources.add", { paths: [p] })) as { r: Array<{ sourceId: string; assets: Array<{ assetId: string }> }> };
    const aid = add.r[0]!.assets[0]!.assetId;
    const c = (await req("samples.create", { assetId: aid, start: 0.9, end: 3.1, name: "かかかかかか", nature: "speech" })) as { r: { id: string; version: number } };
    const tagged = await req("edits.apply", { batch: { ops: [
      { entity: "sample", id: c.r.id, version: c.r.version, fields: { local_tags: ["pick-speech", "project:mix"] } },
    ] } });
    if (!tagged.ok) throw new Error(tagged.e.code);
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
  await expect(page.getByTestId("sample-row")).toHaveCount(2);

  // ---- 浮层：覆盖预检。语音分析完成后自动在后台建语音检索索引（所有者 2026-10-08）；还没建好时可以手动「准备」
  await page.getByTestId("hunt-open").click();
  const composer = page.getByTestId("composer");
  await expect(composer).toBeVisible();
  await expect(composer.getByTestId("search-scope")).toContainText("检索范围");
  await page.screenshot({ path: `${SHOTS}/01-speech-composer.png` });
  const prep = composer.getByTestId("search-prepare");
  if (await prep.isVisible()) await prep.click().catch(() => {});
  // 単音在句子范围里，用的是投影的分析（08 §8.8），所以两条都就绪
  await expect(composer.getByTestId("search-coverage")).toContainText("可检索 2/2", { timeout: 60000 });
  await expect(page.getByTestId("result-tab")).toHaveCount(0); // 准备完成不自动检索

  // ---- 不限节奏：两块（第一块前导辅音 k、元音 a）→ 查找 → 固定结果标签，浮层收起
  await composer.getByTestId("speech-block").first().click();
  const insp = composer.getByTestId("speech-inspector");
  await expect(insp).toContainText("块 1");
  await composer.getByTestId("search-find").click();
  await expect(page.getByTestId("result-tab")).toHaveCount(1, { timeout: 30000 });
  await expect(composer).toHaveCount(0);
  await expect(page.getByTestId("result-query")).toContainText("节奏检索");
  await expect(page.getByTestId("purpose-speech")).toBeVisible();
  await expect(page.getByTestId("top-library").getByTestId("library-import")).toBeVisible();
  await expect(page.getByTestId("result-status")).toContainText(/固定结果 · \d+ 个采样 · \d+ 处匹配/);
  const row = page.getByTestId("sample-row").filter({ hasText: "かかかかかか" });
  await expect(row.getByTestId("hit")).toHaveCount(4);
  await row.click();
  await expect(row.getByTestId("hit-chips")).toBeVisible();
  const readout = page.getByTestId("stage-readout");
  await row.getByTestId("hit-chip").first().click();
  await expect(page.getByTestId("hit-nav")).toContainText("匹配 1/4");
  const firstRange = await readout.evaluate((node) => [node.dataset.a, node.dataset.b]);
  await row.getByTestId("hit-chip").nth(1).click();
  await expect(page.getByTestId("hit-nav")).toContainText("匹配 2/4");
  await page.screenshot({ path: `${SHOTS}/02-results-hit.png` });
  const hitPlay = row.getByTestId("hit-play").first();
  for (let i = 0; i < 2; i++) {
    await hitPlay.click();
    await expect(page.getByTestId("dock-version")).toContainText("原声");
    await expect(page.getByTestId("dock-replay")).toBeVisible();
    await expect(hitPlay.locator("svg.lucide-play")).toBeVisible();
  }
  // 卡拍版很短（不到 0.2 秒就放完），按退避间隔轮询会错过（L48）：在页面里记下播放条出现过的版本文字
  await page.evaluate(() => {
    const seen: string[] = ((window as unknown as { __dockSeen: string[] }).__dockSeen = []);
    new MutationObserver(() => {
      const v = document.querySelector('[data-testid="dock-version"]')?.textContent;
      if (v) seen.push(v);
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await hitPlay.click({ button: "right" });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __dockSeen: string[] }).__dockSeen.join("|"))).toContain("卡拍");
  await expect(page.getByTestId("dock-replay")).toBeVisible();
  await expect(hitPlay.locator("svg.lucide-play")).toBeVisible();
  await page.getByTestId("tab-browse").click();
  await page.getByTestId("dock-locate").click();
  await expect.poll(() => readout.evaluate((node) => [node.dataset.a, node.dataset.b])).toEqual(firstRange);
  await expect(page.getByTestId("result-tab")).toHaveCount(1);
  await expect(page.getByTestId("result-status")).toBeHidden();
  await page.getByTestId("result-tab").first().click();
  // 相邻命中重叠，第一条的中心可能落在第二条上。两次右键都点第一条露出的左侧。
  const hitPosition = { x: 4, y: 4 };
  await row.getByTestId("hit").first().click({ button: "right", position: hitPosition });
  await expect(page.getByTestId("hit-menu")).toContainText("导出卡拍 WAV");
  await page.keyboard.press("Escape");

  // ---- 按相似度排序 + BPM 180：证据（严格/近似 · 倍速 · 方案）
  const bpm = page.getByTestId("bpm");
  await bpm.fill("120");
  await bpm.press("Enter");
  await page.getByTestId("hunt-open").click();
  await composer.getByTestId("strategy-rank").click();
  await expect(composer.getByTestId("search-bpm-note")).toHaveText("按 BPM 120");
  const roll = composer.getByTestId("speech-roll");
  const canvas = composer.getByTestId("speech-canvas");
  const blocks = roll.getByTestId("speech-block");
  await expect(roll).toContainText("1.1");
  await expect(roll).toContainText("0:00.500");
  await expect(roll).toContainText("2.1");
  await expect(roll).toContainText("0:02.000");
  const divisions = composer.getByLabel("每拍等分数", { exact: true });
  await expect(divisions).toBeVisible();
  await divisions.fill("7");
  await divisions.press("Enter");
  await expect(composer.getByTestId("cell-ms")).toContainText("71.429");
  await blocks.first().click();
  await expect(composer.getByTestId("rhythm-selection")).toContainText("0.5 拍");
  await composer.getByTestId("rhythm-split").click();
  await expect(blocks).toHaveCount(3);
  await canvas.focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(blocks).toHaveCount(2);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(blocks).toHaveCount(3);
  await page.keyboard.press("ControlOrMeta+z");
  await roll.click({ position: { x: 330, y: 95 } });
  await expect(blocks).toHaveCount(3);
  await expect(composer.getByTestId("rhythm-selection")).toContainText("0.142857 拍");
  await page.keyboard.press("ControlOrMeta+d");
  await expect(blocks).toHaveCount(4);
  await page.keyboard.press("ControlOrMeta+z");
  await roll.click({ button: "right", position: { x: 330, y: 95 } });
  await expect(blocks).toHaveCount(2);
  await blocks.first().click();
  await blocks.last().click({ modifiers: ["Shift"] });
  await expect(composer.getByTestId("rhythm-selection")).toContainText("选中 2 块");
  await page.keyboard.press("ControlOrMeta+c");
  await roll.click({ position: { x: 576, y: 12 } });
  await page.keyboard.press("ControlOrMeta+v");
  await expect(blocks).toHaveCount(4);
  await page.keyboard.press("Backspace");
  await expect(blocks).toHaveCount(2);
  await divisions.fill("4");
  await divisions.press("Enter");
  await expect(composer.getByTestId("cell-ms")).toHaveText("每格 125 ms");
  const dragBeats = async (a: number, b: number, y = 100) => {
    const box = (await roll.boundingBox())!;
    const px = box.width / 8;
    await page.mouse.move(box.x + a * px, box.y + y);
    await page.mouse.down();
    await page.mouse.move(box.x + b * px, box.y + y, { steps: 5 });
    await page.mouse.up();
  };
  await dragBeats(2.01, 3);
  await expect(blocks).toHaveCount(3);
  const readoutSelection = composer.getByTestId("rhythm-selection");
  await expect(readoutSelection).toContainText("跨度 1 拍");
  await dragBeats(2.02, 2.27);
  await expect(readoutSelection).toContainText("跨度 0.75 拍");
  await dragBeats(2.97, 2.72);
  await expect(readoutSelection).toContainText("跨度 0.5 拍");
  await dragBeats(2.5, 3.25);
  await expect(readoutSelection).toContainText("起点 1.4");
  await page.keyboard.down("Shift");
  await dragBeats(3.6, .9, 59);
  await page.keyboard.up("Shift");
  await expect(readoutSelection).toContainText("选中 2 块");
  await dragBeats(3.25, 3.75);
  await expect(readoutSelection).toContainText("起点 1.2 + 0.5");
  await page.keyboard.press("ControlOrMeta+z");
  await blocks.last().click();
  await page.keyboard.press("Delete");
  await expect(blocks).toHaveCount(2);
  await roll.click({ position: { x: 1, y: 15 } });
  await composer.getByText("循环", { exact: true }).click();
  await expect(composer.getByRole("checkbox", { name: "循环", exact: true })).toBeChecked();
  await composer.getByTestId("rhythm-preview").click();
  await expect(composer.getByTestId("rhythm-cursor")).toBeVisible();
  await composer.getByTestId("rhythm-preview").click();
  await composer.getByTestId("speech-more").click();
  const defaults = { maxDeviation: "30", meanDeviation: "15", rhythmWeight: "1", speedPreference: "1", deformWeight: "1" };
  for (const [key, value] of Object.entries(defaults)) {
    await expect(page.getByTestId(`speech-${key}`)).toHaveValue(value);
  }
  await page.getByTestId("speech-maxDeviation").fill("15");
  await page.getByTestId("speech-rhythmWeight-slider").press("End");
  await expect(page.getByTestId("speech-rhythmWeight")).toHaveValue("4");
  await page.getByTestId("speech-rhythmWeight").fill("5");
  await page.getByTestId("speech-rhythmWeight").blur();
  await expect(page.getByTestId("speech-rhythmWeight")).toHaveValue("4");
  await page.getByTestId("speech-speedPreference-slider").press("Home");
  await expect(page.getByTestId("speech-speedPreference")).toHaveValue("0");
  await page.getByTestId("speech-speedPreference").fill("3");
  await expect(page.getByTestId("speech-speedPreference-slider")).toHaveAttribute("aria-valuetext", "3×");
  await page.getByTestId("speech-deformWeight").fill("0.1");
  await page.getByTestId("speech-settings").screenshot({ path: `${SHOTS}/03-weights.png` });
  await page.keyboard.press("Escape");
  await composer.getByTestId("speech-speed-sliders").click();
  const lo = page.getByTestId("speech-speedLo-slider"), hi = page.getByTestId("speech-speedHi-slider");
  expect(Number(await lo.inputValue())).toBe(-Number(await hi.inputValue()));
  await lo.press("Home");
  await hi.press("End");
  await expect(composer.getByTestId("speech-speedLo")).toHaveValue("0.5");
  await expect(composer.getByTestId("speech-speedHi")).toHaveValue("2");
  await page.keyboard.press("Escape");
  await expect(composer).toBeVisible();
  // 120 BPM 的小节、拍与时间标尺。复制一块检查拖动时的吸附，撤销后再查找。
  await page.keyboard.down("Alt");
  await dragBeats(1.25, 1.75);
  await page.keyboard.up("Alt");
  await expect(blocks).toHaveCount(3);
  await expect(readoutSelection).toContainText("起点 1.2 + 0.5");
  await expect(page.locator('[role="status"][aria-live="polite"]')).not.toContainText("BPM 120");
  await composer.screenshot({ path: `${SHOTS}/03-speech-roll.png` });
  await page.keyboard.press("ControlOrMeta+z");
  await expect(blocks).toHaveCount(2);
  await bpm.fill("");
  await bpm.press("Enter");
  await expect(composer.getByTestId("rhythm-preview")).toBeDisabled();
  await expect(roll).not.toContainText("0:00.500");
  await bpm.fill("180");
  await bpm.press("Enter");
  await expect(composer.getByTestId("search-bpm-note")).toHaveText("按 BPM 180");
  await expect(roll).toContainText("0:00.333");
  await composer.getByTestId("search-find").click();
  await expect(page.getByTestId("result-tab")).toHaveCount(2, { timeout: 30000 });
  await expect(page.getByTestId("result-query")).toContainText("最大间隔偏差 (%) 15");
  await expect(page.getByTestId("result-query")).toContainText("节奏偏差权重 4×");
  await expect(page.getByTestId("result-query")).toContainText("接近原速权重 3×");
  await expect(page.getByTestId("result-query")).toContainText("局部拉伸权重 0.1×");
  const r2 = page.getByTestId("sample-row").filter({ hasText: "かかかかかか" });
  await r2.click();
  await expect(r2.getByTestId("hit-chip").first()).toContainText(/(严格|近似) · \d\.\d\d× · 查询节奏/);
  await expect(r2.getByTestId("hit-row-drag-plan")).toContainText(/拖出 · (整条采样|语段 .* 秒) · 查询节奏/);
  const { drag } = await captureFileDrags(app, page);
  const chip = r2.getByTestId("hit-chip").first();
  await chip.hover();
  const tip = page.getByTestId("hit-tip");
  await expect(tip).toContainText("BPM 180");
  await expect(tip).toContainText(/每拍 [\d.]+ 份/);
  await expect(tip).toContainText("间隔偏差");
  await expect(tip).toContainText("局部拉伸代价");
  await expect(tip).toBeVisible();
  await page.screenshot({ clip: (await page.getByRole("tooltip").boundingBox())!, path: `${SHOTS}/03-rhythm-tip.png` });
  await page.keyboard.press("Escape");
  await expect(tip).toHaveCount(0);
  const [fragment] = await drag(chip.getByTestId("hit-play"));
  const [whole] = await drag(chip);
  const [fit] = await drag(chip, "right");
  const [fitFragment] = await drag(chip.getByTestId("hit-play"), "right");
  expect(new Set([fragment, whole, fit, fitFragment]).size).toBe(4);
  await expect(page.getByTestId("hit-menu")).toHaveCount(0);
  await expect(page.getByTestId("dock-stop")).toHaveCount(0);
  const [fittedSample] = await drag(r2.getByTestId("sample-play"), "right");
  await r2.locator("label").first().click();
  expect(await drag(page.getByTestId("batch-actions"), "right")).toEqual([fittedSample]);
  await expect(page.getByTestId("batch-menu")).toHaveCount(0);
  await page.getByTestId("batch-clear").click();
  // 命中导出视频片段：和采样同一个对话框，语音命中可选卡拍版（L36）；这个采样没有画面 → 就地报错并给「画面绑定…」
  // 排名第一的片段可能被时间轴上更早的命中遮住。用对应的小卡打开菜单。
  await chip.click({ button: "right" });
  await page.getByTestId("menu-video").click();
  const vd = page.getByTestId("video-dialog");
  await expect(vd).toContainText("的匹配片段");
  await vd.getByText("卡拍", { exact: true }).click();
  await expect(vd).toContainText("按同一映射变速");
  await expect(vd.getByTestId("video-error")).toBeVisible();
  await expect(vd.getByTestId("video-bind")).toBeVisible();
  await vd.getByRole("button", { name: "取消" }).click();

  // 相对时值改变后，旧排名保留，命中小卡和拖出方案失效。撤销后沿用原命中。
  await page.getByTestId("rhythm-cells").click();
  const cells = page.getByTestId("rhythm-cells-panel");
  const lastCell = cells.getByRole("textbox").last();
  await lastCell.fill("9");
  await lastCell.press("Enter");
  await expect(r2.getByTestId("row-state")).toContainText("按原条件重搜");
  await expect(chip).toHaveCount(0);
  await expect(r2.getByTestId("hit-row-drag-plan")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByTestId("undo").click();
  await expect(chip).toBeVisible();

  // ---- 音高检索（采样模式）：0.15 秒 A3（220 Hz）→ 命中；画布与就地提示
  // 在浏览里输入后直接切回节奏结果。音高检索仍沿用节奏检索的整个范围。
  await page.getByTestId("tab-browse").click();
  await page.getByTestId("library-search").fill("単音");
  await page.getByTestId("result-tab").last().click();
  await page.getByTestId("hunt-open").click();
  await expect(composer.getByTestId("search-scope")).toContainText("全部");
  for (const mode of ["pitch", "timbre", "transient"]) {
    await expect(composer.getByTestId(`composer-${mode}`)).toContainText("Beta");
  }
  await expect(composer.getByTestId("composer-speech")).not.toContainText("Beta");
  await composer.getByTestId("composer-pitch").click();
  await expect(composer.getByTestId("pitch-mode-samples")).toHaveText("采样库");
  await expect(composer.getByTestId("pitch-mode-sources")).toHaveText("原素材整轨");
  await expect(composer.getByTestId("pitch-canvas")).toBeVisible();
  await expect(composer.getByTestId("search-coverage")).toContainText("已测音高 2/2");
  await composer.getByTestId("pitch-block").first().click();
  await composer.getByTestId("pitch-seconds").fill("0.05");
  await expect(composer.getByTestId("pitch-problem").first()).toContainText("块最短 0.1 秒");
  await expect(composer.getByTestId("search-find")).toBeDisabled();
  await composer.getByTestId("pitch-seconds").fill("0.15");
  await composer.getByTestId("pitch-note").fill("A3");
  await composer.getByTestId("pitch-block").nth(1).click();
  await page.keyboard.press("Delete");
  await expect(composer.getByTestId("pitch-block")).toHaveCount(1);
  await page.screenshot({ path: `${SHOTS}/04-pitch-composer.png` });
  await expect(composer.getByTestId("search-find")).toBeEnabled();
  await composer.getByTestId("search-find").click();
  await expect(page.getByTestId("result-tab")).toHaveCount(3, { timeout: 30000 });
  await expect(page.getByTestId("result-query")).toContainText("A3");
  await expect(page.getByTestId("result-status")).toContainText(/固定结果 · 2 个采样/);

  await page.getByTestId("scope-add").click();
  await page.getByTestId("scope-add-list").getByRole("option", { name: /pick-speech/ }).click();
  await expect(page.getByTestId("tab-filter-count")).toContainText("1 / 2");
  await expect(page.getByTestId("sample-row")).toContainText("かかか");
  await page.getByTestId("scope-preset").click();
  await page.getByTestId("menu-preset-clear").click();
  await expect(page.getByTestId("sample-row")).toHaveCount(2);
  await page.getByTestId("current-project").click();
  await page.getByTestId("project-name").fill("mix");
  await page.getByTestId("project-save").click();
  await page.getByTestId("library-project-only").click();
  await expect(page.getByTestId("tab-filter-count")).toContainText("1 / 2");
  await page.getByTestId("library-project-only").click();
  await expect(page.getByTestId("sample-row")).toHaveCount(2);
  await page.getByTestId("purpose-speech").click();
  await expect(page.getByTestId("tab-filter-count")).toContainText("1 / 2");
  await expect(page.getByTestId("sample-row")).toContainText("かかか");
  // 进程预热后，小库检索可能在界面登记任务前完成。每次都应只新增一个结果。
  for (let n = 4; n <= 6; n++) {
    await page.getByTestId("search-again").click();
    await expect(page.getByTestId("result-tab")).toHaveCount(n);
    await expect(page.getByTestId("result-status")).toContainText(/固定结果 · 2 个采样/);
  }

  // ---- 单音 · 瞬态：后台准备当前范围指标 → 勾指标填范围 → 浏览列表即时筛选
  await page.getByTestId("tab-browse").click();
  await expect(page.getByTestId("library-search")).toHaveValue("単音");
  await page.getByTestId("library-search").clear();
  await expect(page.getByTestId("sample-row")).toHaveCount(2);
  await page.getByTestId("hunt-open").click();
  await composer.getByTestId("composer-transient").click();
  await expect(composer.getByTestId("metrics-status")).toContainText("已准备 0/2");
  await composer.getByTestId("metrics-prepare").click();
  await expect(composer.getByTestId("metrics-status")).toContainText("已准备 2/2", { timeout: 60000 });
  await page.screenshot({ path: `${SHOTS}/05-transient.png` });
  await composer.getByTestId("metric-min-effectiveDuration").fill("1");
  await composer.getByTestId("table-row").first().locator("label").first().click();
  await expect(page.getByTestId("metrics-active")).toBeVisible();
  await expect(page.getByTestId("sample-row")).toHaveCount(1);
  await composer.getByTestId("composer-close").click();

  // ---- 关闭结果：只删结果集合
  await page.getByTestId("result-tab").first().getByTestId("tab-close").click();
  await expect(page.getByTestId("result-tab")).toHaveCount(5);

  // 用同段分析生成多页节奏命中，检查窄窗、展开全部小卡和翻页后的实际滚动范围。
  await page.evaluate(async (id) => {
    const req = window.otto.core.request;
    const sample = await req<{ asset_id: string }>("samples.get", { id });
    if (!sample.ok) throw new Error(sample.e.code);
    for (let i = 0; i < 18; i++) {
      const added = await req("samples.create", { assetId: sample.r.asset_id, start: 0.9, end: 3.1,
        name: `Result ${i} ${"かかかかかか".repeat(12)}`, nature: "speech" });
      if (!added.ok) throw new Error(added.e.code);
    }
  }, sid);
  await page.getByTestId("hunt-open").click();
  await composer.getByTestId("composer-speech").click();
  await expect(composer.getByTestId("search-coverage")).toContainText("可检索 20/20", { timeout: 60000 });
  await composer.getByTestId("search-find").click();
  await expect(page.getByTestId("result-tab")).toHaveCount(6);
  const rows = page.getByTestId("sample-row");
  const grid = page.getByTestId("sample-list").getByRole("grid");
  const fits = () => grid.evaluate((el) => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth);
  await expect(page.getByRole("button", { name: "下一页" })).toBeEnabled();
  await rows.first().click();
  await expect(page.getByTestId("hit-chips")).toBeVisible();
  await page.getByTestId("hit-more").click();
  await expect(page.getByTestId("hit-chip")).toHaveCount(4);
  await expect.poll(fits).toBe(true);
  // 文字筛选覆盖所有页。全选不带出未匹配的采样，清空后恢复原始顺序。
  const original = await rows.first().getAttribute("data-id");
  await page.getByTestId("library-search").fill("Result 1");
  await expect(page.getByTestId("tab-filter-count")).toContainText("9 / 19");
  await rows.first().focus();
  await page.keyboard.press("ControlOrMeta+a");
  await expect(page.getByTestId("library-checked")).toContainText("9 项已勾选");
  await page.getByTestId("library-search").clear();
  await expect(page.getByTestId("library-checked")).toHaveCount(0);
  await expect(rows.first()).toHaveAttribute("data-id", original!);
  await rows.first().click();
  await expect(page.getByTestId("hit-chips")).toBeVisible();
  const wideCount = await rows.count();
  await page.setViewportSize({ width: 900, height: 610 });
  await expect.poll(() => rows.count()).toBeLessThan(wideCount);
  await expect.poll(fits).toBe(true);
  await page.screenshot({ path: `${SHOTS}/06-results-fit.png` });
  await expect.poll(() => page.getByTestId("stage").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  const narrowWidth = await grid.evaluate(el => el.clientWidth);
  await page.getByTestId("splitter").press("Home");
  await expect.poll(() => grid.evaluate(el => el.clientWidth)).toBeLessThan(narrowWidth);
  await expect(page.getByTestId("tab-browse")).toBeVisible();
  await expect(page.getByTestId("hunt")).toBeInViewport({ ratio: 1 });
  await expect.poll(() => page.getByTestId("library-pager").evaluate(el =>
    el.getBoundingClientRect().right <= el.closest("section")!.getBoundingClientRect().right,
  )).toBe(true);
  // 页签和检索按钮保持一行，缩窄后可能仍能放下同样多的采样。
  // 展开一行命中后，余量应放不下另一行采样。
  await expect.poll(() => rows.evaluateAll(items => {
    const last = items.at(-1);
    const grid = last?.closest('[role="grid"]');
    return !!grid && grid.getBoundingClientRect().bottom - last!.getBoundingClientRect().bottom < last!.getBoundingClientRect().height;
  })).toBe(true);
  await expect.poll(fits).toBe(true);
  await page.screenshot({ path: `${SHOTS}/07-results-min.png` });
  const first = await rows.first().getAttribute("data-id");
  await page.getByRole("button", { name: "下一页" }).click();
  await expect(rows.first()).not.toHaveAttribute("data-id", first!);
  await rows.last().getByTestId("sample-thumb").click();
  await expect(rows.last().getByTestId("hit-chips")).toBeVisible();
  await expect.poll(fits).toBe(true);

  // 最窄分栏下新开候选，仍能回到固定结果原来的一页，关闭候选不影响命中。
  const position = await rows.first().getAttribute("data-id");
  const py = resolve(process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python");
  execFileSync(py, ["-m", "ottosmasher.cli", "call", "desktop.action", JSON.stringify({ action: "candidates", ids: [sid] })],
    { env: { ...process.env, OTTO_WORKSPACE: workspace } });
  await expect(page.getByTestId("agent-tab")).toBeInViewport();
  await expect(page.getByTestId("tab-browse")).toBeInViewport();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAttribute("data-id", sid);
  await expect(page.getByTestId("result-tab")).toHaveCount(6);
  await page.getByTestId("result-tab").last().getByRole("button").first().click();
  await expect(rows.first()).toHaveAttribute("data-id", position!);
  await page.getByTestId("agent-tab").getByTestId("tab-close").click();
  await expect(page.getByTestId("agent-tab")).toHaveCount(0);
  await expect(rows.first().getByTestId("hit").first()).toBeVisible();
  // A whole-track result contains assets rather than samples, even when there are no hits.
  const trackResult = JSON.parse(execFileSync(py, ["-m", "ottosmasher.cli", "call", "search.pitch",
    JSON.stringify({ mode: "sources", blocks: [{ low: "A3", seconds: 0.15 }] }), "--wait"],
    { env: { ...process.env, OTTO_WORKSPACE: workspace }, encoding: "utf8" }));
  execFileSync(py, ["-m", "ottosmasher.cli", "call", "desktop.action", JSON.stringify({ action: "result", id: trackResult.resultId })],
    { env: { ...process.env, OTTO_WORKSPACE: workspace } });
  await expect(page.getByTestId("result-scope")).toContainText("原素材整轨");
  await expect(page.getByTestId("library-search")).toHaveCount(0);
  await expect(page.getByTestId("scope-row")).toHaveCount(0);
  await expect(page.getByTestId("purpose-menu")).toHaveCount(0);
  await expect(page.getByTestId("search-again")).toBeVisible();
  await app.close();
});

test("检索准备按节奏、采样音高和整轨音高提示，缺少分析时不提示准备", async () => {
  const workspace = join(mkdtempSync(join(tmpdir(), "otto-prepare-")), "workspace");
  const python = resolve(process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python");
  execFileSync(python, ["-c", `
import sys
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path("core/tests").resolve()))
from analysis_helpers import add_analysis
from ottosmasher.core.server import Core
from ottosmasher.media import wavfile

ws = Path(sys.argv[1])
wav = ws.parent / "speech.wav"
wavfile.save_wav24(wav, np.full((32000, 1), 0.1, dtype=np.float32), 16000)
core = Core(ws, agent_link=False)
core.open()
try:
    core.edits.apply({"ops": [{"entity": "setting", "id": "analysis.auto_prepare", "version": 0, "fields": {"value": False}}]})
    core.aid = core.sources.add([str(wav)])[0]["assets"][0]["assetId"]
    for i, name in enumerate(["aligned", "missing"]):
        core.samples.create(core.aid, i, i + .9, name=name, nature="speech")
    add_analysis(core, 0, .9, [{"label": "a", "start": .1, "end": .8}])
finally:
    core.close()
`, workspace]);
  const { page, app } = await launch({ workspace });
  try {
    await page.getByTestId("nav-library").click();
    await page.getByTestId("hunt-open").click();
    const coverage = page.getByTestId("search-coverage");
    const prepare = page.getByTestId("search-prepare");
    const find = page.getByTestId("search-find");
    await expect(coverage).toHaveText("可检索 0/2 · 1 项缺少有效语音分析");
    await expect(prepare).toHaveText("准备节奏数据（1）");
    await expect(find).toHaveAttribute("title", "请先准备节奏数据");
    await prepare.click();
    await expect(coverage).toContainText("可检索 1/2");
    await expect(page.getByTestId("result-tab")).toHaveCount(0);
    await page.getByTestId("composer-pitch").click();
    await expect(coverage).toHaveText("已测音高 0/2");
    await expect(prepare).toHaveText("测量音高（2）");
    await expect(find).toHaveAttribute("title", "请先测量音高");
    await page.getByTestId("pitch-mode-sources").click();
    await expect(coverage).toHaveText("整轨已测音高 0/1");
    await expect(prepare).toHaveText("测量音高（1）");
    await page.getByTestId("composer-speech").click();
    await page.getByTestId("composer-close").click();
    await page.getByTestId("library-search").fill("missing");
    await expect(page.getByTestId("sample-row")).toHaveCount(1);
    await page.getByTestId("hunt-open").click();
    await expect(coverage).toHaveText("可检索 0/1 · 1 项缺少有效语音分析");
    await expect(prepare).toHaveCount(0);
    await expect(find).toHaveAttribute("title", /请检查音素标记和音块/);
    await page.getByTestId("composer-close").click();
    await page.getByTestId("library-search").fill("no-match");
    await expect(page.getByTestId("sample-row")).toHaveCount(0);
    await page.getByTestId("hunt-open").click();
    await expect(coverage).toHaveText("可检索 0/0");
    await expect(find).toHaveAttribute("title", /请调整范围/);
  } finally {
    await app.close();
  }
});
