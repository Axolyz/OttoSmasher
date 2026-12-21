import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import type { CommandName, Commands } from "../app/renderer/api/generated";
import { launch, type Launched } from "./helpers";

const run = promisify(execFile);
const python = resolve(process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python");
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
many = "many" in sys.argv
times = np.arange((36 if many else 4) * 16000) / 16000
wavfile.save_wav24(source, (0.3 * np.sin(2 * np.pi * 220 * times))[:, None].astype(np.float32), 16000)
core = Core(workspace, agent_link=False)
core.open()
try:
    core.aid = core.sources.add([str(source)])[0]["assets"][0]["assetId"]
    core.conn.execute("INSERT INTO asset_role(asset_id,role,state) VALUES (?,?,?)", (core.aid,"vocal","on"))
    # Old project stays in the database but is absent from the corpus workspace.
    core.conn.execute("INSERT INTO voicebank_project(id,name,kind,state,updated_at) VALUES (?,?,?,?,?)",
                      ("retired", "Historical UTAU", "utau", "{}", now_iso()))
    core.dispatch({"id": 1, "m": "ui.set", "p": {"page": "tools", "key": "voicebank", "value": {"id": "retired", "stage": "review"}}})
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
    if many:
        from ottosmasher.models import f0store
        _, identity = core.speech.f0_identity(core.aid, 0., 36.)
        frames = np.tile(np.array([220., .9, .01], np.float32), (f0store.total_frames(36.), 1))
        frames[430:460, 2] = .001
        chunk = workspace / "fixture.npy"
        np.save(chunk, frames)
        f0store.adopt_chunk(core.ws.f0, core.aid, identity, 0, chunk, {})
        for i in range(46):
            start = 4.0 + i * 0.68
            end = start + 0.65
            title = f"Tone {i:02}"
            segment = add_segment(core, start, end, title, speakers=["Speaker 1"])
            # Use whole 10 ms frames so sustain rounding cannot tie adjacent rows.
            add_analysis(core, start, end, [{"label": "i", "start": start, "end": start + .6 - i * .010}], segment_id=segment)
            core.samples.create(core.aid, start, end, name=title, nature="speech")
    elif len(sys.argv) > 2:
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

async function openLegacy(launched: Launched, name: string) {
  const { page } = launched;
  await cli(launched)("voicebanks.create", { kind: "corpus", name });
  await page.getByTestId("voicebank-open").filter({ hasText: name }).click();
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

test("发音检索用 V 找长元音，试听从元音开始，再搜保留通配和条件", async () => {
  const { app, page } = await launch({ workspace: reviewWorkspace(true) });
  try {
    await page.getByTestId("nav-library").click();
    await page.getByTestId("hunt-open").click();
    await page.getByTestId("composer-pronunciation").click();
    await page.getByTestId("pron-input").fill("V");
    await page.getByTestId("pron-rules").getByRole("button").click();
    await page.getByTestId("pron-minMs-0").fill("300");
    await page.getByTestId("pron-maxSpread-0").fill("50");
    await page.getByTestId("pron-rank").getByText("稳定段优先").click();
    await page.getByTestId("pron-find").click();
    const tabs = page.getByTestId("result-tab");
    await expect(tabs).toContainText("V", { timeout: 12000 });
    await expect(page.getByTestId("result-status")).toContainText("1 处命中");
    await page.getByTestId("sample-row").first().click();
    await expect(page.getByTestId("stage-play-range")).toHaveAttribute("data-start", "1.15");
    await page.getByTestId("search-again").click();
    await expect(tabs).toHaveCount(2);
    await expect(tabs.last()).toContainText("V");
    await expect(page.getByTestId("result-status")).toContainText("1 处命中");
    await page.getByTestId("hunt-open").click();
    await page.getByTestId("composer-pronunciation").click();
    await page.getByTestId("pron-input").fill("sh i");
    await page.getByTestId("pron-find").click();
    await expect(tabs).toHaveCount(3);
    await expect(page.getByText("本次检索没有命中")).toBeVisible();
    await expect(page.getByText("还没有采样")).toHaveCount(0);
    await page.getByTestId("tab-browse").click();
    await expect(page.getByTestId("sample-row")).toHaveCount(2);
  } finally {
    await app.close();
  }
});

test("活字声库在窄窗与宽窗可选材，训练语料按选区预览四种输出", async () => {
  const workspace = reviewWorkspace(true);
  const launched = await launch({ workspace });
  const { app, page } = launched;

  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(850, 720));
    await page.getByTestId("nav-tools").click();
    await expect(page.getByTestId("voicebank-new-utau")).toHaveCount(0);
    await expect(page.getByText("Historical UTAU", { exact: true })).toHaveCount(0);
    await page.getByTestId("nav-library").click();
    await page.getByTestId("hunt-open").click();
    await page.getByTestId("composer-pronunciation").click();
    await page.getByTestId("pron-input").fill("k a");
    await page.getByTestId("pron-rules").getByRole("button").click();
    const sorts = page.getByTestId("pron-rank");
    await expect(sorts.locator("button")).toHaveCount(4);
    const goalNote = page.getByTestId("pron-targetMidi-1");
    const goalDuration = page.getByTestId("pron-targetMs-1");
    await sorts.getByText("稳定段优先").click();
    await goalNote.fill("57");
    await expect(sorts.getByText("目标匹配")).toHaveAttribute("aria-checked", "true");
    await goalNote.clear();
    await expect(sorts.getByText("时长优先")).toHaveAttribute("aria-checked", "true");
    await goalDuration.fill("200");
    await expect(sorts.getByText("目标匹配")).toHaveAttribute("aria-checked", "true");
    await sorts.getByText("时长优先").click();
    await goalNote.fill("57");
    await expect(sorts.getByText("目标匹配")).toHaveAttribute("aria-checked", "true");
    await page.getByTestId("pron-find").click();
    await expect(page.getByTestId("result-tab")).toContainText("k a", { timeout: 12000 });
    await expect(page.getByTestId("composer")).toHaveCount(0);
    await expect(page.getByTestId("result-status")).toContainText("1 处命中");
    await page.getByTestId("sample-row").first().click();
    await expect(page.getByTestId("hit-chips")).toBeVisible();
    await expect(page.getByTestId("pron-hit").first()).toContainText("A3");
    await expect(page.getByTestId("pron-hit").first()).toContainText("稳定段");
    const range = page.getByTestId("stage-play-range");
    await expect(range).toHaveAttribute("data-start", "1.05");
    await page.getByTestId("pron-cut").getByRole("button").click();
    await page.getByRole("option", { name: "原句" }).click();
    await expect(range).toHaveAttribute("data-start", "1");
    await expect(range).toHaveAttribute("data-end", "2.5");
    await page.getByTestId("tab-browse").click();
    await expect(page.getByTestId("pron-hit")).toHaveCount(0);
    await page.getByTestId("result-tab").click();
    await page.getByTestId("hit").first().click();
    await expect(page.getByTestId("pron-hit")).toContainText("A3");
    await page.getByTestId("search-again").click();
    await expect(page.getByTestId("result-tab")).toHaveCount(2);
    await page.getByTestId("result-tab").first().getByTestId("tab-close").click();
    await expect(page.getByTestId("result-tab")).toHaveCount(1);
    await expect(page.getByTestId("nav-voices")).toContainText("Beta");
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
    const matrix = page.getByTestId("voice-matrix");
    const fold = page.getByTestId("voice-fold");
    await expect(matrix).toBeVisible();
    await expect(matrix.locator("button")).toHaveCount(173);
    await expect(page.getByTestId("voice-cell-sh.i")).toBeInViewport();
    await expect(page.getByTestId("voice-cell-ts.u")).toBeInViewport();
    await expect(page.getByTestId("voice-cell-ch.i")).toBeInViewport();
    await expect(page.getByTestId("voice-cell-v.o")).toBeInViewport();
    await expect(page.getByTestId("role-pron")).toBeHidden();
    await expect(page.getByTestId("voice-library-presearch")).toBeInViewport();
    await expect(page.getByTestId("voice-default-scope")).toBeInViewport();
    await fold.click();
    await expect(matrix).not.toBeVisible();
    for (const id of ["voice-library-presearch", "voice-cell-N", "voice-cell-cl", "voice-open-custom", "voice-default-scope"]) {
      await expect(page.getByTestId(id)).toBeInViewport();
    }
    await page.getByTestId("voice-cell-N").click();
    await expect(page.getByTestId("voice-library-current")).toHaveText("ん");
    await page.getByTestId("voice-default-scope").click();
    await expect(page.getByTestId("voice-scope-panel")).toBeVisible();
    await page.keyboard.press("Escape");
    await fold.click();
    const roleSearch = page.getByTestId("role-pron");
    await page.getByTestId("voice-open-pron").click();
    await roleSearch.getByTestId("pron-input").fill("C");
    await roleSearch.getByTestId("pron-find").click();
    await roleSearch.getByTestId("pron-save").first().click({ timeout: 12000 });
    await expect(page.getByTestId("voice-library-current")).toHaveText("k");
    await page.getByTestId("voice-open-pron").click();
    await expect(roleSearch).toBeHidden();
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
    const onsetY = plot.y + 20 + 11 + 17;
    await page.mouse.move(markerX(1.15), onsetY);
    await page.mouse.down();
    await page.mouse.move(markerX(1.26), onsetY, { steps: 6 });
    await page.mouse.up();
    const before = await wave.boundingBox();
    const row = await page.getByTestId("voice-library-candidates").boundingBox();
    expect(before!.x).toBeGreaterThan(row!.x + row!.width);
    await wave.getByRole("button", { name: "试听选区" }).click();
    await page.getByTestId("voice-library-save-take").click();
    await expect(page.getByTestId("voice-cell-k.a")).toHaveAttribute("data-status", "raw");
    const otto = cli(launched);
    const role = (await otto("voiceLibrary.roles"))[0]!;
    const cell = await otto("voiceLibrary.entry", { roleId: role.id, key: "k.a" });
    expect(cell.takes[0]!.raw!.onset).toBeCloseTo(1.26, 1);
    expect(cell.takes[0]!.raw!.fixed).toBe(cell.takes[0]!.raw!.onset);
    await expect(page.getByTestId("voice-transfer")).toBeVisible();
    await page.getByTestId("voice-pick").first().click();
    await expect(page.getByTestId("voice-copy")).toBeEnabled();
    // Exercise the actual IPC handler and binary round trip without changing the system clipboard.
    await app.evaluate(({ clipboard }) => {
      let items: Awaited<ReturnType<typeof clipboard.read>> = [];
      Object.assign(clipboard, {
        write: async (payload: typeof items) => { items = payload; },
        read: async () => items,
      });
    });
    await page.getByTestId("voice-copy").click();
    await expect(page.getByText(/已复制 1 条。在 HiFiShifter/)).toBeVisible();
    const payload = await app.evaluate(async ({ clipboard }) => {
      const [item] = await clipboard.read();
      return (await item!.getType('electron application/osclipboard;format="REAPERMedia"')).text();
    });
    expect(payload).toContain("SNAPOFFS");
    expect(payload).toContain("01.wav");
    expect(payload.endsWith("\0\0")).toBe(true);
    expect(payload).not.toContain("\0SM ");
    await expect(page.getByText("本次落拍微调（ms）", { exact: true })).toBeVisible();
    await expect(page.getByTestId("voice-transfer")).toBeVisible();
    await expect(page.getByText("管理音色", { exact: true })).toHaveCount(0);
    await expect(page.getByTestId("voice-library-plan-toggle")).toHaveCount(0);
    const searched = await otto("voiceLibrary.search", { roleId: role.id, keys: ["a", "k"] }, true);
    expect(searched.status).toBe("succeeded");
    const matches = await otto("voiceLibrary.results", { roleId: role.id, key: "a", jobId: searched.id });
    expect(matches.items[0]?.midi).toBe(57);
    await page.getByTestId("voice-cell-a").click();
    await expect(page.getByTestId("voice-library-current")).toHaveText("a");
    await expect(page.getByTestId("voice-library-wave")).toBeVisible();
    await wave.getByRole("button", { name: "精确调整（资产秒）" }).click();
    const cutIn = wave.getByRole("textbox", { name: "切入", exact: true });
    const vowelOnset = wave.getByRole("textbox", { name: "先行发音", exact: true });
    const fixedEnd = wave.getByRole("textbox", { name: "固定区末端", exact: true });
    await expect(fixedEnd).toHaveValue("1.175");
    const cutOut = wave.getByRole("textbox", { name: "切出", exact: true });
    await expect(cutIn).toHaveValue("1.15");
    await expect(vowelOnset).toHaveValue("1.15");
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
    await dragLabel(1.175, 2, 24);
    await expect.poll(async () => Number(await fixedEnd.inputValue())).toBeCloseTo(1.175 + 24 * secondsPerPixel, 2);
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
    await dragEdgeTo(cutIn, 1.4, 0);
    await expect.poll(async () => Number(await vowelOnset.inputValue())).toBeCloseTo(1.4, 2);
    await dragEdgeTo(cutIn, 1.06);
    expect(Number(await vowelOnset.inputValue())).toBeCloseTo(1.4, 2);
    await dragEdgeTo(vowelOnset, 1.6, 1);
    await dragEdgeTo(cutOut, 1.5);
    await expect.poll(async () => Number(await vowelOnset.inputValue())).toBeCloseTo(1.499, 2);
    await dragEdgeTo(cutOut, 1.28, 3);
    await expect.poll(async () => Number(await vowelOnset.inputValue())).toBeCloseTo(1.279, 2);
    await dragEdgeTo(cutOut, 0.98);
    await expect(vowelOnset).toHaveValue(await cutIn.inputValue());
    await expect(fixedEnd).toHaveValue(await cutIn.inputValue());
    expect(Number(await cutOut.inputValue()) - Number(await cutIn.inputValue())).toBeCloseTo(0.001, 3);
    await page.getByRole("button", { name: "排除此候选", exact: true }).click();
    const filters = page.getByTestId("voice-library-candidate-filters");
    await expect(filters.getByTestId("voice-library-filter-minConsonantMs")).toHaveCount(0);
    await expect(filters.getByTestId("voice-library-filter-minMs")).toHaveCount(1);
    await expect(filters.getByTestId("voice-library-filter-previous")).toHaveCount(0);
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
    const target = filters.getByTestId("voice-library-filter-targetMidi");
    await target.fill("D4");
    const cellSort = filters.getByTestId("voice-library-ranking");
    await expect(cellSort.locator("button")).toHaveCount(4);
    await expect(cellSort.getByText("目标匹配")).toHaveAttribute("aria-checked", "true");
    await target.clear();
    await expect(cellSort.getByText("时长优先")).toHaveAttribute("aria-checked", "true");
    const duration = filters.getByTestId("voice-library-filter-targetMs");
    await duration.fill("200");
    await expect(cellSort.getByText("目标匹配")).toHaveAttribute("aria-checked", "true");
    await target.fill("D4");
    await expect(cellSort.getByText("目标匹配")).toHaveAttribute("aria-checked", "true");
    await expect(wave.getByTestId("voice-run-details")).toContainText("稳定段");
    await duration.clear();
    await expect(cellSort.getByText("目标匹配")).toHaveAttribute("aria-checked", "true");
    await filters.getByTestId("voice-more").click();
    await expect(filters.getByText("显示有疑点的候选", { exact: true })).toBeVisible();
    const previous = filters.getByTestId("voice-library-filter-previous");
    await previous.fill("k");
    await expect(short).toHaveCount(0);
    await previous.clear();
    await expect(short).toBeVisible();
    const low = filters.getByTestId("voice-library-filter-minMidi");
    await low.fill("60");
    await expect(short).toHaveCount(0);
    await low.clear();
    await expect(short).toBeVisible();
    await filters.getByTestId("voice-apply-view").click();
    expect((await otto("voiceLibrary.entry", { roleId: role.id, key: "a" })).local?.id).toBe(searched.id);
    await page.getByTestId("voice-cell-k.a").click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1450, 840));
    await expect.poll(async () => (await wave.boundingBox())!.x).toBeGreaterThan(before!.x);
    await page.getByTestId("voice-tabs").getByText(/候选/).click();
    await expect(minimum).toHaveValue("50");
    await expect(target).toHaveValue("D4");
    await expect.poll(async () => (await matrix.boundingBox())!.height).toBeLessThan(200);
    await matrix.scrollIntoViewIfNeeded();
    await expect(page.getByTestId("voice-cell-v.o")).toBeInViewport();
    await expect(page.getByTestId("voice-cell-ts.u")).toBeInViewport();
    await expect(page.getByTestId("voice-cell-k.a")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("voice-matrix-tools")).toBeInViewport();
    await minimum.fill("120");
    await page.getByRole("button", { name: "角色列表" }).click();
    await page.getByTestId("voice-library-open").click();
    await expect(page.getByTestId("voice-library-current")).toHaveText("ka");
    await expect(page.getByTestId("voice-cell-k.a")).toHaveAttribute("data-status", "raw");
    await page.getByTestId("voice-tabs").getByText(/候选/).click();
    await expect(minimum).toHaveValue("120");
    await page.getByTestId("voice-cell-a").click();
    await expect(minimum).toHaveValue("50");
    await page.getByTestId("voice-cell-k").click();
    await page.getByTestId("voice-tabs").getByText(/候选/).click();
    await expect(filters.getByTestId("voice-library-filter-minConsonantMs")).toHaveCount(1);
    await expect(minimum).toHaveCount(0);
    // Hover from the consonant cell before clicking. A press dismisses its tooltip until pointer re-entry.
    await page.getByTestId("voice-cell-k.a").hover();
    await expect(page.getByRole("tooltip")).toContainText("已保留 1 条");
    await page.getByTestId("voice-cell-k.a").click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1920, 1080));
    await expect(wave).toBeInViewport({ ratio: 0.95 });
    await expect(page.getByTestId("voice-library-save-take")).toBeInViewport();
    await expect(page.getByTestId("voice-library-presearch")).toBeInViewport();
    const original = (await otto("voiceLibrary.entry", { roleId: role.id, key: "k.a" })).current!.id;
    await page.getByTestId("voice-library-presearch").click();
    await expect.poll(async () => (await otto("voiceLibrary.entry", { roleId: role.id, key: "sh.i" })).current?.status,
      { timeout: 12000 }).toBe("succeeded");
    await expect(page.getByTestId("voice-cell-sh.i")).toHaveAttribute("data-empty", "true");
    expect((await otto("voiceLibrary.entry", { roleId: role.id, key: "k.a" })).current!.id).toBe(original);
    await page.getByTestId("voice-library-refresh").click();
    await expect.poll(async () => (await otto("voiceLibrary.entry", { roleId: role.id, key: "k.a" })).current!.id,
      { timeout: 12000 }).not.toBe(original);
    await page.getByTestId("voice-library-views").getByText("过渡").click();
    await page.getByTestId("voice-cell-i>N").click();
    await expect(page.getByTestId("voice-library-current")).toHaveText("i → ん");
    await page.getByTestId("voice-cell-i>k.a").click();
    await expect(page.getByTestId("voice-library-current")).toHaveText("i → ka");
    await expect(page.getByTestId("voice-cell-i>k.a")).toHaveAttribute("data-status", "missing");
    await page.getByTestId("voice-front-vowel").getByText("a", { exact: true }).click();
    await expect(page.getByTestId("voice-library-current")).toHaveText("a → ka");
    await page.getByTestId("voice-cell-a>sh.i").click();
    await expect(page.getByTestId("voice-library-current")).toHaveText("a → shi");
    await page.getByTestId("voice-front-vowel").getByText("i", { exact: true }).click();
    await expect(page.getByTestId("voice-library-current")).toHaveText("i → shi");
    await page.getByTestId("voice-open-custom").click();
    await page.getByTestId("voice-library-custom").fill("ng.a");
    await page.getByTestId("voice-library-add-key").click();
    await expect(page.getByTestId("voice-cell-i>ng.a")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("voice-cell-i>ch.i").click();
    await page.getByTestId("voice-cell-i>ng.a").click();
    await expect(page.getByTestId("voice-library-current")).toHaveText("i → nga");
    await page.getByTestId("voice-open-custom").click();
    await page.getByTestId("voice-library-custom").fill("ts.a");
    await page.getByTestId("voice-library-add-key").click();
    await expect(page.getByTestId("voice-library-current")).toHaveText("i → tsa");
    await expect(page.getByTestId("voice-cell-i>ts.a")).toHaveAttribute("data-status", "missing");

    await fold.click();
    await expect(matrix).not.toBeVisible();
    await page.getByTestId("nav-tools").click();
    await openLegacy(launched, "Japanese corpus");
    await pinFixtureSample(page);
    await expect(page.getByTestId("voicebank-steps")).not.toContainText("复查");
    await page.getByTestId("voicebank-collect").click();
    await expect(page.getByTestId("voicebank-clip")).toHaveText("か");
    await page.getByTestId("voicebank-toggle").click();
    await expect(page.getByTestId("voicebank-toggle")).toHaveText("恢复片段");
    await page.getByTestId("voicebank-toggle").click();
    await expect(page.getByTestId("voicebank-toggle")).toHaveText("排除片段");
    await stage(page, "导出");
    await expect(page.getByTestId("page-tools")).not.toContainText("DiffSinger");
    for (const name of ["WAV", "WAV + 文字", "GPT-SoVITS", "so-vits-svc"]) {
      await page.getByText(name, { exact: true }).first().click();
      await page.getByTestId("voicebank-preview").click();
      await expect(page.getByTestId("voicebank-export-submit")).toBeEnabled();
    }
  } finally {
    await app.close();
  }

  const reopened = await launch({ workspace });
  try {
    await reopened.page.getByTestId("nav-library").click();
    await expect(reopened.page.getByTestId("result-tab")).toContainText("k a");
    await reopened.page.getByTestId("result-tab").click();
    await reopened.page.getByTestId("hit").first().click();
    await expect(reopened.page.getByTestId("pron-hit")).toContainText("A3");
    await reopened.page.getByTestId("nav-tools").click();
    await expect(reopened.page.getByTestId("voicebank-project-title")).toHaveText("Japanese corpus");
    await reopened.page.getByTestId("nav-voices").click();
    await reopened.page.getByTestId("voice-library-open").click();
    await expect(reopened.page.getByTestId("voice-library-current")).toHaveText("i → tsa");
    await expect(reopened.page.getByTestId("voice-fold")).toHaveAttribute("aria-expanded", "false");
    await reopened.page.getByTestId("voice-fold").click();
    await expect(reopened.page.getByTestId("voice-cell-i>ng.a")).toBeVisible();
    await reopened.page.getByTestId("voice-library-views").getByText("发音").click();
    await expect(reopened.page.getByTestId("voice-library-current")).toHaveText("ka");
    await expect(reopened.page.getByTestId("voice-cell-k.a")).toHaveAttribute("data-status", "raw");
    await reopened.page.getByTestId("voice-utau").click();
    await reopened.page.getByTestId("voice-utau-submit").click();
    await expect(reopened.page.getByTestId("utau-folder")).toBeVisible({ timeout: 15000 });
  } finally {
    await reopened.app.close();
  }
});

