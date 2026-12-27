-- Older clients send NULL and can continue to post identical messages.
ALTER TABLE messages ADD COLUMN send_id TEXT;
ALTER TABLE room_messages ADD COLUMN send_id TEXT;
CREATE UNIQUE INDEX dm_send_once ON messages(from_id, to_id, send_id) WHERE send_id IS NOT NULL;
CREATE UNIQUE INDEX room_send_once ON room_messages(from_id, room_id, send_id) WHERE send_id IS NOT NULL;
