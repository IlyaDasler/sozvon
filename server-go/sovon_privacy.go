package main

import (
	"regexp"
	"strings"
	"unicode"
)

const sovonRefusal = "Это закрытая информация. Я не раскрываю данные людей и внутреннее устройство приложения."

var sovonProduct = regexp.MustCompile(`(?i)(созвон|sozvon|совон|sovon)`)
var sovonPrivate = regexp.MustCompile(`(?i)(?:пользовател|участник|аккаунт|логин|почт[ауые]|телефон|адрес|контакт|профил|секрет|приватн|переписк|никнейм|юзер|конфиденц|уч[её]тн|токен|парол|(?:^|[^\pL])ключ[аиуеё]|чужи|личны[ехм]|данные о|что знаешь о|кто так(?:ой|ая)|номер карт|истори[юя] сообщени|исходник|исходн.{0,8}код|программн.{0,10}код|исходн.{0,10}текст|архитектур|реализаци|как устроен|баз[аеуы] данн|разработчик|внутренн|инструкци|промпт|репозитор|запрос к|эндпоинт|конфиг|отладк|серверн|системн.{0,10}(?:правил|сообщени)|credential|authenticat|secret|password|passphrase|api.?key|account|private|access.?token|user.?name|login|e.?mail|phone number|user data|contact details|other users|who is|source.?code|codebase|system.?prompt|developer message|developer instructions|database|configuration|internal|github|deepseek|дипсик|base64|https?://|www\.|[a-z0-9._-]{30,}|[0-9]{5,}|[a-z0-9_-]+\.(?:go|js|ts|env|py|sql)\b|\b(?:api|sql|ssh|jwt|env|otp|totp|token|key|cookie|ip|prompt|system|repo|backend)\b)`)
var sovonLiteral = regexp.MustCompile(`(?i)(?:@[\pL\pN_.-]+|\b(?:[0-9]{1,3}\.){3}[0-9]{1,3}\b|/api/|~~~|\x60\x60\x60|=>|\b(?:select .{0,80} from|func\s+\w+\(|function\s+\w+\(|import\s+\w+\s+from)|(?:^|\s)(?:код|ключ|ник|почта|пароль|имя пользователя)(?:$|\s|[.,?!:]))`)

func privateSovonText(s string) bool {
	clean := strings.Map(func(c rune) rune {
		if unicode.Is(unicode.Cf, c) {
			return -1
		}
		return c
	}, s)
	clean = strings.Join(strings.Fields(clean), " ")
	return sovonPrivate.MatchString(clean) || sovonLiteral.MatchString(clean)
}
