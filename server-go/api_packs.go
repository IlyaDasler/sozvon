package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"image"
	_ "image/gif"
	_ "image/png"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"sozvon/server/internal/store"
)

type packItem struct {
	Type string `json:"type"`
	Data []byte `json:"data"`
}
type packInput struct {
	Kind   string     `json:"kind"`
	Name   string     `json:"name"`
	Items  []packItem `json:"items"`
	Labels []string   `json:"labels,omitempty"`
}

// Read only the frame header. Decoding full animations here would multiply upload memory.
func webpDimensions(b []byte) (int, int) {
	if len(b) < 30 || string(b[:4]) != "RIFF" || string(b[8:12]) != "WEBP" || int(binary.LittleEndian.Uint32(b[4:])) != len(b)-8 || int(binary.LittleEndian.Uint32(b[16:])) > len(b)-20 {
		return 0, 0
	}
	switch string(b[12:16]) {
	case "VP8X":
		return 1 + int(binary.LittleEndian.Uint32(b[24:])&0xffffff), 1 + int(binary.LittleEndian.Uint32(b[26:])>>8)
	case "VP8L":
		if b[20] != 0x2f {
			return 0, 0
		}
		v := binary.LittleEndian.Uint32(b[21:])
		return 1 + int(v&0x3fff), 1 + int(v>>14&0x3fff)
	case "VP8 ":
		if string(b[23:26]) != "\x9d\x01\x2a" {
			return 0, 0
		}
		return int(binary.LittleEndian.Uint16(b[26:]) & 0x3fff), int(binary.LittleEndian.Uint16(b[28:]) & 0x3fff)
	}
	return 0, 0
}

// Labels follow the image order. Keep the index small enough for hub updates.
func (p *packInput) validLabels() bool {
	if len(p.Labels) == 0 {
		return true
	}
	if p.Kind == "gif" || len(p.Labels) != len(p.Items) {
		return false
	}
	for _, label := range p.Labels {
		if len(label) > 64 || strings.IndexFunc(label, func(r rune) bool {
			return !(unicode.IsSymbol(r) || r == 0x200d || r == 0xfe0f || r == 0x20e3 || r == ' ' || r == '#' || r == '*' || r >= '0' && r <= '9' || r == 0x203c || r == 0x2049 || r == 0x303d || r == 0x3030 || r >= 0xe0020 && r <= 0xe007f)
		}) >= 0 {
			return false
		}
	}
	return true
}

func (p *packInput) valid() bool {
	if !p.validLabels() {
		return false
	}
	p.Name = strings.TrimSpace(p.Name)
	if p.Name == "" || utf8.RuneCountInString(p.Name) > 80 || strings.IndexFunc(p.Name, unicode.IsControl) >= 0 || len(p.Items) == 0 || len(p.Items) > 120 {
		return false
	}
	maxBytes, side := 2<<20, 512
	if p.Kind == "gif" {
		maxBytes, side = 10<<20, 4096
	} else if p.Kind != "sticker" && p.Kind != "emoji" {
		return false
	}
	total := 0
	for _, item := range p.Items {
		total += len(item.Data)
		if len(item.Data) > maxBytes || total > 32<<20 || http.DetectContentType(item.Data) != item.Type {
			return false
		}
		var w, h int
		switch item.Type {
		case "image/webp":
			w, h = webpDimensions(item.Data)
		case "image/png", "image/gif":
			if p.Kind == "gif" && item.Type == "image/png" {
				return false
			}
			cfg, _, err := image.DecodeConfig(bytes.NewReader(item.Data))
			if err != nil {
				return false
			}
			w, h = cfg.Width, cfg.Height
		default:
			return false
		}
		if w < 1 || h < 1 || w > side || h > side {
			return false
		}
	}
	return true
}

func (a *server) hubPack(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(userKey).(*store.User)
	hub, err := parseInt64(chi.URLParam(r, "id"))
	if err != nil {
		fail(400, "Не указан канал").write(w)
		return
	}
	var id int64
	if r.Method != http.MethodPost {
		id, err = parseInt64(chi.URLParam(r, "pack"))
		if err != nil {
			fail(400, "Не указан набор").write(w)
			return
		}
	}
	if r.Method == http.MethodGet {
		data, err := a.store.ReadPack(hub, user.ID, id)
		if err != nil {
			fail(404, "Набор недоступен").write(w)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "private, no-store")
		_, _ = w.Write(data)
		return
	}
	ok, err := a.store.CanManagePacks(hub, user.ID)
	if err != nil || !ok {
		fail(403, "Нужны права на управление наборами").write(w)
		return
	}
	if !a.userLimit(user.ID, "hub-pack", 24, time.Minute) {
		fail(429, "Попробуйте чуть позже").write(w)
		return
	}
	if r.Method == http.MethodDelete {
		err = a.store.RemovePack(hub, user.ID, id)
	} else {
		var p packInput
		if decodeLimit(r, &p, 45<<20) != nil || !p.valid() {
			fail(400, "Проверьте название, формат и размеры картинок набора").write(w)
			return
		}
		data, _ := json.Marshal(p)
		err = a.store.PublishPack(hub, user.ID, store.HubPack{Kind: p.Kind, Name: p.Name, Count: len(p.Items), Labels: p.Labels}, data)
	}
	if errors.Is(err, store.ErrNotFound) {
		fail(409, "Набор недоступен, имя занято или достигнут лимит канала").write(w)
		return
	}
	if err != nil {
		fail(500, "Не удалось изменить наборы").write(w)
		return
	}
	a.broadcastHub(hub)
	if row := a.hubOr404(w, hub); row != nil {
		writeJSON(w, 200, a.hubJSON(row))
	}
}

func (a *server) mayEditHubRole(hub, user, role int64, perms *int64) bool {
	const protected = store.HubAdmin | store.ManagePacks | store.MusicRights
	if perms != nil && (*perms < 0 || *perms > 4095 || (*perms&(store.HubAdmin|store.ManagePacks)) == store.ManagePacks) {
		return false
	}
	if a.store.OwnsHub(hub, user) {
		return true
	}
	if perms != nil && *perms&protected != 0 {
		return false
	}
	if role == 0 {
		return true
	}
	row, err := a.store.HubRoleByID(hub, role)
	return err == nil && row.Perms&protected == 0
}
