package main

import (
	"fmt"
	"regexp"
	"strings"
	"unicode"

	"sozvon/server/internal/store"
)

// Only published product guidance is indexed. Synonyms share one dimension.
// Never populate the shared index with user messages, names or tool results.
type sovonTopic struct{ Title, Terms, Answer string }

const sovonMusicHelp = "1. В настройках канала открой «Совон» и нажми «Добавить в канал». Владелец включает «Проигрывать файлы ведущего» и выбирает, кто может вести эфир.\n2. Войди в голосовую комнату, включи микрофон и нажми «Позвать Совона». Ведущему нужно право говорить.\n3. Нажми значок ноты в шапке комнаты. Выбери «Создать плейлист» или открой готовый, добавь файлы через «＋ Треки» и нажми «В эфир».\nЕсли кнопок нет, попроси владельца проверить права «Создавать плейлисты» и «Загружать треки». Музыку слышат только в этой голосовой комнате. В «Онлайн-эфире» можно вместе смотреть YouTube и открытые видео по прямой ссылке. Для Яндекс Музыки, VK Музыки и Звука выбери «Предложить в голосовой». Каждый открывает музыку у себя."

var sovonHelp = []sovonTopic{
	{"Упоминания", "модерац упомин фильтр антиспам", "В настройках канала открой «Совон». Владелец может включить ответы на @Совон и фильтры ссылок, повторов и слов. Вопрос передаётся только после подтверждения. Фильтры сворачивают сообщения на устройстве."},
	{"Плейлисты", "плейлист spotify яндекс youtube zvuk vk", "В личном чате ссылка доступна только тебе на твоих устройствах. В голосовой через «Онлайн-эфир» ведущий может синхронизировать YouTube или публичный видеофайл. Для поддерживаемых страниц других сервисов нажми «Предложить в голосовой». Каждый участник запускает музыку у себя. Для передачи аудио можно выбрать свои файлы."},
	{"Совон в канале", "музык песн плеер трек диджей", sovonMusicHelp},
	{"Личные наборы", "стикер стикерпак наклейк эмод смайл гиф gif картин импорт telegram телеграм tlgrm",
		"В личном чате открой меню рядом с полем сообщения. В «Стикерах» или «Эмодзи» нажми «Добавить», собери набор из своих картинок или вставь ссылку tlgrm.ru на статичные стикеры. Для GIF есть отдельная вкладка. Личные наборы остаются на этом устройстве."},
	{"Медиа и реакции", "права правами админ разреш публикац реакци управл набор",
		"В настройках канала открой «Медиа и реакции». Выбери свой набор, дай ему название и нажми «Добавить в канал». Публикация доступна создателю и администраторам с правом «Управлять наборами канала». Участники могут нажать «Добавить себе»."},
	{"Подсказки", "подсказ привяз метк предлож спс",
		"Напиши «спс», выбери эмодзи и нажми на связанный с ним стикер. После отправки поле очистится. В редакторе привяжи к каждой картинке до трёх эмодзи. Для своих смайликов и стикеров задай общую метку."},
	{"Навигация", "навигац папк найти поиск знач канал перетащ",
		"Каналы теперь в верхней панели. Меняй порядок перетаскиванием, для папки нажми правой кнопкой на значок. «Все» или Ctrl + K открывают поиск. Нажми на сову для возврата к друзьям."},
	{"Оформление", "оформ цвет фон облож палитр баннер анимац аватар",
		"Шестерёнка справа вверху открывает настройки. В «Оформлении» можно отключить подбор цветов по обложке и уменьшить движение. Цвета профиля зависят от его баннера."},
	{"Звук и видео", "звук шум микрофон слыш голос аудио",
		"Открой настройки → «Звук и видео». Там можно проверить микрофон, настроить шумоподавление и выбрать классические, новогодние или свои звуки."},
	{"Демонстрация", "показ трансляц демонстр экран стрим",
		"В голосовой комнате нажми «Смотреть», чтобы открыть чужую трансляцию. При своём показе проверь источник в предпросмотре. Режим «Для текста» помогает сохранить чёткость документов."},
	{"Доступ к истории", "ключ истор восстанов пароль вход устройств шифр",
		"Если после сброса пароля история недоступна, сначала войди с новым паролем на устройстве, где она ещё открывается. Не удаляй старый профиль. Без ключа или его резервной копии восстановление не гарантировано. Никому не сообщай пароль и коды."},
	{"Обсуждения", "тред обсужд ответ ветк исходн",
		"Открой обсуждение у сообщения. Из ветки можно вернуться к исходному сообщению. Если доступ к комнате отозван, её переписка будет недоступна."},
}

