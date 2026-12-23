package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

const codexModel = "gpt-5"

func codexWindowJSON(used float64, seconds int64, reset time.Time) string {
	return fmt.Sprintf(`{"used_percent":%g,"limit_window_seconds":%d,"reset_at":%d}`, used, seconds, reset.Unix())
}

// The week keeps its bucket wherever the answer puts it, so its history and
// its reservations carry over when a plan gains or loses the short limit.
func TestCodexWindowsNeedAnUnambiguousAnswer(t *testing.T) {
	now := time.Now()
	week := codexWindowJSON(10, 604800, now.Add(48*time.Hour))
	short := codexWindowJSON(20, 18000, now.Add(time.Hour))
	both := `"primary_window":` + short + `,"secondary_window":` + week
	for _, tc := range []struct {
		name, rate, want string
		noSession        bool
	}{
		{"both", both, "primary=8000 secondary=9000", false},
		{"both swapped", `"primary_window":` + week + `,"secondary_window":` + short, "primary=8000 secondary=9000", false},
		{"both denied", both + `,"allowed":false`, "primary=0 secondary=0", false},
		{"week first", `"primary_window":` + week + `,"secondary_window":null`, "secondary=9000", true},
		{"week second", `"primary_window":null,"secondary_window":` + week, "secondary=9000", true},
		{"week allowed", `"allowed":true,"limit_reached":false,"primary_window":null,"secondary_window":` + week, "secondary=9000", true},
		{"week disallowed", `"allowed":false,"primary_window":` + week + `,"secondary_window":null`, "secondary=0", true},
		{"week reached", `"limit_reached":true,"primary_window":null,"secondary_window":` + week, "secondary=0", true},
		{"week used up", `"primary_window":null,"secondary_window":` + codexWindowJSON(100, 604800, now.Add(time.Hour)), "secondary=0", true},
		{"both null", `"primary_window":null,"secondary_window":null`, "", false},
		{"both missing", `"allowed":true`, "", false},
		{"first missing", `"secondary_window":` + week, "", false},
		{"second missing", `"primary_window":` + week, "", false},
		{"short alone", `"primary_window":` + short + `,"secondary_window":null`, "", false},
		{"month alone", `"primary_window":` + codexWindowJSON(10, 30*86400, now.Add(time.Hour)) + `,"secondary_window":null`, "", false},
		{"empty first", `"primary_window":{},"secondary_window":` + week, "", false},
		{"empty second", `"primary_window":` + week + `,"secondary_window":{}`, "", false},
		{"text", `"primary_window":"none","secondary_window":` + week, "", false},
		{"week without balance", `"primary_window":null,"secondary_window":` + strings.Replace(week, "10", "null", 1), "", false},
		{"week over 100", `"primary_window":null,"secondary_window":` + codexWindowJSON(101, 604800, now.Add(time.Hour)), "", false},
		{"week expired", `"primary_window":null,"secondary_window":` + codexWindowJSON(10, 604800, now.Add(-time.Hour)), "", false},
		{"week without reset", `"primary_window":null,"secondary_window":{"used_percent":10,"limit_window_seconds":604800}`, "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := &slot{account: account{Provider: "codex", Bucket: "one"}}
			windows, blocked := a.windows([]byte(`{"rate_limit":{`+tc.rate+`}}`), now.UnixMilli())
			var got []string
			for _, w := range windows {
				got = append(got, fmt.Sprintf("%s=%d", strings.TrimPrefix(w.Bucket, "one-"), w.Remaining))
				if strings.HasSuffix(w.Bucket, "-secondary") != (w.PeriodMs == weekMs) {
					t.Errorf("wrong period for %s", w.Bucket)
				}
			}
			header := usageHeader([]route{{Provider: "codex", Billing: "quota", reading: reading{blocked: blocked}}})
			state := "codex=checked"
			if tc.want == "" {
				state = "codex=unchecked,invalid_usage"
			}
			if strings.Join(got, " ") != tc.want || blocked.noSession != tc.noSession || !strings.HasSuffix(header, state) {
				t.Errorf("windows=%v noSession=%t header=%s", got, blocked.noSession, header)
			}
		})
	}
}