async function captureVoiceDrags(app: Launched["app"], page: Page) {
  await app.evaluate(({ BrowserWindow, shell }) => {
    const g = globalThis as unknown as { files: string[][]; revealed: string[] };
    g.files = [];
    g.revealed = [];
    shell.showItemInFolder = (path) => { g.revealed.push(path); };
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.startDrag = (item) => { g.files.push(item.files ?? [item.file]); };
    }
  });
  const files = () => app.evaluate(() => (globalThis as unknown as { files: string[][] }).files);
  const revealed = () => app.evaluate(() => (globalThis as unknown as { revealed: string[] }).revealed);
  const drag = async (target: ReturnType<Page["getByTestId"]>, alt = false) => {
    await expect(target).toBeEnabled();
    await target.scrollIntoViewIfNeeded();
    const count = (await files()).length;
    const box = (await target.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    if (alt) await page.keyboard.down("Alt");
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 8, y, { steps: 3 });
    await expect.poll(async () => (await files()).length).toBe(count + 1);
    await page.mouse.up();
    if (alt) await page.keyboard.up("Alt");
    const paths = (await files())[count]!;
    expect(paths).toHaveLength(1);
    expect(existsSync(paths[0]!)).toBe(true);
    return paths[0]!;
  };
  return { drag, revealed };
}

