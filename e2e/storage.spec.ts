import { expect, test } from "@playwright/test";
import { writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { launch } from "./helpers";

test("存储核对保护手存文件，空结果可查看，整理后仍能读库", async () => {
  const { app, page, workspace } = await launch();
  try {
    const manual = join(workspace, "Data", "Backups", "private.sqlite3");
    writeFileSync(manual, "personal");
    await page.keyboard.press("ControlOrMeta+,");
    await page.getByTestId("settings-group-storage").click();
    const panel = page.getByTestId("storage-panel");
    await expect(panel.getByText("节奏检索数据与单音指标", { exact: true })).toBeVisible();
    await expect(panel.getByText("测量结果（含音高数据）", { exact: true })).toBeVisible();
    await expect(panel.getByRole("button", { name: "清空来源记录" })).toBeDisabled();
    await page.getByTestId("storage-review-backups").click();
    await expect(page.getByTestId("storage-review-table")).toContainText("private.sqlite3");
    await expect(page.getByTestId("storage-review-remove")).toBeDisabled();
    await page.getByTestId("storage-review-jobs").click();
    await expect(page.getByTestId("storage-review-table")).toBeVisible();
    await page.getByTestId("storage-review-residuals").click();
    await expect(page.getByTestId("storage-review")).toContainText("没有符合条件");
    const identity = "b".repeat(16);
    const pitch = join(workspace, "Data", "Measurements", "f0", "a".repeat(32), identity);
    mkdirSync(pitch, { recursive: true });
    writeFileSync(join(pitch, "manifest.json"), JSON.stringify({ identity, chunks: { 0: { frames: 1 } } }));
    // NumPy v1 header followed by one float32 triplet.
    const header = "{'descr': '<f4', 'fortran_order': False, 'shape': (1, 3), }".padEnd(117) + "\n";
    writeFileSync(join(pitch, "0.npy"), Buffer.concat([
      Buffer.from([147, 78, 85, 77, 80, 89, 1, 0, 118, 0]), Buffer.from(header), Buffer.alloc(12),
    ]));
    const scan = page.getByTestId("storage-review-residuals");
    await scan.click();
    await scan.click();
    await page.getByTestId("storage-review-table").getByTestId("table-check-all").click();
    const remove = page.getByTestId("storage-review-remove");
    await remove.click();
    const confirm = page.getByTestId("storage-review-confirm");
    const ok = confirm.getByTestId("confirm-ok");
    await expect(ok).toHaveText("移到废纸篓");
    await confirm.getByTestId("delete-permanent").click();
    await expect(ok).toContainText("永久删除");
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    expect(existsSync(pitch)).toBe(true);
    await remove.click();
    await expect(ok).toHaveText("移到废纸篓");
    await confirm.getByTestId("delete-permanent").click();
    await ok.click();
    await expect(page.getByTestId("storage-review")).toContainText("没有符合条件");
    expect(existsSync(pitch)).toBe(false);
    await page.getByTestId("storage-compact").click();
    await page.getByTestId("storage-clean-confirm").getByTestId("confirm-ok").click();
    await expect(page.getByText("已整理并校验数据库")).toBeVisible();
    expect(existsSync(manual)).toBe(true);
    const old = await page.evaluate(() => window.otto.core.request("storage.cleanBackups", {}));
    expect(old.ok).toBe(false);
    expect(existsSync(manual)).toBe(true);
  } finally {
    await app.close();
  }
});
