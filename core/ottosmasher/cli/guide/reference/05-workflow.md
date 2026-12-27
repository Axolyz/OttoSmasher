# Scope and precision

## Choose the scope and precision

Start with the sources or episodes, the desired output and any work you can reuse. Follow the user's request and preferences they provide. For a few examples, start searching and report what you checked. Ask about precision only if an unresolved choice would materially change scope, time, cost or writes. For a whole season, for example, explain how checking flagged lines differs from listening to every line. The levels below are optional ways to describe the work.

| Precision | Subtitle work | Selection / timbre / separation work |
|---|---|---|
| quick | Clean text, check release offsets and annotation habits, fix obvious problems | A small candidate set and a usable first selection |
| standard | Screen the full scope, review high-risk cases and sample other scenes and speakers | Broader search and representative comparisons |
| fine | Review every suspicious start/end, turn and overlap; sample normal scenes | Repeated search and review of all agreed candidates |

The user can also ask for every-line review or focus the effort on particular episodes. When asking, explain the likely difference in time and token use. If the agreed scope needs changing, discuss it before continuing at a lower precision. Unknown names and unresolved cases stay visible at every level.

## Explain the plan before starting

If the intended outcome or permission to make changes is unclear, inspect the material read-only first and clarify the scope in plain language. “Tidy these subtitles” may mean formatting alone, or retiming, splitting turns and labeling speakers too. Combine scope, precision and deliverables in one short plan: where files will go, whether originals will be replaced or the library updated, and any necessary long jobs with known time and disk costs. Wait for agreement before proceeding. When the request or standing preferences already settle this, explain and proceed.

Choose methods freely within the agreed scope; necessary separation and analysis do not need repeated questions. New downloads or configuration changes follow “First-time setup” in the overview. Before additional uploads to an external service, explain the destination and purpose and get agreement; reuse the user's chosen host and agreed services. Ask again when scope or impact materially changes. Use the app's existing confirmation dialogs for deletion and similar actions.

## Choose a method for the material

Use relevant skills and references to help with the user's goal. Adapt the approach to the source and any creative choices the user has made or delegated. Some steps depend on others: voiceprint references, for example, need single-speaker intervals. Within those dependencies, choose the tools and order that suit the task.

Use scripts for pagination, time conversion and counting. For caption statistics, first look at the source's actual writing and try examples against audio. New conventions may need a different counting method. The app's parser helps check the final import format; interpreting the original captions is part of your work.

## Keep enough context to resume

For a long task, keep a short record in your task folder: input versions, processed scope, reviewed cases, decisions and unresolved items. Choose a format that is useful for the work. `sources.prep` gives the app's preparation status. Resume library caption listening from `subtitleQuality.scan`. Keep notes for scope, open questions and gaps still to check.

## Finish the task

A clean import preview and ready sources.prep checks describe format and application state; content work is complete according to the requested deliverables and the review actually performed.

Check the requested scope against the saved files, app state and per-item results. At fine precision, each suspicious case should have an outcome: kept, corrected or still uncertain. Summarize the actual review coverage and anything that needs further attention.

After revisions, recheck overlaps and coverage and refresh affected analysis. When an arrangement changes, update its dependent timing rows together, or mark the rows that still refer to an earlier version. If a required tool or external limit interrupts the task, save the progress and explain what is needed to continue.

`desktop.context` reads the live window. In the sample library, scope follows the active tab. Browse reports its filters, candidate and lookup tabs report the full group in orderedIds, and fixed results report the original search scope. Local filters on temporary and fixed result tabs leave scope unchanged. The visible field lists only the current page after filtering. See currentProject, projectTag and bpm for project context, checked and checkedSources for sample and source selections, and offset, sort and direction for the sample list. For `position`, `clock` is `asset` for seconds from the start of the sample’s track or `source` for seconds from the start of the source. `audition` includes current and last playback. For `desktop.action` supply action `sample` or `source` with id and optional start/end, `play` with sample id and optional version/plan/mora/longVowel/sound or original range, `stop`, `seek` with cursor, `candidates` with ordered ids, `result` with id, or `filter` to replace browse criteria with text and tag. Each `candidates` action opens a new tab in the supplied order, keeping the first occurrence of each ID. Tabs survive restarts until closed individually. For long-term grouping, tag samples directly. Actions return a window snapshot. Re-read when the user takes over or the window is busy.
Action `lookup` with paths or text opens a lookup tab. Read scope.lookupCuts for the focused sample and scope.lookupHints for sample-only matches. Each cut’s basis lists evidence, ambiguous and precision. Check these fields on each use too. Treat missing evidence on older tabs as unverified. Action `segment` with sample id and zero-based index selects a cut on this tab. Check hit.available and position.range before editing.
