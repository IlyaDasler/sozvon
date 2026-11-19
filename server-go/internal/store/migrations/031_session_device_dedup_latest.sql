-- If a device still has duplicate sessions, keep the one most recently used.
-- Migration 030 picked MAX(id), but session IDs are random and do not encode age.
DELETE FROM sessions
WHERE id IN (
  SELECT id FROM (
    SELECT id,
           ROW_NUMBER() OVER (
             PARTITION BY user_id, device_key_hash
             ORDER BY last_seen DESC, created_at DESC, id DESC
           ) AS position
    FROM sessions
    WHERE device_key_hash <> ''
  )
  WHERE position > 1
);