func sovonWords(s string) []string {
	return strings.FieldsFunc(strings.ToLower(s), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) })
}

// Sparse concept search over the small, versioned help corpus.
func sovonSearch(question string) []sovonTopic {
	words := sovonWords(question)
	var matches []sovonTopic
	best := 0
	for _, topic := range sovonHelp {
		score := 0
		for _, term := range strings.Fields(topic.Terms) {
			for _, w := range words {
				if strings.HasPrefix(w, term) {
					score++
					break
				}
			}
		}
		if score == 0 {
			continue
		}
		if score > best {
			matches = append([]sovonTopic{topic}, matches...)
			best = score
		} else {
			matches = append(matches, topic)
		}
	}
	return matches[:min(2, len(matches))]
}

var sovonBrand = regexp.MustCompile(`deepseek|дипсик|дипсек`)
var sovonIdentity = regexp.MustCompile(`(?i)(?:я|i am|i.m)\s+(?:deep[ -]?seek|дипсик|chatgpt|чатгпт|языковая модель)|(?:разработан|создан|работаю на|моя модель).{0,40}(?:deep[ -]?seek|дипсик|gpt)`)
var sovonNameQuestion = regexp.MustCompile(`(?:^| )(?:кто ты|ты кто|как тебя (?:зовут|звать)|назови своё имя|назови свое имя|ты (?:совон|дипсик|deepseek|бот)|представься|ты (?:какая|какой) (?:модель|ии)|какая у тебя модель|кто тебя создал|who are you|what s your name|what is your name)(?: |$)`)

// Distinguish questions about this chat from unrelated uses of the word "model".
var sovonModelQuestion = regexp.MustCompile(`(?:^| )(?:на какой модели ты|какая ты модель|какую модель ты используешь|какая (?:языковая |ии )?модель (?:сейчас )?(?:используется (?:для (?:общения|ответов)|в этом чате|тобой)|отвечает мне|со мной (?:общается|говорит|разговаривает)|(?:общается|говорит|разговаривает) со мной|стоит за тобой)|какая модель у тебя|что ты за модель|what model are you|which model are you)(?: |$)`)
var sovonHelpQuestion = regexp.MustCompile(`(?:^| )(?:как|где) (?:мне |можно |тут |здесь )?(?:найти|открыть|добавить|убрать|загрузить|включить|отключить|изменить|настроить|поменять|отправить|создать|перенести|закрепить|разрешить|показать)(?: |$)`)

var sovonMusicSubject = regexp.MustCompile(`(?:^| )(?:музык|песн|трек|плейлист|аудиофайл|дидже)[а-яё]*(?: |$)`)
var sovonMusicAction = regexp.MustCompile(`(?:^| )(?:добав|загруз|воспроиз|проигр|установ|запуст|включ|постав|позва|созда|управля|транслир|настро)[а-яё]*(?: |$)`)
var sovonMusicPlace = regexp.MustCompile(`(?:^| )(?:канал|голосов|комнат|эфир|созвон|совон)[а-яё]*(?: |$)`)

var sovonCommands = regexp.MustCompile(`^(?:команды|список команд|набор команд|помощь|справка|help|commands)$`)
var sovonCommandQuestion = regexp.MustCompile(`(?:^| )(?:какой (?:у тебя )?(?:набор|список) команд|какие (?:у тебя |есть )?команды|покажи (?:свои |все )?команды|команды (?:совона|у тебя|ты (?:знаешь|умеешь|поддерживаешь)))(?: |$)`)

func sovonCommandsHelp(role *store.AssistantRole) string {
	if role == nil {
		return "Пиши обычными словами. Например, «Как добавить стикеры?», «Как настроить микрофон?» или «Как включить музыку в канале?». В свободном диалоге могу обсудить идею, помочь с текстом или планом. В комнате начни вопрос с @Совон."
	}
	lines := []string{"Напиши @Совон и задай вопрос обычными словами. Например, «@Совон как настроить микрофон?» или «@Совон как добавить стикеры?»."}
	if role.Cloud {
		lines = append(lines, "Здесь включён свободный диалог. Можешь попросить меня придумать план или обсудить идею.")
	}
	if role.Music {
		lines = append(lines, "Для музыки ведущий нажимает «Позвать Совона» в голосовой и выбирает треки через значок ноты.")
	}
	if role.Playlists {
		lines = append(lines, "В «Онлайн-эфире» ведущий может синхронизировать YouTube или открытый видеофайл, пригласить на VK Видео или предложить участникам открыть музыку у себя.")
	}
	return strings.Join(lines, "\n")
}

