"""Studio 自带命令行（DECISIONS §9）。只调用 list --json 和 infer，不加载 Studio 的 Python 代码。"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

import yaml

from ottosmasher.core.errors import CoreError

from .discovery import StudioEnv, worker_env


def _failure(command: str, log: Path, message: str, code: int | None = None) -> CoreError:
    return CoreError("studio-failed", command=command, studio_code="CLI", log=str(log), message=message, exit_code=code)


def _run(env: StudioEnv, args: list[str], work_dir: Path, log_path: Path, timeout: float) -> bytes:
    # 和任务进程共享进程组，取消任务时一起结束。只解析 list 的 JSON，推理日志不作为结果。
    with log_path.open("ab") as log:
        try:
            with subprocess.Popen(
                [env.cli, *args], cwd=work_dir, env=worker_env(env), stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE if args[0] == "list" else log, stderr=log,
            ) as proc:
                try:
                    stdout, _ = proc.communicate(timeout=timeout)
                except subprocess.TimeoutExpired:
                    proc.terminate()
                    try:
                        proc.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                    raise _failure(args[0], log_path, "timeout") from None
        except OSError as e:
            raise _failure(args[0], log_path, str(e)) from e
    if proc.returncode:
        with log_path.open("rb") as f:
            f.seek(max(0, log_path.stat().st_size - 1024))
            detail = f.read().decode("utf-8", "replace").strip()
        raise _failure(args[0], log_path, detail or f"exit {proc.returncode}", proc.returncode)
    return stdout or b""


def _local_model(row: dict[str, Any], root: Path) -> dict[str, Any] | None:
    if not row["supported"]:
        return None
    if row.get("source") == "user":
        weight = Path(row["model_path"]).expanduser()
        config = Path(row["config_path"]).expanduser() if row.get("config_path") else None
    else:
        weight = root / row["relpath"]
        config = root / row["config_relpath"] if row.get("config_relpath") else None
    auxiliary = [root / p for p in row.get("auxiliary_relpaths", [])]
    if not weight.is_file() or (config and not config.is_file()) or not all(p.is_file() for p in auxiliary):
        return None
    # target_stem 常只列主声部。BaseLoader 只读字符串和容器，不执行模型配置里的 Python 标签。
    instruments = row.get("config_instruments")
    if config and config.suffix.lower() in (".yaml", ".yml", ".json"):
        data = yaml.load(config.read_text(encoding="utf-8-sig"), Loader=yaml.BaseLoader)
        if isinstance(data, dict) and isinstance(data.get("training"), dict):
            instruments = data["training"].get("instruments") or instruments
    return {
        "downloaded": True, "name": row["name"], "aliases": row.get("aliases", []), "configInstruments": instruments,
        "targetStem": row.get("target_stem"), "category": row.get("primary_category"),
        "modelPath": str(weight), "configPath": str(config) if config else None,
        "auxiliaryPaths": [str(p) for p in auxiliary],
    }


def list_installed(env: StudioEnv, work_dir: Path, log_path: Path, timeout: float) -> list[dict[str, Any]]:
    raw = _run(env, ["list", "--json"], work_dir, log_path, timeout)
    try:
        rows = json.loads(raw)
        if not isinstance(rows, list):
            raise ValueError("Expected a model list")
        return [model for row in rows if (model := _local_model(row, Path(env.model_dir))) is not None]
    except (KeyError, TypeError, ValueError, AttributeError, OSError, yaml.YAMLError) as e:
        raise _failure("list", log_path, str(e)) from e


def infer(env: StudioEnv, payload: dict[str, Any], work_dir: Path, log_path: Path, timeout: float) -> list[dict[str, str]]:
    # 一次只传一条拼接输入，使用独立空目录。CLI 会写出所有声部，仅接收本次要求的文件。
    source = Path(payload["tasks"][0]["input"])
    output = Path(payload["output"]) / "cli"
    output.mkdir()
    args = [
        "infer", payload["model"], "--model-dir", env.model_dir, "-i", str(source), "-o", str(output),
        "--format", "wav", "--wav-bit-depth", "FLOAT", "--device", payload["device"],
    ]
    if payload["device"] == "cuda":
        args.extend(["--device-id", str(payload["deviceIds"][0])])
    _run(env, args, work_dir, log_path, timeout)
    wanted = {f"{source.stem}_{stem}.wav": stem for stem in payload["selectedStems"]}
    return [{"stem": wanted[p.name], "path": str(p)} for p in output.iterdir() if p.name in wanted and not p.is_symlink()]
