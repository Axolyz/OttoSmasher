ALTER TABLE source ADD COLUMN subtitle_candidates TEXT;
ALTER TABLE sample ADD COLUMN candidate_state INTEGER NOT NULL DEFAULT 0 CHECK (candidate_state IN (0, 1, 2));
CREATE INDEX sample_subtitle_candidates ON sample(asset_id, candidate_state) WHERE candidate_state <> 0;
