import { execFile, execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import type { CommandName, Commands } from "../app/renderer/api/generated";
import { launch, type Launched } from "./helpers";

const run = promisify(execFile);
const python = resolve(process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python");
const modelDir = resolve("dev-workspace", "Models");
const alignmentFiles = [
  "pydomino/phoneme_transition_model.onnx",
  "tsqyomi/model.onnx",
  "tsqyomi/tokenizer.json",
  "tsqyomi/metadata.json",
];

// 音频与分析都是合成的。索引与实际语音分析使用同样的数据结构，避免本测试依赖模型文件。
const seed = `
import sys
from pathlib import Path
import msgspec
import numpy as np

sys.path.insert(0, str(Path("core/tests").resolve()))
from analysis_helpers import add_analysis, add_segment
from ottosmasher.core.clock import now_iso
from ottosmasher.core.search_index import speech_keys
from ottosmasher.core.server import Core
from ottosmasher.media import peaks, wavfile

peaks._low_priority = lambda: {}
workspace = Path(sys.argv[1])
source = workspace.parent / "voice.wav"
times = np.arange(4 * 16000) / 16000
wavfile.save_wav24(source, (0.3 * np.sin(2 * np.pi * 220 * times))[:, None].astype(np.float32), 16000)
core = Core(workspace, agent_link=False)
core.open()
try:
    core.aid = core.sources.add([str(source)])[0]["assets"][0]["assetId"]
    core.conn.execute("INSERT INTO asset_role(asset_id,role,state) VALUES (?,?,?)", (core.aid,"vocal","on"))
    old = core.voicebanks.create("Historical UTAU", "utau")
    core.dispatch({"id": 1, "m": "ui.set", "p": {"page": "tools", "key": "voicebank", "value": {"id": old["id"], "stage": "review"}}})
    start, onset, end = 1.0, 1.15, 2.5
    subtitle = "\\u304b"
    segment = add_segment(core, start, end, subtitle, speakers=["Speaker 1"])
    add_segment(core, 2.8, 3.5, "Long character list", speakers=[f"Character {i:02}" for i in range(40)])
    add_analysis(core, start, end, [{"label": "k", "start": 1.05, "end": onset}, {"label": "a", "start": onset, "end": 2.4}],
                 segment_id=segment)
    item = core.samples.create(core.aid, start, end, name=subtitle, nature="speech")["id"]
    key, fresh = speech_keys(core.conn, [item])[item]
    assert fresh
    row = {"id": item, "window": [start, end], "b": {"onset": [onset], "lead": [1.05], "end": [2.4],
           "vowel": ["a"], "cons": [["k"]], "midi": [57.0], "spread": [12.0], "coverage": [0.9],
           "sustain": [2.3], "char": ["character:Speaker 1"]}}
    core.conn.execute("INSERT INTO speech_index(sample_id,input_key,status,data,built_at) VALUES (?,?,'ok',?,?)",
                      (item, key, msgspec.msgpack.encode(row), now_iso()))
    if len(sys.argv) > 2:
        start, onset, end = 3.55, 3.62, 3.95
        segment = add_segment(core, start, end, "Short vowel", speakers=["Speaker 1"])
        add_analysis(core, start, end, [{"label": "a", "start": onset, "end": onset + 0.055}], segment_id=segment)
        item = core.samples.create(core.aid, start, end, name="55 ms fixture", nature="speech")["id"]
        key, fresh = speech_keys(core.conn, [item])[item]
        assert fresh
        row = {"id": item, "window": [start, end], "b": {"onset": [onset], "lead": [onset], "end": [onset + 0.055],
               "vowel": ["a"], "cons": [[]], "midi": [57.0], "spread": [12.0], "coverage": [0.9],
               "sustain": [onset + 0.055], "char": ["character:Speaker 1"]}}
        core.conn.execute("INSERT INTO speech_index(sample_id,input_key,status,data,built_at) VALUES (?,?,'ok',?,?)",
                          (item, key, msgspec.msgpack.encode(row), now_iso()))
finally:
    core.close()
`;

async function create(page: Page, kind: "utau" | "corpus", name: string) {
  await page.getByTestId(`voicebank-new-${kind}`).click();
  await page.getByTestId("voicebank-project-name").fill(name);
  await page.getByTestId("voicebank-create").click();
  await expect(page.getByTestId("voicebank-project-title")).toHaveText(name);
}

async function pinFixtureSample(page: Page) {
  await page.getByTestId("voicebank-pick-samples").click();
  const picker = page.getByTestId("voicebank-sample-picker");
  await picker.getByTestId("voicebank-sample-search").fill("か");
  const check = picker.getByRole("checkbox", { name: "か", exact: true });
  await expect(check).toBeEnabled();
  await check.locator("xpath=ancestor::label").click();
  await expect(check).toBeChecked();
  await picker.getByText("已勾选 1 条", { exact: true }).click();
  await expect(picker.getByRole("checkbox", { name: "か", exact: true })).toBeChecked();
  await picker.getByTestId("voicebank-apply-samples").click();
  await expect(picker).toBeHidden();
  await expect(page.getByTestId("voicebank-pinned-samples")).toContainText("已限定为 1 条采样");
  await page.getByTestId("voicebank-scope-save").click();
  await expect(page.getByTestId("voicebank-scope-save")).toBeDisabled();
}

async function stage(page: Page, label: string) {
  await page.getByTestId("voicebank-steps").getByText(label, { exact: true }).click();
}

test("角色声库在窄窗与宽窗可选材，旧 UTAU 入口移除后训练语料仍能续审", async () => {
  const workspace = reviewWorkspace(true);
  const launched = await launch({ workspace });
  const { app, page } = launched;

  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(850, 720));
    await page.getByTestId("nav-tools").click();
    await expect(page.getByTestId("voicebank-new-utau")).toHaveCount(0);
    await expect(page.getByText("Historical UTAU", { exact: true })).toHaveCount(0);
    await page.getByTestId("nav-voices").click();
    await page.getByTestId("voice-library-new").click();
    await page.getByTestId("voice-library-name").fill("Japanese materials");
    await expect(page.getByTestId("voice-library-create")).toBeEnabled();
    const person = page.getByTestId("voice-library-character");
    await person.fill("speaker");
    const speaker = page.getByRole("option", { name: /Speaker 1/ });
    await expect(speaker).toBeInViewport({ ratio: 1 });
    await person.press("ArrowDown");
    await person.press("Enter");
    await expect(page.getByTestId("page-voices").getByText("Speaker 1", { exact: true })).toBeVisible();
    await person.fill("character 39");
    await page.getByRole("option", { name: "Character 39" }).click();
    await expect(page.getByText("Character 39", { exact: true })).toBeVisible();
    await page.getByText("默认素材范围", { exact: true }).click();
    const source = page.getByTestId("voice-library-scope-source");
    await source.fill("voice.wav");
    await page.getByRole("option", { name: /voice\.wav/ }).click();
    await expect(page.getByTestId("voice-library-scope-source-picked")).toContainText("voice");
    await page.getByTestId("voice-library-create").click();
    await expect(page.getByTestId("voice-cell-w.i")).toHaveText("wi");
    await expect(page.getByTestId("voice-cell-ts.i")).toHaveText("tsi");
    await page.getByTestId("voice-cell-k.a").click();
    await page.getByTestId("voice-library-search").click();
    await expect(page.getByTestId("voice-library-take").filter({ hasText: "か" })).toBeVisible({ timeout: 15000 });
    const wave = page.getByTestId("voice-library-wave");
    const timeline = wave.getByTestId("timeline");
    await expect(timeline).toHaveAttribute("data-peaks", "ready");
    await timeline.scrollIntoViewIfNeeded();
    const axis = (await timeline.getAttribute("data-view"))!.split(",").map(Number);
    const plot = (await timeline.boundingBox())!;
    const markerX = (time: number) => plot.x + (time - axis[0]!) / (axis[1]! - axis[0]!) * plot.width;
    const fixedY = plot.y + 20 + 11 + 2 * 17;
    await page.mouse.move(markerX(1.175), fixedY);
    await page.mouse.down();
    await page.mouse.move(markerX(1.26), fixedY, { steps: 6 });
    await page.mouse.up();
    const before = await wave.boundingBox();
    const row = await page.getByTestId("voice-library-candidates").boundingBox();
    expect(before!.y).toBeGreaterThan(row!.y);
    await wave.getByRole("button", { name: "试听选区" }).click();
    await page.getByTestId("voice-library-save-take").click();
    await expect(page.getByTestId("voice-cell-k.a")).toHaveAttribute("data-status", "raw");
    const otto = cli(launched);
    const role = (await otto("voiceLibrary.roles"))[0]!;
    const cell = await otto("voiceLibrary.entry", { roleId: role.id, key: "k.a" });
    expect(cell.takes[0]!.raw!.fixed).toBeCloseTo(1.26, 1);
    await otto("voiceLibrary.edit", { roleId: role.id, key: "k.a", version: cell.version, op: "anchor", takeId: cell.takes[0]!.id, midi: 57 });
    await expect(page.getByTestId("voice-library-take").first()).toContainText("A3");
    await page.getByText("管理音色", { exact: true }).click();
    await page.getByTestId("voice-library-color-name").fill("轻声");
    await page.getByTestId("voice-library-save-color").click();
    const colorPicker = page.getByTestId("voice-library-color");
    await expect(colorPicker).toContainText("轻声");
    await expect(page.getByTestId("voice-library-take")).toHaveCount(0);
    await colorPicker.getByRole("button").click();
    await page.getByRole("option", { name: "默认音色" }).click();
    await expect(page.getByTestId("voice-library-take").first()).toContainText("A3");
    await page.getByTestId("voice-library-share-color").getByRole("button").click();
    await page.getByRole("option", { name: "轻声" }).click();
    const updated = await otto("voiceLibrary.roles");
    const soft = updated[0]!.colors.find((c) => c.name === "轻声")!;
    const softEntry = await otto("voiceLibrary.entry", { roleId: role.id, key: "k.a", color: soft.id });
    expect(softEntry.takes[0]!.id).toBe(cell.takes[0]!.id);
    expect(softEntry.takes[0]!.anchor).toBeNull();
    const searched = await otto("voiceLibrary.search", { roleId: role.id, keys: ["a", "k"] }, true);
    expect(searched.status).toBe("succeeded");
    const matches = await otto("voiceLibrary.results", { roleId: role.id, key: "a", jobId: searched.id });
    expect(matches.groups[0]?.items[0]?.midi).toBe(57);
    const planToggle = page.getByTestId("voice-library-plan-toggle");
    await planToggle.click();
    const plan = page.getByTestId("voice-library-recommendations");
    await expect(plan).toContainText("A3");
    const apply = page.getByTestId("voice-library-apply-bands");
    await apply.click();
    await expect(apply).toHaveText("已采用");
    await plan.getByTestId("voice-library-priorities").getByRole("button", { name: "歌曲优先项" }).click();
    await plan.getByTestId("voice-library-priority-input").fill("a 57");
    await plan.getByRole("button", { name: "保存优先项" }).click();
    const firstGap = plan.getByTestId("voice-library-gap").first();
    await expect(firstGap).toContainText("歌曲优先项");
    await firstGap.getByRole("button", { name: "看候选", exact: true }).click();
    await expect(page.getByTestId("voice-library-current")).toHaveText("a");
    await expect(page.getByTestId("voice-library-wave")).toBeVisible();
    await wave.getByRole("button", { name: "精确调整（资产秒）" }).click();
    const cutIn = wave.getByRole("textbox", { name: "切入", exact: true });
    const vowelOnset = wave.getByRole("textbox", { name: "元音拍点", exact: true });
    const fixedEnd = wave.getByRole("textbox", { name: "固定区末端", exact: true });
    const cutOut = wave.getByRole("textbox", { name: "切出", exact: true });
    await expect(cutIn).toHaveValue("1.15");
    await expect(vowelOnset).toHaveValue("1.15");
    await expect(fixedEnd).toHaveValue("1.175");
    await expect(timeline).toHaveAttribute("data-peaks", "ready");
    await timeline.scrollIntoViewIfNeeded();
    const [viewStart, viewEnd] = (await timeline.getAttribute("data-view"))!.split(",").map(Number) as [number, number];
    const vowelPlot = (await timeline.boundingBox())!;
    const secondsPerPixel = (viewEnd - viewStart) / vowelPlot.width;
    const xAt = (time: number) => vowelPlot.x + (time - viewStart) / secondsPerPixel;
    const dragAt = async (x: number, y: number, pixels: number) => {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + pixels, y, { steps: 5 });
      await page.mouse.up();
    };
    const dragLabel = (time: number, row: number, pixels: number) =>
      dragAt(xAt(time) + 18, vowelPlot.y + 20 + 11 + row * 17, pixels);
    const waveY = vowelPlot.y + 108;
    await dragAt(xAt(1.175), waveY, 18);
    await expect(fixedEnd).toHaveValue("1.175");
    await dragLabel(1.175, 2, 18);
    const expectedFixedEnd = 1.175 + 18 * secondsPerPixel;
    await expect.poll(async () => Number(await fixedEnd.inputValue())).toBeCloseTo(expectedFixedEnd, 2);
    await expect(vowelOnset).toHaveValue("1.15");
    await dragLabel(1.15, 0, -10);
    const expectedCutIn = 1.15 - 10 * secondsPerPixel;
    await expect.poll(async () => Number(await cutIn.inputValue())).toBeCloseTo(expectedCutIn, 2);
    await expect(vowelOnset).toHaveValue("1.15");
    await dragLabel(1.15, 1, 8);
    const expectedOnset = 1.15 + 8 * secondsPerPixel;
    await expect.poll(async () => Number(await vowelOnset.inputValue())).toBeCloseTo(expectedOnset, 2);
    await dragAt(xAt(expectedOnset), waveY, -10);
    expect(Number(await vowelOnset.inputValue())).toBeCloseTo(expectedOnset, 2);
    expect(Number(await cutIn.inputValue())).toBeCloseTo(expectedCutIn, 2);
    expect(Number(await fixedEnd.inputValue())).toBeCloseTo(expectedFixedEnd, 2);
    await dragAt(xAt(2.3), waveY, 12);
    await expect.poll(async () => Number(await cutOut.inputValue())).toBeCloseTo(2.3 + 12 * secondsPerPixel, 2);
    const dragEdgeTo = async (field: typeof cutIn, time: number, row?: number) => {
      const from = Number(await field.inputValue());
      const pixels = (time - from) / secondsPerPixel;
      if (row === undefined) await dragAt(xAt(from), waveY, pixels);
      else await dragLabel(from, row, pixels);
    };
    await dragEdgeTo(cutIn, 1.22);
    await expect.poll(async () => Number(await vowelOnset.inputValue())).toBeCloseTo(1.22, 2);
    expect(Number(await fixedEnd.inputValue())).toBeCloseTo(expectedFixedEnd, 2);
    await dragEdgeTo(cutIn, 1.4, 0);
    await expect.poll(async () => Number(await fixedEnd.inputValue())).toBeCloseTo(1.4, 2);
    await dragEdgeTo(cutIn, 1.06);
    expect(Number(await vowelOnset.inputValue())).toBeCloseTo(1.4, 2);
    await dragEdgeTo(fixedEnd, 1.6, 2);
    await dragEdgeTo(cutOut, 1.5);
    await expect.poll(async () => Number(await fixedEnd.inputValue())).toBeCloseTo(1.499, 2);
    expect(Number(await vowelOnset.inputValue())).toBeCloseTo(1.4, 2);
    await dragEdgeTo(cutOut, 1.28, 3);
    await expect.poll(async () => Number(await vowelOnset.inputValue())).toBeCloseTo(1.279, 2);
    await expect(fixedEnd).toHaveValue(await vowelOnset.inputValue());
    await dragEdgeTo(cutOut, 0.98);
    await expect(vowelOnset).toHaveValue(await cutIn.inputValue());
    await expect(fixedEnd).toHaveValue(await cutIn.inputValue());
    expect(Number(await cutOut.inputValue()) - Number(await cutIn.inputValue())).toBeCloseTo(0.001, 3);
    await page.getByRole("button", { name: "排除此候选", exact: true }).click();
    await planToggle.click();
    await expect(firstGap).toContainText("共有 0 条");
    await expect(apply).toHaveText("已采用");
    await planToggle.click();
    const filters = page.getByTestId("voice-library-candidate-filters");
    await filters.getByRole("button", { name: "候选筛选", exact: true }).click();
    const minimum = filters.getByTestId("voice-library-filter-minMs");
    const short = page.getByTestId("voice-library-take").filter({ hasText: "55 ms fixture" });
    await expect(short).toHaveCount(0);
    await minimum.fill("50");
    await expect(short).toContainText("刚进入筛选");
    await short.click();
    await expect(wave).toContainText("55 ms fixture");
    await minimum.fill("80");
    await expect(short).toHaveCount(0);
    await expect(wave).toContainText("55 ms fixture");
    await expect(page.getByText("当前录音已被筛选隐藏，可以继续试听和改切点。")).toBeVisible();
    await minimum.fill("50");
    await expect(short).toBeVisible();
    expect((await otto("voiceLibrary.entry", { roleId: role.id, key: "a" })).local?.id).toBe(searched.id);
    await page.getByTestId("voice-cell-k.a").click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1450, 840));
    await expect.poll(async () => (await wave.boundingBox())!.x).toBeGreaterThan(before!.x);
    await page.getByRole("button", { name: "角色列表" }).click();
    await page.getByTestId("voice-library-open").click();
    await expect(page.getByTestId("voice-library-current")).toHaveText("ka");
    await expect(page.getByTestId("voice-cell-k.a")).toHaveAttribute("data-status", "raw");
    await page.getByTestId("voice-library-views").getByText("过渡").click();
    await page.getByTestId("voice-library-custom").fill("ts.a");
    await page.getByTestId("voice-library-add-key").click();
    await expect(page.getByTestId("voice-library-current")).toHaveText("i → tsa");
    await expect(page.getByTestId("voice-cell-i>ts.a")).toHaveAttribute("data-status", "missing");

    await page.getByTestId("nav-tools").click();
    await create(page, "corpus", "Japanese corpus");
    await pinFixtureSample(page);
    await stage(page, "复查");
    await page.getByTestId("voicebank-collect").click();
    await page.getByTestId("voicebank-clip").getByText("か").click();
    await page.getByRole("button", { name: "音素 2，a" }).click();
    await page.getByTestId("voicebank-phone-split").click();
    await expect(page.getByRole("button", { name: "音素 3，a" })).toBeVisible();
    await page.getByTestId("voicebank-phone-merge").click();
    await expect(page.getByRole("button", { name: "音素 3，a" })).toHaveCount(0);
    await page.getByTestId("voicebank-clip-approve").click();
    await expect(page.getByTestId("voicebank-clip")).toHaveCount(0);
    await page.getByText("GPT-SoVITS", { exact: true }).click();
    await expect(page.getByTestId("voicebank-clip")).toHaveCount(1);
    await page.getByTestId("voicebank-clip-approve").click();
    await expect(page.getByTestId("voicebank-clip")).toHaveCount(0);
    await page.getByText("so-vits-svc", { exact: true }).click();
    await expect(page.getByTestId("voicebank-clip")).toHaveCount(1);
    await page.getByTestId("voicebank-clip-approve").click();
    await expect(page.getByTestId("voicebank-clip")).toHaveCount(0);

  } finally {
    await app.close();
  }

  const reopened = await launch({ workspace });
  try {
    await reopened.page.getByTestId("nav-tools").click();
    await expect(reopened.page.getByTestId("voicebank-project-title")).toHaveText("Japanese corpus");
    await reopened.page.getByTestId("nav-voices").click();
    await reopened.page.getByTestId("voice-library-open").click();
    await expect(reopened.page.getByTestId("voice-library-current")).toHaveText("i → tsa");
    await reopened.page.getByTestId("voice-library-views").getByText("发音").click();
    await expect(reopened.page.getByTestId("voice-library-current")).toHaveText("ka");
    await expect(reopened.page.getByTestId("voice-cell-k.a")).toHaveAttribute("data-status", "raw");
  } finally {
    await reopened.app.close();
  }
});

