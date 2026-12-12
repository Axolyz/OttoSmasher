-- DECISIONS §4. 声音内容在建轨时确定，之后换默认流或释放原轨都不改变。
ALTER TABLE sound_asset ADD COLUMN content_id TEXT;
WITH RECURSIVE roots(id, content) AS (
  SELECT id, CASE WHEN reimport_id IS NOT NULL THEN reimport_id
    WHEN origin='stream' AND rowid<>(SELECT MIN(b.rowid) FROM sound_asset b WHERE b.source_id=a.source_id AND b.origin='stream') THEN id
    ELSE source_id END
  FROM sound_asset a WHERE input_asset_id IS NULL OR origin IN ('stream','reimport')
  UNION ALL
  SELECT a.id, roots.content FROM sound_asset a JOIN roots ON a.input_asset_id=roots.id
  WHERE a.origin NOT IN ('stream','reimport')
)
UPDATE sound_asset SET content_id=COALESCE((SELECT content FROM roots WHERE roots.id=sound_asset.id),reimport_id,id);

CREATE INDEX asset_by_content ON sound_asset(content_id);
CREATE TRIGGER asset_content AFTER INSERT ON sound_asset BEGIN
  UPDATE sound_asset SET content_id=CASE
    WHEN NEW.origin='reimport' THEN NEW.id
    WHEN NEW.origin='stream' AND EXISTS(SELECT 1 FROM sound_asset WHERE source_id=NEW.source_id AND origin='stream' AND stream_ordinal=NEW.stream_ordinal AND id<>NEW.id)
      THEN (SELECT content_id FROM sound_asset WHERE source_id=NEW.source_id AND origin='stream' AND stream_ordinal=NEW.stream_ordinal AND id<>NEW.id ORDER BY rowid LIMIT 1)
    WHEN NEW.origin='stream' AND EXISTS(SELECT 1 FROM sound_asset WHERE source_id=NEW.source_id AND origin='stream' AND id<>NEW.id) THEN NEW.id
    WHEN NEW.input_asset_id IS NOT NULL THEN COALESCE((SELECT content_id FROM sound_asset WHERE id=NEW.input_asset_id),NEW.id)
    ELSE NEW.source_id END WHERE id=NEW.id;
END;

-- 来源可空。组不依赖文本段存活。时间索引由采用版本维护，原始时间、窗口与版本仍在 measure_run。
CREATE TABLE phoneme_group(
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES source(id) ON DELETE CASCADE,
  content_id TEXT NOT NULL,
  segment_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  lo REAL, hi REAL,
  removed_version INTEGER NOT NULL DEFAULT 0,
  UNIQUE(segment_id,content_id)
);
CREATE INDEX phoneme_interval ON phoneme_group(content_id, enabled, lo, hi);
CREATE INDEX phoneme_source ON phoneme_group(source_id);
CREATE VIEW phoneme_current AS
  SELECT g.id AS uid,g.source_id,g.content_id,g.segment_id,g.enabled,g.lo,g.hi,
         h.version AS head_version,r.*
  FROM phoneme_group g JOIN measure_head h ON h.owner_id=g.id AND h.owner_type='asset_text' AND h.kind='alignment'
  JOIN measure_run r ON r.id=h.run_id AND r.owner_id=g.id AND r.status='ok';

-- 迁移时保留旧头所在分支的 ID。不同音频流的历史分组保存，不跨流采用。
CREATE TEMP TABLE old_groups AS
  SELECT r.owner_id AS old_id,a.content_id,a.source_id,
    substr(r.owner_id,5,instr(r.owner_id,'@')-5) AS sid,
    MAX(h.run_id IS NOT NULL) AS chosen
  FROM measure_run r JOIN sound_asset a ON a.id=r.asset_id
  LEFT JOIN measure_head h ON h.run_id=r.id AND h.kind='alignment' AND h.owner_type='asset_text'
  WHERE r.kind='alignment' AND r.owner_type='asset_text' AND r.owner_id LIKE 'seg:%@%'
  GROUP BY r.owner_id,a.content_id;
