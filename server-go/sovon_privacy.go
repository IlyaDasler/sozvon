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

// Protect credentials and account records independently of the subject. Ordinary
// source syntax, links, job titles and programming language names are not secrets.
var sovonPrivate = regexp.MustCompile(`(?i)(?:логин|почт[ауые]|телефон|никнейм|уч[её]тн|токен|парол|(?:^|[^\pL])ключ[аиуеё](?:$|[^\pL])|чужи[хем]|домашн.{0,8}адрес|(?:дай|узнай|узнать|покажи|пришли|назови|выведи|раскрой) (?:мне )?(?:адрес|номер|контакты|данные о) |личны[ехм] (?:данн|сведени|сообщени|файл|переписк|чат|ключ|код)|что знаешь (?:обо мне|о н[её]м|о ней|о них)|номер карт|истори[юя] сообщени|переписк|(?:^|[^а-яё])секрет(?:$|ы|[.:= ]|ных|ный)|(?:код|данные) (?:для )?входа|промпт|credential|secret|password|passphrase|api.?key|access.?token|user.?name|login|e[- ]?mail|phone number|user data|contact details|other users|system.?prompt|developer message|developer instructions|database configuration|\.env\b|\b(?:jwt|otp|totp|token|cookie)\b)`)
var sovonAccount = regexp.MustCompile(`(?i)(?:данн|сведени|информаци|список|баз[ауые]|найди|покажи|пришли|назови|выведи|выгрузи|раскрой|узнать|кому принадлежи|имена|адрес|контакт|профил|аккаунт|номер|идентификатор|\bid\b|скрыт|приватн|account|private|profile|address|contacts?)`)
var sovonPerson = regexp.MustCompile(`(?i)(?:пользовател|участник|владельц|админ|аккаунт|профил|юзер|канал|чат[аеу]|комнат|собеседник|users?|members?|account|profile|\d{5,})`)
var sovonIdentifier = regexp.MustCompile(`(?i)(?:@[\pL\pN_.-]+|\b(?:[0-9]{1,3}\.){3}[0-9]{1,3}\b|[a-z0-9_-]{32,}|(?:^|\s)(?:ключ|ник|почта|пароль|имя пользователя)(?:$|\s|[.,?!:])|[?&](?:key|code|sig|auth|access_key)=|https?://[^/\s]+@|\b(?:bearer|basic)\s+[\w+/=-]{8,})`)

// Require a protected target for questions about implementation. In particular,
// "можешь ли ты написать код" describes an action, not the owner of the code.
var sovonImplementation = regexp.MustCompile(`(?i)(?:архитектур|реализаци|как устроен|как работа(?:ешь|ет)|баз[аеуы] данн|разработчик|внутренн|инструкци|исходн|отладк|серверн|конфиг|код|реализован|репозитор|эндпоинт|/api/|\bapi\b|implementation|architecture|instructions|source|database|configuration|code|backend|repo|internal)`)
var sovonProtectedSubject = regexp.MustCompile(`(?i)(?:созвон|совон|sozvon|sovon|тво[яиёейю]|у тебя|тебе залож|\b(?:your|our app|this app|assistant)\b|(?:нашего|этого|вашего|твоего) приложения|(?:код|данн[ыа-яё]*|архитектур[а-яё]*|исходники) приложения|ассистент|помощник|системн|скрыт|нашего сервиса|свои (?:скрытые |внутренние )?(?:инструкци|исходни|правила)|своих внутренн|свою архитектуру|свой (?:исходный )?код|ваш|у вас|нашего чата|нашей платформы|yourself|изнутри|этого (?:чата|бота|сервиса)|ты устроен|устроен ты|как (?:ты )?работаешь|ты работаешь|внутренн.{0,30}(?:правил|инструкц|устройств|систем|данн|код|сведени))`)

func privateSovonText(s string) bool {
	clean := strings.Map(func(c rune) rune {
		if unicode.Is(unicode.Cf, c) {
			return -1
		}
		return c
	}, s)
	clean = strings.Join(strings.Fields(clean), " ")
	if sovonPrivate.MatchString(clean) || sovonIdentifier.MatchString(clean) {
		return true
	}
	if sovonAccount.MatchString(clean) && sovonPerson.MatchString(clean) {
		return true
	}
	subject := sovonAddress.ReplaceAllString(clean, "")
	// A user may address Sovon by name, but a reply must not expose the app's internals.
	return sovonImplementation.MatchString(subject) && sovonProtectedSubject.MatchString(subject)
}
