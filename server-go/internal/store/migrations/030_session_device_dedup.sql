-- Одно устройство — одна активная сессия. При обновлении клиента имя устройства
-- меняется (3.8.5 → 3.8.6), но device_key_hash остаётся тем же.
DELETE FROM sessions
WHERE device_key_hash <> ''
  AND id IN (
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