ALTER TABLE old_groups ADD COLUMN uid TEXT;
CREATE INDEX old_groups_ix ON old_groups(old_id,content_id);
UPDATE old_groups AS g SET uid=CASE WHEN chosen OR content_id=(
  SELECT content_id FROM old_groups WHERE old_id=g.old_id ORDER BY chosen DESC,content_id LIMIT 1
) THEN old_id ELSE 'ph:'||lower(hex(randomblob(16))) END;
UPDATE measure_run AS r SET owner_id=g.uid FROM old_groups g JOIN sound_asset a ON a.content_id=g.content_id
  WHERE r.owner_type='asset_text' AND r.kind='alignment' AND r.owner_id=g.old_id AND a.id=r.asset_id AND g.uid<>g.old_id;
INSERT INTO phoneme_group(id,source_id,content_id,segment_id,enabled)
  SELECT uid,source_id,content_id,sid,0 FROM old_groups;
DROP TABLE old_groups;

-- 旧读取规则可能采用完全匹配的历史版。把当时实际使用的版本固定下来，避免激活已删除台词或过期结果。
CREATE TEMP TABLE old_picks AS
  SELECT g.id, (SELECT r.id FROM measure_run r
    WHERE r.owner_type='asset_text' AND r.owner_id=g.id AND r.kind='alignment' AND r.status='ok' AND r.seg_text=t.text
      AND ((abs(r.seg_start-t.start)<1e-6 AND abs(r.seg_end-t."end")<1e-6)
        OR (r.id=h.run_id AND r.span_end>r.span_start AND r.span_start+1e-6>=t.start AND r.span_end<=t."end"+1e-6))
    ORDER BY (r.id=(SELECT run_id FROM measure_head WHERE owner_type='asset_text' AND owner_id=r.owner_id AND kind='alignment')) DESC,
      r.manual DESC,r.created_at DESC,r.rowid DESC LIMIT 1) AS pick
  FROM phoneme_group g JOIN text_segment t ON t.id=g.segment_id AND t.deleted=0
  LEFT JOIN measure_head h ON h.owner_type='asset_text' AND h.owner_id=g.id AND h.kind='alignment'
  WHERE g.id LIKE 'seg:%';
INSERT INTO measure_head(owner_type,owner_id,kind,run_id,version)
  SELECT 'asset_text',id,'alignment',pick,1 FROM old_picks WHERE pick IS NOT NULL
  ON CONFLICT(owner_type,owner_id,kind) DO UPDATE SET run_id=excluded.run_id,version=version+1 WHERE run_id<>excluded.run_id;
UPDATE phoneme_group SET enabled=1 WHERE id IN (SELECT id FROM old_picks WHERE pick IS NOT NULL);
DROP TABLE old_picks;
UPDATE phoneme_group AS g SET lo=coalesce(r.span_start,r.seg_start),hi=coalesce(r.span_end,r.seg_end)
  FROM phoneme_current r WHERE g.id=r.uid;
CREATE TRIGGER phoneme_insert AFTER INSERT ON measure_head WHEN NEW.kind='alignment' AND NEW.owner_type='asset_text' BEGIN
  UPDATE phoneme_group SET (lo,hi)=(SELECT coalesce(span_start,seg_start),coalesce(span_end,seg_end) FROM measure_run WHERE id=NEW.run_id) WHERE id=NEW.owner_id;
END;
CREATE TRIGGER phoneme_switch AFTER UPDATE OF run_id ON measure_head WHEN NEW.kind='alignment' AND NEW.owner_type='asset_text' BEGIN
  UPDATE phoneme_group SET (lo,hi)=(SELECT coalesce(span_start,seg_start),coalesce(span_end,seg_end) FROM measure_run WHERE id=NEW.run_id) WHERE id=NEW.owner_id;
END;

-- 删除测量轨会移除它的版本。保留递增的版本号，防止旧编辑草稿命中新建的头。
CREATE TRIGGER phoneme_head_removed AFTER DELETE ON measure_head WHEN OLD.kind='alignment' AND OLD.owner_type='asset_text' BEGIN
  UPDATE phoneme_group SET removed_version=OLD.version+1,lo=NULL,hi=NULL WHERE id=OLD.owner_id;
END;
