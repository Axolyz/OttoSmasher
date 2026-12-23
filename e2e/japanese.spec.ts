import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { launch } from "./helpers";

test("日语欢迎页和目录示例", async () => {
  const { app, page } = await launch({ locale: "ja", welcome: true });
  try {
    await expect(page.getByRole("heading", { name: "OttoSmasher へようこそ" })).toBeVisible();
    await expect(page.getByTestId("welcome-start")).toHaveText("作成して始める");
    await expect(page.getByText(/日本語字幕/)).toContainText("Translations/");
    await page.screenshot({ animations: "disabled", scale: "css", path: ".cache/playwright-results/ja-welcome.png" });
  } finally {
    await app.close();
  }
});

test("从设置切换到日语，保留选择，新工作区使用英文 skill", async () => {
  const root = mkdtempSync(join(tmpdir(), "otto-ja-"));
  const opts = { locale: null, workspace: join(root, "音MAD"), userData: join(root, "profile") };
  const { app, page } = await launch(opts);
  try {
    await page.getByTestId("nav-settings").click();
    await page.getByTestId("setting-general.ui_language").getByRole("button").click();
    await page.getByRole("option", { name: "日本語" }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "ja", { timeout: 15000 });
    await expect(page.getByTestId("nav-library")).toHaveText(/サンプル\s*ライブラリ/);
    await expect(page.getByTestId("nav-voices")).toContainText("人力素材");
    await page.getByTestId("nav-voices").click();
    await page.screenshot({ animations: "disabled", scale: "css", path: ".cache/playwright-results/ja-voices.png" });
    await page.getByTestId("nav-settings").click();
    await page.getByTestId("settings-group-agent").click();
    await expect(page.getByTestId("agent-skills-path")).toBeVisible();
    const manifest = join(opts.workspace, "Agent", "skills", ".otto-skills.json");
    expect(JSON.parse(readFileSync(manifest, "utf8")).lang).toBe("en");
    await page.screenshot({ animations: "disabled", scale: "css", path: ".cache/playwright-results/ja-agent.png" });
  } finally {
    await app.close();
  }

  const again = await launch(opts);
  try {
    await expect(again.page.locator("html")).toHaveAttribute("lang", "ja");
    await again.page.getByTestId("nav-settings").click();
    await expect(again.page.getByTestId("setting-general.ui_language").getByRole("button")).toHaveText("日本語");
    await again.page.screenshot({ animations: "disabled", scale: "css", path: ".cache/playwright-results/ja-settings.png" });
  } finally {
    await again.app.close();
  }
});

for (const locale of ["zh-CN", "en", "ja"]) {
  test(`窄窗口下侧栏和导出设置的文字不溢出（${locale}）`, async () => {
    const { app, page } = await launch({ locale });
    try {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(850, 635));
      await page.getByTestId("nav-settings").click();
      await page.getByTestId("settings-group-export").click();
      await expect(page.getByTestId("setting-export.video_codec")).toContainText("H.264 MP4");
      await expect(page.getByRole("dialog")).not.toContainText("settings.");
      const rows = page.locator('[data-testid^="nav-"], [data-testid^="setting-export."]');
      await expect.poll(() => rows.evaluateAll((els) => els.filter(el => el.scrollWidth > el.clientWidth + 1)
        .map(el => el.getAttribute("data-testid")))).toEqual([]);
    } finally {
      await app.close();
    }
  });
}
