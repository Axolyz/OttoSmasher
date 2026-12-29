import { execFile, execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { captureFileDrags } from "./fileDrag";
import { launch, unbracketed } from "./helpers";

// 命令行 otto 对着正在运行的应用（阶段 A）：改动在界面上提示、会话标记、撤销不了的命令弹确认框、按会话撤回、任务抽屉的 agent 标记
const run = promisify(execFile);
const PY = resolve(process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python");

test("命令行：资料已更新、会话标记与撤回、危险命令等确认、任务标记", async () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-agent-"));
  const wav = join(dir, "agent line.wav");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=f=440:sample_rate=48000:duration=3", wav]);
  const { app, page, workspace } = await launch();
  const env = { ...process.env, OTTO_WORKSPACE: workspace, OTTO_AGENT_SESSION: "e2e-agent" };
  const otto = async (...args: string[]) => JSON.parse((await run(PY, ["-m", "ottosmasher.cli", ...args], { env })).stdout);

  // 界面这边建一个原素材和一个采样
  const sample = await page.evaluate(async (p) => {
    const req = window.otto.core.request;
    const s = (await req("sources.add", { paths: [p] })) as { r: Array<{ sourceId: string }> };
    const sid = s.r[0]!.sourceId;
    const a = (await req("assets.listForSource", { sourceId: sid })) as { r: Array<{ id: string }> };
    const smp = (await req("samples.create", { assetId: a.r[0]!.id, start: 0.5, end: 1.5, name: "agent test" })) as { r: { id: string } };
    return smp.r.id;
  }, wav);

  const desktop = (action: object) => otto("call", "desktop.action", JSON.stringify(action))
    .catch(e => { throw new Error(e.stdout || String(e)); });
  const shown = await desktop({ action: "candidates", ids: [sample, sample] });
  expect(shown.visible).toEqual([sample]);
  await expect(page.getByTestId("agent-tab")).toContainText("临时候选 1");
  await page.getByTestId("agent-tab").getByTestId("tab-close").click();
  await expect(page.getByTestId("tab-browse")).toHaveAttribute("data-on", "true");
  await desktop({ action: "sample", id: sample, start: 0.65, end: 1.25 });
  await expect.poll(async () => (await otto("call", "desktop.context")).position?.range).toEqual({ a: 0.65, b: 1.25 });
  const live = await otto("call", "desktop.context");
  expect(live.clock).toBe("asset");
  expect(live.focus).toBe(sample);
  await desktop({ action: "seek", cursor: 0.85 });
  await expect.poll(async () => (await otto("call", "desktop.context")).position?.cursor).toBeCloseTo(0.85);
  await desktop({ action: "play", id: sample });
  await expect.poll(async () => (await otto("call", "desktop.context")).audition.last?.request.target.sampleId).toBe(sample);
  await desktop({ action: "stop" });
  await desktop({ action: "filter", text: "agent test" });
  await expect(page.getByTestId("library-search")).toHaveValue("agent test");
  const detail = await otto("call", "samples.get", JSON.stringify({ id: sample }));
  const source = await desktop({ action: "source", id: detail.source_id, start: 0.5, end: 1.5 });
  expect(source.clock).toBe("source");
  await desktop({ action: "sample", id: sample });

  // 命令行打标签：界面提示“资料已更新”（别处的改动，P8）
  const plan = await otto("call", "samples.batchEdit", JSON.stringify({ ids: [sample], fields: { addTags: ["topic:game"] } }));
  const applied = await otto("call", "edits.apply", JSON.stringify({ batch: plan.batch }));
  expect(applied.edit_id).toBeTruthy();
  await expect(page.getByTestId("refresh-lists")).toBeVisible();

  // 操作历史：agent 的那条写明会话；按会话筛选 → 撤回这个会话
  await page.getByTestId("history-open").click();
  const panel = page.getByTestId("history-panel");
  await expect(panel.getByTestId("history-row").first()).toContainText("e2e-agent");
  await expect(panel.getByTestId("history-row").first()).toContainText("1 处修改");
  await panel.getByTestId("history-filter").click();
  await page.getByRole("option", { name: /e2e-agent/ }).click();
  await expect(panel.getByTestId("history-row")).toHaveCount(1);
  await page.screenshot({ path: ".cache/playwright-results/history-panel.png" });
  await panel.getByTestId("history-undo-session").click();
  await page.getByTestId("agent-undo-confirm").getByTestId("confirm-ok").click();
  await expect(page.getByText("已撤回 1 处修改")).toBeVisible();
  const tags = await otto("call", "tags.ofSamples", JSON.stringify({ ids: [sample] }));
  expect(JSON.stringify(tags)).not.toContain("topic:game");

  // 撤销中间的某一条：命令行先后改两项设置，在历史里撤销较早的那条（之后没人再动它）
  const set = async (id: string, value: number) => {
    const st = await otto("call", "settings.list");
    await otto("call", "edits.apply", JSON.stringify({ batch: { ops: [{ entity: "setting", id, version: st[id].version, fields: { value } }] } }));
  };
  await set("jobs.concurrency_light", 3);
  await set("jobs.concurrency_model", 2);
  await page.getByTestId("history-open").click();
  const rows = panel.getByTestId("history-row");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(2)).toContainText("已撤销");
  await rows.nth(1).getByTestId("history-undo").click();
  await expect(page.getByText(/^已撤销：/)).toBeVisible();
  const st = await otto("call", "settings.list");
  expect([st["jobs.concurrency_light"].value, st["jobs.concurrency_model"].value]).toEqual([2, 2]);
  await page.keyboard.press("Escape");

  // 撤销不了的命令：先拒绝，再允许
  const declined = run(PY, ["-m", "ottosmasher.cli", "call", "samples.delete", JSON.stringify({ ids: [sample] })], { env }).then(
    () => 0,
    (e: { code: number }) => e.code,
  );
  const dlg = page.getByTestId("agent-confirm");
  await expect(dlg).toContainText("删除采样");
  await expect(dlg).toContainText("agent test");
  await page.screenshot({ path: ".cache/playwright-results/agent-confirm.png" });
  await dlg.getByRole("button", { name: "取消" }).click();
  expect(await declined).toBe(3);
  const approved = otto("call", "samples.delete", JSON.stringify({ ids: [sample] }));
  await expect(dlg).toContainText("秒内不回答就算拒绝");
  await dlg.getByTestId("confirm-ok").click();
  expect((await approved).deleted).toBe(1);

  // 设置里关掉确认：撤销不了的命令直接执行，不弹框（这里执行结果是“没有这个采样”）
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByTestId("settings-group-agent").click();
  await page.getByTestId("setting-agent.skip_confirm").locator("label").click();
  await expect(page.getByText("已保存")).toBeVisible();
  await page.keyboard.press("Escape");
  const direct = await run(PY, ["-m", "ottosmasher.cli", "call", "samples.delete", JSON.stringify({ ids: [sample] })], { env }).then(
    () => 0,
    (e: { code: number }) => e.code,
  );
  expect(direct).toBe(1);
  await expect(dlg).toHaveCount(0);

  // 没等到回答就断开的请求：留在操作历史的“错过的确认请求”里，按钮上有红点
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByTestId("settings-group-agent").click();
  await page.getByTestId("setting-agent.skip_confirm").locator("label").click();
  await page.keyboard.press("Escape");
  const child = execFile(PY, ["-m", "ottosmasher.cli", "call", "samples.delete", JSON.stringify({ ids: ["gone"] })], { env });
  await expect(dlg).toBeVisible();
  child.kill();
  await expect(dlg).toHaveCount(0);
  await expect(page.getByTestId("history-dot")).toBeVisible();
  await page.getByTestId("history-open").click();
  await expect(page.getByTestId("history-missed")).toContainText("删除采样");
  await expect(page.getByTestId("history-missed")).toContainText("没有执行");
  await page.getByTestId("history-missed-clear").click();
  await expect(page.getByTestId("history-missed")).toHaveCount(0);
  await page.keyboard.press("Escape");

  // 命令行提交的任务在任务抽屉里带 agent 标记
  await otto("call", "jobs.submit", JSON.stringify({ kind: "selftest.sleep", params: { seconds: 0.2 } }), "--wait");
  await page.getByTestId("nav-tasks").click();
  await expect(page.getByTestId("job").first().getByTestId("job-agent")).toBeVisible();
  await app.close();
});

