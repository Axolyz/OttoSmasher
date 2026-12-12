-- DECISIONS §4。保留开发版 0024 可能写过的记录，应用不再读写或据此阻止重测换版。
DROP INDEX phoneme_review_run;
ALTER TABLE phoneme_review RENAME TO legacy_phoneme_review;
