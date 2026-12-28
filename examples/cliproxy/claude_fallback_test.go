package main

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/router-for-me/CLIProxyAPI/v8/internal/registry"
)

// Gateway holds its own list to the same file. Each mask says which reported
// windows bind the family, and a spelling nobody reviewed keeps all of them.
func TestClaudeFamilyTable(t *testing.T) {
	const file = "testdata/claude-models.json"
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	var families map[string][]string
	if err := json.Unmarshal(raw, &families); err != nil {
		t.Fatal(err)
	}
	masks := map[string]string{"opus": "1110110", "sonnet": "1101110", "fable": "1100111", "other": "1100110", "unknown": "1111111"}
	if len(families) != len(masks) {
		t.Fatal("unexpected families in", file)
	}
	var known []string
	reviewed := map[string]string{}
	for family, mask := range masks {
		models := families[family]
		if len(models) == 0 {
			t.Error("no models for", family)
		}
		if family != "unknown" {
			known = append(known, models...)
		}
		for _, model := range models {
			if family != "unknown" {
				reviewed[model] = family
			}
			for i, name := range []string{"five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet", "seven_day_oauth_apps", "seven_day_cowork", "seven_day_fable"} {
				if claudeBinds(model, name) != (mask[i] == '1') {
					t.Errorf("%s %s", model, name)
				}
			}
		}
	}
	if !maps.Equal(claudeFamilies, reviewed) {
		t.Error("claudeFamilies differs from", file)
	}
	// The embedded release decides which models exist.
	var catalog []string
	for _, m := range registry.GetClaudeModels() {
		catalog = append(catalog, m.ID)
	}
	slices.Sort(known)
	if len(slices.Compact(slices.Clone(known))) != len(known) {
		t.Error("a model is listed twice in", file)
	}
	for _, model := range catalog {
		if !slices.Contains(known, model) {
			t.Errorf("the embedded proxy knows %s: add it to its family in %s, claudeFamilies and claude-windows.ts", model, file)
		}
	}
	for _, model := range known {
		if !slices.Contains(catalog, model) {
			t.Errorf("the embedded proxy no longer knows %s", model)
		}
	}
}

func TestClaudeFallbackWire(t *testing.T) {
	const at int64 = 1800000000000
	const model = "claude-sonnet-4-6"
	a := &slot{account: account{Provider: "claude", Account: "a", Bucket: "a"}}
	reset := time.UnixMilli(at + 3600000).UTC().Format(time.RFC3339)
	body := fmt.Sprintf(`{"five_hour":{"utilization":10,"resets_at":%[1]q},"seven_day":{"utilization":10,"resets_at":%[1]q},"seven_day_opus":{"utilization":100,"resets_at":%[1]q}}`, reset)
	windows, _ := a.windows([]byte(body), at)
	r := reading{Healthy: true, Connected: true, ObservedAt: at, Windows: windows}
	const proof = "b2d052bd44b7440cf204341dc90234d224cf818f43b0673354f894248e6b08c2"
	if !a.fallbackMatches(r, at, model, proof) {
		t.Fatal("matching preflight refused")
	}
	undated := r
	undated.Windows, _ = a.windows([]byte(strings.ReplaceAll(body, fmt.Sprintf("%q", reset), "null")), at)
	const noClock = "d7c59abdb2afccd76faebc2f251176470f37d69078195bee9568fa34954b6ff3"
	if !a.fallbackMatches(undated, at, model, noClock) || a.fallbackMatches(undated, at, model, proof) || a.fallbackMatches(r, at, model, noClock) {
		t.Fatal("preflight did not bind the presence of a reset")
	}
	for _, value := range []string{"", proof[1:], proof + "a", strings.Repeat(proof, 128)} {
		if a.fallbackMatches(r, at, model, value) {
			t.Fatal("invalid preflight accepted")
		}
	}
	if a.fallbackMatches(r, at+60001, model, proof) || a.fallbackMatches(r, at, "claude-opus-4-6", proof) {
		t.Fatal("stale or wrong model")
	}
	a.Shared = true
	if a.fallbackMatches(r, at, model, proof) {
		t.Fatal("shared slot accepted")
	}
	a.Shared = false
	for _, name := range []string{"seven_day_sonnet", "seven_day_oauth_apps", "seven_day_cowork", "unknown"} {
		extra := r.Windows[1]
		extra.Bucket = "a-" + name
		extra.Remaining = 0
		changed := r
		changed.Windows = append(changed.Windows, extra)
		if a.fallbackMatches(changed, at, model, a.claudeFingerprint(changed, model)) {
			t.Fatal("matching fingerprint cannot excuse a second binding zero", name)
		}
	}
	r.Windows[0].Remaining = 1
	if a.fallbackMatches(r, at, model, proof) {
		t.Fatal("smaller positive balance")
	}
	r.Windows[0].Remaining = 9000
	extra := r.Windows[1]
	extra.Bucket = "a-seven_day_cowork"
	r.Windows = append(r.Windows, extra)
	if a.fallbackMatches(r, at, model, proof) {
		t.Fatal("unreserved product window")
	}
	withProduct := a.claudeFingerprint(r, model)
	r.Windows[3].Bucket = "a-seven_day_oauth_apps"
	if a.fallbackMatches(r, at, model, withProduct) {
		t.Fatal("substituted product window")
	}
	r.Windows = r.Windows[:3]
	if a.fallbackMatches(r, at, model, withProduct) {
		t.Fatal("missing product window")
	}
}

