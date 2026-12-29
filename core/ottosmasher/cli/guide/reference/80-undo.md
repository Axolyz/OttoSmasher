# Undo and history

* Everything you change is recorded with your **session** (`OTTO_AGENT_SESSION`) and kind `agent`.
* `otto call edits.history '{"session": "<session>"}'` lists your edits, newest first (`label`, `changes`, `undoneBy`).
* `otto call edits.undoSession '{"session": "<session>"}'` works newest first. It stops at the first unsafe edit and reports it in `blocked`. Check `remaining` for the number left.
* `edits.undoOne {"editId"}` undoes an edit marked `undoable` by `edits.history`. Undoing a rename preserves later tags. Undoing a saved subtitle candidate would affect the whole sample, so later notes or an independent copy prevent that undo.
* `edits.undo` undoes the most recent safe edit of anyone; prefer `edits.undoSession` for your own work.
* The user sees all of this in the app's **History** panel (who changed what), and can undo your session there too.
* **Not part of the edit history** (so not undone by `edits.undoSession`): newly created samples, sources and tracks
  (registration, separation results, reimports), finished jobs, exported files.
  Created samples can only be removed with `samples.delete`, which needs the user's confirmation — so plan before creating,
  and keep the ids you created (`samples.createPlanned` returns them) to report to the user.
* Dangerous commands (overview, "Commands that cannot be undone") are never undoable.