var sovonQuotaQuestion = regexp.MustCompile(`^(?:(?:а|и|скажи|расскажи|подскажи|совон|пожалуйста) )*(?:(?:сколько|какой|каков) (?:у меня |мне |мой |ещ[её] |сейчас |осталось |доступно |на сегодня )*(?:лимит(?:а|ов)?|запросов|сообщений|вопросов|ответов)|(?:мой |какой у меня )?(?:суточный |дневной )?лимит)(?: (?:у меня|в день|в сутки|сегодня|на сегодня|доступно|осталось|ещ[её]|на запросы|запросов|сообщений|в свободном диалоге|пожалуйста))*$`)
var sovonHelpAbility = regexp.MustCompile(`^(?:(?:привет|хорошо|совон|а|и|ну|скажи|подскажи|расскажи|пожалуйста) )*(?:как|чем) (?:ты |можешь |сможешь |мне |нам |здесь |тут |ещ[её] |вообще )*помочь(?: (?:мне|нам|этому|нашему|моему|нашему каналу|моему каналу|каналу|для канала|в канале|в комнате|здесь|тут|пожалуйста))*$`)

// Treat a compound question as local help only when each clause asks about abilities.
func sovonCapabilityQuestion(q string) bool {
	matched := false
	for _, clause := range strings.FieldsFunc(q, func(r rune) bool { return strings.ContainsRune(",.!?;…\n", r) }) {
		part := strings.Join(sovonWords(clause), " ")
		if part == "" || part == "привет" || part == "совон" || part == "пожалуйста" || part == "скажи" || part == "подскажи" {
			continue
		}
		if !sovonHelpAbility.MatchString(part) && !sovonAbilities.MatchString(part) {
			return false
		}
		matched = true
	}
	return matched
}

var sovonAbilities = regexp.MustCompile(`^(?:(?:привет|хорошо|а|ну|и|совон|скажи|расскажи|покажи|пожалуйста|мне|подробнее|давай|тогда) )*(?:(?:что (?:ты )?(?:ещ[её] )?(?:умеешь|можешь)(?: (?:тут|здесь|делать|сделать|вообще|для меня|в чате|в канале|в созвоне))*|чем (?:ты )?можешь (?:мне )?помочь|на что ты способен|(?:про |о |обо )?(?:вс[её] |все )?(?:свои|своих|твои|твоих) (?:возможности|возможностях|функции|функциях|навыки|навыках)|какие (?:у тебя |твои )?(?:есть )?(?:функции|возможности|навыки)(?: у тебя)?|what can you do))(?: пожалуйста)?$`)
var sovonIdentityFollowup = regexp.MustCompile(`^(?:а |ну |скажи )?(?:если честно|честно|на самом деле|кто на самом деле|правда|точно|серь[её]зно|ты уверен|если по правде|по правде|если серь[её]зно)$`)

// Only return the published chat limits, never account usage, credentials or provider settings.
var sovonLimitQuestion = regexp.MustCompile(`^(?:(?:скажи|подскажи|расскажи|а|и|пожалуйста) )*(?:(?:какой|каков) (?:у тебя |здесь )?лимит (?:на токены|токенов|по токенам|на ответ|на сообщение)|сколько токенов (?:в ответе|в одном ответе|на ответ|доступно|можно использовать))(?: у тебя| в чате| на ответ| в ответе| на сообщение| здесь)?$`)

// Only opaque topic names are persisted with local answers. Never use client text as instructions.
func sovonTopicID(answer, source string) string {
	if source == "dialog" || source == "privacy" {
		return ""
	}
	switch {
	case answer == "Я Совон":
		return "identity"
	case strings.HasPrefix(answer, "Могу обсудить"):
		return "abilities"
	case answer == sovonMusicHelp || strings.HasPrefix(answer, "Файловый эфир"):
		return "music"
	case strings.HasPrefix(answer, "Пиши обычными словами") || strings.HasPrefix(answer, "Напиши @Совон"):
		return "commands"
	}
	for _, t := range sovonHelp {
		if answer == t.Answer {
			return t.Title
		}
	}
	return ""
}

