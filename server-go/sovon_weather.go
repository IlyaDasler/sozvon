package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// The preview can use the non-commercial endpoint. Production requires explicit opt-in.
var previewWeather bool

func weatherEnabled() bool {
	v, set := os.LookupEnv("SOVON_OPEN_METEO")
	return v == "1" || !set && previewWeather
}

type weatherRequest struct {
	city string
	id   string
	day  string
}

var weatherFollowup = regexp.MustCompile(`^(?:а |и )?(?:на )?(?:сейчас|сегодня|завтра|послезавтра)(?: в .+| во .+)?$`)
var weatherTopic = regexp.MustCompile(`^forecast:(сейчас|сегодня|завтра|послезавтра):([0-9]{0,10})$`)
var weatherDay = regexp.MustCompile(`(?:^| )(?:на )?(послезавтра|завтра|сегодня|сейчас)(?: |$)`)
var weatherSubject = regexp.MustCompile(`(?:^| )(?:(?:прогноз )?погод[ауы]|прогноз|сколько градусов|какая температура|будет ли дождь)(?: |$)`)
var weatherOther = regexp.MustCompile(`(?:^| )(?:как|кто|зачем|почему|модель|модели|код|программу|напиши|объясни|бывает|формируется|значит|история|вчера|неделю|месяц|выходные|спасибо|привет|ладно|давай|сделай|что|информация|работает)(?: |$)`)
var weatherLead = regexp.MustCompile(`^(?:(?:а|и|ну|совон|скажи|расскажи|подскажи|покажи|посмотри|узнай|какая|какую|какой|мне|нам|там|будет|ожидается|у нас|пожалуйста|в городе|в|во) )*`)
var weatherCity = regexp.MustCompile(`^[а-яёa-z]{2,24}(?:[ -][а-яёa-z]{2,24}){0,2}$`)

func parseWeather(text, previous string) (weatherRequest, bool) {
	var req weatherRequest
	prev := weatherTopic.FindStringSubmatch(previous)
	s := strings.ToLower(strings.TrimSpace(text))
	if strings.ContainsAny(s, "@:/=0123456789") {
		return req, false
	}
	s = strings.Join(strings.Fields(strings.NewReplacer(",", " ", "?", " ", "!", " ", ".", " ", "—", " ", "‑", "-").Replace(s)), " ")
	hasSubject := weatherSubject.MatchString(s)
	day := weatherDay.FindStringSubmatch(s)
	// A topic is not permission to send an arbitrary next message to geocoding.
	if !hasSubject && (prev == nil || day != nil && !weatherFollowup.MatchString(s)) {
		return req, false
	}
	if !hasSubject && day == nil && prev[2] != "" && !strings.HasPrefix(s, "а в ") && !strings.HasPrefix(s, "а во ") {
		return req, false
	}
	if weatherOther.MatchString(s) || strings.HasPrefix(s, "поговорим") {
		return req, false
	}
	req.day = "сегодня"
	if prev != nil {
		req.day, req.id = prev[1], prev[2]
	}
	if day != nil {
		req.day = day[1]
		s = strings.TrimSpace(weatherDay.ReplaceAllString(s, " "))
	}
	s = strings.TrimSpace(weatherSubject.ReplaceAllString(s, " "))
	s = strings.TrimSuffix(s, " пожалуйста")
	city := strings.TrimSpace(weatherLead.ReplaceAllString(s+" ", ""))
	if city != "" {
		if !weatherCity.MatchString(city) || privateSovonText(city) || strings.Contains(city, " и ") || strings.Contains(city, " или ") {
			return weatherRequest{}, false
		}
		req.city = city
		req.id = ""
	}
	return req, true
}

type weatherPlace struct {
	ID                  int64
	Name                string
	Country             string
	Latitude, Longitude *float64
}

func weatherGet(ctx context.Context, client *http.Client, endpoint string, params url.Values, out any) bool {
	req, err := http.NewRequestWithContext(ctx, "GET", endpoint+"?"+params.Encode(), nil)
	if err != nil {
		return false
	}
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	return resp.StatusCode == 200 && json.NewDecoder(io.LimitReader(resp.Body, 65536)).Decode(out) == nil
}

func weatherNames(city string) []string {
	// Try the spelling as entered first, then common Russian prepositional endings.
	names := []string{city}
	if strings.HasSuffix(city, "е") {
		stem := strings.TrimSuffix(city, "е")
		for _, ending := range []string{"", "а", "я"} {
			names = append(names, stem+ending)
		}
	}
	if strings.HasSuffix(city, "ом") {
		names = append(names, strings.TrimSuffix(city, "ом")+"ий")
	}
	if strings.HasSuffix(city, "ии") {
		names = append(names, strings.TrimSuffix(city, "ии")+"ия")
	}
	return names
}

func weatherLocation(ctx context.Context, client *http.Client, q weatherRequest) (weatherPlace, bool) {
	const base = "https://geocoding-api.open-meteo.com/v1/"
	var place weatherPlace
	if q.id != "" {
		ok := weatherGet(ctx, client, base+"get", url.Values{"id": {q.id}, "language": {"ru"}}, &place)
		return place, ok && strconv.FormatInt(place.ID, 10) == q.id
	}
	for _, name := range weatherNames(q.city) {
		var out struct{ Results []weatherPlace }
		if !weatherGet(ctx, client, base+"search", url.Values{"name": {name}, "count": {"5"}, "language": {"ru"}}, &out) {
			return place, false
		}
		for _, loc := range out.Results {
			if strings.EqualFold(loc.Name, name) || strings.EqualFold(strings.ReplaceAll(loc.Name, "-", " "), name) {
				return loc, true
			}
		}
	}
	return place, true
}

