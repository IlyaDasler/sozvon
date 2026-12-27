-- Invalidate pending Telegram recovery requests in the same transaction
-- as the credential change, including resets completed on another device.
CREATE TRIGGER expire_phone_resets
AFTER UPDATE OF password_hash, phone_hmac, totp_secret, deleted_at ON users
WHEN OLD.password_hash IS NOT NEW.password_hash
  OR OLD.phone_hmac IS NOT NEW.phone_hmac
  OR OLD.totp_secret IS NOT NEW.totp_secret
  OR OLD.deleted_at IS NOT NEW.deleted_at
BEGIN
    DELETE FROM phone_signups WHERE user_id = NEW.id AND purpose = 'reset';
END;
