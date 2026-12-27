package store

import (
	"crypto/subtle"
	"database/sql"
	"errors"
	"strings"
	"time"
)

var (
	ErrPhoneSignupNotFound = errors.New("phone signup not found")
	ErrPhoneSignupPending  = errors.New("phone signup pending")
	ErrPhoneSignupExpired  = errors.New("phone signup expired")
	ErrPhoneSignupUsed     = errors.New("phone signup used")
	ErrPhoneSignupMismatch = errors.New("phone signup secret mismatch")
	ErrPhoneTaken          = errors.New("phone already taken")
	ErrUsernameTaken       = errors.New("username already taken")
)

type PhoneSignup struct {
	ID            string
	PhoneHMAC     string
	PasswordHash  string
	Username      string
	DisplayName   string
	AvatarColor   string
	UserID        int64
	Purpose       string
	TokenHash     string
	PollHash      string
	ResetCodeHash string
	ChatID        int64
	VerifiedAt    int64
	UsedAt        int64
	CreatedAt     int64
	ExpiresAt     int64
}

const phoneSignupColumns = `id, phone_hmac, password_hash, username, display_name, avatar_color,
	token_hash, poll_hash, COALESCE(user_id, 0), COALESCE(NULLIF(purpose, ''), 'signup'), COALESCE(telegram_chat_id, 0),
	COALESCE(verified_at, 0), COALESCE(used_at, 0), created_at, expires_at, reset_code_hash`

func (s *Store) CreatePhoneSignup(p PhoneSignup) error {
	if p.Purpose == "" {
		p.Purpose = "signup"
	}
	_, err := s.db.Exec(`
		INSERT INTO phone_signups
			(id, phone_hmac, password_hash, username, display_name, avatar_color,
			 token_hash, poll_hash, user_id, purpose, created_at, expires_at, reset_code_hash)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, 0), ?, ?, ?, ?)`,
		p.ID, p.PhoneHMAC, p.PasswordHash, p.Username, p.DisplayName, p.AvatarColor,
		p.TokenHash, p.PollHash, p.UserID, p.Purpose, p.CreatedAt, p.ExpiresAt, p.ResetCodeHash)
	return err
}

func (s *Store) PhoneSignupByID(id string) (*PhoneSignup, error) {
	return scanPhoneSignup(s.db.QueryRow(`
		SELECT `+phoneSignupColumns+`
		FROM phone_signups WHERE id = ?`, id))
}

func (s *Store) PhoneSignupByUsername(username string) (*PhoneSignup, error) {
	return scanPhoneSignup(s.db.QueryRow(`
		SELECT `+phoneSignupColumns+`
		FROM phone_signups WHERE username = ?`, username))
}

func (s *Store) PhoneSignupByTokenHash(hash string) (*PhoneSignup, error) {
	return scanPhoneSignup(s.db.QueryRow(`
		SELECT `+phoneSignupColumns+`
		FROM phone_signups WHERE token_hash = ?`, hash))
}

// PhoneSignupForChat — последняя незавершённая заявка, к которой привязан чат.
func (s *Store) PhoneSignupForChat(chatID int64) (*PhoneSignup, error) {
	return scanPhoneSignup(s.db.QueryRow(`
		SELECT `+phoneSignupColumns+`
		FROM phone_signups
		WHERE telegram_chat_id = ? AND used_at IS NULL AND verified_at IS NULL AND expires_at > unixepoch()
		ORDER BY rowid DESC LIMIT 1`, chatID))
}

func scanPhoneSignup(row interface{ Scan(...any) error }) (*PhoneSignup, error) {
	var p PhoneSignup
	err := row.Scan(&p.ID, &p.PhoneHMAC, &p.PasswordHash, &p.Username, &p.DisplayName,
		&p.AvatarColor, &p.TokenHash, &p.PollHash, &p.UserID, &p.Purpose, &p.ChatID, &p.VerifiedAt,
		&p.UsedAt, &p.CreatedAt, &p.ExpiresAt, &p.ResetCodeHash)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrPhoneSignupNotFound
	}
	if err != nil {
		return nil, err
	}
	return &p, nil
}

func (s *Store) BindPhoneSignupChat(id string, chatID int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`UPDATE phone_signups SET telegram_chat_id = NULL
		WHERE telegram_chat_id = ? AND used_at IS NULL AND verified_at IS NULL`, chatID); err != nil {
		return err
	}
	res, err := tx.Exec(`UPDATE phone_signups SET telegram_chat_id = ?
		WHERE id = ? AND used_at IS NULL AND verified_at IS NULL AND expires_at > unixepoch()`, chatID, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrPhoneSignupNotFound
	}
	return tx.Commit()
}