type weatherReport struct {
	Current struct {
		Temperature *float64 `json:"temperature_2m"`
		Code        *int     `json:"weather_code"`
		Time        string
	}
	Daily struct {
		Time []string
		Min  []*float64 `json:"temperature_2m_min"`
		Max  []*float64 `json:"temperature_2m_max"`
		Code []*int     `json:"weather_code"`
		Rain []*int     `json:"precipitation_probability_max"`
	}
}

func condition(code *int) string {
	if code == nil {
		return ""
	}
	switch *code {
	case 0:
		return "ясно, "
	case 1, 2:
		return "переменная облачность, "
	case 3:
		return "пасмурно, "
	case 45, 48:
		return "туман, "
	case 51, 53, 55, 56, 57:
		return "морось, "
	case 61, 63, 65, 66, 67, 80, 81, 82:
		return "дождь, "
	case 71, 73, 75, 77, 85, 86:
		return "снег, "
	case 95, 96, 99:
		return "гроза, "
	}
	return ""
}

func (r weatherReport) format(day string) string {
	if day == "сейчас" {
		c := r.Current
		t, err := time.Parse("2006-01-02T15:04", c.Time)
		if err != nil || c.Temperature == nil {
			return ""
		}
		return fmt.Sprintf("Сейчас (%s по местному времени) %s%d °C.", t.Format("15:04"), condition(c.Code), int(math.Round(*c.Temperature)))
	}
	i := map[string]int{"сегодня": 0, "завтра": 1, "послезавтра": 2}[day]
	d := r.Daily
	if len(d.Time) <= i || len(d.Min) <= i || len(d.Max) <= i || d.Min[i] == nil || d.Max[i] == nil || *d.Min[i] > *d.Max[i] {
		return ""
	}
	date, err := time.Parse("2006-01-02", d.Time[i])
	if err != nil {
		return ""
	}
	sky := ""
	if len(d.Code) > i {
		sky = condition(d.Code[i])
	}
	low, high := int(math.Round(*d.Min[i])), int(math.Round(*d.Max[i]))
	temp := fmt.Sprintf("от %d до %d °C", low, high)
	if low == high {
		temp = fmt.Sprintf("около %d °C", low)
	}
	msg := fmt.Sprintf("%s, %s, %s%s.", []string{"Сегодня", "Завтра", "Послезавтра"}[i], date.Format("02.01"), sky, temp)
	if len(d.Rain) > i && d.Rain[i] != nil && *d.Rain[i] >= 0 && *d.Rain[i] <= 100 {
		msg += fmt.Sprintf(" Вероятность осадков до %d%%.", *d.Rain[i])
	}
	return msg
}

func (a *server) forecast(ctx context.Context, uid int64, q weatherRequest) sovonReply {
	reply := sovonReply{"Не удалось обновить прогноз. Попробуй чуть позже.", "weather", "forecast:" + q.day + ":" + q.id}
	if q.id == "" && q.city == "" {
		reply.Answer = "Для какого города посмотреть погоду?"
		return reply
	}
	if !a.userLimit(uid, "weather", 10, time.Minute) || !a.limits.allow("weather-all", 110, time.Minute) || !a.limits.allow("weather-hour", 950, time.Hour) || !a.limits.allow("weather-day", 1900, 24*time.Hour) {
		return reply
	}
	ctx, cancel := context.WithTimeout(ctx, 7*time.Second)
	defer cancel()
	client := &http.Client{Transport: a.weatherTransport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	loc, ok := weatherLocation(ctx, client, q)
	if !ok {
		return reply
	}
	if loc.ID == 0 {
		reply.Answer = "Не нашёл город. Напиши его название в именительном падеже, например «Воронеж»."
		return reply
	}
	if loc.Latitude == nil || loc.Longitude == nil || math.Abs(*loc.Latitude) > 90 || math.Abs(*loc.Longitude) > 180 || !weatherCity.MatchString(strings.ToLower(loc.Name)) {
		return reply
	}
	reply.Topic = "forecast:" + q.day + ":" + strconv.FormatInt(loc.ID, 10)
	var r weatherReport
	params := url.Values{"latitude": {fmt.Sprintf("%.4f", *loc.Latitude)}, "longitude": {fmt.Sprintf("%.4f", *loc.Longitude)}, "timezone": {"auto"}, "forecast_days": {"3"}, "current": {"temperature_2m,weather_code"}, "daily": {"weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max"}}
	if weatherGet(ctx, client, "https://api.open-meteo.com/v1/forecast", params, &r) {
		if msg := r.format(q.day); msg != "" {
			name := loc.Name
			if weatherCity.MatchString(strings.ToLower(loc.Country)) {
				name += ", " + loc.Country
			}
			reply.Answer = name + "\n" + msg + "\nИсточник — Open-Meteo (open-meteo.com)."
		}
	}
	return reply
}
