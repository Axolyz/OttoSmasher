-- DECISIONS §3. One independent translation per source. Times are source seconds.
CREATE TABLE translation_set (
    source_id TEXT PRIMARY KEY REFERENCES source(id) ON DELETE CASCADE,
    revision TEXT NOT NULL,
    path TEXT NOT NULL,
    manual INTEGER NOT NULL CHECK(manual IN (0,1))
);
CREATE TABLE translation_cue (
    source_id TEXT NOT NULL REFERENCES translation_set(source_id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL,
    start REAL NOT NULL,
    "end" REAL NOT NULL CHECK("end" > start),
    text TEXT NOT NULL,
    norm TEXT NOT NULL,
    PRIMARY KEY(source_id, ordinal)
);
CREATE INDEX translation_time ON translation_cue(source_id, start);

-- Compare live text only. The 120 s segment limit bounds the time index scan.
-- A nanosecond of tolerance covers floating-point error at exactly half.
CREATE VIEW segment_translation AS
SELECT t.id AS segment_id, t.start AS segment_start, t."end" AS segment_end,
       c.source_id, c.ordinal, c.start, c.text, c.norm
FROM translation_cue c JOIN text_segment t ON t.source_id = c.source_id
    AND t.deleted = 0 AND t.start > c.start - 120.000001
    AND t.start < c."end" AND t."end" > c.start
    AND 2 * (min(t."end", c."end") - max(t.start, c.start)) + 1e-9
        >= min(t."end" - t.start, c."end" - c.start);