// The Gateway chooses a last resort by the same bound. A stricter one here
// would refuse the request after it was sent to this account.
func TestClaudeFallbackTakesAnAcceptedLateReset(t *testing.T) {
	const at int64 = 1800000000000
	const model = "claude-sonnet-4-6"
	a := &slot{account: account{Provider: "claude", Account: "a", Bucket: "a"}}
	body := func(late int64) []byte {
		return fmt.Appendf(nil, `{"five_hour":{"utilization":10,"resets_at":%q},"seven_day":{"utilization":10,"resets_at":%q},"seven_day_opus":{"utilization":100,"resets_at":null}}`,
			time.UnixMilli(at+sessionMs+late).UTC().Format(time.RFC3339Nano), time.UnixMilli(at+3600000).UTC().Format(time.RFC3339))
	}
	for late, want := range map[int64]bool{0: true, 1: true, resetLeadMs: true, resetLeadMs + 6000: false} {
		if windows, _ := a.windows(body(late), at); (len(windows) == 3) != want {
			t.Errorf("%d ms late: read %d windows", late, len(windows))
		}
		// Date the reading by hand, so this check meets every case itself.
		windows, _ := a.windows(body(0), at)
		for i := range windows {
			if windows[i].Bucket == "a-five_hour" {
				windows[i].ResetAt += late
			}
		}
		r := reading{Healthy: true, Connected: true, ObservedAt: at, Windows: windows}
		if a.fallbackMatches(r, at, model, a.claudeFingerprint(r, model)) != want {
			t.Errorf("%d ms late: accepted=%t", late, !want)
		}
	}
}

func TestClaudeFallbackDispatch(t *testing.T) {
	var sent int
	f, a := quotaSlot(t, "claude", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Pool-Claude-Fallback") != "" {
			t.Error("private header left the sidecar")
		}
		if r.Method == "GET" {
			reset := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
			fmt.Fprintf(w, `{"five_hour":{"utilization":10,"resets_at":%[1]q},"seven_day":{"utilization":10,"resets_at":%[1]q},"seven_day_opus":{"utilization":100,"resets_at":%[1]q}}`, reset)
			return
		}
		sent++
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"id":"msg","type":"message","role":"assistant","content":[{"type":"text","text":"hello"}]}`)
	})
	const name = "claude-sonnet-4-6"
	a.Models = []model{{Model: name, Aliases: []string{}}}
	a.watchTimes = defaultWatch
	r := a.probe(context.Background())
	if len(r.Windows) != 3 {
		t.Fatal("missing source observations")
	}
	proof := a.claudeFingerprint(r, name)
	send := func(headers ...string) int {
		req := httptest.NewRequest("POST", "/v1/messages", strings.NewReader(`{"model":"claude-sonnet-4-6","messages":[{"role":"user","content":"hello"}],"max_tokens":16}`))
		req.Header.Set("Authorization", "Bearer "+f.key)
		req.Header.Set("X-Pool-Model", name)
		req.Header.Set("X-Pool-Provider", "claude")
		req.Header.Set("X-Pool-Account", a.Account)
		for _, h := range headers {
			req.Header.Add("X-Pool-Claude-Fallback", h)
		}
		w := httptest.NewRecorder()
		f.ServeHTTP(w, req)
		if strings.Contains(w.Body.String(), proof) {
			t.Fatal("echoed private header")
		}
		return w.Code
	}
	if send() == 200 || send(proof, proof) == 200 || send("bad") == 200 || sent != 0 {
		t.Fatal("unverified dispatch")
	}
	if send(proof) != 200 || sent != 1 {
		t.Fatal("expected one approved dispatch")
	}
	a.reading.Windows[1].Remaining = 0
	if send(proof) == 200 || sent != 1 {
		t.Fatal("dispatched against exhausted week")
	}
}

// An exhausted family week refuses its own family and still serves the other.
func TestClaudeFamilyWeekDispatch(t *testing.T) {
	const opus, sonnet = "claude-opus-5-6", "claude-sonnet-5-6"
	for spent, serves := range map[string]string{"seven_day_opus": sonnet, "seven_day_sonnet": opus} {
		var sent []string
		f, a := quotaSlot(t, "claude", func(w http.ResponseWriter, r *http.Request) {
			if r.Method == "GET" {
				reset := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
				fmt.Fprintf(w, `{"five_hour":{"utilization":10,"resets_at":%[1]q},"seven_day":{"utilization":10,"resets_at":%[1]q},%[2]q:{"utilization":100,"resets_at":%[1]q}}`, reset, spent)
				return
			}
			var body struct {
				Model string `json:"model"`
			}
			json.NewDecoder(r.Body).Decode(&body)
			sent = append(sent, body.Model)
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"id":"msg","type":"message","role":"assistant","content":[{"type":"text","text":"hello"}]}`)
		})
		a.Models = []model{{Model: opus, Aliases: []string{}}, {Model: sonnet, Aliases: []string{}}}
		a.watchTimes = defaultWatch
		r := a.probe(t.Context())
		for _, name := range []string{opus, sonnet} {
			req := httptest.NewRequest("POST", "/v1/messages", strings.NewReader(fmt.Sprintf(`{"model":%q,"messages":[{"role":"user","content":"hello"}],"max_tokens":16}`, name)))
			req.Header.Set("Authorization", "Bearer "+f.key)
			req.Header.Set("X-Pool-Model", name)
			req.Header.Set("X-Pool-Provider", "claude")
			req.Header.Set("X-Pool-Account", a.Account)
			req.Header.Set(fallbackHeader, a.claudeFingerprint(r, name))
			w := httptest.NewRecorder()
			f.ServeHTTP(w, req)
			if (w.Code == 200) != (name == serves) {
				t.Errorf("%s spent: %s answered %d", spent, name, w.Code)
			}
		}
		if !slices.Equal(sent, []string{serves}) {
			t.Errorf("%s spent: the provider saw %v", spent, sent)
		}
	}
}