test("命令行的会话面板与确认框在伪语言下没有写死的文字", async () => {
  const { app, page, workspace } = await launch({ locale: "pseudo" });
  const env = { ...process.env, OTTO_WORKSPACE: workspace, OTTO_AGENT_SESSION: "pseudo-agent" };
  const v = (await run(PY, ["-m", "ottosmasher.cli", "call", "settings.list"], { env }).then((r) => JSON.parse(r.stdout)))["jobs.concurrency_light"].version;
  const batch = { batch: { ops: [{ entity: "setting", id: "jobs.concurrency_light", version: v, fields: { value: 3 } }] } };
  await run(PY, ["-m", "ottosmasher.cli", "call", "edits.apply", JSON.stringify(batch)], { env });
  await page.getByTestId("history-open").click();
  await expect(page.getByTestId("history-row")).toBeVisible();
  expect(await unbracketed(page)).toEqual([]);
  await page.keyboard.press("Escape");
  const pending = run(PY, ["-m", "ottosmasher.cli", "call", "samples.delete", JSON.stringify({ ids: ["nope"] })], { env }).catch(() => null);
  await expect(page.getByTestId("agent-confirm")).toBeVisible();
  expect(await unbracketed(page)).toEqual([]);
  await page.getByTestId("agent-confirm").getByTestId("confirm-ok").click();
  await pending;
  await app.close();
});

