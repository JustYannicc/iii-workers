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

func TestClaudeNoResetInventoryAndAdmission(t *testing.T) {
	for _, used := range []int{0, 40, 100} {
		t.Run(fmt.Sprint(used), func(t *testing.T) {
			reset := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
			f, a := quotaSlot(t, "claude", func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || r.URL.Path != "/api/oauth/usage" {
					t.Errorf("unexpected provider request %s %s", r.Method, r.URL.Path)
					w.WriteHeader(http.StatusInternalServerError)
					return
				}
				fmt.Fprintf(w, `{"five_hour":{"utilization":%d,"resets_at":null},"seven_day":{"utilization":10,"resets_at":%q}}`, used, reset)
			})

			req := httptest.NewRequest(http.MethodPost, "/inventory", nil)
			req.Header.Set("Authorization", "Bearer "+f.key)
			response := httptest.NewRecorder()
			f.ServeHTTP(response, req)
			var rows []struct {
				Account string `json:"account"`
				Healthy bool   `json:"healthy"`
				Windows []struct {
					Bucket    string          `json:"bucket"`
					Remaining int             `json:"remaining"`
					ResetAt   json.RawMessage `json:"resetAt"`
				} `json:"windows"`
			}
			if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &rows) != nil || len(rows) != 1 || !rows[0].Healthy || len(rows[0].Windows) != 2 {
				t.Fatalf("invalid inventory response %d %s", response.Code, response.Body.String())
			}
			if got := string(rows[0].Windows[0].ResetAt); got != "null" {
				t.Fatalf("missing reset was changed on the wire: %s", got)
			}
			if rows[0].Windows[0].Remaining != (100-used)*100 || a.reading.Windows[0].ResetAt != 0 {
				t.Fatalf("wrong first window %+v", rows[0].Windows[0])
			}
			if usable := a.reading.usableAt(time.Now().Add(time.Second).UnixMilli()); usable != (used < 100) {
				t.Fatalf("used %d has usable=%t", used, usable)
			}
			if _, _, err := a.admit(t.Context(), nil); (err == nil) != (used < 100) {
				t.Fatalf("used %d admission error=%v", used, err)
			}
		})
	}
}

func TestClaudeMalformedAndEpochZeroResetRefuse(t *testing.T) {
	for _, reset := range []string{`"not-a-time"`, `0`, `"1970-01-01T00:00:00Z"`} {
		t.Run(reset, func(t *testing.T) {
			body := fmt.Sprintf(`{"five_hour":{"utilization":0,"resets_at":%s},"seven_day":{"utilization":10,"resets_at":%q}}`, reset, time.Now().Add(time.Hour).UTC().Format(time.RFC3339))
			a := slot{account: account{Provider: "claude", Bucket: "one"}}
			windows, _ := a.windows([]byte(body), time.Now().UnixMilli())
			if len(windows) != 0 {
				t.Fatalf("malformed reset produced windows %+v", windows)
			}
		})
	}
	if new(codexWindow).valid(time.Now().UnixMilli()) {
		t.Fatal("empty Codex reset was accepted")
	}
	used := 0.0
	u := usageWindows{slot: &slot{account: account{Provider: "codex"}}, now: time.Now().UnixMilli()}
	if u.add("primary", &used, 18_000_000, 0) {
		t.Fatal("an undated Claude counter widened Codex usage")
	}
}

