package main

import (
	"bytes"
	"github.com/go-chi/chi/v5"
	"io"
	"net/http"
	"path"
	"sozvon/server/internal/store"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

func (a *server) musicPermissions(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	hub, _ := parseInt64(chi.URLParam(r, "id"))
	member, _ := parseInt64(chi.URLParam(r, "userId"))
	var request struct {
		Perms *int64 `json:"perms"`
	}
	if hub <= 0 || member <= 0 || decodeLimit(r, &request, 1024) != nil || request.Perms == nil || a.store.SetMusicPermissions(hub, user.ID, member, *request.Perms) != nil {
		fail(403, "Проверь права и участника канала.").write(w)
		return
	}
	h := a.hubOr404(w, hub)
	if h == nil {
		return
	}
	a.broadcastHub(hub)
	writeJSON(w, 200, a.hubJSON(h))
}
func musicName(s string) bool {
	return utf8.ValidString(s) && strings.TrimSpace(s) != "" && utf8.RuneCountInString(s) <= 80 && !strings.ContainsAny(s, "\\/:@") && !strings.Contains(strings.ToLower(s), "www.") && strings.IndexFunc(s, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Cf, r) }) < 0
}
func trackType(name string, b []byte) string {
	if len(b) < 16 {
		return ""
	}
	switch strings.ToLower(path.Ext(name)) {
	case ".mp3":
		if string(b[:3]) == "ID3" || b[0] == 255 && b[1]&224 == 224 {
			return "audio/mpeg"
		}
	case ".wav":
		if string(b[:4]) == "RIFF" && string(b[8:12]) == "WAVE" {
			return "audio/wav"
		}
	case ".ogg":
		if string(b[:4]) == "OggS" {
			return "audio/ogg"
		}
	case ".m4a":
		if string(b[4:8]) == "ftyp" {
			return "audio/mp4"
		}
	}
	return ""
}
func (a *server) musicLibrary(w http.ResponseWriter, r *http.Request) {
	u := r.Context().Value(userKey).(*store.User)
	h, _ := parseInt64(chi.URLParam(r, "id"))
	l, _ := parseInt64(chi.URLParam(r, "list"))
	t, _ := parseInt64(chi.URLParam(r, "track"))
	if h <= 0 || chi.URLParam(r, "list") != "" && l <= 0 || chi.URLParam(r, "track") != "" && t <= 0 {
		fail(400, "Некорректный адрес.").write(w)
		return
	}
	var bit int64
	if r.Method == "POST" || (r.Method == "PUT" && l == 0) {
		bit = store.CreatePlaylists
		if l > 0 {
			bit = store.UploadTracks
		}
	}
	if !a.store.MusicAllowed(h, u.ID, bit) {
		fail(403, "Недостаточно прав для этого действия.").write(w)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	if !a.userLimit(u.ID, "music-library", 90, time.Minute) {
		fail(429, "Подожди минуту.").write(w)
		return
	}
	var err error
	switch {
	case r.Method == "PUT":
		var in struct {
			Name     string               `json:"name"`
			Revision *int64               `json:"revision"`
			Links    []store.PlaylistLink `json:"links"`
		}
		if decodeLimit(r, &in, 128<<10) != nil || in.Links == nil || (l > 0 && in.Revision == nil) ||
			(l == 0 && (!musicName(in.Name) || len(in.Links) == 0)) {
			fail(400, "Проверь список ссылок.").write(w)
			return
		}
		for i, link := range in.Links {
			music := strings.HasPrefix(link.Resource, "ya:") || strings.HasPrefix(link.Resource, "vk:") || strings.HasPrefix(link.Resource, "zv:")
			if !music || !publicResource.MatchString(link.Resource) ||
				(link.Label != "" && !musicName(link.Label)) {
				fail(400, "Нужна публичная музыкальная ссылка и название без ссылок до 80 символов.").write(w)
				return
			}
			in.Links[i].Label = strings.TrimSpace(link.Label)
		}
		if l == 0 {
			err = a.store.CreatePlaylistWithLinks(h, u.ID, strings.TrimSpace(in.Name), in.Links)
		} else {
			err = a.store.SavePlaylistLinks(h, u.ID, l, *in.Revision, in.Links)
			if err != nil {
				fail(409, "Список изменился или нет прав на редактирование. Обнови плейлисты.").write(w)
				return
			}
		}
	case r.Method == "GET" && t > 0:
		session := r.Context().Value(sessionKey).(*store.Session)
		room, _ := parseInt64(r.URL.Query().Get("room"))
		if room <= 0 || !a.canPlayMusic(u.ID, session.ID, h, room, false) {
			fail(403, "Войди в голосовую как ведущий.").write(w)
			return
		}
		mime, data, e := a.store.ReadMusic(h, u.ID, l, t)
		if e != nil {
			fail(404, "Трек недоступен.").write(w)
			return
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Disposition", "attachment")
		w.Header().Set("Content-Type", mime)
		_, _ = w.Write(data)
		return
	case r.Method == "POST" && l == 0:
		var in struct {
			Name string `json:"name"`
		}
		if decodeLimit(r, &in, 1024) != nil || !musicName(in.Name) {
			fail(400, "Укажи название без ссылок до 80 символов.").write(w)
			return
		}
		err = a.store.CreatePlaylist(h, u.ID, strings.TrimSpace(in.Name))
	case r.Method == "POST":
		// UTF-8 filename plus a NUL delimiter keeps names out of request URLs and logs.
		body, e := io.ReadAll(http.MaxBytesReader(w, r.Body, store.MaxTrackBytes+321))
		i := bytes.IndexByte(body, 0)
		if e != nil || i <= 0 || i > 320 || !musicName(string(body[:i])) || len(body)-i-1 > store.MaxTrackBytes {
			fail(400, "Проверь название и размер трека.").write(w)
			return
		}
		name, data := string(body[:i]), body[i+1:]
		mime := trackType(name, data)
		if mime == "" {
			fail(400, "Нужен файл MP3, WAV, OGG или M4A.").write(w)
			return
		}
		err = a.store.UploadTrack(h, u.ID, l, name, mime, data)
	case r.Method == "DELETE":
		err = a.store.DeleteMusic(h, u.ID, l, t)
	}
	if err != nil {
		fail(409, "Проверь права, уникальность названия и свободное место.").write(w)
		return
	}
	lists, err := a.store.MusicLists(h, u.ID)
	if err != nil {
		fail(500, "Не удалось открыть плейлисты.").write(w)
		return
	}
	writeJSON(w, 200, map[string]any{"lists": lists})
}