function reviewWorkspace(shortVowel = false) {
  const workspace = join(mkdtempSync(join(tmpdir(), "otto-voicebank-review-")), "声库审核");
  execFileSync("tools/uv", ["run", "python", "-c", seed, workspace, ...(shortVowel ? ["short-vowel"] : [])], { timeout: 30_000 });
  return workspace;
}

function cli({ workspace, registry }: Launched) {
  const env = { ...process.env, OTTO_WORKSPACE: workspace, OTTO_REGISTRY_DIR: registry, OTTO_AGENT_SESSION: "e2e-voicebank-review" };
  return async <M extends CommandName>(method: M, params?: Commands[M]["params"], wait = false): Promise<Commands[M]["result"]> => {
    const args = ["-m", "ottosmasher.cli", "call", method];
    if (params) args.push(JSON.stringify(params));
    if (wait) args.push("--wait");
    const { stdout } = await run(python, args, { env, timeout: 15_000 });
    return JSON.parse(stdout);
  };
}

async function openCorpus(page: Page, name: string) {
  await page.getByTestId("nav-tools").click();
  await create(page, "corpus", name);
  await stage(page, "复查");
  await page.getByTestId("voicebank-collect").click();
  await page.getByTestId("voicebank-clip").getByText("か").click();
  await expect(page.getByTestId("voicebank-clip-text")).toHaveValue("か");
}

