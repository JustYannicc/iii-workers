package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// Exercise the same provider and bucket wiring as dispatch. Reuse the
// in-memory vault and provider from the ordinary cache tests.
func sharedPair(t *testing.T, provider string, usage http.HandlerFunc) (*lab, *slot, *slot) {
	t.Helper()
	f, seed := quotaSlot(t, provider, usage)
	first := seed.account
	first.Shared, first.MaxStreams = true, 2
	first.Models = []model{{Model: "test", Aliases: []string{}}}
	second := first
	second.Account = "two"
	data, err := json.Marshal([]account{first, second})
	if err != nil {
		t.Fatal("cannot encode test slots")
	}
	f.pool, err = configure(data, f.key, seed.vault, seed.transport)
	if err != nil {
		t.Fatal("cannot configure test slots")
	}
	a, b := f.slots["one"], f.slots["two"]
	t.Cleanup(func() { close(a.report.(reporter)) })
	_, c, err := a.read(t.Context())
	if err != nil {
		t.Fatal("cannot read test slot")
	}
	if _, err := b.swap(t.Context(), "empty", c, signIn); err != nil {
		t.Fatal("cannot prepare test peer")
	}
	return f, a, b
}

func checkAdmission(t *testing.T, a *slot, want bool) {
	t.Helper()
	if _, _, err := a.admit(t.Context(), nil); (err == nil) != want {
		t.Errorf("admitted = %t, want %t", err == nil, want)
	}
}

func TestSharedPeerExhaustedBeforeFinalAdmission(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx := t.Context()
		reset := time.Now().Add(time.Hour).Format(time.RFC3339)
		var exhausted atomic.Bool
		var calls atomic.Int32
		f, a, b := sharedPair(t, "claude", func(w http.ResponseWriter, r *http.Request) {
			if r.Method != "GET" || r.URL.Path != "/api/oauth/usage" {
				t.Error("unexpected provider call")
				w.WriteHeader(500)
				return
			}
			calls.Add(1)
			used := 10
			if exhausted.Load() {
				used = 100
			}
			fmt.Fprintf(w, `{"five_hour":{"utilization":10,"resets_at":%q},"seven_day":{"utilization":10,"resets_at":%q},"seven_day_opus":{"utilization":%d,"resets_at":%q}}`, reset, reset, used, reset)
		})
		if !b.probe(ctx).usable() {
			t.Fatal("initial peer")
		}
		time.Sleep(time.Second)
		check := func(want int, n int32) {
			t.Helper()
			rows := f.inventory(ctx)
			if len(rows) != 2 || calls.Load() != n {
				t.Fatalf("rows=%d probes=%d", len(rows), calls.Load())
			}
			for _, r := range rows {
				if !r.Healthy || len(r.Windows) != 3 || r.Windows[2].Bucket != "one-seven_day_opus" || r.Windows[2].Remaining != want {
					t.Fatal("bad reconciled reading")
				}
			}
			t.Logf("active inventory both rows Opus=%d probes=%d", want, n)
		}
		check(9000, 2)
		time.Sleep(43*time.Second + 999*time.Millisecond)
		check(9000, 2)
		exhausted.Store(true)
		time.Sleep(time.Millisecond)
		check(0, 3)
		t.Logf("cached selected=%d peer=%d", a.reading.Windows[2].Remaining, b.reading.Windows[2].Remaining)
		if _, _, err := b.admit(ctx, nil); err == nil {
			t.Fatal("exhausted peer failed negative control")
		}
		request, cancel := context.WithCancelCause(ctx)
		defer cancel(nil)
		if _, release, err := a.admit(request, cancel); err == nil {
			release()
			// The flight watch exits on its next tick after the last release.
			synctest.Wait()
			time.Sleep(defaultWatch.every)
			synctest.Wait()
			if a.flight.watching {
				t.Fatal("watch did not exit")
			}
			t.Error("selected slot admitted despite an observed exhausted shared Opus week")
		}
	})
}

func TestSharedCounters(t *testing.T) {
	for _, counter := range []string{"five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet", "seven_day_oauth_apps", "seven_day_cowork", "primary", "secondary", "limit_reached", "disallowed"} {
		t.Run(counter, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				provider := "claude"
				switch counter {
				case "primary", "secondary", "limit_reached", "disallowed":
					provider = "codex"
				}
				positive := quotaBody(provider, 10)
				empty := quotaBody(provider, 100)
				switch counter {
				case "primary":
					empty = strings.Replace(positive, `"used_percent":10`, `"used_percent":100`, 1)
				case "limit_reached":
					empty = strings.Replace(positive, `"rate_limit":{`, `"rate_limit":{"limit_reached":true,`, 1)
				case "disallowed":
					empty = strings.Replace(positive, `"rate_limit":{`, `"rate_limit":{"allowed":false,`, 1)
				case "five_hour":
					empty = strings.Replace(positive, `"utilization":10`, `"utilization":100`, 1)
				case "secondary", "seven_day":
				default:
					extra := fmt.Sprintf(`,"%s":{"utilization":10,"resets_at":%q}}`, counter, time.Now().Add(time.Hour).Format(time.RFC3339))
					positive = strings.TrimSuffix(positive, "}") + extra
					empty = strings.TrimSuffix(quotaBody(provider, 10), "}") + strings.Replace(extra, ":10", ":100", 1)
				}
				body := positive
				_, a, b := sharedPair(t, provider, func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, body) })
				if !a.probe(t.Context()).usable() {
					t.Fatal("bad control")
				}
				checkAdmission(t, a, true)
				body = empty
				r := b.probe(t.Context())
				if !r.fresh(time.Now().UnixMilli()) || r.usable() {
					t.Fatal("expected exhausted peer")
				}
				checkAdmission(t, b, false)
				checkAdmission(t, a, false)
			})
		})
	}
}
