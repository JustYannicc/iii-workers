package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/synctest"
	"time"
)

// What the writer is told beside the inventory, in the proxy's own spelling.
func accountsOut(t *testing.T, f *lab) string {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/inventory", nil)
	req.Header.Set("Authorization", "Bearer "+f.key)
	w := httptest.NewRecorder()
	f.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("inventory %d", w.Code)
	}
	return w.Header().Get("X-Pool-Accounts-Out")
}

func stamp(at time.Time) string { return at.UTC().Format(time.RFC3339) }

type limitStep struct {
	answer string
	// Minutes from the start until the hold ends, zero for none.
	until int
	words string
}

func TestAnEmptyLimitIsNamedOnceTheProviderStopsNamingIt(t *testing.T) {
	for _, tc := range []struct {
		name, provider string
		models         []string
		steps          func(at func(minutes int) time.Time) []limitStep
	}{
		{"Claude's session", "claude", []string{opusModel}, func(at func(int) time.Time) []limitStep {
			week := fmt.Sprintf(`"seven_day":{"utilization":10,"resets_at":%q}`, stamp(at(2000)))
			return []limitStep{
				{fmt.Sprintf(`{"five_hour":{"utilization":100,"resets_at":%q},%s}`, stamp(at(3)), week), 0, ""},
				{`{"five_hour":null,` + week + `}`, 3, ""},
				{`{"five_hour":null,` + week + `}`, 0, ""},
			}
		}},
		{"Claude's session without a reset", "claude", []string{opusModel}, func(at func(int) time.Time) []limitStep {
			week := fmt.Sprintf(`"seven_day":{"utilization":10,"resets_at":%q}`, stamp(at(2000)))
			return []limitStep{
				{`{"five_hour":{"utilization":100,"resets_at":null},` + week + `}`, 0, ""},
				// Five hours after it was seen empty, in the first minute.
				{`{"five_hour":null,` + week + `}`, 301, ",estimated"},
			}
		}},
		{"Codex's session", "codex", []string{"gpt-5"}, func(at func(int) time.Time) []limitStep {
			week := fmt.Sprintf(`{"used_percent":10,"limit_window_seconds":604800,"reset_at":%d}`, at(2000).Unix())
			return []limitStep{
				{fmt.Sprintf(`{"rate_limit":{"primary_window":{"used_percent":100,"limit_window_seconds":18000,"reset_at":%d},"secondary_window":%s}}`, at(3).Unix(), week), 0, ""},
				{`{"rate_limit":{"primary_window":null,"secondary_window":` + week + `}}`, 3, ""},
				{`{"rate_limit":{"primary_window":null,"secondary_window":` + week + `}}`, 0, ""},
			}
		}},
		{"a session that is only assumed to be empty", "claude", []string{opusModel}, func(at func(int) time.Time) []limitStep {
			week := fmt.Sprintf(`"seven_day":{"utilization":10,"resets_at":%q}`, stamp(at(2000)))
			return []limitStep{
				{`{"five_hour":null,"hourly_credits":5,` + week + `}`, 0, ""},
				{`{"five_hour":null,` + week + `}`, 0, ""},
			}
		}},
		{"a seat's week without a reset", "claude", []string{opusModel}, func(at func(int) time.Time) []limitStep {
			seat := func(week string) string {
				return fmt.Sprintf(`{"five_hour":{"utilization":1,"resets_at":%q},"seven_day":%s,"limits":[{"kind":"weekly_scoped","percent":5,"resets_at":%q,"scope":{"model":{"display_name":"Opus"}}}]}`, stamp(at(200)), week, stamp(at(2000)))
			}
			return []limitStep{
				{seat(`{"utilization":100,"resets_at":null}`), 0, ""},
				{seat("null"), 1 + 7*24*60, ",estimated"},
			}
		}},
		{"the common week of a seat", "claude", []string{fableModel, opusModel}, func(at func(int) time.Time) []limitStep {
			seat := func(week string) string {
				return fmt.Sprintf(`{"five_hour":{"utilization":1,"resets_at":%q},"seven_day":%s,"limits":[{"kind":"weekly_scoped","percent":5,"resets_at":%q,"scope":{"model":{"display_name":"Opus"}}}]}`, stamp(at(200)), week, stamp(at(2000)))
			}
			return []limitStep{
				{seat(fmt.Sprintf(`{"utilization":100,"resets_at":%q}`, stamp(at(3)))), 0, ""},
				{seat("null"), 3, ""},
				{seat("null"), 0, ""},
			}
		}},
		{"one family's week, for an account that has the family", "claude", []string{fableModel, opusModel}, familyWeek(3, ",partly")},
		{"one family's week, for an account without it", "claude", []string{opusModel}, familyWeek(0, "")},
		{"an account that is out for paid use as well", "claude", []string{opusModel}, func(at func(int) time.Time) []limitStep {
			week := fmt.Sprintf(`"seven_day":{"utilization":10,"resets_at":%q}`, stamp(at(2000)))
			return []limitStep{
				{fmt.Sprintf(`{"five_hour":{"utilization":100,"resets_at":%q},%s}`, stamp(at(30)), week), 0, ""},
				{`{"five_hour":null,"extra_usage":{"is_enabled":true},` + week + `}`, 0, ""},
			}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				start := time.Now()
				at := func(minutes int) time.Time { return start.Add(time.Duration(minutes) * time.Minute) }
				answer := ""
				f, a := quotaSlot(t, tc.provider, func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, answer) })
				a.Models = nil
				for _, name := range tc.models {
					a.Models = append(a.Models, model{Model: name, Aliases: []string{}, Restriction: json.RawMessage("null")})
				}
				for i, step := range tc.steps(at) {
					time.Sleep(time.Minute)
					answer = step.answer
					want := "v1"
					if step.until > 0 {
						want = fmt.Sprintf("v1;one=empty_limit,%d%s", at(step.until).UnixMilli(), step.words)
					}
					if got := accountsOut(t, f); got != want {
						t.Errorf("answer %d: got %q, want %q", i+1, got, want)
					}
				}
			})
		})
	}
}

