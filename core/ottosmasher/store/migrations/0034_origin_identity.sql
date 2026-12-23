-- Keep the original primary key. Historical entries have no OT1 identity.
ALTER TABLE export_origin ADD COLUMN protocol INTEGER;
ALTER TABLE export_origin ADD COLUMN export_id TEXT;
ALTER TABLE export_origin ADD COLUMN sample_name TEXT;
ALTER TABLE export_origin ADD COLUMN segment_id TEXT;
ALTER TABLE export_origin ADD COLUMN sample_start REAL;
ALTER TABLE export_origin ADD COLUMN sample_end REAL;
CREATE INDEX export_origin_version ON export_origin(substr(export_id,1,12));
CREATE INDEX export_origin_name ON export_origin(lower(filename));
CREATE INDEX export_origin_legacy_key ON export_origin(lower(substr(filename,-16,12)));