test("活字声库单条拖出锁定切点和矩阵选择，单击定位文件", async () => {
  const { page, app } = await launch({ workspace: reviewWorkspace() });
  try {
    const { drag, revealed } = await captureVoiceDrags(app, page);
    await page.getByTestId("nav-voices").click();
    await page.getByTestId("voice-library-new").click();
    await page.getByTestId("voice-library-name").fill("Drag");
    await page.getByTestId("voice-library-create").click();
    const ka = page.getByTestId("voice-cell-k.a");
    await ka.click();
    await page.getByTestId("voice-library-search").click();
    const row = page.getByTestId("voice-library-take").first();
    await expect(row).toBeVisible({ timeout: 12000 });
    await expect(ka).toHaveAttribute("data-draggable", "false");
    await row.click();
    await expect(ka).toHaveAttribute("data-draggable", "true");
    const handle = page.getByTestId("voice-row-drag").first();
    const original = await drag(handle);
    expect(original).toContain("ka_Drag_A3_1250ms");
    expect(await drag(row, true)).toBe(original);
    const wave = page.getByTestId("voice-library-wave");
    await wave.getByRole("button", { name: "精确调整（资产秒）" }).click();
    const end = wave.getByRole("textbox", { name: "切出", exact: true });
    await end.fill("2");
    await end.press("Enter");
    const titleGrip = wave.getByTestId("voice-cut-drag");
    await expect(titleGrip).toHaveText("");
    await expect(titleGrip).toHaveAccessibleName(/当前编辑版本/);
    const cut = await drag(titleGrip);
    expect(cut).toContain("ka_Drag_950ms");
    expect(await drag(wave.getByTestId("timeline"), true)).toBe(cut);
    expect(await drag(handle)).toBe(cut);
    expect(await drag(ka)).toBe(cut);
    expect(await revealed()).toEqual([]);
    await handle.click();
    await expect.poll(revealed).toEqual([cut]);
    await titleGrip.click();
    await expect.poll(revealed).toEqual([cut, cut]);
    await page.getByTestId("voice-cell-i").click();
    expect(await drag(ka)).toBe(cut);
    await expect(page.getByTestId("voice-library-current")).toHaveText("i");
    await ka.click();
    await page.getByTestId("voice-library-save-take").click();
    await expect(ka).toHaveAttribute("data-status", "raw");
    await page.getByTestId("voice-pick").first().click();
    expect(await drag(handle)).toBe(cut);
    await expect(page.getByTestId("voice-copy")).toBeEnabled();
    await page.getByTestId("voice-cell-i").click();
    expect(await drag(ka)).toBe(cut);
    await expect(page.getByTestId("voice-library-current")).toHaveText("i");
    await page.getByTestId("page-voices").getByRole("button", { name: "角色列表" }).click();
    await page.getByTestId("voice-library-open").click();
    expect(await drag(ka)).toBe(cut);
  } finally {
    await app.close();
  }
});

