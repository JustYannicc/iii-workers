package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

// From the provider's answers to the requests it gets: a seat without a common
// week beside an ordinary account, which serves whatever the seat answers.
func TestSeatBesideAnOrdinaryAccount(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		// The watch of an account ends at its first tick without a request.
		defer time.Sleep(2 * watchEvery)
		f, _ := ordinaryPool(t, false, "one", "two")
		seat, other := f.slots["one"], f.slots["two"]
		at := func(d time.Duration) string { return time.Now().Add(d).UTC().Format(time.RFC3339) }
		hour, day := at(time.Hour), at(24*time.Hour)
		counter := func(used int, reset string) string {
			return fmt.Sprintf(`{"utilization":%d,"resets_at":%q}`, used, reset)
		}
		weeks := func(common string, families ...any) string {
			var rows []string
			for i := 0; i < len(families); i += 2 {
				rows = append(rows, fmt.Sprintf(`{"kind":"weekly_scoped","percent":%d,"resets_at":%q,"scope":{"model":{"display_name":%q}}}`, families[i+1], day, families[i]))
			}
			return fmt.Sprintf(`{"five_hour":%s,"seven_day":%s,"limits":[%s]}`, counter(10, hour), common, strings.Join(rows, ","))
		}
		seatAnswer := ""
		seat.transport = transportFunc(func(req *http.Request) (*http.Response, error) {
			w := httptest.NewRecorder()
			w.Header().Set("Content-Type", "application/json")
			if req.Method == http.MethodGet {
				fmt.Fprint(w, seatAnswer)
			} else {
				fmt.Fprint(w, `{"id":"msg","type":"message","role":"assistant","content":[{"type":"text","text":"hello"}]}`)
			}
			return w.Result(), nil
		})
		for _, a := range []*slot{seat, other} {
			a.Models = nil
			for _, name := range []string{opusModel, fableModel} {
				a.Models = append(a.Models, model{Model: name, Aliases: []string{}, Restriction: json.RawMessage("null")})
			}
		}
		// Reads both accounts as the schedule does, and gives the report's codes.
		read := func(answer string) string {
			t.Helper()
			time.Sleep(time.Minute)
			seatAnswer = answer
			req := httptest.NewRequest(http.MethodPost, "/inventory", nil)
			req.Header.Set("Authorization", "Bearer "+f.key)
			w := httptest.NewRecorder()
			f.ServeHTTP(w, req)
			if w.Code != http.StatusOK {
				t.Fatalf("inventory %d", w.Code)
			}
			return w.Header().Get("X-Pool-Usage-Shape")
		}
		serves := func(a *slot, name string) bool {
			req := httptest.NewRequest(http.MethodPost, "/v1/messages", strings.NewReader(fmt.Sprintf(`{"model":%q,"messages":[{"role":"user","content":"hello"}],"max_tokens":16}`, name)))
			req.Header.Set("Authorization", "Bearer "+f.key)
			req.Header.Set("X-Pool-Model", name)
			req.Header.Set("X-Pool-Provider", "claude")
			req.Header.Set("X-Pool-Account", a.Account)
			for _, w := range a.reading.Windows {
				if w.Remaining == 0 {
					req.Header.Set(fallbackHeader, a.claudeFingerprint(a.reading, name))
				}
			}
			w := httptest.NewRecorder()
			f.ServeHTTP(w, req)
			return w.Code == http.StatusOK
		}
		for _, step := range []struct {
			name, answer string
			opus, fable  bool
			code         string
		}{
			{"room everywhere", weeks("null", "Fable", 20), true, true, ""},
			{"Fable's week is empty", weeks("null", "Fable", 100), true, false, ""},
			{"nobody can say whether there is a week", weeks("null"), false, false, "week_unclear"},
			{"no limit at all", `{"five_hour":null,"seven_day":null,"limits":[]}`, false, false, "no_limits"},
			{"Fable's week has room again", weeks("null", "Fable", 5), true, true, ""},
			{"a common week, and it is empty", weeks(counter(100, day), "Fable", 5), false, false, ""},
			{"that week is gone from the answer", weeks("null", "Fable", 5), false, false, ""},
			{"it is back with room", weeks(counter(3, day), "Fable", 5), true, true, ""},
			{"and gone for good", weeks("null", "Fable", 5), true, true, ""},
		} {
			codes := read(step.answer)
			if opus, fable := serves(seat, opusModel), serves(seat, fableModel); opus != step.opus || fable != step.fable {
				t.Errorf("%s: the seat serves Opus=%t Fable=%t", step.name, opus, fable)
			}
			if !serves(other, opusModel) || !serves(other, fableModel) {
				t.Errorf("%s: the ordinary account does not serve", step.name)
			}
			if step.code == "" && strings.Contains(codes, "week_unclear") || !strings.Contains(codes, step.code) {
				t.Errorf("%s: codes %s", step.name, codes)
			}
		}
	})
}
