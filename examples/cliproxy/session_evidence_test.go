package main

import (
	"fmt"
	"net/http"
	"testing"
	"testing/synctest"
	"time"
)

// An answer that is refused for another reason still shows an empty session.
// The next answer, without one, must not open the account.
func TestSessionZeroSurvivesAnUnusableAnswer(t *testing.T) {
	codexWindow := func(used int, period, reset time.Duration) string {
		return fmt.Sprintf(`{"used_percent":%d,"limit_window_seconds":%d,"reset_at":%d}`, used, int(period.Seconds()), time.Now().Add(reset).Unix())
	}
	claudeWindow := func(used int, reset time.Duration) string {
		return fmt.Sprintf(`{"utilization":%d,"resets_at":%q}`, used, time.Now().Add(reset).UTC().Format(time.RFC3339))
	}
	const week = 7 * 24 * time.Hour
	for _, tc := range []struct {
		name, provider string
		first          func() string
		refused        bool
	}{
		{"codex unknown extra limit", "codex", func() string {
			short := codexWindow(100, 5*time.Hour, 4*time.Hour)
			return `{"rate_limit":{"allowed":false,"limit_reached":true,"primary_window":` + short + `,"secondary_window":` + codexWindow(10, week, 48*time.Hour) +
				`},"additional_rate_limits":[{"limit_name":"feature","rate_limit":{"allowed":false,"limit_reached":true,"primary_window":` + short + `}}]}`
		}, true},
		{"codex malformed week", "codex", func() string {
			return `{"rate_limit":{"allowed":true,"limit_reached":false,"primary_window":` + codexWindow(100, 5*time.Hour, 4*time.Hour) + `,"secondary_window":{}}}`
		}, true},
		{"codex malformed reset", "codex", func() string {
			return `{"rate_limit":{"allowed":false,"limit_reached":true,"primary_window":{"used_percent":100,"limit_window_seconds":18000,"reset_at":"soon"},"secondary_window":` + codexWindow(10, week, 48*time.Hour) + `}}`
		}, true},
		{"codex percentage as text", "codex", func() string {
			return `{"rate_limit":{"allowed":true,"limit_reached":false,"primary_window":{"used_percent":"100","limit_window_seconds":18000,"reset_at":1},"secondary_window":` + codexWindow(10, week, 48*time.Hour) + `}}`
		}, true},
		{"codex full window of unknown length", "codex", func() string {
			return `{"rate_limit":{"allowed":false,"limit_reached":true,"primary_window":{"used_percent":100},"secondary_window":` + codexWindow(10, week, 48*time.Hour) + `}}`
		}, true},
		{"codex refusal without a percentage", "codex", func() string {
			return `{"rate_limit":{"allowed":false,"limit_reached":true,"primary_window":{"used_percent":null,"limit_window_seconds":18000},"secondary_window":` + codexWindow(10, week, 48*time.Hour) + `}}`
		}, true},
		{"codex refusal without a session window", "codex", func() string {
			return `{"rate_limit":{"allowed":false,"limit_reached":true,"secondary_window":` + codexWindow(10, week, 48*time.Hour) + `}}`
		}, true},
		{"codex unreadable verdict", "codex", func() string {
			return `{"rate_limit":{"allowed":"no","primary_window":` + codexWindow(5, 5*time.Hour, 4*time.Hour) + `,"secondary_window":` + codexWindow(10, week, 48*time.Hour) + `}}`
		}, true},
		{"codex refusal of a plan without a session", "codex", func() string {
			return `{"rate_limit":{"allowed":false,"limit_reached":true,"primary_window":null,"secondary_window":` + codexWindow(10, week, 48*time.Hour) + `}}`
		}, false},
		{"codex unexplained refusal", "codex", func() string {
			return `{"rate_limit":{"allowed":false,"limit_reached":true,"primary_window":` + codexWindow(5, 5*time.Hour, 4*time.Hour) + `,"secondary_window":` + codexWindow(10, week, 48*time.Hour) + `}}`
		}, true},
		{"codex refusal explained by the week", "codex", func() string {
			return `{"rate_limit":{"allowed":false,"limit_reached":true,"primary_window":` + codexWindow(5, 5*time.Hour, 4*time.Hour) + `,"secondary_window":` + codexWindow(100, week, 48*time.Hour) + `}}`
		}, false},
		{"claude unknown exhausted row", "claude", func() string {
			return `{"five_hour":` + claudeWindow(100, 4*time.Hour) + `,"seven_day":` + claudeWindow(10, 48*time.Hour) + `,"limits":[{"kind":"other","percent":100}]}`
		}, true},
		{"claude extra usage", "claude", func() string {
			return `{"five_hour":` + claudeWindow(100, 4*time.Hour) + `,"seven_day":` + claudeWindow(10, 48*time.Hour) + `,"extra_usage":{"is_enabled":true}}`
		}, true},
		{"claude malformed week", "claude", func() string {
			return `{"five_hour":` + claudeWindow(100, 4*time.Hour) + `,"seven_day":{}}`
		}, true},
		{"claude malformed session", "claude", func() string {
			return `{"five_hour":{"utilization":"100","resets_at":7},"seven_day":` + claudeWindow(10, 48*time.Hour) + `}`
		}, true},
		{"claude renamed session", "claude", func() string {
			return `{"five_hour":null,"five_hour_v2":` + claudeWindow(100, 4*time.Hour) + `,"seven_day":` + claudeWindow(10, 48*time.Hour) + `}`
		}, true},
		{"claude session row beside null", "claude", func() string {
			return `{"five_hour":null,"seven_day":` + claudeWindow(10, 48*time.Hour) + `,"limits":[{"kind":"session","percent":100}]}`
		}, true},
		{"claude unusable without an empty session", "claude", func() string {
			return `{"five_hour":` + claudeWindow(50, 4*time.Hour) + `,"seven_day":{}}`
		}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				body := tc.first()
				f, a := quotaSlot(t, tc.provider, func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, body) })
				f.inventory(t.Context())
				checkAdmission(t, a, false)
				time.Sleep(2 * time.Minute)
				body = `{"five_hour":null,"seven_day":` + claudeWindow(10, 40*time.Hour) + `}`
				if tc.provider == "codex" {
					body = `{"rate_limit":{"allowed":true,"limit_reached":false,"primary_window":` + codexWindow(10, week, 40*time.Hour) + `,"secondary_window":null}}`
				}
				f.inventory(t.Context())
				checkAdmission(t, a, !tc.refused)
				if a.sessionExhausted(time.Now().Add(5 * time.Hour).UnixMilli()) {
					t.Error("an empty session outlasted its own period")
				}
			})
		})
	}
}

