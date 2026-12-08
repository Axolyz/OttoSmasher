import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { launch } from "./helpers";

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
    await page.getByTestId("voicebank-search").click();
    await expect(page.getByTestId("voicebank-coverage")).toContainText("已检索 1/1");
    await page.getByRole("button", { name: /あ，A3，1 条候选/ }).click();
    await expect(page.getByTestId("voicebank-wave").getByTestId("timeline")).toBeVisible();
    await page.getByTestId("voicebank-take-approve").click();
    await expect(page.getByRole("button", { name: /あ，A3，已确认/ })).toBeVisible();
    await stage(page, "导出");
    await page.getByTestId("voicebank-preview").click();
    await expect(page.getByTestId("voicebank-export-submit")).toBeDisabled();
    await page.getByTestId("voicebank-partial").click();
    await page.getByTestId("voicebank-preview").click();
    await expect(page.getByTestId("voicebank-export-submit")).toBeEnabled();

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
  } finally {
    await reopened.app.close();
  }
});
