-- Retire only old search tabs and their cached hits. Keep saved filters.
DELETE FROM ui_state WHERE page='library' AND key='activeResult';
DELETE FROM result_member;
DROP TABLE result_set;
CREATE TABLE result_set (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('speech', 'pitch', 'pronunciation')),
  created_at TEXT NOT NULL,
  title TEXT NOT NULL,
  query TEXT NOT NULL,
  scope_snapshot TEXT NOT NULL,
  params TEXT NOT NULL,
  stats TEXT NOT NULL,
  ui_state TEXT,
  closed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX result_set_open ON result_set(closed, created_at);
