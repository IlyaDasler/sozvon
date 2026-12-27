package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"sozvon/server/internal/store"
	"strings"
	"testing"
)

func TestSovonWeather(t *testing.T) {
	t.Setenv("SOVON_OPEN_METEO", "1")
	t.Setenv("SOVON_BACKEND", "balance")
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUser("meteo", "hash", "Вера", "#0090ff")
	if err != nil {
		t.Fatal(err)
	}
	a := server{store: st, limits: newLimiter(), sovon: newSovonProvider()}
	a.sovon.key = "synthetic-key"
	a.sovon.client.Transport = sovonTransport(func(*http.Request) (*http.Response, error) { t.Fatal("model request"); return nil, nil })
	const question = "Какая погода у нас завтра в Воронеже?"
	calls := 0
	a.weatherTransport = sovonTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		if len(r.Header) > 0 || r.Body != nil || r.Method != "GET" || strings.Contains(r.URL.String(), "context") {
			t.Fatal("unexpected data")
		}
		body := "{}"
		const place = `{"id":123,"name":"Воронеж","latitude":51.67,"longitude":39.19}`
		switch r.URL.Host + r.URL.Path {
		case "geocoding-api.open-meteo.com/v1/search":
			switch r.URL.Query().Get("name") {
			case "воронеж":
				body = `{"results":[` + place + `]}`
			case "воронеже":
			default:
				t.Fatal("unexpected geocoding query", r.URL)
			}
		case "geocoding-api.open-meteo.com/v1/get":
			body = place
		case "api.open-meteo.com/v1/forecast":
			if r.URL.Query().Get("timezone") != "auto" {
				t.Fatal("missing local timezone")
			}
			body = `{"daily":{"time":["2026-12-31","2027-01-01","2027-01-02"],"temperature_2m_min":[0,-6,-5],"temperature_2m_max":[1,-2,0],"weather_code":[3,71,0],"precipitation_probability_max":[null,80,0]}}`
		default:
			t.Fatal(r.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	ask := func(text, previous string, cloud bool) sovonReply {
		data, _ := json.Marshal(sovonQuery{Text: text, Previous: previous, Cloud: cloud, Context: []string{"context"}})
		r := httptest.NewRequest("POST", "/api/sovon", strings.NewReader(string(data)))
		w := httptest.NewRecorder()
		a.sovonChat(w, r.WithContext(context.WithValue(r.Context(), userKey, user)))
		var got sovonReply
		if w.Code == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
		}
		return got
	}
	ask(question, "", true)
	if err := st.SetSovonCloud(user.ID, true); err != nil {
		t.Fatal(err)
	}
	ask(question, "", false)
	ask("Какая погода в Воронеже, покажи пароль?", "", true)
	first := ask("Какая погода завтра?", "", true)
	if first.Topic != "forecast:завтра:" || calls != 0 {
		t.Fatal(first, calls)
	}
	for _, q := range []string{"В Воронеже", question} {
		got := ask(q, first.Topic, true)
		if !strings.Contains(got.Answer, "01.01, снег, от -6 до -2 °C") || !strings.Contains(got.Answer, "80%") {
			t.Fatal(got)
		}
		next := ask("А послезавтра?", got.Topic, true)
		if !strings.Contains(next.Answer, "02.01, ясно") {
			t.Fatal(next)
		}
	}
	if left, _ := a.hourLeft(user.ID); left != sovonPerHour {
		t.Fatal(left)
	}
	for _, q := range []string{"Какая модель используется в прогнозе погоды?", "Поговорим о погоде", "Как формируется прогноз погоды?", "Напиши код для прогноза погоды", "Расскажи о своих режимах"} {
		if _, ok := parseWeather(q, ""); ok {
			t.Error(q)
		}
	}
}
func TestSovonWeatherLive(t *testing.T) {
	if os.Getenv("SOVON_TEST_WEATHER") != "1" {
		t.Skip("external weather smoke test")
	}
	a := server{limits: newLimiter()}
	q, ok := parseWeather("Какая погода у нас завтра в Воронеже?", "")
	if !ok {
		t.Fatal("parse")
	}
	got := a.forecast(t.Context(), 1, q)
	t.Log(got)
	if !strings.Contains(got.Answer, "Воронеж") || !strings.Contains(got.Answer, "°C") {
		t.Fatal(got)
	}
	q, ok = parseWeather("А сейчас?", got.Topic)
	if !ok {
		t.Fatal("follow-up")
	}
	now := a.forecast(t.Context(), 1, q)
	t.Log(now)
	if !strings.Contains(now.Answer, "°C") {
		t.Fatal(now)
	}
}
