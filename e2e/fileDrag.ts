import { existsSync } from "node:fs";
import { expect, type ElectronApplication, type Locator, type Page } from "@playwright/test";

// Stop at the OS boundary. All rendering, caching and IPC use real files.
export async function captureFileDrags(app: ElectronApplication, page: Page) {
  await app.evaluate(({ app: electronApp, BrowserWindow, shell }) => {
    const g = globalThis as unknown as { __drags: string[][]; __dragUrls: string[][]; __revealed: string[]; __right: boolean[] };
    g.__drags = [];
    g.__revealed = [];
    g.__right = [];
    shell.showItemInFolder = (path) => { g.__revealed.push(path); };
    g.__dragUrls = [];
    for (const w of BrowserWindow.getAllWindows())
      w.webContents.startDrag = (item: { files?: string[]; file: string }) => {
        g.__drags.push(item.files ?? [item.file]);
      };
    if (process.platform === "darwin") {
      const load = process.getBuiltinModule("node:module")!.createRequire(`${electronApp.getAppPath()}/package.json`);
      const bridge = load("./app/native/mpv-bridge/build/Release/mpv_bridge.node");
      const url = process.getBuiltinModule("node:url")!;
      bridge.startFileDrag = (_handle: Buffer, urls: string[], right: boolean) => {
        g.__right.push(right);
        g.__dragUrls.push(urls);
        g.__drags.push(urls.map((value) => url.fileURLToPath(value)));
      };
    }
  });
  const drags = () => app.evaluate(() => (globalThis as unknown as { __drags: string[][] }).__drags);

  const revealed = () => app.evaluate(() => (globalThis as unknown as { __revealed: string[] }).__revealed);
  const drag = async (target: Locator, button: "left" | "right" = "left", alt = false) => {
    await target.hover();
    const count = (await drags()).length;
    const box = (await target.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    if (alt) await page.keyboard.down("Alt");
    await page.mouse.down({ button });
    try {
      await page.mouse.move(x + 8, y, { steps: 3 });
      await expect.poll(async () => (await drags()).length).toBe(count + 1);
    } finally {
      await page.mouse.up({ button });
      if (alt) await page.keyboard.up("Alt");
    }
    const paths = (await drags())[count]!;
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.every((path) => existsSync(path))).toBe(true);
    if (button === "right" && process.platform === "darwin") {
      expect(await app.evaluate(() => (globalThis as unknown as { __right: boolean[] }).__right.at(-1))).toBe(true);
    }
    return paths;
  };
  return { drags, drag, revealed };
}
