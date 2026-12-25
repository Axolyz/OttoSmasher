// 兼容旧克隆提示中的 tools/npm run dev，与开发文档共用 start。
import { spawnSync } from "node:child_process";

const result = spawnSync(process.execPath, [process.env.npm_execpath, "start"], {
  env: { ...process.env, OTTO_DEV: "1" },
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
