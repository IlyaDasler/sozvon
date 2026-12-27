CREATE TABLE sovon_history (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    generation INTEGER NOT NULL DEFAULT 1,
    last_seq INTEGER NOT NULL DEFAULT 0,
    sealed_key TEXT NOT NULL DEFAULT ''
);
CREATE TABLE sovon_entries (
    user_id INTEGER NOT NULL REFERENCES sovon_history(user_id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    entry_id TEXT NOT NULL,
    iv TEXT NOT NULL,
    ciphertext TEXT NOT NULL,
    PRIMARY KEY (user_id, seq),
    UNIQUE (user_id, entry_id)
);
