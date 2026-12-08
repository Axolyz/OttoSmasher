CREATE TABLE voicebank_project (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('utau', 'corpus')),
    version INTEGER NOT NULL DEFAULT 1,
    state TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE voicebank_revision (
    project_id TEXT NOT NULL REFERENCES voicebank_project(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    name TEXT NOT NULL,
    state TEXT NOT NULL,
    actor TEXT NOT NULL,
    session TEXT,
    PRIMARY KEY (project_id, version)
);