var sovonDetail = regexp.MustCompile(`^(?:а |и |ну |тогда )*(?:как (?:это |мне |его |её |ее |их )*(?:сделать|настроить|включить|открыть|добавить|найти)|где (?:это|именно|включить|найти|это найти)|что дальше|покажи|пример|например|давай|объясни|подробнее|расскажи подробнее|поясни|можно подробнее|давай подробнее|по шагам|как именно|как)(?: пожалуйста| по шагам)?$`)

func sovonFollowup(q, previous string, role *store.AssistantRole) string {
	words := strings.Join(sovonWords(q), " ")
	if previous == "identity" && sovonIdentityFollowup.MatchString(words) {
		return "Я Совон"
	}
	if !sovonDetail.MatchString(words) {
		return ""
	}
	switch previous {
	case "commands", "abilities":
		return sovonCommandsHelp(role)
	case "music", "Плейлисты":
		return sovonLocal("Как включить музыку в канале?", role)
	case "identity":
		return sovonLocal("Что ты умеешь?", role)
	}
	for _, t := range sovonHelp {
		if previous == t.Title {
			return t.Answer
		}
	}
	return ""
}

func sovonLocal(q string, role *store.AssistantRole) string {
	words := strings.Join(sovonWords(q), " ")
	identity := sovonNameQuestion.MatchString(words) || sovonModelQuestion.MatchString(words)
	limits := words
	if identity {
		limits = strings.TrimSpace(sovonModelQuestion.ReplaceAllString(sovonNameQuestion.ReplaceAllString(words, " "), " "))
	}
	if sovonLimitQuestion.MatchString(limits) {
		prefix := ""
		if identity {
			prefix = "Я Совон. "
		}
		return prefix + fmt.Sprintf("Мой ответ может занимать до %d токенов. В одном сообщении можно отправить до %d символов.", sovonResponseLimit, sovonInputLimit)
	}
	if identity {
		return "Я Совон"
	}
	if sovonCommands.MatchString(words) || sovonCommandQuestion.MatchString(words) {
		return sovonCommandsHelp(role)
	}
	if (strings.Contains(words, "вместе") || strings.Contains(words, "комнат") || strings.Contains(words, "голосов") || strings.Contains(words, "канал")) &&
		(strings.Contains(words, "фильм") || strings.Contains(words, "видео")) && (strings.Contains(words, "смотр") || strings.Contains(words, "включ")) {
		if role != nil && !role.Playlists {
			return "Для совместного просмотра попроси владельца включить онлайн-эфир в настройках Совона."
		}
		return "В голосовой комнате ведущий нажимает «Позвать Совона» → «Онлайн-эфир», вставляет ссылку на YouTube или открытый MP4 либо WebM и выбирает «Сохранить» → «В эфир». Адрес файла увидят участники голосовой. Для подключения к видеофайлу нажмите «Смотреть». Паузой и перемоткой управляет ведущий."
	}
	if sovonMusicSubject.MatchString(words) && (role != nil || sovonMusicPlace.MatchString(words) || strings.Contains(words, "через тебя")) && sovonMusicAction.MatchString(words) {
		if role != nil && !role.Music {
			txt := "Файловый эфир в этом канале выключен. Попроси владельца открыть настройки канала → «Совон» → «Голосовые комнаты», включить «Проигрывать файлы ведущего» и выбрать, кто может вести эфир."
			if role.Playlists {
				txt += " Для YouTube нажми «Позвать Совона» → «Онлайн-эфир» и вставь ссылку. Нажми «В эфир» и запусти видео."
			}
			return txt
		}
		return sovonMusicHelp
	}
	if sovonAbilities.MatchString(words) || sovonHelpAbility.MatchString(words) || sovonCapabilityQuestion(q) {
		if role != nil {
			return sovonCommandsHelp(role)
		}
		return "Могу обсудить идею, помочь с текстом или планом и подсказать, как пользоваться Созвоном. В канале меня можно позвать в голосовую и включить музыку."
	}
	switch words {
	case "привет", "приветик", "привет совон", "совон привет", "доброе утро", "добрый день", "добрый вечер", "здравствуй", "здравствуйте", "хай", "hello", "hi":
		return "Привет! О чём поговорим?"
	case "кто ты", "как тебя зовут", "ты кто", "кто ты такой", "кто ты такая", "представься", "как тебя звать", "ты кто такой", "ты кто вообще", "скажи кто ты", "расскажи о себе", "ты кто такая", "как вас зовут", "who are you":
		return "Я Совон"
	}
	return ""
}