test("声库工作台：agent 更新同一条时，桌面旧草稿不能覆盖", async () => {
  const workspace = reviewWorkspace();
  const desktop = await launch({ workspace });
  const { app, page } = desktop;
  const otto = cli(desktop);
  const name = "Concurrent review";
  try {
    await openCorpus(page, name);
    const project = (await otto("voicebanks.list")).find((row) => row.name === name)!;
    const before = await otto("voicebanks.get", { id: project.id });
    const clip = before.clips[0]!;
    const text = page.getByTestId("voicebank-clip-text");
    const save = page.getByTestId("voicebank-clip-save");
    const approve = page.getByTestId("voicebank-clip-approve");

    await text.fill("かき");
    await expect(save).toBeEnabled();
    await stage(page, "导出");
    await stage(page, "复查");
    await page.getByTestId("voicebank-clip").getByText("か").click();
    await expect(text).toHaveValue("かき");
    expect((await otto("voicebanks.get", { id: project.id })).version).toBe(before.version);
    const newer = await otto("voicebanks.update", {
      id: project.id, version: before.version,
      clip: { id: clip.id, text: "かー", target: "diffsinger", approve: true },
    });
    expect(newer.clips[0]?.approvals.diffsinger).toEqual({ actor: "agent", session: "e2e-voicebank-review" });
    await expect(page.getByText("工作区记录已更新。重新载入草稿后可以继续编辑。")).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(approve).toBeDisabled();
    await expect(text).toHaveCount(0);
    await expect(page.getByText("由 agent 会话 e2e-voicebank-review 确认")).toBeVisible();
    await expect(otto("voicebanks.update", {
      id: project.id, version: before.version, clip: { id: clip.id, text: "かき" },
    })).rejects.toMatchObject({ stdout: expect.stringContaining("voicebank-changed") });
    const saved = await otto("voicebanks.get", { id: project.id });
    expect(saved).toMatchObject({ version: newer.version, clips: [{ text: "かー", approvals: { diffsinger: newer.clips[0]?.approvals.diffsinger } }] });

    await page.getByRole("button", { name: "重新载入草稿", exact: true }).click();
    await expect(text).toHaveValue("かー");
    await text.fill("かあ");
    await save.click();
    await expect.poll(() => otto("voicebanks.get", { id: project.id })).toMatchObject({
      version: newer.version + 1, clips: [{ text: "かあ", approvals: { diffsinger: null } }],
    });
  } finally {
    await app.close();
  }
});