test("otto 找到正在运行的应用：登记、不用指定工作区、otto open 不重复打开、退出后登记消失", async () => {
  const { app, workspace, registry } = await launch();
  const files = () => readdirSync(registry).filter((f) => f.endsWith(".json"));
  expect(files()).toHaveLength(1);
  const info = JSON.parse(readFileSync(join(registry, files()[0]!), "utf8")) as { workspace: string; build: string; otto: string; app: string; version: string };
  expect(info.workspace).toBe(workspace);
  expect(info.build).toBe("source");
  expect(info.otto).toMatch(/tools[\\/]otto/);
  expect(JSON.stringify(info)).not.toMatch(/key/i); // 连接密钥只在工作区里
  const env = { ...process.env, OTTO_REGISTRY_DIR: registry, OTTO_AGENT_SESSION: "e2e-find" } as Record<string, string>;
  delete env.OTTO_WORKSPACE;
  await expect
    .poll(async () => {
      try {
        return JSON.parse((await run(PY, ["-m", "ottosmasher.cli", "status"], { env })).stdout).running as boolean;
      } catch {
        return false;
      }
    })
    .toBe(true);
  const status = JSON.parse((await run(PY, ["-m", "ottosmasher.cli", "status"], { env })).stdout);
  expect(status.workspace).toBe(workspace);
  expect(status.runningApps).toHaveLength(1);
  const opened = JSON.parse((await run(PY, ["-m", "ottosmasher.cli", "open"], { env })).stdout);
  expect(opened).toMatchObject({ opened: false, running: true, workspace });
  await app.close();
  expect(files()).toEqual([]);
});