// Two windows without a week keep the names of their positions, as before.
func TestCodexWindowsWithoutAWeekKeepTheirPositions(t *testing.T) {
	now := time.Now()
	body := `{"rate_limit":{"primary_window":` + codexWindowJSON(10, 86400, now.Add(time.Hour)) + `,"secondary_window":` + codexWindowJSON(20, 18000, now.Add(time.Hour)) + `}}`
	a := &slot{account: account{Provider: "codex", Bucket: "one"}}
	windows, _ := a.windows([]byte(body), now.UnixMilli())
	if len(windows) != 2 || windows[0].Bucket != "one-primary" || windows[0].PeriodMs != 86400000 || windows[1].Bucket != "one-secondary" {
		t.Fatalf("%+v", windows)
	}
}

// A named extra allowance has the same shape as the plan it belongs to.
func TestCodexExtraWeekWithoutASession(t *testing.T) {
	now := time.Now()
	week := codexWindowJSON(10, 604800, now.Add(time.Hour))
	common := `{"rate_limit":{"primary_window":` + week + `,"secondary_window":null},"additional_rate_limits":[{"limit_name":"feature","rate_limit":{"allowed":true,"limit_reached":false,%s}}]}`
	for rate, want := range map[string]bool{
		`"primary_window":` + week + `,"secondary_window":null`:                                                               true,
		`"primary_window":null,"secondary_window":` + week:                                                                    true,
		`"secondary_window":` + week:                                                                                          false,
		`"primary_window":null,"secondary_window":null`:                                                                       false,
		`"primary_window":null,"secondary_window":` + codexWindowJSON(100, 604800, now.Add(time.Hour)):                        false,
		`"primary_window":null,"secondary_window":` + codexWindowJSON(10, 18000, now.Add(time.Hour)):                          false,
		`"primary_window":` + codexWindowJSON(10, 18000, now.Add(time.Hour)):                                                  true,
		`"primary_window":` + codexWindowJSON(10, 18000, now.Add(time.Hour)) + `,"secondary_window":` + week:                  true,
		`"primary_window":` + codexWindowJSON(10, 18000, now.Add(time.Hour)) + `,"secondary_window":{"used_percent":"other"}`: false,
	} {
		a := &slot{account: account{Provider: "codex", Bucket: "one"}}
		windows, blocked := a.windows(fmt.Appendf(nil, common, rate), now.UnixMilli())
		if (len(windows) == 1) != want || blocked.all == want {
			t.Errorf("%s: windows=%d blocked=%t", rate, len(windows), blocked.all)
		}
	}
}