// The decoder keeps the last of two equal names, whatever their case in Codex.
func TestRepeatedNamesNeverMeanNoSession(t *testing.T) {
	now := time.Now()
	at := now.Add(time.Hour)
	stamp := at.UTC().Format(time.RFC3339)
	short := fmt.Sprintf(`{"used_percent":100,"limit_window_seconds":18000,"reset_at":%d}`, at.Unix())
	week := fmt.Sprintf(`{"used_percent":10,"limit_window_seconds":604800,"reset_at":%d}`, at.Unix())
	claudeWeek := fmt.Sprintf(`"seven_day":{"utilization":10,"resets_at":%q}`, stamp)
	for i, tc := range []struct{ provider, body string }{
		{"claude", `{"five_hour":{"utilization":100,"resets_at":"` + stamp + `"},"five_hour":null,` + claudeWeek + `}`},
		{"claude", `{"five_hour":null,` + claudeWeek + `,"limits":[{"kind":"session_v2","percent":60}]}`},
		{"claude", `{"five_hour":null,"five_hour_v2":{"utilization":60},` + claudeWeek + `}`},
		{"claude", `{"five_hour":null,` + claudeWeek + `,"limits":[{"kind":"other","group":"session","percent":60}]}`},
		{"codex", `{"rate_limit":{"primary_window":` + short + `,"primary_window":null,"secondary_window":` + week + `}}`},
		{"codex", `{"rate_limit":{"primary_window":` + short + `,"Primary_Window":null,"secondary_window":` + week + `}}`},
		{"codex", `{"rate_limit":{"primary_window":` + short + `},"rate_limit":{"primary_window":null,"secondary_window":` + week + `}}`},
		{"codex", `{"rate_limit":{"limit_reached":true,"limit_reached":null,"primary_window":null,"secondary_window":` + week + `}}`},
	} {
		a := &slot{account: account{Provider: tc.provider, Bucket: "one"}}
		windows, blocked := a.windows([]byte(tc.body), now.UnixMilli())
		if len(windows) != 0 || blocked.flags&invalidUsage == 0 {
			t.Errorf("accepted %s: %+v", tc.body, windows)
		}
		// Rows 1 to 3 list a session with room left. The others hide one.
		if hidden := i < 1 || i > 3; (blocked.session.until > 0) != hidden {
			t.Errorf("remembered = %t for %s", !hidden, tc.body)
		}
	}
}

// The end of an empty session follows its own window. One that has just
// ended may still be listed as empty for a moment.
func TestEmptySessionEnd(t *testing.T) {
	const hour = int64(time.Hour / time.Millisecond)
	now := time.Now().Truncate(time.Second).UnixMilli()
	window := func(used int, period, reset int64) string {
		return fmt.Sprintf(`{"used_percent":%d,"limit_window_seconds":%d,"reset_at":%d}`, used, period/1000, reset/1000)
	}
	for _, tc := range []struct {
		name         string
		short, other string
		until        int64
	}{
		{"dated", window(100, sessionMs, now+hour), window(10, weekMs, now+30*hour), now + hour},
		{"a longer window with room left", window(100, sessionMs, now+hour), window(10, 24*hour, now+20*hour), now + hour},
		{"just over", window(100, sessionMs, now-2000), window(10, weekMs, now+30*hour), now + 60000},
		{"long over", window(100, sessionMs, now-hour), window(10, weekMs, now+30*hour), now + sessionMs},
		{"too far", window(100, sessionMs, now+9*hour), window(10, weekMs, now+30*hour), now + sessionMs},
	} {
		a := &slot{account: account{Provider: "codex", Bucket: "one"}}
		_, blocked := a.windows([]byte(`{"rate_limit":{"allowed":false,"limit_reached":true,"primary_window":`+tc.short+`,"secondary_window":`+tc.other+`}}`), now)
		if blocked.session.until != tc.until {
			t.Errorf("%s: ends %d ms after the read, want %d", tc.name, blocked.session.until-now, tc.until-now)
		}
	}
}

// A scheduled read can only refuse. An empty session it saw counts all the
// same, on time or after its sign-in was replaced.
func TestScheduledSessionZeroSurvivesNoSession(t *testing.T) {
	now := time.Now().UnixMilli()
	for _, late := range []bool{false, true} {
		_, member := sessionTestMember()
		order := member.begin()
		if late {
			member.fence(member.begin(), true)
		}
		member.veto(order, sessionTestReading(now, 0, 0))
		member.publish(member.begin(), noSessionTestReading(now+1))
		if !memberSessionExhausted(member, now+2) {
			t.Errorf("late=%t: a scheduled empty session was forgotten", late)
		}
	}
}
