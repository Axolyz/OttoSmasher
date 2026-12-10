CREATE TABLE voice_library_role (
    id TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE voice_library_entry (
    id TEXT PRIMARY KEY,
    role_id TEXT NOT NULL REFERENCES voice_library_role(id),
    state TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX voice_library_entry_role ON voice_library_entry(role_id);
