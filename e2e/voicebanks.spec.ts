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
    start, onset, end = 1.0, 1.15, 2.5
    subtitle = "\\u304b"
    segment = add_segment(core, start, end, subtitle, speakers=["Speaker 1"])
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

test("声库工作台可复查 UTAU 候选，并为三个训练目标分别保存确认", async () => {
  const workspace = join(mkdtempSync(join(tmpdir(), "otto-voicebank-e2e-")), "声库测试");
  execFileSync("tools/uv", ["run", "python", "-c", seed, workspace], { timeout: 30_000 });
  const { app, page } = await launch({ workspace });

  try {
    await page.getByTestId("nav-tools").click();
    await create(page, "utau", "Voice takes");
    await expect(page.getByTestId("voicebank-aliases")).toHaveValue(/あ\s+a/);
    await pinFixtureSample(page);
    await stage(page, "复查");
    const minimum = page.getByTestId("voicebank-min-vowel").locator("input");
    await expect(minimum).toBeVisible();
    await minimum.fill("1200");
    await minimum.press("Tab");
    await page.getByTestId("voicebank-search").click();
    await expect(page.getByTestId("voicebank-coverage")).toContainText("已检索 1/1");
    await expect(page.getByRole("button", { name: /あ，A3，缺少候选/ })).toBeVisible();
    await minimum.fill("1000");
    await minimum.press("Tab");
    await page.getByTestId("voicebank-search").click();
    await expect(page.getByTestId("voicebank-coverage")).toContainText("已检索 1/1");
    await page.getByRole("button", { name: /あ，A3，1 条候选/ }).click();
    await expect(page.getByTestId("voicebank-candidate")).toContainText("元音 1150 ms");
    await expect(page.getByTestId("voicebank-wave").getByTestId("timeline")).toBeVisible();
    await page.getByTestId("voicebank-take-approve").click();
    await expect(page.getByRole("button", { name: /あ，A3，已确认/ })).toBeVisible();
    await stage(page, "导出");
    await page.getByTestId("voicebank-preview").click();
    await expect(page.getByTestId("voicebank-export-submit")).toBeDisabled();
    await page.getByTestId("voicebank-partial").click();
    await page.getByTestId("voicebank-preview").click();
    await expect(page.getByTestId("voicebank-export-submit")).toBeEnabled();
    await page.getByTestId("voicebank-export-submit").click();
    const exportJob = page.getByTestId("job").filter({ hasText: "导出声库" });
    await expect(exportJob).toHaveAttribute("data-status", "succeeded");
    await exportJob.getByTestId("job-results").click();
    await expect(exportJob.getByTestId("voicebank-export-results")).toContainText("音频已处理");
    await page.keyboard.press("Escape");

    await page.getByTestId("voicebank-home").click();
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

    await page.getByTestId("voicebank-home").click();
    await page.getByTestId("voicebank-open").filter({ hasText: "Voice takes" }).click();
    await expect(page.getByTestId("voicebank-pinned-samples")).toContainText("已限定为 1 条采样");
    await stage(page, "复查");
    await expect(page.getByRole("button", { name: /あ，A3，已确认/ })).toBeVisible();
  } finally {
    await app.close();
  }

  const reopened = await launch({ workspace });
  try {
    await reopened.page.getByTestId("nav-tools").click();
    await expect(reopened.page.getByTestId("voicebank-project-title")).toHaveText("Voice takes");
    await expect(reopened.page.getByRole("button", { name: /あ，A3，已确认/ })).toBeVisible();
    await expect(reopened.page.getByTestId("voicebank-min-vowel").locator("input")).toHaveValue("1000");
  } finally {
    await reopened.app.close();
  }
});

function reviewWorkspace() {
  const workspace = join(mkdtempSync(join(tmpdir(), "otto-voicebank-review-")), "声库审核");
  execFileSync("tools/uv", ["run", "python", "-c", seed, workspace], { timeout: 30_000 });
  return workspace;
}

function cli({ workspace, registry }: Launched) {
  const env = { ...process.env, OTTO_WORKSPACE: workspace, OTTO_REGISTRY_DIR: registry, OTTO_AGENT_SESSION: "e2e-voicebank-review" };
  return async <M extends CommandName>(method: M, params?: Commands[M]["params"]): Promise<Commands[M]["result"]> => {
    const args = ["-m", "ottosmasher.cli", "call", method];
    if (params) args.push(JSON.stringify(params));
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
