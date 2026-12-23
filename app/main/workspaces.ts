// Workspace history belongs to this installation, never to the database being switched.
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { Paths } from "./paths";

export function workspacePath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

export class WorkspaceHistory {
  private readonly file: string;
  constructor(private directory: string) {
    this.file = join(directory, "workspaces.json");
  }

  list(): string[] {
    try {
      const items: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      return Array.isArray(items) ? items.filter((s): s is string => typeof s === "string" && isAbsolute(s)) : [];
    } catch {
      return [];
    }
  }

  remember(path: string): void {
    const items = [path, ...this.list().filter((item) => item !== path)].slice(0, 10);
    mkdirSync(this.directory, { recursive: true });
    const temp = this.file + "." + process.pid + ".tmp";
    writeFileSync(temp, JSON.stringify(items), { mode: 0o600 });
    renameSync(temp, this.file);
  }
}

const execute = promisify(execFile);
export async function workspaceOperation(paths: Paths, action: "first" | "empty" | "open" | "new" | "copy", target: string, source?: string) {
  const { stdout } = await execute(paths.python, ["-m", "ottosmasher.store.workspace_ops", action, paths.workspace, target, ...(source ? [source] : [])], {
    cwd: paths.resources, env: { ...process.env, PYTHONUTF8: "1" }, windowsHide: true,
  });
  return JSON.parse(stdout) as { error?: string; detail?: string };
}
