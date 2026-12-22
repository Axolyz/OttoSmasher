import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { launch, refreshLists } from "./helpers";

// 语音分析（规格 08 §8.4、16 S1.7）：采样库批量入口 → 确认框 M/N/K → 排队 → 任务里看逐条结果 → 勾失败项再分析；再发起时已是最新的跳过
const MODELS = resolve("dev-workspace/Models");

test("语音分析：确认框、任务、结果表、再发起", async () => {
  test.skip(!existsSync(join(MODELS, "pydomino", "phoneme_transition_model.onnx")), "dev models missing");
  const base = mkdtempSync(join(tmpdir(), "otto-speech-"));
  const workspace = join(base, "工作区 speech");
  mkdirSync(workspace);
  symlinkSync(MODELS, join(workspace, "Models"));
  const wav = join(base, "v.wav");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=220:duration=6", "-ar", "44100", wav]);
  const { app, page } = await launch({ workspace });
  await page.evaluate(async (p) => {
    const req = window.otto.core.request;
    const add = (await req<Array<{ sourceId: string; assets: Array<{ assetId: string }> }>>("sources.add", { paths: [p] })) as {
      r: Array<{ sourceId: string; assets: Array<{ assetId: string }> }>;
    };
    const aid = add.r[0]!.assets[0]!.assetId;
    // 台词 = 文本层的段（所有者 2026-10-09）：采样读判定区间里的段；「なし」那里没有段
    for (const [s, e, n, text] of [[1, 2, "ああ", "あー"], [3, 4, "おと", "♪"], [4.5, 5.5, "なし", ""]] as const) {
      await req("samples.create", { assetId: aid, start: s - 0.2, end: e + 0.2, name: n, nature: "speech" });
      if (text) await req("segments.add", { sourceId: add.r[0]!.sourceId, start: s, end: e, text });
    }
  }, wav);
  await page.getByTestId("nav-library").click();
  await refreshLists(page);
  const rows = page.getByTestId("sample-row");
  await expect(rows).toHaveCount(3);
  await rows.first().click();
  await page.keyboard.press("ControlOrMeta+a"); // 集合里 ⌘A = 勾选全部（UI_PLAN §6.1）
  await page.getByTestId("batch-actions").click();
  await page.getByRole("menuitem", { name: "语音分析所选 3 项…" }).click();

  const dlg = page.getByTestId("speech-dialog");
  await expect(dlg.getByTestId("speech-run")).toContainText("2");
  await expect(dlg.getByTestId("speech-fresh")).toContainText("0");
  await expect(dlg.getByTestId("speech-blocked")).toContainText("1");
  await expect(dlg.getByTestId("speech-blocked-list")).toContainText("判定区间里没有台词段");
  await page.waitForTimeout(300);
  await page.screenshot({ path: ".cache/playwright-results/speech-dialog.png" });
  await dlg.getByTestId("speech-submit").click();
  await expect(page.getByText("已排队分析 2 段")).toBeVisible();

  await page.getByTestId("nav-tasks").click();
  const job = page.getByTestId("job").filter({ hasText: "语音分析" }).first(); // 抽屉里还有自动准备检索的后台任务
  await expect(job).toHaveAttribute("data-status", "succeeded", { timeout: 60000 });
  await expect(job.getByTestId("speech-summary")).toHaveText("1 段成功 · 1 段失败");
  await job.getByTestId("job-results").click();
  const res = job.getByTestId("speech-results");
  await expect(res).toContainText("成功");
  await expect(res).toContainText("文本前端失败");
  await page.waitForTimeout(300);
  await page.screenshot({ path: ".cache/playwright-results/speech-results.png" });
  // 勾失败项再分析（按段）→ 确认框只有这一段
  await res.getByTestId("table-check-all").click(); // 只有失败项可勾
  await res.getByTestId("speech-rerun-failed").click();
  await expect(dlg.getByTestId("speech-run")).toContainText("1");
  await page.keyboard.press("Escape");
  await expect(dlg).toBeHidden();

  // 再从全部三条发起：成功的那条已是最新，跳过
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("speech-results")).toBeHidden();
  // 列表里的分析状态：任务完成后已有的行就地更新，不用点「刷新浏览列表」（所有者 2026-11-05）
  // 合成正弦上模型把发音放在字幕之前，采样多留了 200 ms，保证能读到实际发音。
  // 正常分析不再显示文字，索引完成后同一行还可能有节奏图形。
  await expect(rows.filter({ hasText: "ああ" }).getByTestId("row-analysis")).toHaveAttribute("data-analysis", /^(ok|partial)$/);
  await expect(rows.filter({ hasText: "おと" }).getByTestId("row-analysis")).toContainText("分析失败");

  await page.getByTestId("batch-actions").click();
  await page.getByRole("menuitem", { name: "语音分析所选 3 项…" }).click();
  await expect(dlg.getByTestId("speech-fresh")).toContainText("1");
  await expect(dlg.getByTestId("speech-rerun")).toContainText("也重新分析已有结果的 1 段");
  await dlg.getByTestId("speech-rerun").click();
  await expect(dlg.getByTestId("speech-run")).toContainText("2");
  await page.keyboard.press("Escape");
  await expect(dlg).toBeHidden();

  // 人工修正（08 §8.7、S5.3）：舞台 → 编辑音素时间（编辑条、Esc 放弃）→ 精确时间保存为人工版本 → 再分析（勾“也重新分析”）不覆盖
  await page.getByTestId("batch-clear").click();
  await rows.filter({ hasText: "ああ" }).click();
  await expect(page.getByTestId("speech-status")).toHaveText("已分析 · pydomino");
  await page.getByTestId("speech-edit").click();
  await expect(page.getByTestId("phone-edit-bar")).toBeVisible();
  await page.getByTestId("stage-wave").getByTestId("timeline").click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("phone-edit-bar")).toBeHidden();
  await page.getByTestId("speech-times").click();
  const times = page.getByTestId("speech-times-text");
  const lines = (await times.inputValue()).split("\n");
  const [a0, b0, l0] = lines[0]!.split("\t");
  const [, b1, l1] = lines[1]!.split("\t");
  // 前两个音素的分界挪到两者合起来的中点（第一个音素可能只有一点落在采样里，固定减几十毫秒会不合法）
  let nb = ((Number(a0) + Number(b1)) / 2).toFixed(3);
  if (nb === b0) nb = ((Number(a0) + Number(nb)) / 2).toFixed(3);
  lines[0] = [a0, nb, l0].join("\t");
  lines[1] = [nb, b1, l1].join("\t");
  await times.fill(lines.join("\n"));
  await page.getByTestId("speech-times-save").click();
  await expect(page.getByTestId("speech-status")).toHaveText("人工版本");
  await page.waitForTimeout(300);
  await page.screenshot({ path: ".cache/playwright-results/speech-manual.png" });
  await page.getByTestId("speech-analyze").click();
  await dlg.getByTestId("speech-rerun").click();
  await dlg.getByTestId("speech-submit").click();
  await expect.poll(async () => page.evaluate(async () => {
    const r = await window.otto.core.request<Array<{ kind: string; status: string }>>("jobs.list");
    return r.ok ? r.r.filter((j) => j.kind === "speech.analyze" && j.status === "succeeded").length : 0;
  }), { timeout: 60000 }).toBe(2);
  await expect(page.getByTestId("speech-status")).toHaveText("人工版本");

  await page.getByTestId("nav-tasks").click();
  await expect(job.getByTestId("job-warning")).toContainText("只保存了候选");
  await job.getByTestId("job-results").click();
  await expect(res).toContainText("保留手修版本");
  await page.keyboard.press("Escape");
  await expect(res).toBeHidden();

  // 选区与音素块同步（所有者 2026-10-12）：先把两个音素放进采样范围（合成正弦的对齐落在台词外），
  // 单击音素 = 选中它；Shift+单击 = 扩展到它；中点在选区里的都高亮；单击假名 = 选中整个 mora
  await page.getByTestId("speech-times").click();
  await times.fill("1.100\t1.500\ta\n1.500\t1.900\ta");
  await page.getByTestId("speech-times-save").click();
  const phones = page.getByTestId("speech-phone");
  await expect(phones).toHaveCount(2);
  const readout = page.getByTestId("stage-readout");
  await phones.nth(0).click();
  await expect.poll(async () => Number(await readout.getAttribute("data-b"))).toBeCloseTo(1.5, 3);
  await expect(phones.nth(1)).not.toHaveAttribute("data-selected", "true");
  await phones.nth(1).click({ modifiers: ["Shift"] });
  await expect.poll(async () => Number(await readout.getAttribute("data-b"))).toBeCloseTo(1.9, 3);
  expect(Number(await readout.getAttribute("data-a"))).toBeCloseTo(1.1, 3);
  for (const i of [0, 1]) await expect(phones.nth(i)).toHaveAttribute("data-selected", "true");
  const morae = page.getByTestId("speech-mora");
  await morae.nth(1).click();
  await expect.poll(async () => Number(await readout.getAttribute("data-a"))).toBeCloseTo(1.5, 3);
  await expect(morae.nth(1)).toHaveAttribute("data-selected", "true");
  await expect(morae.nth(0)).not.toHaveAttribute("data-selected", "true");
  // 改字时明确预告手修版本会保留，扩大范围则继续使用，并提示核对新增的声音。
  await page.getByTestId("speech-text-edit").click();
  await page.getByTestId("seg-text").fill("あい");
  await expect(page.getByTestId("seg-impact")).toContainText("手修 1 份");
  await page.getByTestId("seg-text").fill("あー");
  const end = page.getByTestId("ann-end");
  await end.fill("2.2");
  await end.press("Tab");
  await expect(page.getByTestId("seg-impact")).toContainText("新增部分");
  await page.getByTestId("ann-save").click();
  await expect(page.getByTestId("speech-unit-note")).toContainText("新增部分");
  await expect(page.getByTestId("speech-status")).toContainText("人工版本");
  await page.getByTestId("phoneme-groups").click();
  const versions = page.getByTestId("phoneme-versions");
  await expect(versions.getByTestId("phoneme-archive")).toBeVisible();
  await expect(versions.getByTestId("phoneme-group")).toHaveCount(1);
  const history = versions.getByTestId("phoneme-history").getByRole("button", { name: /其他版本/ });
  await expect(history).toHaveAttribute("aria-expanded", "false");
  await history.click();
  await expect(versions.getByTestId("phoneme-use").first()).toBeVisible();
  await history.click();
  await versions.getByTestId("phoneme-archive").click();
  await expect(versions.getByTestId("phoneme-archive")).toHaveCount(0);
  await versions.getByTestId("phoneme-use").first().click();
  await expect(versions.getByTestId("phoneme-archive")).toBeVisible();
  await versions.getByRole("button", { name: "关闭", exact: true }).last().click();
  await expect(page.getByTestId("speech-status")).toHaveText("人工版本");
  // 未建台词的声音也可以直接从采样发起标注，任务完成后列表自动刷新。
  await rows.filter({ hasText: "なし" }).click();
  await page.getByTestId("phoneme-groups").click();
  await versions.getByTestId("phoneme-text").fill("えっ");
  await versions.getByTestId("phoneme-create").click();
  await expect(versions.getByTestId("phoneme-archive")).toBeVisible({ timeout: 30000 });
  await expect(versions).toContainText("独立标注");
  // 第二组重复同一段发音。停用后尝试恢复，先取消，再明确采用。
  await versions.getByTestId("phoneme-text").fill("えっ");
  await versions.getByTestId("phoneme-create").click();
  await expect(versions.getByTestId("phoneme-archive")).toHaveCount(2, { timeout: 30000 });
  await versions.getByTestId("phoneme-archive").first().click();
  await versions.getByTestId("phoneme-use").click();
  const conflict = page.getByTestId("phoneme-conflict");
  await expect(conflict).toContainText("重叠");
  await conflict.getByRole("button", { name: "取消" }).click();
  await expect(versions.getByTestId("phoneme-archive")).toHaveCount(1);
  await versions.getByTestId("phoneme-use").click();
  await conflict.getByTestId("confirm-ok").click();
  await expect(versions.getByTestId("phoneme-archive")).toHaveCount(2);
  await expect(page.getByTestId("speech-conflict")).toContainText("音素重叠，无法卡拍");
  await app.close();
});
