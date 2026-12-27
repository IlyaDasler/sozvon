-- Forums keep the text transport and the existing rooms.kind constraint.
ALTER TABLE rooms ADD COLUMN forum INTEGER NOT NULL DEFAULT 0;
ALTER TABLE room_members ADD COLUMN via_role INTEGER NOT NULL DEFAULT 0;
CREATE TABLE room_access_roles (
    room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    role_id INTEGER NOT NULL REFERENCES hub_roles(id) ON DELETE CASCADE,
    PRIMARY KEY (room_id, role_id)
);
CREATE INDEX room_access_by_role ON room_access_roles(role_id, room_id);

-- Keep direct invitations and the creator even if their role changes.
CREATE TRIGGER room_access_change AFTER UPDATE OF role_id ON hub_members
WHEN OLD.role_id IS NOT NEW.role_id
BEGIN
    DELETE FROM room_members
    WHERE user_id = NEW.user_id AND via_role = 1
      AND room_id IN (SELECT id FROM rooms WHERE hub_id = NEW.hub_id)
      AND room_id NOT IN (SELECT room_id FROM room_access_roles WHERE role_id = NEW.role_id);

    INSERT OR IGNORE INTO room_members (room_id, user_id, created_at, via_role)
    SELECT r.id, NEW.user_id, unixepoch()*1000, 1
    FROM rooms r JOIN room_access_roles ar ON ar.room_id = r.id
    WHERE r.hub_id = NEW.hub_id AND r.private = 1 AND ar.role_id = NEW.role_id
      AND NOT EXISTS (SELECT 1 FROM room_bans b WHERE b.room_id = r.id AND b.user_id = NEW.user_id);
END;