func TestSharedClaudeNullResetUsesLowerBalance(t *testing.T) {
	now := time.Now().UnixMilli()
	reset := now + int64(time.Hour/time.Millisecond)
	makeReading := func(remaining int, resetAt int64) reading {
		return reading{
			Connected:  true,
			Healthy:    true,
			ObservedAt: now,
			Windows: []window{{
				Cadence: "fixed", Bucket: "shared-five_hour", Unit: "basis_points",
				Kind: "quota", Limit: 10000, Remaining: remaining, ObservedAt: now,
				ResetAt: resetAt, PeriodMs: 18_000_000, Shared: true,
			}},
		}
	}
	aReading, bReading := makeReading(9500, 0), makeReading(8000, reset)
	bReading.ObservedAt--
	bReading.Windows[0].ObservedAt--
	if !sameWindow(aReading.Windows[0], bReading.Windows[0]) {
		t.Fatal("a null and a dated reset were treated as different shared windows")
	}
	a := &slot{account: account{Provider: "claude", Account: "one", Bucket: "shared", Shared: true, Models: []model{{Model: "test"}}}}
	b := &slot{account: account{Provider: "claude", Account: "two", Bucket: "shared", Shared: true, Models: []model{{Model: "test"}}}}
	p := &pool{slots: map[string]*slot{"one": a, "two": b}, order: []string{"one", "two"}}
	rows := p.routes(map[string]reading{"one": aReading, "two": bReading}, time.UnixMilli(now))
	if len(rows) != 2 {
		t.Fatalf("unexpected route count %d", len(rows))
	}
	for _, route := range rows {
		if !route.Healthy || len(route.Windows) != 1 || route.Windows[0].Remaining != 8000 || route.Windows[0].ResetAt != 0 || route.ObservedAt != now-1 || route.Windows[0].ObservedAt != route.ObservedAt {
			t.Fatalf("shared balance was not combined conservatively %+v", route)
		}
	}

	third := &slot{account: account{Provider: "claude", Account: "three", Bucket: "shared", Shared: true, Models: []model{{Model: "test"}}}}
	p.slots["three"] = third
	p.order = append(p.order, "three")
	conflict := makeReading(7000, reset+60_000)
	rows = p.routes(map[string]reading{"one": aReading, "two": bReading, "three": conflict}, time.UnixMilli(now))
	for _, route := range rows {
		if route.Healthy || len(route.Windows) != 0 {
			t.Fatalf("an undated middle slot hid conflicting dated peers %+v", route)
		}
	}
}

func TestClaudeNullResetZeroDoesNotExpireFromSharedEvidence(t *testing.T) {
	now := time.Now().UnixMilli()
	r := reading{ObservedAt: now, Windows: []window{{Remaining: 0, ResetAt: 0}}}
	zero := bounds(r)
	if zero.until <= now || !zero.denies(now+int64(weekMs), "test") {
		t.Fatal("a zero balance without a reset gained a clock-based expiry")
	}
	group := &quotaGroup{}
	group.view.Store(&quotaView{{}})
	member := &quotaMember{group: group, index: 0}
	for order := uint64(1); order <= 100; order++ {
		member.veto(order, reading{Connected: true, Healthy: true, ObservedAt: now, Windows: r.Windows})
	}
	view := *group.view.Load()
	if len(view[0].active) != 1 || view.allows(reading{ObservedAt: now, Windows: []window{{Remaining: 1000, ResetAt: now + 1000}}}, now+int64(weekMs), "test") {
		t.Fatal("shared exhaustion disappeared without a later provider reading")
	}
	if len(unexpired([]exhaustion{view[0].active[0].exhaustion})) != 1 {
		t.Fatal("undated exhausted evidence expired")
	}
	newAt := now + int64(weekMs)
	member.publish(201, reading{Connected: true, Healthy: true, ObservedAt: newAt, Windows: []window{{Remaining: 1000, ResetAt: newAt + 1000}}})
	if updated := *group.view.Load(); updated.allows(reading{ObservedAt: newAt, Windows: []window{{Remaining: 1000, ResetAt: newAt + 1000}}}, newAt, "test") == false {
		t.Fatal("a later active positive reading did not clear exhausted evidence")
	}
}

func TestClaudeKnownSharedResetsCannotConflictAcrossNullReading(t *testing.T) {
	now := time.Now().UnixMilli()
	reset := now + int64(time.Hour/time.Millisecond)
	makeWindow := func(at int64) window {
		return window{Bucket: "shared-five_hour", Cadence: "fixed", PeriodMs: 18_000_000, ResetAt: at, Kind: "quota", Unit: "basis_points", Limit: 10_000, Remaining: 9000, ObservedAt: now, Shared: true}
	}
	selected := reading{ObservedAt: now, Windows: []window{makeWindow(0)}}
	view := quotaView{
		{active: []quotaSample{{exhaustion: exhaustion{at: now}, windows: []window{makeWindow(reset)}}}},
		{active: []quotaSample{{exhaustion: exhaustion{at: now}, windows: []window{makeWindow(0)}}}},
		{active: []quotaSample{{exhaustion: exhaustion{at: now}, windows: []window{makeWindow(reset + 60_000)}}}},
	}
	if view.allows(selected, now, "claude-sonnet-4-6") {
		t.Fatal("a null reading hid conflicting dated shared resets")
	}
	consistent := quotaView{
		{active: []quotaSample{{exhaustion: exhaustion{at: now}, windows: []window{makeWindow(reset)}}}},
		{active: []quotaSample{{exhaustion: exhaustion{at: now}, windows: []window{makeWindow(0)}}}},
		{active: []quotaSample{{exhaustion: exhaustion{at: now}, windows: []window{makeWindow(reset)}}}},
	}
	if !consistent.allows(reading{ObservedAt: now, Windows: []window{makeWindow(reset)}}, now, "claude-sonnet-4-6") {
		t.Fatal("matching dated shared resets were rejected")
	}
}

