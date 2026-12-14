import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { WorkspaceHistory } from "./workspaces";

const dirs: string[] = [];
function temporaryProfile() {
  const dir = mkdtempSync(join(tmpdir(), "otto-history-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true });
});

it("两个应用配置独立，最近工作区去重并把上次使用的放在最前", () => {
  const root = temporaryProfile();
  const a = new WorkspaceHistory(root);
  const b = new WorkspaceHistory(temporaryProfile());
  const paths = Array.from({ length: 12 }, (_, i) => join(root, String(i)));
  for (const path of paths) a.remember(path);
  a.remember(paths[4]!);
  expect(new WorkspaceHistory(root).list()).toEqual([paths[4], ...paths.slice(2).reverse().filter(p => p !== paths[4])]);
  expect(b.list()).toEqual([]);
});

it("损坏的记录与相对路径都不作为工作区启动", () => {
  const root = temporaryProfile();
  const history = new WorkspaceHistory(root);
  const file = join(root, "workspaces.json");
  writeFileSync(file, "broken");
  expect(history.list()).toEqual([]);
  writeFileSync(file, JSON.stringify([null, 0, "folder", root]));
  expect(history.list()).toEqual([root]);
});