// Fable's week is empty and then not listed any more, while Opus has room.
func familyWeek(until int, words string) func(func(int) time.Time) []limitStep {
	return func(at func(int) time.Time) []limitStep {
		seat := func(rows string) string {
			return fmt.Sprintf(`{"five_hour":{"utilization":1,"resets_at":%q},"seven_day":null,"limits":[%s{"kind":"weekly_scoped","percent":5,"resets_at":%q,"scope":{"model":{"display_name":"Opus"}}}]}`, stamp(at(200)), rows, stamp(at(2000)))
		}
		fable := fmt.Sprintf(`{"kind":"weekly_scoped","percent":100,"resets_at":%q,"scope":{"model":{"display_name":"Fable"}}},`, stamp(at(3)))
		return []limitStep{{seat(fable), 0, ""}, {seat(""), until, words}, {seat(""), 0, ""}}
	}
}

// Whichever key saw it, the limit belongs to the subscription.
func TestEveryKeyOfASubscriptionNamesItsEmptyLimit(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		reset := time.Now().Add(30 * time.Minute)
		week := fmt.Sprintf(`"seven_day":{"utilization":10,"resets_at":%q}`, stamp(time.Now().Add(48*time.Hour)))
		body := fmt.Sprintf(`{"five_hour":{"utilization":100,"resets_at":%q},%s}`, stamp(reset), week)
		f, _, _ := sharedPair(t, "claude", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, body) })
		if got := accountsOut(t, f); got != "v1" {
			t.Fatalf("a limit the provider still names: %s", got)
		}
		time.Sleep(time.Minute)
		body = `{"five_hour":null,` + week + `}`
		if got, want := accountsOut(t, f), fmt.Sprintf("v1;one=empty_limit,%[1]d;two=empty_limit,%[1]d", reset.UnixMilli()); got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})
}