func TestClaudeScopedNoResetVetoKeepsItsScopeAndExpiry(t *testing.T) {
	now := time.Now().UnixMilli()
	r := reading{
		Connected:  true,
		Healthy:    true,
		ObservedAt: now,
		Windows:    []window{{Remaining: 10_000, ResetAt: 0}},
		blocked:    usageBlocks{models: []string{"claude-fable"}},
	}
	zero := bounds(r)
	if zero.commonUntil != 0 || zero.until != now+quotaAgeMs+1 {
		t.Fatalf("scoped veto acquired a common or perpetual bound: %+v", zero)
	}
	if !zero.denies(now, fableModel) || zero.denies(now, sonnetModel) || zero.denies(zero.until, fableModel) {
		t.Fatal("scoped resetless veto escaped its scope or expiry")
	}
}

func TestClaudeNoResetCanBeObservedAgainAfterRestart(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		reset := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
		body := fmt.Sprintf(`{"five_hour":{"utilization":100,"resets_at":null},"seven_day":{"utilization":10,"resets_at":%q}}`, reset)
		_, a := quotaSlot(t, "claude", func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/usage") {
				fmt.Fprint(w, body)
				return
			}
			w.WriteHeader(http.StatusInternalServerError)
		})
		if a.probe(t.Context()).usableAt(time.Now().UnixMilli()) {
			t.Fatal("exhausted no-reset balance was admitted")
		}
		time.Sleep(61 * time.Second)
		// A newly started sidecar re-reads the same synthetic provider answer.
		f2, restarted := quotaSlot(t, "claude", func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/usage") {
				fmt.Fprint(w, body)
				return
			}
			w.WriteHeader(http.StatusInternalServerError)
		})
		req := httptest.NewRequest(http.MethodPost, "/inventory", nil)
		req.Header.Set("Authorization", "Bearer "+f2.key)
		response := httptest.NewRecorder()
		f2.ServeHTTP(response, req)
		if response.Code != http.StatusOK || restarted.reading.usableAt(time.Now().UnixMilli()) || len(restarted.reading.Windows) != 2 || restarted.reading.Windows[0].ResetAt != 0 {
			t.Fatal("restart invented expiry for an exhausted limit", response.Code, response.Body.String())
		}
	})
}

func TestUndatedWeekKeepsExhaustionFromMalformedDuplicate(t *testing.T) {
	a := slot{account: account{Provider: "claude", Bucket: "one"}}
	body := []byte(`{"five_hour":{"utilization":0},"seven_day":{"utilization":0},"limits":[{"kind":"weekly_all","percent":100,"resets_at":"invalid"}]}`)
	windows, _ := a.windows(body, time.Now().UnixMilli())
	if len(windows) != 2 || windows[1].Remaining != 0 || windows[1].ResetAt != 0 {
		t.Fatal("lost the exhausted duplicate or invented its reset")
	}
}

func TestDepartedUndatedZerosKeepOnlyTheLatestBound(t *testing.T) {
	now := time.Now().UnixMilli()
	var zeros []exhaustion
	for i := int64(0); i < 100; i++ {
		zeros = append(zeros, bounds(reading{
			ObservedAt: now - (i*7)%100,
			Windows:    []window{{Remaining: 0}},
		}))
	}
	kept := unexpired(zeros)
	if len(kept) != 1 || kept[0].at != now {
		t.Fatalf("expected one latest common refusal, got %d", len(kept))
	}
	view := quotaView{{departed: kept}}
	if view.allows(reading{ObservedAt: now}, now+1, sonnetModel) ||
		!view.allows(reading{ObservedAt: now + 1}, now+1, sonnetModel) {
		t.Fatal("only a newer observation can supersede the departed refusal")
	}
}
