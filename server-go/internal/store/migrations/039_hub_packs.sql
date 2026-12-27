CREATE TABLE hub_packs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    hub_id INTEGER NOT NULL REFERENCES hubs(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('sticker','emoji','gif')),
    name TEXT NOT NULL,
    count INTEGER NOT NULL CHECK(count BETWEEN 1 AND 120),
    data BLOB NOT NULL,
    UNIQUE (hub_id, kind, name COLLATE NOCASE)
);
CREATE INDEX hub_packs_by_hub ON hub_packs(hub_id, id);
-- Only explicitly assigned administrator roles. Never inherit this from default_perms.
UPDATE hub_roles SET perms = perms | 512 WHERE perms >= 0 AND perms & 256 <> 0;

CREATE TRIGGER remove_pack_reactions AFTER DELETE ON hub_packs WHEN OLD.kind='emoji'
BEGIN
    DELETE FROM message_reactions WHERE kind='room' AND emoji GLOB 'p:' || OLD.id || ':[0-9]*';
END;
CREATE TRIGGER remove_emoji_reactions AFTER DELETE ON hub_emojis
BEGIN
    DELETE FROM message_reactions WHERE kind='room' AND emoji='e:' || OLD.id;
END;
