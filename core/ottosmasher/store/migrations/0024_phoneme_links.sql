-- DECISIONS §4。原来的唯一键只保证普通台词重测回到同一个组。当前对应关系另存。
DROP VIEW phoneme_current;
ALTER TABLE phoneme_group RENAME COLUMN segment_id TO seed_segment_id;
CREATE VIEW phoneme_current AS
  SELECT g.id AS uid,g.source_id,g.content_id,g.seed_segment_id AS segment_id,g.enabled,g.lo,g.hi,
         h.version AS head_version,r.*
  FROM phoneme_group g JOIN measure_head h ON h.owner_id=g.id AND h.owner_type='asset_text' AND h.kind='alignment'
  JOIN measure_run r ON r.id=h.run_id AND r.owner_id=g.id AND r.status='ok';

CREATE TABLE phoneme_group_segment(
  group_id TEXT NOT NULL REFERENCES phoneme_group(id) ON DELETE CASCADE,
  segment_id TEXT NOT NULL REFERENCES text_segment(id) ON DELETE CASCADE,
  PRIMARY KEY(group_id,segment_id)
);
CREATE INDEX phoneme_by_segment ON phoneme_group_segment(segment_id,group_id);
CREATE TRIGGER phoneme_same_source BEFORE INSERT ON phoneme_group_segment
WHEN (SELECT source_id FROM phoneme_group WHERE id=NEW.group_id) <>
     (SELECT source_id FROM text_segment WHERE id=NEW.segment_id)
BEGIN
  SELECT RAISE(ABORT,'phoneme link across sources');
END;
INSERT INTO phoneme_group_segment
  SELECT g.id,t.id FROM phoneme_group g JOIN text_segment t ON t.id=g.seed_segment_id;
CREATE TRIGGER phoneme_seed AFTER INSERT ON phoneme_group WHEN NEW.seed_segment_id IS NOT NULL BEGIN
  INSERT INTO phoneme_group_segment VALUES (NEW.id,NEW.seed_segment_id);
END;
-- 拆合、撤销都是软删除。保留旧边，只有存活台词参与当前读取。
CREATE VIEW phoneme_links AS
  SELECT l.group_id,t.id AS segment_id,t.source_id,t.start,t."end",t.text,t.speakers
  FROM phoneme_group_segment l JOIN text_segment t ON t.id=l.segment_id WHERE t.deleted=0;

-- 每次决定只针对一个确切的测量版本。撤回也是一条记录。
CREATE TABLE phoneme_review(
  seq INTEGER PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES measure_run(id) ON DELETE CASCADE,
  verdict TEXT NOT NULL CHECK(verdict IN ('confirmed','needsWork','unreviewed')),
  note TEXT NOT NULL,
  actor_kind TEXT NOT NULL CHECK(actor_kind IN ('user','agent','script')),
  actor_session TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX phoneme_review_run ON phoneme_review(run_id,seq DESC);
