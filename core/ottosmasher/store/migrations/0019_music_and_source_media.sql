-- rebuild tables with foreign keys
-- DECISIONS §§2, 5–6: attached tracks, music, and explicit equivalent media replacement.

ALTER TABLE source ADD COLUMN original_bpm REAL CHECK (original_bpm > 0);

ALTER TABLE media_file ADD COLUMN measurement_snapshot TEXT;

DROP TRIGGER sample_judge_default;
DROP TRIGGER sample_source_range;

CREATE TABLE sound_asset_new (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES source(id),
  origin TEXT NOT NULL CHECK (origin IN ('stream', 'separation', 'flatten', 'reimport', 'external_track')),
  media_file_id TEXT REFERENCES media_file(id),
  stream_ordinal INTEGER,
  duration REAL NOT NULL,
  mapping TEXT NOT NULL,
  input_asset_id TEXT REFERENCES sound_asset(id),
  input_start REAL,
  input_end REAL,
  stem_name TEXT,
  production TEXT,
  language TEXT,
  created_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT,
  actor_kind TEXT NOT NULL DEFAULT 'user' CHECK (actor_kind IN ('user', 'script', 'agent')),
  actor_session TEXT,
  reimport_id TEXT,
  from_separation INTEGER NOT NULL DEFAULT 0);

INSERT INTO sound_asset_new (rowid, "id", "source_id", "origin", "media_file_id", "stream_ordinal", "duration", "mapping", "input_asset_id", "input_start", "input_end", "stem_name", "production", "language", "created_at", "version", "updated_at", "actor_kind", "actor_session", "reimport_id", "from_separation") SELECT rowid, * FROM sound_asset;

DROP TABLE sound_asset;
ALTER TABLE sound_asset_new RENAME TO sound_asset;

CREATE INDEX sound_asset_source ON sound_asset(source_id);

CREATE TRIGGER sound_asset_lineage AFTER INSERT ON sound_asset
BEGIN
  UPDATE sound_asset SET
    reimport_id = CASE WHEN NEW.origin = 'reimport' THEN NEW.id ELSE (SELECT i.reimport_id FROM sound_asset i WHERE i.id = NEW.input_asset_id) END,
    from_separation = CASE WHEN NEW.origin = 'separation' THEN 1 ELSE COALESCE((SELECT i.from_separation FROM sound_asset i WHERE i.id = NEW.input_asset_id), 0) END
  WHERE id = NEW.id;
END;

CREATE TABLE sample_new (
  id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL REFERENCES sound_asset(id),
  start REAL NOT NULL,
  "end" REAL NOT NULL,
  name TEXT NOT NULL,
  nature TEXT NOT NULL DEFAULT 'unclassified'
    CHECK (nature IN ('speech', 'pitched', 'unpitched', 'unclassified', 'music')),
  starred INTEGER NOT NULL DEFAULT 0,
  rating INTEGER,
  note TEXT NOT NULL DEFAULT '',
  language TEXT,
  created_via TEXT NOT NULL,
  origin TEXT,
  text_snapshot TEXT,
  tag_judge_start REAL,
  tag_judge_end REAL,
  independent INTEGER NOT NULL DEFAULT 0,
  visual_binding_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  actor_kind TEXT NOT NULL DEFAULT 'user' CHECK (actor_kind IN ('user', 'script', 'agent')),
  actor_session TEXT,
  rhythm TEXT,
  src_start REAL,
  src_end REAL,
  CHECK ("end" > start)
);

INSERT INTO sample_new (rowid, "id", "asset_id", "start", "end", "name", "nature", "starred", "rating", "note", "language", "created_via", "origin", "text_snapshot", "tag_judge_start", "tag_judge_end", "independent", "visual_binding_id", "created_at", "updated_at", "version", "actor_kind", "actor_session", "rhythm", "src_start", "src_end") SELECT rowid, * FROM sample;

DROP TABLE sample;
ALTER TABLE sample_new RENAME TO sample;

CREATE INDEX sample_asset ON sample(asset_id);

CREATE INDEX sample_created ON sample(created_at);

