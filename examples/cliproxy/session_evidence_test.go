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
	for _, tc := range []struct{ provider, body string }{
		{"claude", `{"five_hour":{"utilization":100,"resets_at":"` + stamp + `"},"five_hour":null,` + claudeWeek + `}`},
		{"claude", `{"five_hour":null,` + claudeWeek + `,"limits":[{"kind":"session_v2","percent":60}]}`},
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