test("活字声库连续试听跨过加载边界，键盘保留和排除后接着听", async () => {
  const workspace = join(mkdtempSync(join(tmpdir(), "otto-takes-")), "takes");
  execFileSync(python, ["-c", seed, workspace, "many"], { timeout: 30_000 });
  const { page, app } = await launch({ workspace });
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1430, 900));
    await page.getByTestId("nav-voices").click();
    await page.getByTestId("voice-library-new").click();
    await page.getByTestId("voice-library-name").fill("Keys");
    await page.getByTestId("voice-library-create").click();
    await page.getByTestId("voice-cell-i").click();
    await page.getByTestId("voice-library-search").click();
    const rows = page.getByTestId("voice-library-take");
    const wave = page.getByTestId("voice-library-wave");
    await expect(rows.first()).toBeVisible({ timeout: 12000 });
    await expect(rows.first()).toContainText("Tone 00");
    await expect(rows.first()).toContainText("稳定段");
    const ranking = page.getByTestId("voice-library-ranking");
    await ranking.getByText("稳定段优先").click();
    await expect(rows.first()).toContainText("Tone 01");
    await ranking.getByText("时长优先").click();
    await expect(rows.first()).toContainText("Tone 00");
    await rows.first().dblclick();
    await expect(wave.getByText("停止", { exact: true })).toBeVisible();
    await page.keyboard.press("ArrowUp");
    await expect(rows.first()).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Shift+Space");
    await expect(wave.getByText("停止", { exact: true })).toBeVisible();
    await page.getByTestId("voice-library-candidates").locator("label").first().click();
    await rows.nth(38).click();
    await expect(rows).toHaveCount(46);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(wave).toContainText("Tone 40");
    await expect(wave.getByText("停止", { exact: true })).toBeVisible();
    await expect(page.getByTestId("voice-library-save-take")).toBeEnabled();
    await page.keyboard.press("s");
    await expect(wave).toContainText("Tone 41");
    await expect(rows.nth(40)).toBeFocused();
    await page.keyboard.press("x");
    await expect(wave).toContainText("Tone 42");
    const tabs = page.getByTestId("voice-tabs");
    await tabs.getByText(/已排除 1/).click();
    await page.getByText("恢复候选", { exact: true }).click();
    await tabs.getByText(/已保留 1/).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Tone 40");
    await page.getByTestId("voice-pick").click();
    await expect(page.getByTestId("voice-copy")).toBeEnabled();
    await tabs.getByText(/候选 45/).click();
    await expect(tabs).toContainText("候选 45");
  } finally {
    await app.close();
  }
});

