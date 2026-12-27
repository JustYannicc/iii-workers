package main

import (
	"fmt"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

func withCodex(used int, fields string) string {
	return strings.TrimSuffix(quotaBody("codex", used), "}") + fields + "}"
}

func TestCodexCredits(t *testing.T) {
	const month = `{"limit":"25000","used":"8000","remaining":"17000","used_percent":32,"remaining_percent":68,"reset_after_seconds":43200,"reset_at":1735693200}`
	for _, tc := range []struct {
		name, fields string
		want         usageFlags
	}{
		{"missing", ``, 0},
		{"null", `,"credits":null,"spend_control":null`, 0},
		{"none", `,"credits":{"has_credits":false,"unlimited":false,"balance":"0"}`, 0},
		{"none without a balance", `,"credits":{"has_credits":false,"unlimited":false,"balance":null}`, 0},
		{"none beside a monthly limit", `,"credits":{"has_credits":false,"unlimited":false},"spend_control":{"reached":false,"individual_limit":` + month + `}`, 0},
		{"some", `,"credits":{"has_credits":true,"unlimited":false,"balance":"0.01"}`, creditsAvailable},
		{"some with a hidden balance", `,"credits":{"has_credits":true,"unlimited":false,"balance":null}`, creditsAvailable},
		{"unlimited", `,"credits":{"has_credits":false,"unlimited":true}`, creditsAvailable},
		{"only a monthly limit", `,"spend_control":{"reached":false,"individual_limit":` + month + `}`, creditsAvailable},
		{"only a reached monthly limit", `,"spend_control":{"reached":true,"individual_limit":` + month + `}`, 0},
		{"no monthly limit", `,"spend_control":{"reached":false,"individual_limit":null}`, 0},
		{"a number", `,"credits":12`, creditsUnclear},
		{"a list", `,"credits":[]`, creditsUnclear},
		{"text for a switch", `,"credits":{"has_credits":"true","unlimited":false}`, creditsUnclear},
		{"other names", `,"credits":{"available":true}`, creditsUnclear},
		{"half", `,"credits":{"has_credits":false}`, creditsUnclear},
		{"control in another form", `,"spend_control":"none"`, creditsUnclear},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := slot{account: account{Provider: "codex", Bucket: "a"}}
			windows, blocked := a.windows([]byte(withCodex(10, tc.fields)), time.Now().UnixMilli())
			if got := blocked.flags & (creditsAvailable | creditsUnclear); got != tc.want {
				t.Fatalf("flags %b, want %b", got, tc.want)
			}
			if (len(windows) == 2) != (tc.want == 0) || blocked.flags&invalidUsage != 0 || (blocked.flags&usageChecked != 0) != (tc.want == 0) {
				t.Fatalf("windows %+v flags %b", windows, blocked.flags)
			}
		})
	}
}

// Credits bought while the account serves take it out with the next reading.
// The sign-in stays, and the account is back once they are gone.
func TestCodexCreditsComeAndGo(t *testing.T) {
	week := func() string {
		return fmt.Sprintf(`{"rate_limit":{"primary_window":null,"secondary_window":{"used_percent":10,"limit_window_seconds":604800,"reset_at":%d}}}`, time.Now().Add(48*time.Hour).Unix())
	}
	for name, plan := range map[string]func() string{
		"both windows": func() string { return quotaBody("codex", 10) },
		"a week alone": week,
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				credits := ""
				f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
					fmt.Fprint(w, strings.TrimSuffix(plan(), "}")+credits+"}")
				})
				check := func(serves bool) {
					t.Helper()
					row := f.inventory(t.Context())[0]
					if !row.Connected || row.Healthy != serves || (len(row.Windows) > 0) != serves {
						t.Fatalf("serves=%t gave %+v", serves, row)
					}
					if _, _, err := a.admitRequest(t.Context(), nil, "test", nil); (err == nil) != serves {
						t.Fatalf("serves=%t admitted with %v", serves, err)
					}
				}
				check(true)
				credits = `,"credits":{"has_credits":true,"unlimited":false,"balance":"5"}`
				time.Sleep(time.Minute)
				check(false)
				time.Sleep(time.Minute)
				check(false)
				credits = `,"credits":{"has_credits":false,"unlimited":false,"balance":"0"}`
				time.Sleep(time.Minute)
				check(true)
			})
		})
	}
}

// Such an account is asked no more often than one that serves, and its answer
// ends the growing pause after a 429 as any other complete one does.
func TestPaidUsageIsReused(t *testing.T) {
	for _, tc := range []struct{ provider, fields, code string }{
		{"codex", `,"credits":{"has_credits":true,"unlimited":false}`, "codex=unchecked,credits_available"},
		{"codex", `,"credits":7`, "codex=unchecked,credits_unclear"},
		{"claude", `,"extra_usage":{"is_enabled":true}`, "claude=unchecked,extra_usage_enabled"},
	} {
		t.Run(tc.code, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var reads atomic.Int32
				limited := false
				f, a := quotaSlot(t, tc.provider, func(w http.ResponseWriter, _ *http.Request) {
					reads.Add(1)
					if limited {
						w.WriteHeader(429)
						return
					}
					fmt.Fprint(w, strings.TrimSuffix(quotaBody(tc.provider, 10), "}")+tc.fields+"}")
				})
				check := func(want int32) {
					t.Helper()
					rows := f.inventory(t.Context())
					if rows[0].Healthy || !rows[0].Connected || !strings.Contains(usageHeader(rows), tc.code) {
						t.Fatalf("%+v %s", rows[0], usageHeader(rows))
					}
					if got := reads.Load(); got != want {
						t.Fatalf("made %d reads, want %d", got, want)
					}
				}
				for range 20 {
					check(1)
					time.Sleep(2 * time.Second)
				}
				time.Sleep(5 * time.Second)
				check(2)
				time.Sleep(time.Minute)
				limited = true
				f.inventory(t.Context())
				if a.usage.backoff == 0 || reads.Load() != 3 {
					t.Fatalf("no pause after a 429: %v, %d reads", a.usage.backoff, reads.Load())
				}
				limited = false
				time.Sleep(3 * time.Minute)
				check(4)
				if a.usage.backoff != 0 {
					t.Fatalf("still pausing for %v", a.usage.backoff)
				}
			})
		})
	}
}

// The extra read after a renewal must not leave an older balance standing.
func TestPaidUsageReplacesOlderReading(t *testing.T) {
	now := time.Now().UnixMilli()
	had := reading{version: "one", Connected: true, Healthy: true, ObservedAt: now - 1000, Windows: []window{{Remaining: 9000}}}
	next := reading{version: "one", Connected: true, paidAt: now, blocked: usageBlocks{flags: creditsAvailable}, Windows: []window{}}
	if got := settle(had, next); got.Healthy || got.paidAt != now {
		t.Fatalf("kept %+v", got)
	}
	next.paidAt, next.blocked = 0, usageBlocks{}
	if got := settle(had, next); !got.Healthy {
		t.Fatalf("a failed read replaced %+v", got)
	}
}