func (s *Store) MarkPhoneSignupVerified(id string, chatID int64) error {
	res, err := s.db.Exec(`
		UPDATE phone_signups SET verified_at = unixepoch()
		WHERE id = ? AND telegram_chat_id = ? AND used_at IS NULL AND verified_at IS NULL AND expires_at > unixepoch()`,
		id, chatID)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrPhoneSignupNotFound
	}
	return nil
}

func (s *Store) UserByPhoneHMAC(hmac string) (*User, error) {
	return scanUser(s.db.QueryRow(`SELECT `+userColumns+` FROM users WHERE phone_hmac = ?`, hmac))
}

func (s *Store) TelegramRecoveryChat(userID int64, phoneHMAC string) (int64, error) {
	var chatID int64
	err := s.db.QueryRow(`SELECT COALESCE(telegram_recovery_chat_id, 0)
		FROM users WHERE id = ? AND phone_hmac = ?`, userID, phoneHMAC).Scan(&chatID)
	return chatID, err
}

// CompletePhoneSignup создаёт пользователя и помечает заявку использованной одной транзакцией.
func (s *Store) CompletePhoneSignup(id, pollHash string) (*User, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	p, err := scanPhoneSignup(tx.QueryRow(`SELECT `+phoneSignupColumns+` FROM phone_signups WHERE id = ?`, id))
	if err != nil {
		return nil, err
	}
	if p.Purpose != "signup" || p.PollHash != pollHash {
		return nil, ErrPhoneSignupMismatch
	}
	if p.UsedAt != 0 {
		return nil, ErrPhoneSignupUsed
	}
	if p.ExpiresAt <= time.Now().Unix() {
		return nil, ErrPhoneSignupExpired
	}
	if p.VerifiedAt == 0 {
		return nil, ErrPhoneSignupPending
	}
	res, err := tx.Exec(`
		INSERT INTO users (username, password_hash, display_name, avatar_color, created_at, phone_hmac, telegram_recovery_chat_id)
		VALUES (?, ?, ?, ?, ?, ?, NULLIF(?, 0))`,
		p.Username, p.PasswordHash, p.DisplayName, p.AvatarColor, time.Now().UnixMilli(), p.PhoneHMAC, p.ChatID)
	if err != nil {
		if isUniqueError(err) {
			return nil, ErrUsernameTaken
		}
		return nil, err
	}
	uid, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(`UPDATE phone_signups SET used_at = unixepoch(), user_id = ?, password_hash = '', telegram_chat_id = NULL WHERE id = ?`, uid, id); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.UserByID(uid)
}

func isUniqueError(err error) bool {
	return err != nil && (strings.Contains(strings.ToLower(err.Error()), "unique") ||
		strings.Contains(strings.ToLower(err.Error()), "constraint"))
}

func (s *Store) DeleteExpiredPhoneSignups(now int64) error {
	_, err := s.db.Exec(`DELETE FROM phone_signups WHERE expires_at < ? OR used_at IS NOT NULL AND used_at < ?`, now, now-86400)
	return err
}

func (s *Store) DeletePhoneSignup(id, pollHash string) error {
	res, err := s.db.Exec(`DELETE FROM phone_signups WHERE id = ? AND poll_hash = ? AND used_at IS NULL`, id, pollHash)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrPhoneSignupNotFound
	}
	return nil
}