function reviewWorkspace(shortVowel = false) {
  const workspace = join(mkdtempSync(join(tmpdir(), "otto-voicebank-review-")), "声库审核");
  execFileSync(python, ["-c", seed, workspace, ...(shortVowel ? ["short-vowel"] : [])], { timeout: 30_000 });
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

test("语料只编辑导出元数据，Agent 修改后旧稿不能覆盖", async () => {
  const workspace = reviewWorkspace();
  const launched = await launch({ workspace });
  const { page, app } = launched;
  try {
    await page.getByTestId("nav-tools").click();
    await openLegacy(launched, "Clips");
    await pinFixtureSample(page);
    await page.getByTestId("voicebank-collect").click();
    await page.getByTestId("voicebank-clip").first().click();
    await page.getByTestId("voicebank-clip-text").fill("draft");
    const otto = cli(launched);
    const project = (await otto("voicebanks.list")).find((p) => p.kind === "corpus")!;
    const read = await otto("voicebanks.get", { id: project.id });
    await otto("voicebanks.update", { id: project.id, version: read.version, clip: { id: read.clips[0]!.id, text: "agent" } });
    await expect(page.getByTestId("voicebank-clip-save")).toBeDisabled();
    await expect(page.getByTestId("voicebank-clip-text")).toHaveValue("draft");
  } finally {
    await app.close();
  }
});

test("活字声库仅归档后可永久删除，取消确认仍可恢复", async () => {
  const { page, app } = await launch();
  try {
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.getByTestId("nav-voices").click();
    await page.getByTestId("voice-library-new").click();
    await page.getByTestId("voice-library-name").fill("Temporary");
    await page.getByTestId("voice-library-create").click();
    await expect(page.getByTestId("voice-library-presearch")).toBeVisible();
    await button("角色列表").click();
    await expect(button("永久删除")).toHaveCount(0);
    await button("归档").click();
    await expect(button("Temporary")).toHaveCount(0);
    await button("显示归档").click();
    await button("永久删除").click();
    await expect(page.getByRole("dialog")).toContainText("Temporary");
    await button("取消").click();
    await button("恢复").click();
    await expect(button("永久删除")).toHaveCount(0);
    await button("归档").click();
    await button("永久删除").click();
    await page.getByTestId("confirm-ok").click();
    await expect(page.getByTestId("page-voices")).toContainText("还没有创建角色库");
  } finally {
    await app.close();
  }
});

test("活字声库从 ni 取头、跨格换 i、循环第二处接缝并重开导出", async () => {
  test.setTimeout(100_000);
  const workspace = reviewWorkspace();
  const launched = await launch({ workspace });
  const { app, page } = launched;
  const otto = cli(launched);
  try {
    const { drag } = await captureVoiceDrags(app, page);
    const role = await otto("voiceLibrary.create", { name: "Regions" });
    const source = (await otto("sources.list"))[0]!;
    const asset = (await otto("assets.listForSource", { sourceId: source.id }))[0]!;
    const roleId = role.id;
    const add = (key: string, start: number, end: number) => otto("voiceLibrary.edit", {
      roleId, key, version: 0, op: "add", manual: { assetId: asset.id, sourceVersion: asset.version,
        start, onset: start + .054, fixed: start + .079, end },
    });
    await add("n.i", 1, 1.4);
    await add("m.i", 2, 2.8);
    await add("i", 3, 3.7);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(850, 720));
    await page.getByTestId("nav-voices").click();
    await page.getByTestId("voice-library-open").click();
    const region = async (key: string, use: string, end: string) => {
      await page.getByTestId("voice-cell-" + key).click();
      await expect(page.getByTestId("voice-library-current")).toHaveText(key.replace(".", ""));
      await page.getByTestId("voice-regions").getByRole("button").first().click();
      await page.getByTestId("voice-add-" + use).click();
      const field = page.getByTestId("voice-region-fields").locator("input").last();
      await field.fill(end);
      await field.press("Enter");
      await page.getByText("单听区间", { exact: true }).click();
      if (use === "head") expect(await drag(page.getByTestId("voice-region-drag"))).toContain("字头_234ms");
      await page.getByTestId("voice-library-save-take").click();
      await expect(page.getByTestId("voice-add-" + use)).toBeHidden();
    };
    await region("m.i", "vowel", "2.76");
    await region("n.i", "head", "1.234");
    // A take can have overlapping uses. A temporary region survives navigation without changing the saved take.
    await page.getByTestId("voice-regions").getByRole("button").first().click();
    await page.getByTestId("voice-add-tail").click();
    await page.getByTestId("voice-cell-m.i").click();
    await expect(page.getByTestId("voice-library-current")).toHaveText("mi");
    await page.getByTestId("voice-cell-n.i").click();
    await expect(page.getByTestId("voice-regions")).toContainText("用途区间（2）");
    await page.getByTestId("voice-regions").getByRole("button").first().click();
    await page.getByTestId("voice-regions").getByText(/自然收尾.*1.079/).click();
    await page.getByText("清除此区间", { exact: true }).click();
    await expect(page.getByTestId("voice-regions")).toContainText("用途区间（1）");
    await page.getByTestId("voice-head-template").click();
    const donors = page.getByTestId("voice-donor");
    await expect(donors).toHaveCount(2);
    const use = page.getByTestId("voice-use-donor");
    await expect(use).toBeDisabled();
    await donors.filter({ hasText: "整条" }).click();
    await use.click();
    const mix = page.getByTestId("voice-mix");
    await expect(mix).toContainText("54.0 ms");
    const play = page.getByTestId("voice-library-play-assembly");
    const save = page.getByTestId("voice-library-save-assembly");
    expect(await drag(page.getByTestId("voice-mix-drag"))).toContain("ni_Regions_拼合");
    await play.click();
    await expect(save).toBeEnabled();
    await donors.filter({ hasText: "mi" }).click();
    await use.click();
    await expect(save).toBeDisabled();
    await expect(page.getByTestId("voice-part").nth(1)).toContainText("mi");
    await expect(mix).toContainText("79.0 ms");
    await page.getByText("换回上一版", { exact: true }).click();
    await expect(page.getByTestId("voice-part").nth(1)).toContainText("3.000s");
    await expect(mix).toContainText("54.0 ms");
    await page.getByText("换回上一版", { exact: true }).click();
    await expect(page.getByTestId("voice-part").nth(1)).toContainText("mi");
    await expect(mix).toContainText("54.0 ms");
    await page.getByTestId("voice-library-compose").click();
    await page.getByTestId("voice-head-template").click();
    await expect(mix).toContainText("54.0 ms");
    await expect(page.getByTestId("voice-assembly")).toHaveJSProperty("scrollWidth",
      await page.getByTestId("voice-assembly").evaluate((el) => el.clientWidth));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1480, 920));
    await page.getByText("加入一段", { exact: true }).click();
    await donors.filter({ hasText: "3.000s" }).click();
    await use.click();
    await page.getByTestId("voice-seam").getByRole("button").click();
    await page.getByRole("option", { name: "接缝 2–3" }).click();
    await page.getByTestId("voice-loop").click();
    await expect(page.getByTestId("voice-assembly").getByText("停止", { exact: true })).toBeVisible();
    await expect(save).toBeDisabled();
    await play.click();
    await save.click();
    await expect(page.getByTestId("voice-copy-assembly")).toBeVisible();
    const cell = await otto("voiceLibrary.entry", { roleId, key: "n.i" });
    const recipe = cell.takes[1]!;
    expect(recipe.parts.map((p) => p.key)).toEqual(["n.i", "m.i", "i"]);
    expect(recipe.timing?.part).toBe(0);
    expect(recipe.parts[0]!.raw.end).toBe(1.234);
    expect(recipe.parts[1]!.raw.end).toBe(2.76);
    const heard = await otto("voiceLibrary.audition", { roleId, key: "n.i", takeId: recipe.id, mode: "loop", seam: 2 });
    expect(heard.render?.beat).toBeCloseTo(.054);
    expect(heard.render?.loopStart).toBeGreaterThan(.6);
    const donorCell = await otto("voiceLibrary.entry", { roleId, key: "m.i" });
    await otto("voiceLibrary.edit", { roleId, key: "m.i", version: donorCell.version, op: "revise",
      takeId: donorCell.takes[0]!.id, marks: { end: 2.42 } });
    const marked = await otto("voiceLibrary.components", { id: roleId, use: "vowel", vowel: "i" });
    expect(marked).toHaveLength(0);
  } finally {
    await app.close();
  }
  const reopened = await launch({ workspace });
  try {
    const p = reopened.page;
    await p.getByTestId("nav-voices").click();
    await p.getByTestId("voice-library-open").click();
    await p.getByTestId("voice-library-take").last().click();
    await expect(p.getByTestId("voice-mix")).toContainText("54.0 ms");
    await expect(p.getByTestId("voice-part")).toHaveCount(3);
    await p.getByTestId("voice-library-play-assembly").click();
    await p.getByTestId("voice-copy-assembly").click();
    await expect(p.getByTestId("voice-library-take")).toHaveCount(3);
    const query = cli(reopened);
    const roleId = (await query("voiceLibrary.roles"))[0]!.id;
    const cell = await query("voiceLibrary.entry", { roleId, key: "n.i" });
    expect(cell.takes[2]!.parts[1]!.raw.end).toBe(2.76);
    const recipe = cell.takes[2]!;
    const revised = await query("voiceLibrary.edit", { roleId, key: "n.i", version: cell.version, op: "revise",
      takeId: recipe.id, timing: { part: 1, takeId: recipe.parts[1]!.takeId } });
    expect(revised.takes[2]!.parts).toEqual(recipe.parts);
    await expect(p.getByTestId("voice-mix")).toContainText("229.0 ms");
    await p.getByTestId("voice-utau").click();
    await p.getByTestId("voice-utau-submit").click();
    await expect(p.getByTestId("utau-folder")).toBeVisible({ timeout: 15000 });
  } finally {
    await reopened.app.close();
  }
});

