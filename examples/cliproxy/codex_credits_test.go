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
		{"a limit that does not say if it is reached", `,"spend_control":{"individual_limit":` + month + `}`, creditsUnclear},
		{"a limit in another form", `,"spend_control":{"reached":false,"individual_limit":false}`, creditsUnclear},
		{"a reached limit in another form", `,"spend_control":{"reached":true,"individual_limit":"25000"}`, creditsUnclear},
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
				pause := func() time.Duration {
					if e := a.quota.evidence(); e != nil {
						return e.page.backoff
					}
					return a.usage.backoff
				}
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
				if pause() == 0 || reads.Load() != 3 {
					t.Fatalf("no pause after a 429: %v, %d reads", pause(), reads.Load())
				}
				limited = false
				time.Sleep(3 * time.Minute)
				check(4)
				if pause() != 0 {
					t.Fatalf("still pausing for %v", pause())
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
	if got := new(slot).settle(had, next); got.Healthy || got.paidAt != now {
		t.Fatalf("kept %+v", got)
	}
	next.paidAt, next.blocked = 0, usageBlocks{}
	if got := new(slot).settle(had, next); !got.Healthy {
		t.Fatalf("a failed read replaced %+v", got)
	}
}

// Watch and the operator report must tell an account that is out because its
// use would be paid from one that cannot be read. Only a new answer says so.
func TestPaidUsageIsNamed(t *testing.T) {
	const review = `,"additional_rate_limits":[{"limit_name":"review","rate_limit":{"allowed":false,"limit_reached":true}}]`
	for _, tc := range []struct{ name, provider, fields, reason string }{
		{"credits", "codex", `,"credits":{"has_credits":true,"unlimited":false}`, "credits_available"},
		{"credits and an exhausted extra limit", "codex", `,"credits":{"has_credits":true,"unlimited":false}` + review, "credits_available"},
		{"extra usage", "claude", `,"extra_usage":{"is_enabled":true}`, "extra_usage_enabled"},
		// The same answer must not read differently from one time to the next.
		{"extra usage beside a broken limit", "claude", `,"extra_usage":{"is_enabled":true},"seven_day_opus":{"utilization":700}`, "extra_usage_enabled"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var reads atomic.Int32
				fields, status := tc.fields, 200
				f, _ := quotaSlot(t, tc.provider, func(w http.ResponseWriter, _ *http.Request) {
					reads.Add(1)
					w.WriteHeader(status)
					fmt.Fprint(w, strings.TrimSuffix(quotaBody(tc.provider, 10), "}")+fields+"}")
				})
				check := func(want, left string) {
					t.Helper()
					rows := f.inventory(t.Context())
					caps := f.describe(rows, time.Now().UnixMilli())
					if len(caps) != 1 || caps[0].Status != want {
						t.Fatalf("got %+v, want %s", caps, want)
					}
					if got := leftOutHeader(rows); got != left {
						t.Fatalf("got %q, want %q", got, left)
					}
				}
				out := "v1;" + f.order[0] + "=" + tc.reason
				check("paid_usage", out)
				time.Sleep(30 * time.Second)
				check("paid_usage", out)
				if got := reads.Load(); got != 1 {
					t.Fatalf("asked %d times within reuse", got)
				}
				// A failed read says nothing about paid use, whatever was said before.
				// Claude's page fails for hours, so what it said still holds then.
				status = 500
				time.Sleep(time.Minute)
				if tc.provider == "claude" {
					check("paid_usage", out)
				} else {
					check("unknown_quota", "v1")
				}
				status = 200
				time.Sleep(time.Minute)
				check("paid_usage", out)
				fields = ""
				if tc.provider == "claude" {
					// Without its word the page does not say that it is off.
					time.Sleep(time.Minute)
					check("paid_usage", out)
					fields = `,"extra_usage":{"is_enabled":false}`
				}
				time.Sleep(time.Minute)
				check("connected", "v1")
			})
		})
	}
}

// Nobody knows what an unknown form means, so it stays a fault to look at.
func TestUnclearCreditsAreNotNamedPaid(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var reads atomic.Int32
		f, _ := quotaSlot(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
			reads.Add(1)
			fmt.Fprint(w, withCodex(10, `,"credits":7`))
		})
		for range 2 {
			rows := f.inventory(t.Context())
			if caps := f.describe(rows, 0); caps[0].Status != "unknown_quota" || leftOutHeader(rows) != "v1" {
				t.Fatalf("%+v %s", caps, leftOutHeader(rows))
			}
		}
		if reads.Load() != 1 {
			t.Fatalf("asked %d times", reads.Load())
		}
	})
}

// Keys on one subscription share what it may spend. If one answer already says
// so and the other is a moment older, neither is unread.
func TestPaidUsageOfASharedSubscription(t *testing.T) {
	now := time.Now()
	at := now.UnixMilli()
	a := &slot{account: account{Provider: "codex", Account: "one", Bucket: "sub", Shared: true, Models: []model{{Model: "test"}}}}
	b := &slot{account: account{Provider: "codex", Account: "two", Bucket: "sub", Shared: true, Models: []model{{Model: "test"}}}}
	c := &slot{account: account{Provider: "codex", Account: "three", Bucket: "sub", Shared: true, Models: []model{{Model: "test"}}}}
	p := &pool{slots: map[string]*slot{"one": a, "two": b, "three": c}}
	limits := []window{{Bucket: "sub-primary", Unit: "basis_points", Kind: "quota", Cadence: "fixed", Limit: 10000, Remaining: 9000, PeriodMs: sessionMs, ObservedAt: at, ResetAt: at + 1000, Shared: true}}
	good := reading{Connected: true, Healthy: true, ObservedAt: at, Windows: limits}
	paid := reading{Connected: true, paidAt: at, blocked: usageBlocks{flags: creditsAvailable}, Windows: []window{}}
	failed := reading{Connected: true, Windows: []window{}}
	for _, tc := range []struct {
		name             string
		one, two, three  reading
		sOne, sTwo, sThr string
	}{
		{"none", good, good, good, "connected", "connected", "connected"},
		{"one says so", paid, good, good, "paid_usage", "paid_usage", "paid_usage"},
		{"a failed read stays one", paid, failed, good, "paid_usage", "unknown_quota", "unknown_quota"},
	} {
		rows := p.routes(map[string]reading{"one": tc.one, "two": tc.two, "three": tc.three}, now)
		got := map[string]string{}
		for _, c := range p.describe(rows, 0) {
			got[c.Account] = c.Status
		}
		if got["one"] != tc.sOne || got["two"] != tc.sTwo || got["three"] != tc.sThr {
			t.Fatalf("%s: %v", tc.name, got)
		}
	}
}