test("反查和多组 Agent 候选独立开页，切换和重启保留顺序及浏览位置，关闭只移除一页", async () => {
  let { app, page, workspace } = await launch();
  try {
    const wav = join(workspace, "tone.wav");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=f=440:duration=2", wav]);
    const env = { ...process.env, OTTO_WORKSPACE: workspace };
    const call = async (method: string, params: object) => JSON.parse((await run(PY, ["-m", "ottosmasher.cli", "call", method, JSON.stringify(params)], { env })).stdout);
    const [{ sourceId }] = await call("sources.add", { paths: [wav] });
    const [track] = await call("assets.listForSource", { sourceId });
    const { id } = await call("samples.create", { assetId: track.id, start: 0.2, end: 1.4, name: "my tone" });
    const [path] = await call("exports.samples", { ids: [id] });
    const { rows } = await call("materials.lookup", { paths: [path] });
    expect(rows[0].evidence).toBe("digest");
    expect(rows[0].candidates[0].sampleId).toBe(id);
    // 翻页用的样本直接走同一 Core，避免为准备数据重复启动 22 次 CLI。
    // 首条采样的创建、反查、候选操作和上下文核对仍通过 CLI。
    const ids = await page.evaluate(async (assetId: string) => {
      const ids: string[] = [];
      for (let i = 0; i < 22; i++) {
        const sample = await window.otto.core.request<{ id: string }>("samples.create", {
          assetId, start: 0.2, end: 1.4, name: "other-" + i,
        });
        if (!sample.ok) throw new Error(sample.e.code);
        ids.push(sample.r.id);
      }
      return ids;
    }, track.id);
    const context = () => call("desktop.context", {});
    const show = (ids: string[]) => call("desktop.action", { action: "candidates", ids });
    const next = () => page.getByTestId("library-pager").getByRole("button", { name: "下一页" }).click();
    const visible = () => page.getByTestId("sample-row").evaluateAll(rows => rows.map(row => row.getAttribute("data-id")));
    const checkBrowse = async () => {
      await page.getByTestId("tab-browse").click();
      await expect(page.getByTestId("library-search")).toHaveValue("other-");
      await expect.poll(context).toMatchObject({ offset: 20, sort: "created", direction: "asc", visible: ids.slice(20) });
    };
    await page.getByTestId("library-search").fill("other-");
    await page.getByTestId("library-sort").click();
    await page.getByTestId("menu-size-20").click();
    await page.getByTestId("library-sort").click();
    await page.getByTestId("menu-asc").click();
    await expect.poll(visible).toEqual(ids.slice(0, 20));
    await next();
    await expect.poll(visible).toEqual(ids.slice(20));

    const ordered = [id, ...ids.toReversed()];
    expect((await show(ordered)).visible).toEqual(ordered.slice(0, 20));
    await next();
    await expect.poll(visible).toEqual(ordered.slice(20));
    await page.getByTestId("library-search").fill("other-");
    await expect(page.getByTestId("tab-filter-count")).toContainText("22 / 23");
    await expect.poll(visible).toEqual(ids.toReversed().slice(0, 20));
    await page.getByTestId("sample-row").first().focus();
    await page.keyboard.press("ControlOrMeta+a");
    await expect.poll(async () => (await context()).checked).toEqual(ids.toReversed());
    await next();
    await expect.poll(visible).toEqual(ids.toReversed().slice(20));
    await expect(page.getByTestId("top-library").getByTestId("library-import")).toBeVisible();
    await page.getByTestId("hunt").click();
    await expect(page.getByTestId("menu-lookup")).toContainText("反向搜索采样");
    await expect(page.getByTestId("menu-lookup")).toContainText("Beta");
    await page.getByTestId("menu-lookup").click();
    await expect(page.getByTestId("lookup-panel")).toContainText("反向搜索采样 Beta");
    await page.getByTestId("lookup-text").fill(path.split(/[\\/]/).pop());
    await page.getByTestId("lookup-run").click();
    await expect(page.getByTestId("lookup-rows")).toContainText("同名候选");
    await page.getByTestId("lookup-show").click();
    await expect(page.getByTestId("lookup-tab")).toContainText("反查结果 1");
    await expect.poll(visible).toEqual([id]);
    expect((await context()).scope.orderedIds).toEqual([id]);
    await page.getByTestId("library-starred").click();
    await expect(page.getByTestId("tab-filter-count")).toContainText("0 / 1");
    await page.getByTestId("library-starred").click();
    await expect.poll(visible).toEqual([id]);
    await page.getByTestId("lookup-cut").click();
    await expect.poll(async () => (await context()).hit?.precision).toBe("export");
    const second = [id, ids[4], ids[2]];
    expect((await show(second)).visible).toEqual(second);
    await expect(page.getByTestId("agent-tab")).toHaveCount(2);
    await checkBrowse();
    await page.getByTestId("agent-tab").first().click();
    await expect(page.getByTestId("library-search")).toHaveValue("other-");
    await expect.poll(visible).toEqual(ids.toReversed().slice(20));

    await app.close();
    ({ app, page } = await launch({ workspace }));
    await expect(page.getByTestId("agent-tab")).toHaveCount(2);
    await expect(page.getByTestId("library-search")).toHaveValue("other-");
    await expect.poll(visible).toEqual(ids.toReversed().slice(20));
    await checkBrowse();
    await page.getByTestId("lookup-tab").click();
    await expect.poll(visible).toEqual([id]);
    await page.getByTestId("sample-row").getByText("my tone", { exact: true }).click();
    await expect(page.getByTestId("lookup-cut")).toContainText("同名候选 · 未核验");
    const selected = await call("desktop.action", { action: "segment", id, index: 0 });
    expect(selected.hit.basis).toEqual([{ evidence: "filename", ambiguous: false, precision: "export" }]);
    expect(selected.hit.localStart).toBeCloseTo(.2);
    expect(selected.position.range.a).toBeCloseTo(.2);
    await page.getByTestId("agent-tab").first().getByTestId("tab-close").click();
    await expect(page.getByTestId("lookup-tab")).toHaveAttribute("data-on", "true");
    await page.getByTestId("agent-tab").click();
    await expect.poll(visible).toEqual(second);
    await page.getByTestId("lookup-tab").getByTestId("tab-close").click();
    await expect(page.getByTestId("lookup-tab")).toHaveCount(0);
    await app.close();
    ({ app, page } = await launch({ workspace }));
    await expect.poll(visible).toEqual(second);
    await expect(page.getByTestId("lookup-tab")).toHaveCount(0);
    await expect(page.getByTestId("agent-tab")).toHaveCount(1);
    await expect(page.getByTestId("agent-tab")).toContainText("临时候选 2");
    const filtered = await call("desktop.action", { action: "filter", text: "my tone" });
    expect(filtered.visible).toEqual([id]);
    expect(filtered.offset).toBe(0);
    const image = join(workspace, "cut.png");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=green:s=64x36:d=0.1", "-frames:v", "1", image]);
    await call("visuals.bind", { ownerType: "sample", ownerId: id, path: image });
    const project = join(workspace, "cuts.rpp");
    writeFileSync(project, `<REAPER_PROJECT
<TRACK
<ITEM
POSITION 10
LENGTH 0.15
SOFFS 0.1
PLAYRATE 2
<SOURCE WAVE
FILE "${path}"
>
>
>
>`);
    await call("desktop.action", { action: "lookup", paths: [project] });
    await page.getByTestId("lookup-cut").click();
    await expect.poll(async () => (await context()).position?.range?.a).toBeCloseTo(.3);
    expect((await context()).hit.uses[0]).toMatchObject({ duration: .15, evidence: "digest", precision: "exact" });
    await expect(page.getByTestId("lookup-cut")).toContainText("工程区间 · 内容一致");
    const { drag } = await captureFileDrags(app, page);
    const [cutVideo] = await drag(page.getByTestId("cut-video-drag"));
    expect(cutVideo).toMatch(/\.mp4$/);
    await page.getByTestId("cut-video-menu").click();
    await page.getByTestId("video-dialog").getByText("匹配工程时长").click();
    await expect(page.getByTestId("project-use")).toContainText("0:00.150");
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as typeof dialog.showOpenDialog;
    }, workspace);
    await page.getByTestId("video-go").click();
    await expect(page.getByTestId("dock-export")).toContainText("0.150000s", { timeout: 15000 });
    await expect(page.getByTestId("agent-tab")).toHaveCount(1);
  } finally { await app.close(); }
});
