-- An outstanding guard means that the associated database changes did not commit.
CREATE TABLE removal_guard (id TEXT PRIMARY KEY, root TEXT NOT NULL);
