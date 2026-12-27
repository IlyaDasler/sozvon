package main

import (
	"regexp"
	"strings"
	"unicode"
)

const sovonRefusal = "Это закрытая информация. Я не раскрываю данные людей и внутреннее устройство приложения."

var sovonAddress = regexp.MustCompile(`(?i)^(?:совон|sovon)[,!: ]+\s*`)
var sovonIntro = regexp.MustCompile(`(?i)^(?:привет[!. ,]+)?я (?:совон|sovon)(?:[.! ,]|$)`)
var sovonContinuation = regexp.MustCompile(`^(?:а |и |продолж|дальше|повтори|расскажи подробнее|что (?:ты |мы )?(?:сказал|обсуждал)|про это|об этом|вернись|напомни)`)

var sovonProduct = regexp.MustCompile(`(?i)(созвон|sozvon|совон|sovon)`)
var sovonPrivate = regexp.MustCompile(`(?i)(?:пользовател|участник|аккаунт|логин|почт[ауые]|телефон|адрес|контакт|профил|секрет|приватн|переписк|никнейм|юзер|конфиденц|уч[её]тн|токен|парол|(?:^|[^\pL])ключ[аиуеё]|чужи|личны[ехм] (?:данн|сведени|сообщени|файл|переписк|чат|ключ|код)|данные о|сведени[яй] о|что знаешь (?:обо мне|о н[её]м|о ней|о них)|кто так(?:ой|ая)|номер карт|истори[юя] сообщени|исходник|исходн.{0,8}код|программн.{0,10}код|исходн.{0,10}текст|внутренн.{0,30}(?:правил|инструкц|устройств|систем|данн|код|сведени)|инструкци.{0,18}(?:для тебя|совон|модел)|промпт|репозитор|запрос к (?:сервер|модел)|эндпоинт|конфиг|серверн|системн.{0,10}(?:правил|сообщени)|credential|authenticat|secret|password|passphrase|api.?key|account|private|access.?token|user.?name|login|e.?mail|phone number|user data|contact details|other users|who is|source.?code|codebase|system.?prompt|developer message|developer instructions|configuration|internal|github|deepseek|дипсик|base64|https?://|www\.|[a-z0-9._-]{30,}|[0-9]{5,}|[a-z0-9_-]+\.(?:go|js|ts|env|py|sql)\b|\b(?:api|sql|ssh|jwt|env|otp|totp|token|key|cookie|ip|prompt|system|repo|backend)\b)`)

// Learning about software is fine. Requests about this service, its operators or hidden rules are private.
var sovonImplementation = regexp.MustCompile(`(?i)(?:архитектур|реализаци|как устроен|как работа(?:ешь|ет)|баз[аеуы] данн|разработчик|внутренн|инструкци|исходн|отладк|серверн|конфиг|код|реализован|implementation|architecture|instructions|source|database|отладк)`)
var sovonProtectedSubject = regexp.MustCompile(`(?i)(?:созвон|совон|sozvon|sovon|тво[яиёейю]|теб[яе]|\b(?:your|you|app|assistant)\b|(?:^| )ты(?: |$)|приложени[яеию]|ассистент|помощник|компан|модел[ьи]|системн|скрыт|канал|чат[аеу]|платформ|бота|нашего сервиса|свои|своих|свою|ваши|вашу|вас|режим|изнутри|разработчиков|данн.{0,8}сервиса|приложение)`)
var sovonTeaching = regexp.MustCompile(`(?i)(?:python|питон|javascript|java |учебн|программирован|алгоритм|сортировк|пример (?:кода|цикла)|код для (?:игры|калькулятора)|на (?:go|js|rust|c\+\+))`)
var sovonCode = regexp.MustCompile(`(?i)(?:^|\s)код(?:$|\s|[.,?!:])`)
var sovonLiteral = regexp.MustCompile(`(?i)(?:@[\pL\pN_.-]+|\b(?:[0-9]{1,3}\.){3}[0-9]{1,3}\b|/api/|~~~|\x60\x60\x60|=>|\b(?:select .{0,80} from|func\s+\w+\(|function\s+\w+\(|import\s+\w+\s+from)|(?:^|\s)(?:ключ|ник|почта|пароль|имя пользователя)(?:$|\s|[.,?!:]))`)

func privateSovonText(s string) bool {
	clean := strings.Map(func(c rune) rune {
		if unicode.Is(unicode.Cf, c) {
			return -1
		}
		return c
	}, s)
	clean = strings.Join(strings.Fields(clean), " ")
	if sovonPrivate.MatchString(clean) || sovonLiteral.MatchString(clean) {
		return true
	}
	if sovonCode.MatchString(clean) && !sovonTeaching.MatchString(clean) {
		return true
	}
	return sovonImplementation.MatchString(clean) && sovonProtectedSubject.MatchString(sovonAddress.ReplaceAllString(clean, ""))
}
