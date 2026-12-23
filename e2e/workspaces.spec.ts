import { execFileSync } from "node:child_process";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch } from "./helpers";

function folder(parent: string, name: string) {
  const path = join(parent, name);
  mkdirSync(path);
  return path;
}
async function pick(app: ElectronApplication, path: string, response = 0) {
  await app.evaluate(({ dialog }, args) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [args.path] })) as typeof dialog.showOpenDialog;
    dialog.showMessageBox = (async (...values: unknown[]) => {
      const options = values.at(-1) as Electron.MessageBoxOptions;
      (globalThis as any).lastWorkspacePrompt = options;
      return { response: args.response, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  }, { path, response });
}
async function action(page: Page, id: string) {
  await page.getByTestId("workspace-tag").click();
  await page.getByTestId("workspace-" + id).first().click();
}
async function check(page: Page, path: string) {
  await expect(page.getByTestId("workspace-tag")).toContainText(path.split(/[\\/]/).pop()!, { timeout: 15000 });
  await expect.poll(() => page.evaluate(async () => {
    const hello = await window.otto.core.request<{ workspace: string }>("core.hello");
    return hello.ok && hello.r.workspace;
  })).toBe(path);
}

test("复制、新建、最近使用、打开及重启后恢复，各库的数据和 Agent 端点保持独立", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "otto-switch-")));
  const a = folder(root, "原库 A");
  const b = folder(root, "副本 B");
  const c = folder(root, "新库 C");
  const profile = folder(root, "profile");
  const { app, page, registry } = await launch({ workspace: a, userData: profile });
  try {
    await check(page, a);
    const marker = () => page.evaluate(() => window.otto.core.request("ui.get", { page: "test" }));
    const set = (value: number) => page.evaluate((v) => window.otto.core.request("ui.set", { page: "test", key: "marker", value: v }), value);
    expect(await set(1)).toMatchObject({ ok: true });
    writeFileSync(join(a, "AGENTS.md"), "test");
    await pick(app, b);
    await action(page, "copy");
    await check(page, b);
    expect(readFileSync(join(b, "AGENTS.md"), "utf8")).toBe("test");
    expect(await marker()).toEqual({ ok: true, r: { marker: 1 } });
    expect(await set(2)).toMatchObject({ ok: true });
    expect(existsSync(join(a, "Data", "agent-endpoint.json"))).toBe(false);
    expect(existsSync(join(b, "Data", "agent-endpoint.json"))).toBe(true);
    const info = JSON.parse(readFileSync(join(registry, readdirSync(registry)[0]!), "utf8"));
    expect(info.workspace).toBe(b);
    await pick(app, c);
    await action(page, "new");
    await check(page, c);
    expect(await marker()).toEqual({ ok: true, r: {} });
    await action(page, "recent");
    await check(page, b);
    expect(await marker()).toEqual({ ok: true, r: { marker: 2 } });
    await pick(app, a);
    await action(page, "open");
    await check(page, a);
    expect(await marker()).toEqual({ ok: true, r: { marker: 1 } });
  } finally {
    await app.close();
  }
  const again = await launch({ workspace: a, restoreWorkspace: true, userData: profile });
  try {
    await check(again.page, a);
  } finally {
    await again.app.close();
  }
});

test("拒绝无效目录和覆盖文件，任务切换可取消", async () => {
  const { app, page, workspace } = await launch();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "otto-not-a-library-")));
  const file = join(dir, "keep.txt");
  writeFileSync(file, "keep");
  try {
    const prompt = () => app.evaluate(() => (globalThis as any).lastWorkspacePrompt);
    for (const op of ["open", "new", "copy"]) {
      await pick(app, dir);
      await action(page, op);
      await expect(page.getByRole("progressbar")).toHaveCount(0);
      await expect.poll(prompt).toMatchObject({ type: "error" });
      await check(page, workspace);
      expect(readdirSync(dir)).toEqual(["keep.txt"]);
    }
    const empty = folder(dir, "empty");
    await pick(app, empty, 1);
    await page.evaluate(() => window.otto.core.request("jobs.submit", { kind: "selftest.sleep_model", params: { seconds: 60 } }));
    await action(page, "new");
    await expect.poll(prompt).toMatchObject({ type: "warning", defaultId: 1 });
    await check(page, workspace);
    expect(readdirSync(empty)).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe("keep");
  } finally {
    await pick(app, dir);
    await app.close();
  }
});

