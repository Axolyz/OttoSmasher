-- DECISIONS §3。原混音只由用户显式指定。每集只缓存最近一次测量。
CREATE TABLE subtitle_quality (
    source_id TEXT PRIMARY KEY REFERENCES source(id) ON DELETE CASCADE,
    mix_id TEXT,
    fingerprint TEXT,
    energy BLOB
);
-- 只记最后一次明确听审所依据的内容，不建立审批或修改历史。
CREATE TABLE subtitle_listened (
    segment_id TEXT PRIMARY KEY REFERENCES text_segment(id) ON DELETE CASCADE,
    evidence TEXT NOT NULL
);