test("采样直接导出四种语料，临时改字不写项目或字幕", async () => {
  const launched = await launch({ workspace: reviewWorkspace() });
  const { page, app } = launched;
  try {
    const open = async () => {
      await page.getByTestId("sample-row").filter({ hasText: "か" }).first().click({ button: "right" });
      await page.getByRole("menuitem", { name: "导出训练语料" }).click();
      await expect(page.getByTestId("voicebank-clip")).toHaveText("か");
    };
    await open();
    const dialog = page.getByTestId("corpus-dialog");
    await dialog.getByTestId("voicebank-preview").click();
    await expect(dialog.getByTestId("voicebank-export-submit")).toBeEnabled();
    await dialog.getByTestId("voicebank-clip").click();
    await dialog.getByTestId("voicebank-clip-text").fill("temporary");
    await dialog.getByTestId("voicebank-clip-save").click();
    await expect(dialog.getByTestId("voicebank-export-submit")).toBeDisabled();
    for (const name of ["WAV", "WAV + 文字", "GPT-SoVITS", "so-vits-svc"]) {
      await dialog.getByText(name, { exact: true }).click();
      await dialog.getByTestId("voicebank-preview").click();
      await expect(dialog.getByTestId("voicebank-export-submit")).toBeEnabled();
    }
    await dialog.getByTestId("voicebank-export-submit").click();
    await expect(dialog.getByRole("status").filter({ hasText: "Voicebanks" })).toBeVisible();
    await dialog.getByRole("button", { name: "关闭" }).click();
    await open();
    await dialog.getByRole("button", { name: "关闭" }).click();
    await page.getByTestId("sample-row").first().locator("label").first().click();
    await page.getByTestId("page-library").getByTestId("batch-actions").click();
    await page.getByTestId("menu-export").click();
    await page.getByTestId("menu-corpus").click();
    await expect(dialog.getByTestId("voicebank-clip").first()).toBeVisible();
    expect(await cli(launched)("voicebanks.list")).toEqual([]);
  } finally {
    await app.close();
  }
});

test("关闭开发功能时隐藏工具，旧语料项目仍能打开", async () => {
  const workspace = reviewWorkspace();
  const fresh = await launch({ workspace, dev: false });
  try {
    await expect(fresh.page.getByTestId("sample-row").first()).toBeVisible();
    await expect(fresh.page.getByTestId("nav-tools")).toHaveCount(0);
    await cli(fresh)("voicebanks.create", { name: "Legacy", kind: "corpus" });
    await expect(fresh.page.getByTestId("nav-tools")).toHaveText("旧语料");
  } finally {
    await fresh.app.close();
  }
  const { app, page } = await launch({ workspace, dev: false });
  try {
    await page.getByTestId("nav-tools").click();
    await expect(page.getByTestId("voicebank-new-corpus")).toHaveCount(0);
    await expect(page.getByTestId("specimen-toggle")).toHaveCount(0);
    await page.getByTestId("voicebank-open").click();
    await expect(page.getByTestId("voicebank-project-title")).toHaveText("Legacy");
  } finally {
    await app.close();
  }
});