test("复制中途失败时重新连接原库，保留原来的界面数据", async () => {
  test.skip(process.platform === "win32", "Windows test accounts may not create symlinks");
  const { app, page, workspace, registry } = await launch();
  const dest = realpathSync(mkdtempSync(join(tmpdir(), "otto-copy-fail-")));
  try {
    symlinkSync(join(workspace, "Models"), join(workspace, "linked-models"));
    await page.evaluate(() => window.otto.core.request("ui.set", { page: "test", key: "before", value: 17 }));
    await pick(app, dest);
    await action(page, "copy");
    await expect.poll(() => app.evaluate(() => (globalThis as any).lastWorkspacePrompt)).toMatchObject({ type: "error" });
    await check(page, workspace);
    expect(await page.evaluate(() => window.otto.core.request("ui.get", { page: "test" }))).toEqual({ ok: true, r: { before: 17 } });
    expect(readdirSync(dest)).toEqual([]);
    expect(JSON.parse(readFileSync(join(registry, readdirSync(registry)[0]!), "utf8")).workspace).toBe(workspace);
  } finally {
    await app.close();
  }
});

test("首次启动先确认位置，拒绝重叠目录，新建后登记原素材，另一次首次启动可直接打开原库", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "otto-welcome-")));
  const target = join(root, "新工作区");
  const sources = folder(root, "原素材");
  const work = folder(sources, "作品 A");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=duration=1", join(work, "01.wav")]);
  const subtitle = join(work, "01.srt");
  writeFileSync(subtitle, "1\n00:00:00,000 --> 00:00:00,500\nhello\n");
  const { app, page } = await launch({ workspace: target, welcome: true });
  try {
    expect(existsSync(target)).toBe(false);
    await expect(page.getByText(target)).toBeVisible();
    await pick(app, root);
    await page.getByTestId("welcome-source").click();
    await page.getByTestId("welcome-start").click();
    await expect(page.getByRole("alert")).toContainText("互相包含");
    expect(existsSync(target)).toBe(false);
    await pick(app, sources);
    await page.getByTestId("welcome-source").click();
    await page.getByTestId("welcome-start").click();
    await check(page, target);
    await expect.poll(() => page.evaluate(() => window.otto.core.request("sources.list")), { timeout: 15000 })
      .toMatchObject({ ok: true, r: [{ work: "作品 A", subtitle_path: subtitle }] });
  } finally {
    await app.close();
  }

  const other = await launch({ welcome: true, locale: "en" });
  try {
    await expect(other.page.getByText("Welcome to OttoSmasher")).toBeVisible();
    await pick(other.app, root);
    await other.page.getByTestId("welcome-source").click();
    await pick(other.app, target);
    await other.page.getByTestId("welcome-open").click();
    await check(other.page, target);
    expect(await other.page.evaluate(() => window.otto.core.request("roots.list"))).toMatchObject({ ok: true, r: [{ path: sources }] });
    expect(existsSync(other.workspace)).toBe(false);
  } finally {
    await other.app.close();
  }
});

test("欢迎页可改位置、清空原素材选择，关闭不创建默认工作区", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "otto-welcome-")));
  const target = folder(root, "空目录");
  const first = await launch({ welcome: true });
  await first.app.close();
  expect(existsSync(first.workspace)).toBe(false);
  const { app, page, workspace } = await launch({ welcome: true });
  try {
    await pick(app, target);
    await page.getByTestId("welcome-target").click();
    await page.getByTestId("welcome-source").click();
    await page.getByRole("button", { name: "取消选择原素材文件夹" }).click();
    await page.getByTestId("welcome-start").click();
    await check(page, target);
    expect(await page.evaluate(() => window.otto.core.request("roots.list"))).toEqual({ ok: true, r: [] });
    expect(existsSync(workspace)).toBe(false);
  } finally {
    await app.close();
  }
});
