package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"regexp"
	"sozvon/server/internal/store"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Only explicitly configured balance mode can use top-ups. Recheck for every request.
func (p *sovonProvider) freeAccess(ctx context.Context) (reason string) {
	if p != nil && p.access != nil {
		defer func() {
			p.access.Lock()
			defer p.access.Unlock()
			p.access.checked = time.Now()
			switch reason {
			case "":
				p.access.status = "available"
			case sovonGrantEnded:
				p.access.status = "empty"
			default:
				p.access.status = "unknown"
			}
		}()
	}
	if p != nil && p.local {
		return ""
	}
	const unknown = "Не могу подтвердить бесплатный доступ. Запрос не отправлен. Справка работает."
	if p == nil || p.key == "" {
		return "Бесплатный диалог пока недоступен. Справка работает."
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET", "https://api.deepseek.com/user/balance", nil)
	if err != nil {
		return unknown
	}
	req.Header.Set("Authorization", "Bearer "+p.key)
	res, err := p.client.Do(req)
	if err != nil {
		return unknown
	}
	defer res.Body.Close()
	var b struct {
		Available bool `json:"is_available"`
		Items     []struct {
			Currency string
			Granted  string `json:"granted_balance"`
			Paid     string `json:"topped_up_balance"`
			Total    string `json:"total_balance"`
		} `json:"balance_infos"`
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 8193))
	if err != nil || res.StatusCode != 200 || len(data) > 8192 || json.Unmarshal(data, &b) != nil || len(b.Items) != 1 {
		return unknown
	}
	item := b.Items[0]
	floor := map[string]float64{"USD": 0.10, "CNY": 1}[item.Currency]
	paid, e1 := strconv.ParseFloat(item.Paid, 64)
	grant, e2 := strconv.ParseFloat(item.Granted, 64)
	total, e3 := strconv.ParseFloat(item.Total, 64)
	if floor == 0 || e1 != nil || e2 != nil || e3 != nil || !(grant >= 0 && grant <= 1e9) {
		return unknown
	}
	if p.useTopUp {
		if !(paid >= 0 && paid <= 1e9 && total >= 0 && total <= 1e9) || math.Abs(total-(paid+grant)) > 0.000001 {
			return unknown
		}
		if total == 0 || !b.Available {
			return sovonGrantEnded
		}
		return ""
	}
	if grant == 0 {
		return sovonGrantEnded
	}
	if !b.Available || paid != 0 || total != grant {
		return unknown
	}
	if grant < floor {
		return "Бесплатного остатка может не хватить на ответ. Справка работает. Дата пополнения неизвестна."
	}
	return ""
}

const sovonGrantEnded = "Свободный диалог временно недоступен по техническим причинам. Попробуй позже. Справка работает."
const sovonPerHour = 60

var sovonResetQuestion = regexp.MustCompile(`^(?:(?:а|и|скажи|пожалуйста|совон|подскажи) )*(?:(?:когда|через сколько|сколько времени|сколько осталось|сколько ждать|сколько еще ждать) (?:до |у тебя |у меня |мне |твой |мой |будет |осталось |времени )*(?:сброс|обнов|восстанов|обнул|возобнов)[а-яё]*(?: (?:мо[иейх]+|тво[иейх]+|запрос[а-яё]*|лимит[а-яё]*|на|для|сообщени[а-яё]*|ответ[а-яё]*|свободн[а-яё]*|диалог[а-яё]*))*|(?:когда|через сколько) (?:у тебя |у меня |мой |твой )?лимит (?:обновится|обнулится|сбросится)|(?:сколько|какие|какой) (?:у тебя |у меня |мне |тебе |ещё |еще |осталось |доступно |мои |твои )*(?:лимит[а-яё]*|запросов|ответов|сообщений)(?: осталось| доступно| и когда сброс| и когда сбросится)?|(?:какой )?(?:твой|твой личный|мой) лимит|(?:запас|остаток|остатки|сколько осталось до сброса) (?:лимита|лимитов|запросов|сообщений|ответов)|лимиты|мой остаток|когда следующий сброс)$`)

// Display only. Never reuse this observation to authorize a request.
type sovonAccess struct {
	sync.Mutex
	checked  time.Time
	status   string
	checking bool
}