CREATE TRIGGER sample_rhythm_defaults AFTER INSERT ON sample WHEN NEW.rhythm IS NULL
BEGIN
  UPDATE sample SET rhythm = json_object(
    'sensitivity', COALESCE((SELECT json_extract(value, '$') FROM setting WHERE key = 'analysis.pause_sensitivity'), 1.0),
    'segmentThreshold', COALESCE((SELECT json_extract(value, '$') FROM setting WHERE key = 'analysis.segment_threshold'), 0.28),
    'manual', json_object('run', NULL, 'splits', json_array(), 'cells', json_object(), 'cuts', json_array(), 'merges', json_array())
  ) WHERE id = NEW.id;
END;

CREATE TRIGGER sample_judge_default AFTER INSERT ON sample WHEN NEW.tag_judge_start IS NULL OR NEW.tag_judge_end IS NULL
BEGIN
  UPDATE sample SET
    tag_judge_start = ROUND((
      SELECT json_extract(p.value, '$[1]') + (NEW.start - json_extract(p.value, '$[0]'))
             * (json_extract(q.value, '$[1]') - json_extract(p.value, '$[1]')) / (json_extract(q.value, '$[0]') - json_extract(p.value, '$[0]'))
      FROM sound_asset a, json_each(a.mapping) p, json_each(a.mapping) q
      WHERE a.id = NEW.asset_id AND q.key = p.key + 1
        AND NEW.start >= json_extract(p.value, '$[0]') - 1e-9 AND NEW.start <= json_extract(q.value, '$[0]') + 1e-9
      ORDER BY p.key LIMIT 1), 6),
    tag_judge_end = ROUND((
      SELECT json_extract(p.value, '$[1]') + (NEW."end" - json_extract(p.value, '$[0]'))
             * (json_extract(q.value, '$[1]') - json_extract(p.value, '$[1]')) / (json_extract(q.value, '$[0]') - json_extract(p.value, '$[0]'))
      FROM sound_asset a, json_each(a.mapping) p, json_each(a.mapping) q
      WHERE a.id = NEW.asset_id AND q.key = p.key + 1
        AND NEW."end" >= json_extract(p.value, '$[0]') - 1e-9 AND NEW."end" <= json_extract(q.value, '$[0]') + 1e-9
      ORDER BY p.key LIMIT 1), 6)
  WHERE id = NEW.id;
END;

CREATE TRIGGER sample_source_range AFTER INSERT ON sample
BEGIN
  UPDATE sample SET
    src_start = COALESCE(ROUND((
      SELECT json_extract(p.value, '$[1]') + (NEW.start - json_extract(p.value, '$[0]'))
             * (json_extract(q.value, '$[1]') - json_extract(p.value, '$[1]')) / (json_extract(q.value, '$[0]') - json_extract(p.value, '$[0]'))
      FROM sound_asset a, json_each(a.mapping) p, json_each(a.mapping) q
      WHERE a.id = NEW.asset_id AND q.key = p.key + 1
        AND NEW.start >= json_extract(p.value, '$[0]') - 1e-9 AND NEW.start <= json_extract(q.value, '$[0]') + 1e-9
      ORDER BY p.key LIMIT 1), 6), NEW.start),
    src_end = COALESCE(ROUND((
      SELECT json_extract(p.value, '$[1]') + (NEW."end" - json_extract(p.value, '$[0]'))
             * (json_extract(q.value, '$[1]') - json_extract(p.value, '$[1]')) / (json_extract(q.value, '$[0]') - json_extract(p.value, '$[0]'))
      FROM sound_asset a, json_each(a.mapping) p, json_each(a.mapping) q
      WHERE a.id = NEW.asset_id AND q.key = p.key + 1
        AND NEW."end" >= json_extract(p.value, '$[0]') - 1e-9 AND NEW."end" <= json_extract(q.value, '$[0]') + 1e-9
      ORDER BY p.key LIMIT 1), 6), NEW."end")
  WHERE id = NEW.id;
END;

CREATE INDEX sample_src ON sample(src_start);