// CompletePhonePasswordReset consumes Telegram verification and resets the password atomically.
func (s *Store) CompletePhonePasswordReset(userID int64, id, pollHash, passwordHash, codeHash, totpSecret string, totpStep, now int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var purpose string
	var signupUserID, expiresAt, verifiedAt, usedAt, chatID int64
	var storedPollHash, phoneHMAC, storedCodeHash string
	err = tx.QueryRow(`SELECT COALESCE(purpose, 'signup'), COALESCE(user_id, 0), expires_at,
		COALESCE(verified_at, 0), COALESCE(used_at, 0), poll_hash, phone_hmac, reset_code_hash,
		COALESCE(telegram_chat_id, 0) FROM phone_signups WHERE id = ?`, id).
		Scan(&purpose, &signupUserID, &expiresAt, &verifiedAt, &usedAt, &storedPollHash, &phoneHMAC, &storedCodeHash, &chatID)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrPhoneSignupNotFound
	}
	if err != nil {
		return err
	}
	if subtle.ConstantTimeCompare([]byte(storedPollHash), []byte(pollHash)) != 1 || purpose != "reset" || signupUserID != userID {
		return ErrPhoneSignupNotFound
	}
	if usedAt != 0 {
		return ErrPhoneSignupUsed
	}
	if expiresAt <= now {
		return ErrPhoneSignupExpired
	}
	if verifiedAt == 0 && (codeHash == "" || subtle.ConstantTimeCompare([]byte(storedCodeHash), []byte(codeHash)) != 1) {
		return ErrPhoneSignupPending
	}
	if verifiedAt == 0 {
		chatID = 0
	}
	res, err := tx.Exec(`UPDATE users SET
		telegram_recovery_chat_id = COALESCE(NULLIF(?, 0), telegram_recovery_chat_id),
		totp_last_step = CASE WHEN ? <> '' THEN ? ELSE totp_last_step END
		WHERE id = ? AND phone_hmac = ? AND COALESCE(deleted_at, 0) = 0 AND COALESCE(totp_secret, '') = ?
		AND (? = '' OR totp_last_step < ?)`,
		chatID, totpSecret, totpStep, userID, phoneHMAC, totpSecret, totpSecret, totpStep)
	if err != nil {
		return err
	}
	if count, err := res.RowsAffected(); err != nil {
		return err
	} else if count != 1 {
		return ErrPhoneSignupMismatch
	}
	res, err = tx.Exec(`DELETE FROM phone_signups WHERE id = ? AND poll_hash = ? AND purpose = 'reset' AND user_id = ? AND used_at IS NULL AND expires_at > ?`, id, pollHash, userID, now)
	if err != nil {
		return err
	}
	if count, err := res.RowsAffected(); err != nil {
		return err
	} else if count != 1 {
		return ErrPhoneSignupUsed
	}
	if err := resetPasswordTx(tx, userID, passwordHash); err != nil {
		return err
	}
	return tx.Commit()
}

// Consume a verified link exactly once. A cancel, password change or a link
// completed by a second device must leave the account untouched.
func (s *Store) CompletePhoneLink(user *User, sessionID string, signup *PhoneSignup) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := checkCurrentCredentials(tx, user, sessionID); err != nil {
		return err
	}
	result, err := tx.Exec(`DELETE FROM phone_signups WHERE id = ? AND purpose = 'link'
        AND user_id = ? AND poll_hash = ? AND phone_hmac = ? AND telegram_chat_id = ?
        AND verified_at > 0 AND used_at IS NULL AND expires_at > unixepoch() AND password_hash = ?`,
		signup.ID, user.ID, signup.PollHash, signup.PhoneHMAC, signup.ChatID, signup.PasswordHash)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil {
		return err
	} else if n != 1 {
		return ErrPhoneSignupNotFound
	}
	result, err = tx.Exec(`UPDATE users SET phone_hmac = ?, telegram_recovery_chat_id = ?, password_hash = ?
        WHERE id = ? AND COALESCE(deleted_at,0) = 0 AND COALESCE(phone_hmac,'') = ''
        AND (password_hash = '' OR password_hash = ?)`, signup.PhoneHMAC, signup.ChatID, signup.PasswordHash, user.ID, signup.PasswordHash)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil {
		return err
	} else if n != 1 {
		return ErrPhoneSignupMismatch
	}
	return tx.Commit()
}

func (s *Store) SetUserPhone(userID int64, phoneHMAC, pendingPasswordHash string, chatID int64) error {
	_, err := s.db.Exec(`
		UPDATE users
		SET phone_hmac = ?, telegram_recovery_chat_id = NULLIF(?, 0),
		    password_hash = CASE
		      WHEN COALESCE(password_hash, '') = '' AND ? <> '' THEN ?
		      ELSE password_hash
		    END
		WHERE id = ? AND COALESCE(deleted_at, 0) = 0`, phoneHMAC, chatID, pendingPasswordHash, pendingPasswordHash, userID)
	return err
}

func (s *Store) PhoneSignupByPhoneHMAC(phoneHMAC string) (*PhoneSignup, error) {
	return scanPhoneSignup(s.db.QueryRow(`
		SELECT `+phoneSignupColumns+`
		FROM phone_signups
		WHERE phone_hmac = ? AND purpose IN ('signup', '') AND used_at IS NULL AND expires_at > unixepoch()
		ORDER BY created_at DESC LIMIT 1`, phoneHMAC))
}
