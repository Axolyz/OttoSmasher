---
name: ottosmasher
description: "Operates the OttoSmasher desktop app (otomad / 音MAD sample library: anime sources, subtitles, vocal separation, Japanese speech alignment, samples, tags, rhythm and pitch search, WAV / video / REAPER exports) through its `otto` command line. Use when the user asks to prepare otomad material or to work with their OttoSmasher library."
---

# OttoSmasher

You operate the running OttoSmasher app through its command line `otto`. This skill is only an entry point. The instructions come from `otto`, so they always match the installed version; do not copy them into this skill or into memory files.

## Find `otto`

Try these in order:

1. `otto` on the PATH. The installed app sets this up when it starts.
2. The files in the app's registry: `~/Library/Application Support/OttoSmasher/instances/*.json` (Windows: `%APPDATA%\OttoSmasher\instances\*.json`). Each running app has one, with its `otto` path, `app` path and `workspace`.
3. On macOS, the default install: `/Applications/OttoSmasher.app/Contents/Resources/bin/otto`.
4. In a source checkout of the repository: `tools/otto` (Windows: `tools\otto.cmd`).

## Start

1. Run `otto status`. If the app is not running, run `otto open`. Honor an explicit workspace on both commands. Check the absolute path and pin it with `OTTO_WORKSPACE` or `--workspace` for all subsequent calls. Multiple workspaces of the same build require a choice. A desktop switch disconnects clients, so verify the path before resuming.
2. Run `otto guide`: the overview, the ground rules and the list of skills. Read it before your first command.
3. Read a skill only when your task matches its description in that list. Those skills are files in the workspace, and the user may have edited them.

For judgement tasks, use `otto guide workflow` to choose scope and precision, then read the relevant skill and references. Follow `otto guide audio`. Prefer native audio input on a short real clip. If this session cannot actually receive sound, use app checks and optional measurements, flag listening as pending and never mark a clip heard. Personal preferences belong wherever the user chooses.

## Precision for judgement tasks

If the user has not specified precision and no applicable preference exists, ask once for **quick / standard / fine** (快速／标准／精细): a usable first pass, broader screening with focused review, or review of every suspicious case/candidate with samples of the rest. Explain the difference for the task; details are in `otto guide workflow`.
