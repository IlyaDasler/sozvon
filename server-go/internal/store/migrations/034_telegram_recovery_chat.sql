-- Set only after Telegram confirms the contact belonging to the linked phone.
ALTER TABLE users ADD COLUMN telegram_recovery_chat_id INTEGER;
ALTER TABLE phone_signups ADD COLUMN reset_code_hash TEXT NOT NULL DEFAULT '';