// From provider answers through the slot to the wire. The five-hour zero
// outlives answers that no longer mention it, but not its own reset.
func TestWeeklyOnlyPlanFromAnswerToAdmission(t *testing.T) {
	for _, provider := range []string{"claude", "codex"} {
		t.Run(provider, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				start := time.Now()
				reset, day := start.Add(10*time.Minute), start.Add(24*time.Hour)
				answer := func(session string) string {
					if provider == "claude" {
						if session != "null" {
							session = fmt.Sprintf(`{"utilization":%s,"resets_at":%q}`, session, reset.Format(time.RFC3339))
						}
						return fmt.Sprintf(`{"five_hour":%s,"seven_day":{"utilization":10,"resets_at":%q}}`, session, day.Format(time.RFC3339))
					}
					week := codexWindowJSON(10, 604800, day)
					if session == "null" {
						return `{"rate_limit":{"primary_window":` + week + `,"secondary_window":null}}`
					}
					used, _ := json.Number(session).Float64()
					return `{"rate_limit":{"primary_window":` + codexWindowJSON(used, 18000, reset) + `,"secondary_window":` + week + `}}`
				}
				body := answer("null")
				f, a := quotaSlot(t, provider, func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, body) })
				a.Models = []model{{Model: codexModel, Aliases: []string{}}}
				f.linkQuotas()
				read := func(healthy, noSession bool, windows int) {
					t.Helper()
					r := httptest.NewRequestWithContext(t.Context(), "POST", "/inventory", nil)
					r.Header.Set("Authorization", "Bearer "+f.key)
					w := httptest.NewRecorder()
					f.ServeHTTP(w, r)
					var rows []struct {
						Healthy   bool
						NoSession *bool
						Windows   []window
					}
					if err := json.Unmarshal(w.Body.Bytes(), &rows); err != nil || len(rows) != 1 {
						t.Fatalf("%s %v", w.Body, err)
					}
					row := rows[0]
					if row.Healthy != healthy || (row.NoSession != nil && *row.NoSession) != noSession || len(row.Windows) != windows || strings.Contains(w.Header().Get("X-Pool-Usage-Shape"), "invalid") {
						t.Errorf("%s %s", w.Body, w.Header().Get("X-Pool-Usage-Shape"))
					}
				}
				read(true, true, 1)
				checkAdmission(t, a, true)

				time.Sleep(time.Minute)
				body = answer("100")
				read(true, false, 2)
				checkAdmission(t, a, false)

				time.Sleep(time.Minute)
				body = answer("null")
				read(false, false, 0)
				checkAdmission(t, a, false)

				time.Sleep(time.Until(reset))
				read(true, true, 1)
				checkAdmission(t, a, true)

				time.Sleep(time.Minute)
				reset = time.Now().Add(5 * time.Hour)
				body = answer("50")
				read(true, false, 2)
				checkAdmission(t, a, true)
			})
		})
	}
}

// The Gateway's own test drafts, declares, samples and stores what this
// proxy sends for the same answers. Hold both sides to one file. A bubble's
// clock is fixed, so the reply is the same on every run.
func TestWeeklyOnlySnapshotsMatchTheGatewayFixture(t *testing.T) {
	const file = "testdata/weekly-only.json"
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	type step struct {
		Name     string          `json:"name"`
		Claude   json.RawMessage `json:"claude"`
		Codex    json.RawMessage `json:"codex"`
		Snapshot json.RawMessage `json:"snapshot"`
	}
	var steps []step
	if err := json.Unmarshal(raw, &steps); err != nil {
		t.Fatal(err)
	}
	synctest.Test(t, func(t *testing.T) {
		var current step
		f, seed := quotaSlot(t, "claude", func(w http.ResponseWriter, r *http.Request) {
			if strings.HasSuffix(r.URL.Path, "/oauth/usage") {
				w.Write(current.Claude)
			} else {
				w.Write(current.Codex)
			}
		})
		_, c, err := seed.read(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		f.slots, f.order = map[string]*slot{}, []string{"one", "two"}
		for name, m := range map[string]string{"one": sonnetModel, "two": codexModel} {
			a := &slot{vault: seed.vault, transport: seed.transport, account: account{Provider: "claude", Account: name, Bucket: name, MaxStreams: 2, Models: []model{{Model: m, Aliases: []string{}}}}}
			if name == "two" {
				a.Provider = "codex"
				if _, err := a.swap(t.Context(), "empty", c, signIn); err != nil {
					t.Fatal(err)
				}
			}
			f.slots[name] = a
		}
		f.linkQuotas()
		if err := f.enableSnapshot("1"); err != nil {
			t.Fatal(err)
		}
		changed := false
		for i := range steps {
			current = steps[i]
			f.inventory(t.Context())
			f.publishSnapshot()
			got := *f.snapshot.Load()
			var want bytes.Buffer
			if json.Compact(&want, current.Snapshot) != nil || want.String() != string(got) {
				changed = true
				steps[i].Snapshot = got
				t.Errorf("%s: the proxy sent %s", current.Name, got)
			}
			time.Sleep(time.Minute)
		}
		if changed && os.Getenv("UPDATE_FIXTURE") == "1" {
			data, err := json.MarshalIndent(steps, "", "  ")
			if err != nil || os.WriteFile(file, append(data, '\n'), 0o644) != nil {
				t.Fatal("cannot update the fixture", err)
			}
		}
	})
}
