package store

import (
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

var ErrCredentialsChanged = errors.New("account credentials changed")
var ErrIdentityTaken = errors.New("identity already belongs to another user")
var ErrTotpStepAlreadyUsed = errors.New("totp step already used")

type User struct {
	ID              int64
	Username        string
	PasswordHash    string
	DisplayName     string
	AvatarColor     string
	CreatedAt       int64
	Avatar          string
	Email           string
	EmailShown      string
	Bio             string
	BannerColor     string
	Banner          string
	Game            string
	NameColor       string
	Status          string
	PublicKey       string
	TotpSecret      string
	PrivacyTyping   bool
	PrivacyRead     bool
	PrivacyGame     bool
	FriendRequests  bool
	InvitePolicy    string
	DeletedAt       int64
	PhoneHMAC       string
	LastLoginAt     int64
	BannedAt        int64
	BannedBy        int64
	BanReason       string
	SuspendedAt     int64
	SuspendedBy     int64
	SuspendedReason string
	RestoredAt      int64
}

type Session struct {
	ID            string
	UserID        int64
	Device        string
	DeviceKeyHash string
	CreatedAt     int64
	LastSeen      int64
}

type Identity struct {
	Provider string
	Email    string
}

var ErrNotFound = errors.New("not found")

// Только настоящие столбцы: строку подставляем и в одиночный SELECT, и в JOIN с префиксом
const userColumns = `id, username, password_hash, display_name, avatar_color, created_at,
	avatar, email, email_shown, bio, banner_color, banner, game, name_color, status, public_key, totp_secret,
	privacy_typing, privacy_read, privacy_game, friend_requests, invite_policy, deleted_at, phone_hmac,
	last_login_at, banned_at, banned_by, ban_reason, suspended_at, suspended_by, suspended_reason, restored_at`

// scanUserInto читает строку users с учётом NULL и добавляет поля из JOIN.
func scanUserInto(row interface{ Scan(...any) error }, user *User, extra ...any) error {
	var avatar, email, emailShown, bio, bannerColor, banner, game, nameColor, status, publicKey, totp sql.NullString
	var invitePolicy sql.NullString
	var privacyTyping, privacyRead, privacyGame, friendRequests sql.NullInt64
	var deletedAt sql.NullInt64
	var phoneHMAC sql.NullString
	var lastLoginAt, bannedAt, bannedBy, suspendedAt, suspendedBy, restoredAt sql.NullInt64
	var banReason, suspendedReason sql.NullString
	args := []any{
		&user.ID, &user.Username, &user.PasswordHash, &user.DisplayName, &user.AvatarColor, &user.CreatedAt,
		&avatar, &email, &emailShown, &bio, &bannerColor, &banner, &game, &nameColor, &status, &publicKey, &totp,
		&privacyTyping, &privacyRead, &privacyGame, &friendRequests, &invitePolicy, &deletedAt, &phoneHMAC,
		&lastLoginAt, &bannedAt, &bannedBy, &banReason, &suspendedAt, &suspendedBy, &suspendedReason, &restoredAt,
	}
	args = append(args, extra...)
	if err := row.Scan(args...); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	user.Avatar = avatar.String
	user.Email = email.String
	user.EmailShown = emailShown.String
	user.Bio = bio.String
	user.BannerColor = bannerColor.String
	user.Banner = banner.String
	user.Game = game.String
	user.NameColor = nameColor.String
	user.Status = status.String
	if user.Status == "" {
		user.Status = "online"
	}
	user.PublicKey = publicKey.String
	user.TotpSecret = totp.String
	// До миграции 007 значения NULL — ведём себя как раньше, то есть всё включено
	user.PrivacyTyping = !privacyTyping.Valid || privacyTyping.Int64 != 0
	user.PrivacyRead = !privacyRead.Valid || privacyRead.Int64 != 0
	user.PrivacyGame = !privacyGame.Valid || privacyGame.Int64 != 0
	user.FriendRequests = !friendRequests.Valid || friendRequests.Int64 != 0
	user.InvitePolicy = invitePolicy.String
	user.DeletedAt = deletedAt.Int64
	user.PhoneHMAC = phoneHMAC.String
	user.LastLoginAt = lastLoginAt.Int64
	user.BannedAt = bannedAt.Int64
	user.BannedBy = bannedBy.Int64
	user.BanReason = banReason.String
	user.SuspendedAt = suspendedAt.Int64
	user.SuspendedBy = suspendedBy.Int64
	user.SuspendedReason = suspendedReason.String
	user.RestoredAt = restoredAt.Int64
	if user.InvitePolicy != "friends" {
		user.InvitePolicy = "all"
	}
	return nil
}

func scanUser(row interface{ Scan(...any) error }) (*User, error) {
	var user User
	if err := scanUserInto(row, &user); err != nil {
		return nil, err
	}
	return &user, nil
}

func (s *Store) CreateUser(username, passwordHash, displayName, avatarColor string) (*User, error) {
	result, err := s.db.Exec(
		`INSERT INTO users (username, password_hash, display_name, avatar_color, created_at) VALUES (?, ?, ?, ?, ?)`,
		username, passwordHash, displayName, avatarColor, time.Now().UnixMilli(),
	)
	if err != nil {
		return nil, err
	}
	id, err := result.LastInsertId()
	if err != nil {
		return nil, err
	}
	return s.UserByID(id)
}

// CreateUserWithIdentity creates an OAuth profile and its identity as one operation.
func (s *Store) CreateUserWithIdentity(username, displayName, avatarColor, provider, providerUserID, email string) (*User, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	result, err := tx.Exec(`INSERT INTO users (username, password_hash, display_name, avatar_color, created_at) VALUES (?, '', ?, ?, ?)`,
		username, displayName, avatarColor, time.Now().UnixMilli())
	if err != nil {
		return nil, err
	}
	userID, err := result.LastInsertId()
	if err != nil {
		return nil, err
	}
	if err := addIdentityTx(tx, provider, providerUserID, userID, email); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.UserByID(userID)
}

func (s *Store) UserByID(id int64) (*User, error) {
	return scanUser(s.db.QueryRow(`SELECT `+userColumns+` FROM users WHERE id = ?`, id))
}

func (s *Store) UserByUsername(username string) (*User, error) {
	return scanUser(s.db.QueryRow(`SELECT `+userColumns+` FROM users WHERE username = ?`, username))
}

func (s *Store) UserByEmail(email string) (*User, error) {
	return scanUser(s.db.QueryRow(`SELECT `+userColumns+` FROM users WHERE email = ?`, email))
}

func (s *Store) IdentitiesOf(userID int64) ([]Identity, error) {
	rows, err := s.db.Query(`SELECT provider, COALESCE(email, '') FROM identities WHERE user_id = ? ORDER BY provider`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []Identity
	for rows.Next() {
		var item Identity
		if err := rows.Scan(&item.Provider, &item.Email); err != nil {
			return nil, err
		}
		list = append(list, item)
	}
	return list, rows.Err()
}

func (s *Store) CreateSession(id string, userID int64, device string) error {
	return s.CreateSessionWithKey(id, userID, device, "")
}

func (s *Store) CreateSessionWithKey(id string, userID int64, device, deviceKeyHash string) error {
	now := time.Now().UnixMilli()
	_, err := s.db.Exec(
		`INSERT INTO sessions (id, user_id, device, device_key_hash, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?)`,
		id, userID, device, deviceKeyHash, now, now,
	)
	return err
}

type LoginIdentity struct {
	Provider, ProviderID string
}

// CreateLoginSession binds the verified credentials, new session and optional
// backup to one snapshot. A concurrent password reset must invalidate the login
// before it displaces this installation's previous session.
func (s *Store) CreateLoginSession(id string, user *User, device, deviceKeyHash string, includeBackup bool, identity *LoginIdentity) (*KeyBackup, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	now := time.Now().UnixMilli()
	result, err := tx.Exec(`INSERT INTO sessions (id, user_id, device, device_key_hash, created_at, last_seen)
        SELECT ?, id, ?, ?, ?, ? FROM users WHERE id = ? AND password_hash = ?
        AND coalesce(totp_secret,'') = ? AND coalesce(public_key,'') = ?
        AND coalesce(deleted_at,0) = ? AND coalesce(banned_at,0) = 0 AND coalesce(suspended_at,0) = 0`,
		id, device, deviceKeyHash, now, now, user.ID, user.PasswordHash, user.TotpSecret, user.PublicKey, user.DeletedAt)
	if err != nil {
		return nil, err
	}
	if n, err := result.RowsAffected(); err != nil {
		return nil, err
	} else if n != 1 {
		return nil, ErrCredentialsChanged
	}
	if identity != nil {
		var owner int64
		err = tx.QueryRow("SELECT user_id FROM identities WHERE provider=? AND provider_user_id=?", identity.Provider, identity.ProviderID).Scan(&owner)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && owner != user.ID) {
			return nil, ErrCredentialsChanged
		}
		if err != nil {
			return nil, err
		}
	}
	if deviceKeyHash != "" {
		if _, err := tx.Exec(`DELETE FROM sessions WHERE user_id = ? AND device_key_hash = ? AND id <> ?`, user.ID, deviceKeyHash, id); err != nil {
			return nil, err
		}
	}
	var backup *KeyBackup
	if includeBackup && user.PasswordHash != "" && user.DeletedAt == 0 {
		backup, err = readKeyBackup(tx, user.ID)
		if err != nil && err != ErrNotFound {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return backup, nil
}

func (s *Store) SessionByID(id string) (*Session, error) {
	var session Session
	err := s.db.QueryRow(
		`SELECT id, user_id, device, device_key_hash, created_at, last_seen FROM sessions WHERE id = ?`, id,
	).Scan(&session.ID, &session.UserID, &session.Device, &session.DeviceKeyHash, &session.CreatedAt, &session.LastSeen)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return &session, nil
}

func (s *Store) TouchSession(id string) error {
	_, err := s.db.Exec(`UPDATE sessions SET last_seen = ? WHERE id = ?`, time.Now().UnixMilli(), id)
	return err
}

// SetSessionDevice обновляет подпись устройства, если человек вошёл с новой
// версией приложения, но переиспользует старую сессию.
func (s *Store) SetSessionDevice(id, device string) error {
	_, err := s.db.Exec(`UPDATE sessions SET device = ? WHERE id = ?`, device, id)
	return err
}

// BindSessionDeviceKey attaches a legacy session to its first presented device
// key without allowing a concurrent request to overwrite the winning binding.
// The returned value is the binding that must be checked by the caller.
func (s *Store) BindSessionDeviceKey(id, hash string) (string, error) {
	if strings.TrimSpace(id) == "" || strings.TrimSpace(hash) == "" {
		return "", errors.New("session and device key are required")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`UPDATE sessions SET device_key_hash = ? WHERE id = ? AND COALESCE(device_key_hash, '') = ''`, hash, id); err != nil {
		return "", err
	}
	var bound string
	if err := tx.QueryRow(`SELECT COALESCE(device_key_hash, '') FROM sessions WHERE id = ?`, id).Scan(&bound); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", ErrNotFound
		}
		return "", err
	}
	if err := tx.Commit(); err != nil {
		return "", err
	}
	return bound, nil
}

func (s *Store) DeleteSession(id string) error {
	_, err := s.db.Exec(`DELETE FROM sessions WHERE id = ?`, id)
	return err
}

// DeleteOtherSessions revokes every authorization except the trusted current
// session in one statement, so a storage failure cannot leave a partial result.
func (s *Store) DeleteOtherSessions(userID int64, keepID string) error {
	if keepID == "" {
		return errors.New("current session is required")
	}
	_, err := s.db.Exec(`DELETE FROM sessions WHERE user_id = ? AND id <> ?`, userID, keepID)
	return err
}

func (s *Store) SessionsOf(userID int64) ([]Session, error) {
	rows, err := s.db.Query(
		`SELECT id, user_id, device, device_key_hash, created_at, last_seen FROM sessions WHERE user_id = ? ORDER BY last_seen DESC`, userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []Session
	for rows.Next() {
		var session Session
		if err := rows.Scan(&session.ID, &session.UserID, &session.Device, &session.DeviceKeyHash, &session.CreatedAt, &session.LastSeen); err != nil {
			return nil, err
		}
		list = append(list, session)
	}
	return list, rows.Err()
}

func (s *Store) SetTotpPending(userID int64, secret string) error {
	_, err := s.db.Exec(`UPDATE users SET totp_pending = ? WHERE id = ?`, secret, userID)
	return err
}

func (s *Store) TotpPending(userID int64) (string, error) {
	var value sql.NullString
	err := s.db.QueryRow(`SELECT totp_pending FROM users WHERE id = ?`, userID).Scan(&value)
	return value.String, err
}

func (s *Store) EnableTotp(userID int64, secret, recovery string) error {
	_, err := s.db.Exec(`UPDATE users SET totp_secret = ?, totp_pending = NULL, totp_recovery = ? WHERE id = ?`, secret, recovery, userID)
	return err
}

// EnableTotpAtStep activates the pending secret and consumes the verification step atomically.
func (s *Store) EnableTotpAtStep(userID int64, secret, recovery string, step int64) error {
	result, err := s.db.Exec(`UPDATE users SET totp_secret = ?, totp_pending = NULL, totp_recovery = ?,
		totp_last_step = CASE WHEN totp_last_step < ? THEN ? ELSE totp_last_step END
		WHERE id = ? AND totp_pending = ?`, secret, recovery, step, step, userID, secret)
	if err != nil {
		return err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if changed == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) DisableTotp(userID int64) error {
	_, err := s.db.Exec(`UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_recovery = NULL WHERE id = ?`, userID)
	return err
}

func (s *Store) TotpRecovery(userID int64) (string, error) {
	var value sql.NullString
	err := s.db.QueryRow(`SELECT totp_recovery FROM users WHERE id = ?`, userID).Scan(&value)
	return value.String, err
}

// ConsumeTotpRecovery updates the recovery-code list only if it has not changed
// since it was read, preventing the same single-use code from passing in parallel.
func (s *Store) ConsumeTotpRecovery(userID int64, previous, updated string) (bool, error) {
	result, err := s.db.Exec(`UPDATE users SET totp_recovery = ? WHERE id = ? AND totp_recovery = ?`, updated, userID, previous)
	if err != nil {
		return false, err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return false, err
	}
	return changed > 0, nil
}

// UseTotpStep фиксирует успешный TOTP-шаг. Повторный код в том же окне
// уже не пройдёт — это защита от replay.
func (s *Store) UseTotpStep(userID, step int64) (bool, error) {
	result, err := s.db.Exec(`UPDATE users SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?`, step, userID, step)
	if err != nil {
		return false, err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return false, err
	}
	return changed > 0, nil
}

func (s *Store) UpdateProfile(userID int64, displayName, avatarColor, bio *string, bannerColor, nameColor *string) error {
	if displayName != nil {
		if _, err := s.db.Exec(`UPDATE users SET display_name = ? WHERE id = ?`, *displayName, userID); err != nil {
			return err
		}
	}
	if avatarColor != nil {
		if _, err := s.db.Exec(`UPDATE users SET avatar_color = ? WHERE id = ?`, *avatarColor, userID); err != nil {
			return err
		}
	}
	if bio != nil {
		if _, err := s.db.Exec(`UPDATE users SET bio = ? WHERE id = ?`, *bio, userID); err != nil {
			return err
		}
	}
	if bannerColor != nil {
		if _, err := s.db.Exec(`UPDATE users SET banner_color = ? WHERE id = ?`, nullIfEmpty(*bannerColor), userID); err != nil {
			return err
		}
	}
	if nameColor != nil {
		if _, err := s.db.Exec(`UPDATE users SET name_color = ? WHERE id = ?`, nullIfEmpty(*nameColor), userID); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) SetPublicKey(userID int64, key string) error {
	_, err := s.db.Exec(`UPDATE users SET public_key = ? WHERE id = ?`, nullIfEmpty(key), userID)
	return err
}

// SetGame — запущенная игра из детекта процессов клиента; nil очищает.
func (s *Store) SetGame(userID int64, game *string) error {
	if game == nil {
		_, err := s.db.Exec(`UPDATE users SET game = NULL WHERE id = ?`, userID)
		return err
	}
	_, err := s.db.Exec(`UPDATE users SET game = ? WHERE id = ?`, *game, userID)
	return err
}

// CreateUserWithEmail — регистрация по почте: логин придуман, почта подтверждена кодом.
func (s *Store) CreateUserWithEmail(username, passwordHash, displayName, avatarColor, email, emailShown string) (*User, error) {
	now := time.Now().UnixMilli()
	result, err := s.db.Exec(`
		INSERT INTO users (username, password_hash, display_name, avatar_color, created_at, email, email_shown)
		VALUES (?, ?, ?, ?, ?, ?, ?)`,
		username, passwordHash, displayName, avatarColor, now, nullIfEmpty(email), nullIfEmpty(emailShown))
	if err != nil {
		return nil, err
	}
	id, err := result.LastInsertId()
	if err != nil {
		return nil, err
	}
	return s.UserByID(id)
}

// ChangeEmail commits the first password together with the verified address.
// A concurrent change of address, credentials or session invalidates this request.
func (s *Store) ChangeEmail(user *User, sessionID, email, firstPasswordHash string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := checkCurrentCredentials(tx, user, sessionID); err != nil {
		return err
	}
	hash := user.PasswordHash
	if firstPasswordHash != "" {
		if hash != "" || email == "" {
			return ErrCredentialsChanged
		}
		hash = firstPasswordHash
	}
	result, err := tx.Exec(`UPDATE users SET email = ?, email_shown = ?, password_hash = ?
		WHERE id = ? AND coalesce(email, '') = ?`, nullIfEmpty(email), nullIfEmpty(email), hash, user.ID, user.Email)
	if err != nil {
		return err
	}
	if changed, err := result.RowsAffected(); err != nil {
		return err
	} else if changed != 1 {
		return ErrCredentialsChanged
	}
	return tx.Commit()
}

// ResetPasswordAndRevokeSessions changes the password and invalidates all
// existing sessions atomically, so a reset cannot succeed while old sessions survive.
func (s *Store) ResetPasswordAndRevokeSessions(userID int64, hash string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := resetPasswordTx(tx, userID, hash); err != nil {
		return err
	}
	return tx.Commit()
}

// ResetPasswordAndRevokeSessionsWithTotpStep atomically consumes TOTP and revokes all sessions.
func (s *Store) ResetPasswordAndRevokeSessionsWithTotpStep(userID int64, hash string, step int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := resetPasswordTx(tx, userID, hash); err != nil {
		return err
	}
	result, err := tx.Exec(`UPDATE users SET totp_last_step = ? WHERE id = ? AND totp_secret IS NOT NULL AND totp_last_step < ?`, step, userID, step)
	if err != nil {
		return err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if changed != 1 {
		return ErrTotpStepAlreadyUsed
	}
	return tx.Commit()
}

func checkCurrentCredentials(tx *sql.Tx, user *User, currentSessionID string) error {
	var previous, publicKey, totp string
	err := tx.QueryRow(`SELECT password_hash, coalesce(public_key,''), coalesce(totp_secret,'') FROM users
    WHERE id = ? AND coalesce(banned_at,0)=0 AND coalesce(suspended_at,0)=0 AND coalesce(deleted_at,0)=0
    AND EXISTS (SELECT 1 FROM sessions WHERE id = ? AND user_id = users.id)`, user.ID, currentSessionID).Scan(&previous, &publicKey, &totp)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if previous != user.PasswordHash || publicKey != user.PublicKey || totp != user.TotpSecret {
		return ErrCredentialsChanged
	}
	return nil
}

// ChangePasswordAndRevokeOtherSessions keeps the authenticated device alive,
// while making the password change and revoking every other session atomic.
func (s *Store) ChangePasswordAndRevokeOtherSessions(user *User, currentSessionID, hash string, backup *KeyBackup) error {
	userID := user.ID
	if userID <= 0 || strings.TrimSpace(currentSessionID) == "" {
		return fmt.Errorf("current session is required")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := checkCurrentCredentials(tx, user, currentSessionID); err != nil {
		return err
	}
	previous := user.PasswordHash
	if backup != nil {
		if user.PublicKey == "" {
			return ErrPublicKeyChanged
		}
		if err := putKeyBackup(tx, userID, *backup); err != nil {
			return err
		}
	} else if err := markBackupForRewrap(tx, userID); err != nil {
		// Pre-4.0 clients upload a new backup in a separate request.
		return err
	}
	if previous != "" {
		if _, err := tx.Exec(`INSERT INTO password_history (user_id, password_hash, changed_at) VALUES (?, ?, ?)`, userID, previous, time.Now().Unix()); err != nil {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM password_history WHERE user_id = ? AND id NOT IN (SELECT id FROM password_history WHERE user_id = ? ORDER BY id DESC LIMIT 5)`, userID, userID); err != nil {
			return err
		}
	}
	result, err := tx.Exec(`UPDATE users SET password_hash = ? WHERE id = ?`, hash, userID)
	if err != nil {
		return err
	}
	if changed, err := result.RowsAffected(); err != nil {
		return err
	} else if changed != 1 {
		return ErrNotFound
	}
	if _, err := tx.Exec(`DELETE FROM sessions WHERE user_id = ? AND id <> ?`, userID, currentSessionID); err != nil {
		return err
	}
	return tx.Commit()
}

func resetPasswordTx(tx *sql.Tx, userID int64, hash string) error {
	var previous string
	if err := tx.QueryRow(`SELECT password_hash FROM users WHERE id = ?`, userID).Scan(&previous); err != nil {
		return err
	}
	if previous != "" {
		if _, err := tx.Exec(`INSERT INTO password_history (user_id, password_hash, changed_at) VALUES (?, ?, ?)`, userID, previous, time.Now().Unix()); err != nil {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM password_history WHERE user_id = ? AND id NOT IN (SELECT id FROM password_history WHERE user_id = ? ORDER BY id DESC LIMIT 5)`, userID, userID); err != nil {
			return err
		}
	}
	result, err := tx.Exec(`UPDATE users SET password_hash = ? WHERE id = ?`, hash, userID)
	if err != nil {
		return err
	}
	if changed, err := result.RowsAffected(); err != nil {
		return err
	} else if changed != 1 {
		return ErrNotFound
	}
	// Mail and phone resets cannot re-encrypt an existing backup.
	// Keep it intact until a device with the matching identity signs in.
	if err := markBackupForRewrap(tx, userID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM sessions WHERE user_id = ?`, userID); err != nil {
		return err
	}
	_, err = tx.Exec(`DELETE FROM admin_sessions WHERE user_id = ?`, userID)
	return err
}

// LinkIdentity checks the original session again after the provider round trip.
func (s *Store) LinkIdentity(user *User, sid, provider, providerUserID, email string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = checkCurrentCredentials(tx, user, sid); err != nil {
		return err
	}
	var linkedID string
	err = tx.QueryRow("SELECT provider_user_id FROM identities WHERE user_id = ? AND provider = ?", user.ID, provider).Scan(&linkedID)
	if err == nil && linkedID != providerUserID {
		return ErrIdentityTaken
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if err = addIdentityTx(tx, provider, providerUserID, user.ID, email); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) AddIdentity(provider, providerUserID string, userID int64, email string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := addIdentityTx(tx, provider, providerUserID, userID, email); err != nil {
		return err
	}
	return tx.Commit()
}

func addIdentityTx(tx *sql.Tx, provider, providerUserID string, userID int64, email string) error {
	var currentUserID int64
	err := tx.QueryRow(`SELECT user_id FROM identities WHERE provider = ? AND provider_user_id = ?`, provider, providerUserID).Scan(&currentUserID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if err == nil && currentUserID != userID {
		return ErrIdentityTaken
	}
	if _, err := tx.Exec(`DELETE FROM identities WHERE user_id = ? AND provider = ? AND provider_user_id <> ?`, userID, provider, providerUserID); err != nil {
		return err
	}
	_, err = tx.Exec(`INSERT INTO identities (provider, provider_user_id, user_id, email, created_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (provider, provider_user_id) DO UPDATE SET email = excluded.email
		WHERE identities.user_id = excluded.user_id`, provider, providerUserID, userID, email, time.Now().UnixMilli())
	return err
}

func (s *Store) FindIdentity(provider, providerUserID string) (int64, string, bool, error) {
	var userID int64
	var email string
	err := s.db.QueryRow(`SELECT user_id, COALESCE(email, '') FROM identities WHERE provider = ? AND provider_user_id = ?`, provider, providerUserID).
		Scan(&userID, &email)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return 0, "", false, nil
		}
		return 0, "", false, err
	}
	return userID, email, true, nil
}

func (s *Store) DeleteIdentity(userID int64, provider string) error {
	_, err := s.db.Exec(`DELETE FROM identities WHERE user_id = ? AND provider = ?`, userID, provider)
	return err
}

// SetPrivacy — настройки конфиденциальности, которые проверяет сервер, а не только клиент.
func (s *Store) SetPrivacy(userID int64, typing, read, game, requests bool, invitePolicy string) error {
	flag := func(value bool) int {
		if value {
			return 1
		}
		return 0
	}
	if invitePolicy != "friends" {
		invitePolicy = "all"
	}
	_, err := s.db.Exec(`
		UPDATE users SET privacy_typing = ?, privacy_read = ?, privacy_game = ?,
			friend_requests = ?, invite_policy = ? WHERE id = ?`,
		flag(typing), flag(read), flag(game), flag(requests), invitePolicy, userID)
	return err
}

func (s *Store) SetSessionIPHash(id, hash string) error {
	_, err := s.db.Exec(`UPDATE sessions SET ip_hash = ? WHERE id = ?`, hash, id)
	return err
}

func (s *Store) DeleteSessionsForUser(userID int64) error {
	_, err := s.db.Exec(`DELETE FROM sessions WHERE user_id = ?`, userID)
	return err
}

func (s *Store) DeleteOtherSessionsByDeviceKey(userID int64, deviceKeyHash, keepID string) error {
	if deviceKeyHash == "" {
		return nil
	}
	_, err := s.db.Exec(`DELETE FROM sessions WHERE user_id = ? AND device_key_hash = ? AND id <> ?`, userID, deviceKeyHash, keepID)
	return err
}