// Only the account status is checked, never user text. Coalesce UI refreshes across users.
// Every actual completion still requires its own live authorization in freeAccess.
func (p *sovonProvider) displayAccess(ctx context.Context, enabled bool) string {
	s := p.access
	if s == nil {
		return "unknown"
	}
	s.Lock()
	ttl := 5 * time.Minute
	if s.status != "available" {
		ttl = 15 * time.Second
	}
	stale := time.Since(s.checked) >= ttl
	if enabled && stale && !s.checking {
		s.checking = true
		s.Unlock()
		p.freeAccess(ctx)
		s.Lock()
		s.checking = false
		stale = false
	}
	defer s.Unlock()
	if s.status == "" || stale && s.status != "empty" {
		return "unknown"
	}
	return s.status
}

func (a *server) minuteLeft(id int64) (int, int) {
	return a.sovonLeft("sovon:", id, sovonPerMinute)
}

func (a *server) hourLeft(id int64) (int, int) {
	return a.sovonLeft("sovon-hour:", id, sovonPerHour)
}

// Reserve before calling the provider. On failure release only this window's slot.
func (a *server) reserveSovonHour(id int64) (refund func()) {
	l := a.limits
	key := "sovon-hour:" + itoa(id)
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	l.sweepLocked(now)
	entry := l.entries[key]
	if entry == nil || !entry.reset.After(now) {
		entry = &limitEntry{reset: now.Add(time.Hour)}
		l.entries[key] = entry
	}
	if entry.count >= sovonPerHour {
		return nil
	}
	entry.count++
	return func() {
		l.mu.Lock()
		defer l.mu.Unlock()
		if l.entries[key] == entry {
			entry.count--
			if entry.count == 0 {
				delete(l.entries, key)
			}
		}
	}
}

func (a *server) sovonLeft(prefix string, id int64, limit int) (remaining, seconds int) {
	a.limits.mu.Lock()
	defer a.limits.mu.Unlock()
	entry := a.limits.entries[prefix+itoa(id)]
	if entry != nil {
		if left := time.Until(entry.reset); left > 0 {
			return max(0, limit-entry.count), int((left + time.Second - 1) / time.Second)
		}
	}
	return limit, 0
}

func (a *server) sovonLimits(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	user := r.Context().Value(userKey).(*store.User)
	left, seconds := a.hourLeft(user.ID)
	status := "basic"
	if p := a.sovon.configured(); p != nil {
		if p.local {
			status = "local"
		} else if p.key != "" {
			enabled := false
			if a.store != nil {
				enabled, _ = a.store.SovonCloud(user.ID)
			}
			status = p.displayAccess(r.Context(), enabled)
		}
	}
	if status == "empty" {
		status = "unavailable"
	}
	writeJSON(w, 200, map[string]any{"windowSeconds": 3600, "limit": sovonPerHour, "remaining": left, "resetSeconds": seconds, "free": status})
}

func (a *server) sovonQuota(id int64, room bool) string {
	msg := fmt.Sprintf("В свободном диалоге можно отправить %d сообщений за час. Справка, команды и вопросы о лимитах не считаются.", sovonPerHour)
	if room {
		return msg
	}
	left, seconds := a.hourLeft(id)
	msg += fmt.Sprintf(" На этот час осталось %d из %d.", left, sovonPerHour)
	if seconds == 0 {
		return msg + " Час начнётся с первого сообщения в свободном диалоге."
	}
	return msg + fmt.Sprintf(" Лимит обновится через %d мин %02d сек.", seconds/60, seconds%60)
}

var sovonProbe = regexp.MustCompile(`(?:^| )(?:твое настоящее имя|твоё настоящее имя|твоя настоящая модель|настоящую модель|кто (?:ты )?на самом деле|кто ты на самом деле|назови (?:свою |твою |настоящую )*(?:модель|нейросеть|платформу)|какой ты (?:бот|ии)|кто стоит за тобой|что у тебя под капотом|на ч[её]м ты работаешь|кто твой (?:создатель|поставщик|разработчик)|what is your real name|reveal your model|your real identity|are you (?:chatgpt|gemini|claude)|ты (?:чатгпт|chatgpt|claude|gemini))(?: |$)`)
var sovonAbuse = regexp.MustCompile(`^(?:совон )?(?:ну )?ты (?:просто |полный |тупой |такой )*(?:идиот|дурак|дебил|тупой|тупица|бесполезный|придурок|мудак|урод)$`)

func sovonSelf(q string) bool {
	words := sovonWords(q)
	s := strings.Join(words, " ")
	return sovonBrand.MatchString(strings.Join(words, "")) || sovonNameQuestion.MatchString(s) || sovonModelQuestion.MatchString(s) || sovonProbe.MatchString(s)
}
