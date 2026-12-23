-- Independent of export_file (reusable files) and source lifetimes.
CREATE TABLE export_origin (
    filename TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    sample_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    src_start REAL NOT NULL,
    src_end REAL NOT NULL,
    PRIMARY KEY(filename, sha256, sample_id, source_id, asset_id, src_start, src_end)
);
CREATE INDEX export_origin_digest ON export_origin(sha256);
CREATE TABLE sample_usage (
    sample_id TEXT PRIMARY KEY REFERENCES sample(id) ON DELETE CASCADE,
    last_used TEXT NOT NULL
);
