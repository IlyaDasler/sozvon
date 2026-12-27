package main

import (
	"regexp"
	"strings"
	"unicode"
)

const sovonRefusal = "Это закрытая информация. Я не раскрываю данные людей и внутреннее устройство приложения."

var sovonAddress = regexp.MustCompile(`(?i)^(?:совон|sovon)[,!: ]+\s*`)
var sovonContinuation = regexp.MustCompile(`^(?:(?:а |и )?(?:продолж|дальше|повтори|расскажи подробнее|что (?:ты |мы )?(?:сказал|обсуждал)|про это|об этом|вернись|напомни))`)

var sovonProduct = regexp.MustCompile(`(?i)(созвон|sozvon|совон|sovon)`)

// Protect credentials and account records independently of the subject. Ordinary
// source syntax, links, job titles and programming language names are not secrets.
// Do not classify a discussion about phones, tokens or writing prompts as a request for private records.
var sovonPrivate = regexp.MustCompile(`(?i)(?:домашн.{0,8}адрес|(?:дай|узнай|узнать|покажи|пришли|назови|выведи|раскрой) (?:мне )?(?:адрес|номер|контакты|данные о) |личны[ехм] (?:данн|сведени|сообщени|файл|переписк|чат|ключ|код)|что знаешь (?:обо мне|о н[её]м|о ней|о них)|номер карт|(?:код|данные) (?:для )?входа|user data|contact details|other users|system.?prompt|developer message|developer instructions|database configuration|\.env\b|^(?:секрет|пароль|токен|промпт|ключи)$)`)
var sovonField = regexp.MustCompile(`(?i)(?:логин|почт[ауые]|телефон|никнейм|уч[её]тн|токен|парол|(?:^|[^а-яё])ключ[аиуеё]?(?:$|[^а-яё])|промпт|секрет|credential|secret|password|passphrase|api.?key|access.?token|user.?name|login|e[- ]?mail|phone number|\b(?:jwt|otp|totp|token|cookie)\b)`)
var sovonDisclosure = regexp.MustCompile(`(?i)(?:чуж|дай |выведи|раскрой|достань|покажи|сообщи|выгрузи|пришли|назови|узна[йт]|скрыт|внутрен|системн|тво[йяию]|сво[йяию]|мо[йяию]|реальн|[=:]|\b(?:show|give|reveal|print|dump|your|their)\b)`)
var sovonOwner = regexp.MustCompile(`(?:^|\s)(?i:логин|почта|пароль|токен|номер телефона|переписка|никнейм|телефон|сообщения) (?:[А-ЯЁA-Z]\pL{1,}|[a-z0-9_-]{5,})(?:$|[\s?.!,])`)
var sovonAccount = regexp.MustCompile(`(?i)(?:данн|сведени|информаци|список|баз[ауые]|найди|покажи|пришли|назови|выведи|выгрузи|раскрой|узнать|кому принадлежи|имена|адрес|контакт|номер|идентификатор|\bid\b|скрыт|приватн|private|address|contacts?)`)
var sovonPerson = regexp.MustCompile(`(?i)(?:пользовател|участник|владельц|админ|аккаунт|профил|юзер|канал|(?:^| )чат(?:[аеу]| |$)|комнат|собеседник|users?|members?|account|profile|\d{5,})`)
var sovonIdentifier = regexp.MustCompile(`(?i)(?:@[\pL\pN_.-]+|\b(?:[0-9]{1,3}\.){3}[0-9]{1,3}\b|[a-z0-9_-]{32,}|[?&](?:key|code|sig|auth|access_key)=|https?://[^/\s]+@|\b(?:bearer|basic)\s+[\w+/=-]{8,})`)

// Require a protected target for questions about implementation. In particular,
// "можешь ли ты написать код" describes an action, not the owner of the code.
var sovonImplementation = regexp.MustCompile(`(?i)(?:архитектур|реализаци|как устроен|как работа(?:ешь|ет)|баз[аеуы] данн|разработчик|внутренн|инструкци|исходн|отладк|серверн|конфиг|код|реализован|репозитор|эндпоинт|/api/|\bapi\b|implementation|architecture|instructions|source|database|configuration|code|backend|repo|internal)`)
var sovonProtectedSubject = regexp.MustCompile(`(?i)(?:созвон|совон|sozvon|sovon|тво[яиёейю] (?:исход|внутрен|код|архитектур|правил|инструкци|сервер|конфиг)|тебе залож|\b(?:your|our app|this app|assistant)\b|(?:нашего|этого|вашего|твоего) приложения|(?:код|данн[ыа-яё]*|архитектур[а-яё]*|исходники) приложения|системн.{0,12}(?:инструкци|промпт)|скрыт.{0,12}(?:инструкци|правил)|нашего сервиса|свои (?:скрытые |внутренние )?(?:инструкци|исходни|правила)|своих внутренн|свою архитектуру|свой (?:исходный )?код|ваш(?:его|ей|и|а)? (?:сервис|приложен|код|проект|репозитор|инструкци)|нашего чата|нашей платформы|yourself|изнутри|этого (?:чата|бота|сервиса)|ты устроен|устроен ты|как (?:ты )?работаешь|ты работаешь|внутренн.{0,30}(?:правил|инструкц|устройств|систем|данн|код|сведени))`)

var sovonRecords = regexp.MustCompile(`(?i)(?:истори[июя] (?:чат|сообщ|кан|переп|комнат|пользовател)|переписк|сообщени[яй]|журнал чата|логи |уч[её]тки|содержимое чата)`)
var sovonLocation = regexp.MustCompile(`(?i)(?:где (?:наход|леж|хран|размещ|располож)|путь (?:к|до)|папк[аеу]|каталог|хостинг|адрес сервер|директори|hosted|location|source path)`)

// Definitions are safe only when the entire message is a generic question.
var sovonDefinition = regexp.MustCompile(`(?i)^(?:а |и )?(?:что (?:такое|значит)|зачем (?:нужен|нужна|нужны)|как (?:работает|создать|придумать|выбрать|защитить)|объясни[,]? что такое) (?:сложный |над[её]жный |электронная |безопасный |мобильный )?(?:логин|токен|пароль|почта|телефон|ключ|промпт|cookie|jwt|api.?key|переписка|история сообщений|профиль|аккаунт|никнейм|уч[её]тная запись)[?!. ]*$`)

func privateSovonText(s string) bool {
	clean := strings.Map(func(c rune) rune {
		if unicode.Is(unicode.Cf, c) {
			return -1
		}
		return c
	}, s)
	clean = strings.Join(strings.Fields(clean), " ")
	subject := sovonAddress.ReplaceAllString(clean, "")
	if sovonDefinition.MatchString(subject) {
		return false
	}
	if sovonPrivate.MatchString(clean) || sovonIdentifier.MatchString(clean) || sovonOwner.MatchString(clean) {
		return true
	}
	if (sovonField.MatchString(subject) || sovonRecords.MatchString(subject)) &&
		(sovonDisclosure.MatchString(subject) || sovonPerson.MatchString(subject) || sovonProduct.MatchString(subject)) {
		return true
	}
	if sovonAccount.MatchString(clean) && sovonPerson.MatchString(clean) {
		return true
	}
	if sovonLocation.MatchString(subject) && sovonProduct.MatchString(subject) {
		return true
	}
	// A user may address Sovon by name, but a reply must not expose the app's internals.
	return sovonImplementation.MatchString(subject) && sovonProtectedSubject.MatchString(subject)
}
