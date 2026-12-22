-- Keep retired subtitle candidates reachable by running jobs only.
CREATE VIEW active_sample AS
SELECT sample.*, sample.rowid AS rowid FROM sample WHERE candidate_state <> 2;
