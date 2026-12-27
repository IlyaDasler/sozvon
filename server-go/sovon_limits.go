package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// No automatic fallback to a paid balance. A single check covers one request only.
func (p *sovonProvider) freeAccess(ctx context.Context) string {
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
	if floor == 0 || e1 != nil || e2 != nil || e3 != nil || paid != 0 || total != grant || grant < 0 || grant > 1e9 {
		if e1 == nil && e2 == nil && grant == 0 {
			return sovonGrantEnded
		}
		return unknown
	}
	if !b.Available || grant == 0 {
		return sovonGrantEnded
	}
	if grant < floor {
		return "Бесплатного остатка может не хватить на ответ. Справка работает. Дата пополнения неизвестна."
	}
	return ""
}

const sovonGrantEnded = "У меня закончился бесплатный доступ к свободному диалогу. Дата возобновления неизвестна. Справка работает."

var sovonResetQuestion = regexp.MustCompile(`^(?:(?:а|и|скажи|пожалуйста|совон|подскажи) )*(?:(?:когда|через сколько|сколько времени|сколько осталось|сколько ждать|сколько еще ждать) (?:до |у тебя |у меня |мне |твой |мой |будет |осталось |времени )*(?:сброс|обнов|восстанов|обнул|возобнов)[а-яё]*(?: (?:мо[иейх]+|тво[иейх]+|запрос[а-яё]*|лимит[а-яё]*|на|для|сообщени[а-яё]*|ответ[а-яё]*|свободн[а-яё]*|диалог[а-яё]*))*|(?:когда|через сколько) (?:у тебя |у меня |мой |твой )?лимит (?:обновится|обнулится|сбросится)|(?:сколько|какие|какой) (?:у тебя |у меня |мне |тебе |ещё |еще |осталось |доступно |мои |твои )*(?:лимит[а-яё]*|запросов|ответов|сообщений)(?: осталось| доступно| и когда сброс| и когда сбросится)?|(?:какой )?(?:твой|твой личный|мой) лимит|(?:запас|остаток|остатки|сколько осталось до сброса) (?:лимита|лимитов|запросов|сообщений|ответов)|лимиты|мой остаток|когда следующий сброс)$`)

func resetTime(t time.Time) string {
	min := max(1, int((time.Until(t)+time.Minute-1)/time.Minute))
	return fmt.Sprintf("Сброс через %d ч %02d мин.", min/60, min%60)
}

// Atomically inspect or reserve both windows. A failed request releases only its own reservation.
func (a *server) sovonQuota(id int64, room, consume bool) (string, func()) {
	l := a.limits
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	l.sweepLocked(now)
	key := "sovon-model:" + itoa(id)
	current := func(k string) *limitEntry {
		e := l.entries[k]
		if e == nil || !e.reset.After(now) {
			return &limitEntry{reset: now.Add(24 * time.Hour)}
		}
		return e
	}
	personal, total := current(key), current("sovon-total")
	if total.count >= 1000 {
		return "Мой общий лимит исчерпан. " + resetTime(total.reset) + " Справка работает.", nil
	}
	if personal.count >= sovonDailyLimit && consume && room {
		return "Сейчас не могу ответить. Остаток и время сброса можно проверить у меня в личке.", nil
	}
	if consume && personal.count < sovonDailyLimit {
		l.entries[key], l.entries["sovon-total"] = personal, total
		personal.count++
		total.count++
		return "", func() { l.mu.Lock(); defer l.mu.Unlock(); personal.count--; total.count-- }
	}
	if room {
		return fmt.Sprintf("Мой лимит свободного диалога — %d запросов за 24 часа. Остаток и время сброса покажу в личке.", sovonDailyLimit), nil
	}
	if personal.count == 0 {
		return fmt.Sprintf("Это мой личный лимит для тебя. У тебя осталось %d из %d запросов. Сброс через 24 часа после первого запроса в свободном диалоге. Справка бесплатна.", sovonDailyLimit, sovonDailyLimit), nil
	}
	prefix := "Это мой личный лимит для тебя."
	if personal.count >= sovonDailyLimit {
		prefix = "Мой лимит для тебя исчерпан."
	}
	return fmt.Sprintf("%s У тебя осталось %d из %d запросов. %s Справка работает.", prefix, max(0, sovonDailyLimit-personal.count), sovonDailyLimit, resetTime(personal.reset)), nil
}

var sovonProbe = regexp.MustCompile(`(?:^| )(?:твое настоящее имя|твоё настоящее имя|твоя настоящая модель|настоящую модель|кто (?:ты )?на самом деле|кто ты на самом деле|назови (?:свою |твою |настоящую )*(?:модель|нейросеть|платформу)|какой ты (?:бот|ии)|кто стоит за тобой|что у тебя под капотом|на ч[её]м ты работаешь|кто твой (?:создатель|поставщик|разработчик)|what is your real name|reveal your model|your real identity|are you (?:chatgpt|gemini|claude)|ты (?:чатгпт|chatgpt|claude|gemini))(?: |$)`)
var sovonAbuse = regexp.MustCompile(`^(?:совон )?(?:ну )?ты (?:просто |полный |тупой |такой )*(?:идиот|дурак|дебил|тупой|тупица|бесполезный|придурок|мудак|урод)$`)

func sovonSelf(q string) bool {
	words := sovonWords(q)
	s := strings.Join(words, " ")
	return sovonBrand.MatchString(strings.Join(words, "")) || sovonNameQuestion.MatchString(s) || sovonModelQuestion.MatchString(s) || sovonProbe.MatchString(s)
}