test("声库工作台：pydomino 建议先在轨道对照，采纳后才写入", async () => {
  test.skip(alignmentFiles.some((path) => !existsSync(join(modelDir, path))), "dev pydomino or tsqyomi model files missing");
  const workspace = reviewWorkspace();
  for (const path of alignmentFiles) {
    const file = join(workspace, "Models", path);
    mkdirSync(dirname(file), { recursive: true });
    copyFileSync(join(modelDir, path), file);
  }
  const desktop = await launch({ workspace });
  const { app, page } = desktop;
  const otto = cli(desktop);
  const name = "Alignment proposal";
  try {
    await openCorpus(page, name);
    const project = (await otto("voicebanks.list")).find((row) => row.name === name)!;
    const before = await otto("voicebanks.get", { id: project.id });
    const timeline = page.getByTestId("voicebank-wave").getByTestId("timeline");
    await expect(timeline).toBeVisible();
    const baselineHeight = await timeline.evaluate((element) => element.getBoundingClientRect().height);

    await page.getByTestId("voicebank-realign").click();
    const apply = page.getByTestId("voicebank-apply-proposal");
    await expect(apply).toBeEnabled({ timeout: 35_000 });
    await expect(page.getByText("对照两条音素轨道后，可以将建议设为当前对齐。复查确认单独保存。")).toBeVisible();
    await expect.poll(() => timeline.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThan(baselineHeight);
    const job = (await otto("jobs.list")).find((row) => row.kind === "speech.align" && row.status === "succeeded")!;
    const proposal = await otto("voicebanks.realignResults", { id: project.id, jobId: job.id });
    expect(proposal).toMatchObject({ clipId: before.clips[0]?.id, stale: false });
    expect(proposal.phones.length).toBeGreaterThan(0);
    expect(proposal.phones).not.toEqual(before.clips[0]?.phones);
    expect(await otto("voicebanks.get", { id: project.id })).toEqual(before);

    await apply.click();
    await expect(apply).toHaveCount(0);
    const adopted = await otto("voicebanks.get", { id: project.id });
    expect(adopted).toMatchObject({
      version: before.version + 1,
      clips: [{ phones: proposal.phones, original: before.clips[0]?.original, approvals: { diffsinger: null } }],
    });
    await expect.poll(() => timeline.evaluate((element) => element.getBoundingClientRect().height)).toBe(baselineHeight);
  } finally {
    await app.close();
  }
});
