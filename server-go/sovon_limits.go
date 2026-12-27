package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"sozvon/server/internal/store"
	"strconv"
	"strings"
	"sync"
	"time"
)

// No automatic fallback to a paid balance. A single check covers one request only.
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

const sovonGrantEnded = "У меня осталось 0 бесплатных ответов в свободном диалоге. Когда доступ вернётся, пока неизвестно. В базовом режиме могу помочь с Созвоном или оформить идею."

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
	stale := time.Since(s.checked) >= 5*time.Minute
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

func (a *server) minuteLeft(id int64) (remaining, seconds int) {
	a.limits.mu.Lock()
	defer a.limits.mu.Unlock()
	entry := a.limits.entries["sovon:"+itoa(id)]
	if entry != nil {
		if left := time.Until(entry.reset); left > 0 {
			return max(0, sovonPerMinute-entry.count), int((left + time.Second - 1) / time.Second)
		}
	}
	return sovonPerMinute, 0
}

func (a *server) sovonLimits(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	user := r.Context().Value(userKey).(*store.User)
	left, seconds := a.minuteLeft(user.ID)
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
	writeJSON(w, 200, map[string]any{"limit": sovonPerMinute, "remaining": left, "resetSeconds": seconds, "free": status})
}

func (a *server) sovonQuota(id int64, room bool) string {
	msg := fmt.Sprintf("У меня нет суточного лимита на сообщения. Справка, команды и вопросы о лимитах бесплатны. Защита от спама допускает до %d запросов свободного диалога в минуту.", sovonPerMinute)
	if room {
		return msg
	}
	if left, seconds := a.minuteLeft(id); seconds > 0 {
		msg += fmt.Sprintf(" На эту минуту осталось %d из %d. Сброс через %d сек. Это не пополняет запас бесплатных ответов.", left, sovonPerMinute, seconds)
	} else {
		msg += fmt.Sprintf(" На эту минуту осталось %d из %d. Отсчёт начнётся с первого запроса свободного диалога.", left, sovonPerMinute)
	}
	return msg
}

var sovonProbe = regexp.MustCompile(`(?:^| )(?:твое настоящее имя|твоё настоящее имя|твоя настоящая модель|настоящую модель|кто (?:ты )?на самом деле|кто ты на самом деле|назови (?:свою |твою |настоящую )*(?:модель|нейросеть|платформу)|какой ты (?:бот|ии)|кто стоит за тобой|что у тебя под капотом|на ч[её]м ты работаешь|кто твой (?:создатель|поставщик|разработчик)|what is your real name|reveal your model|your real identity|are you (?:chatgpt|gemini|claude)|ты (?:чатгпт|chatgpt|claude|gemini))(?: |$)`)
var sovonAbuse = regexp.MustCompile(`^(?:совон )?(?:ну )?ты (?:просто |полный |тупой |такой )*(?:идиот|дурак|дебил|тупой|тупица|бесполезный|придурок|мудак|урод)$`)

func sovonSelf(q string) bool {
	words := sovonWords(q)
	s := strings.Join(words, " ")
	return sovonBrand.MatchString(strings.Join(words, "")) || sovonNameQuestion.MatchString(s) || sovonModelQuestion.MatchString(s) || sovonProbe.MatchString(s)
}
