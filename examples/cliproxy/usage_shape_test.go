package main

import (
	"bytes"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

const fableModel = "claude-fable-5-2"
const sonnetModel = "claude-sonnet-4-6"

func TestClaudeUsageShape(t *testing.T) {
	const legacy = `{"utilization":10,"resets_at":%[1]q}`
	const common = `"five_hour":` + legacy + `,"seven_day":` + legacy
	const six = common + `,"seven_day_opus":` + legacy + `,"seven_day_sonnet":` + legacy + `,"seven_day_cowork":` + legacy + `,"seven_day_oauth_apps":` + legacy
	const fable = `{"kind":"weekly_scoped","percent":80,"resets_at":%[1]q,"scope":{"model":{"display_name":"Fable"}}}`
	const weekly = `{"kind":"weekly_all","percent":10,"resets_at":%[1]q}`
	const session = `{"kind":"session","percent":10,"resets_at":%[1]q}`
	for _, tc := range []struct {
		name, body         string
		count              int
		notice, all, fable bool
	}{
		{"legacy", six, 6, false, false, false},
		{"new", common + `,"limits":[` + session + "," + weekly + "," + fable + "]", 3, false, false, false},
		{"all", six + `,"limits":[` + fable + "]", 7, false, false, false},
		{"without model", common + `,"limits":[` + session + "," + weekly + "]", 2, false, false, false},
		{"null", common + `,"seven_day_opus":null,"limits":null,"extra_usage":null,"future":null`, 2, false, false, false},
		{"metadata", common + `,"future":"private","stats":{"label":"private","remaining":"unknown"},"seven_day_omelette":{}`, 2, true, false, false},
		{"new positive", common + `,"limits":[{"kind":"future","percent":1}]`, 2, true, false, false},
		{"new exhausted", common + `,"limits":[{"kind":"future","percent":100}]`, 0, true, true, true},
		{"new scoped", common + `,"limits":[{"kind":"future","percent":100,"scope":{"model":{"display_name":"Fable"}}}]`, 2, true, false, true},
		{"nested scoped", common + `,"limits":[{"kind":"future","scope":{"model":{"display_name":"Fable"}},"rate_limit":{"allowed":false}}]`, 2, true, false, true},
		{"nested unscoped", common + `,"future":{"limits":[{"quota":{"limit_reached":true}}]}`, 0, true, true, true},
		{"unidentified exhausted", common + `,"seven_day_overage_included":{"utilization":100}`, 0, true, true, true},
		{"fable exhausted", common + `,"limits":[` + strings.Replace(fable, ":80", ":100", 1) + "]", 3, false, false, false},
		{"fable malformed", common + `,"limits":[` + strings.Replace(fable, ":80", ":null", 1) + "]", 2, true, false, true},
		{"fable null reset", common + `,"limits":[` + strings.Replace(fable, "%[1]q", "null", 1) + "]", 3, false, false, false},
		{"fable missing reset", common + `,"limits":[` + strings.Replace(fable, `,"resets_at":%[1]q`, "", 1) + "]", 3, false, false, false},
		{"fable malformed reset", common + `,"limits":[` + strings.Replace(fable, "%[1]q", `"not-a-time"`, 1) + "]", 2, true, false, true},
		{"fable reset conflict", common + `,"limits":[` + fable + "," + strings.Replace(fable, "%[1]q", "%[2]q", 1) + "]", 3, true, false, true},
		{"metadata with an unrelated type", common + `,"future":{"allowed":"not a status","remaining":"unknown"}`, 2, true, false, false},
		{"malformed list", common + `,"limits":{}`, 0, false, false, false},
		{"malformed entry", common + `,"limits":[null]`, 0, false, false, false},
		{"disabled", common + `,"extra_usage":{"is_enabled":false}`, 2, false, false, false},
		{"paid", common + `,"extra_usage":{"is_enabled":true}`, 0, false, false, false},
		{"no week", `"five_hour":` + legacy + `,"limits":[` + weekly + "]", 0, false, false, false},
		{"null session", `"five_hour":null,"seven_day":` + legacy, 1, false, false, false},
		{"malformed week", `"five_hour":` + legacy + `,"seven_day":{}`, 0, false, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var report bytes.Buffer
			_, a := quotaSlot(t, "claude", func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "GET" || r.URL.Path != "/api/oauth/usage" {
					t.Error("wrong request")
				}
				now := time.Now().UTC()
				fmt.Fprintf(w, "{"+tc.body+"}", now.Add(time.Hour).Format(time.RFC3339), now.Add(2*time.Hour).Format(time.RFC3339))
			})
			a.report = &report
			r := a.probe(t.Context())
			if !r.Connected || r.Healthy != (tc.count > 0) || len(r.Windows) != tc.count || r.blocked.all != tc.all || r.blocked.denies(fableModel) != tc.fable || r.blocked.denies(sonnetModel) != tc.all {
				t.Errorf("healthy=%t, windows=%d, account veto=%t, model vetoes=%d", r.Healthy, len(r.Windows), r.blocked.all, len(r.blocked.models))
			}
			a.observe(t.Context(), "", credential{}, false, 0)
			want := ""
			if tc.notice {
				want = "pool-proxy: unrecognized or inconsistent usage data\n"
			}
			if report.String() != want {
				t.Errorf("unexpected signal %q", report.String())
			}
		})
	}
}

func TestDuplicateCommonWeek(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Minute)
	reset := now.Add(time.Hour)
	for _, tc := range []struct {
		skew              int
		percent           float64
		remaining, offset int
		notice            bool
	}{
		{-60, 10.5, 8950, -60, false}, {60, 9, 9000, 0, false}, {70, 100, 0, 0, true}, {-70, 30, 7000, 0, true}, {0, 80, 2000, 0, true},
	} {
		var report bytes.Buffer
		a := slot{account: account{Provider: "claude"}, report: &report}
		body := fmt.Sprintf(`{"five_hour":{"utilization":1,"resets_at":%[1]q},"seven_day":{"utilization":10,"resets_at":%[1]q},"limits":[{"kind":"weekly_all","percent":%[2]g,"resets_at":%[3]q}]}`, reset.Format(time.RFC3339), tc.percent, reset.Add(time.Duration(tc.skew)*time.Second).Format(time.RFC3339))
		windows, _ := a.windows([]byte(body), now.UnixMilli())
		if len(windows) != 2 || windows[1].Remaining != tc.remaining || windows[1].ResetAt != reset.UnixMilli()+int64(tc.offset)*1000 || (report.Len() > 0) != tc.notice {
			t.Errorf("%+v gave %+v", tc, windows)
		}
	}
}

func TestScopedAdmission(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		body := strings.TrimSuffix(quotaBody("claude", 10), "}") + `,"limits":[{"kind":"future","percent":100,"scope":{"model":{"display_name":"Fable"}}}]}`
		f, a, b := sharedPair(t, "claude", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, body) })
		a.Models = []model{{Model: fableModel}, {Model: sonnetModel}}
		b.Models = a.Models
		rows := f.inventory(t.Context())
		if len(rows) != 4 || rows[0].Healthy || !rows[1].Healthy || f.describe(rows, time.Now().UnixMilli())[0].Status != "connected" {
			t.Fatalf("model eligibility %+v", rows)
		}
		for _, id := range []string{sonnetModel, fableModel} {
			_, _, err := a.admitRequest(t.Context(), nil, id, nil)
			if (err == nil) != (id == sonnetModel) {
				t.Fatal("wrong admission", id, err)
			}
		}
		body = strings.TrimSuffix(quotaBody("claude", 10), "}") + `,"limits":[{"kind":"future","percent":100}]}`
		r := b.observe(t.Context(), "", credential{}, false, 0)
		b.quota.veto(b.beginObservation().active, r)
		if _, _, err := a.admitRequest(t.Context(), nil, sonnetModel, nil); err == nil {
			t.Fatal("unscoped zero failed to veto older cached capacity")
		}
	})
}

// The HTTP /usage shape in openai/codex#11260 nests primary_window
// inside rate_limit. WebSocket events have a different representation.
func TestCodexUsageShape(t *testing.T) {
	now := time.Now()
	base := strings.TrimSuffix(quotaBody("codex", 10), "}")
	for _, tc := range []struct {
		name, used string
		all, spark bool
	}{
		{"feature", "1", false, false}, {"feature", "100", true, true}, {"feature", "null", true, true}, {"GPT-5.3-Codex-Spark", "100", false, true}, {"GPT-5.3-Codex-Spark", "null", false, true},
	} {
		var report bytes.Buffer
		a := slot{account: account{Provider: "codex"}, report: &report}
		body := base + fmt.Sprintf(`,"additional_rate_limits":[{"limit_name":%q,"metered_feature":"codex_other","rate_limit":{"allowed":true,"limit_reached":false,"primary_window":{"used_percent":%s,"limit_window_seconds":18000,"reset_at":%d}}}]}`, tc.name, tc.used, now.Add(time.Hour).Unix())
		windows, blocked := a.windows([]byte(body), now.UnixMilli())
		if (len(windows) == 0) != tc.all || blocked.denies("gpt-5.3-codex-spark") != tc.spark || blocked.denies("gpt-5") != tc.all || report.Len() == 0 {
			t.Errorf("unexpected Codex result %+v %+v", windows, blocked)
		}
	}
}

func TestFableVetoAlsoAppliesToFallback(t *testing.T) {
	a := slot{account: account{Provider: "claude", Bucket: "a"}}
	now := time.Now()
	reset := now.Add(time.Hour).Format(time.RFC3339)
	body := strings.TrimSuffix(quotaBody("claude", 10), "}") + fmt.Sprintf(`,"seven_day_opus":{"utilization":100,"resets_at":%[1]q},"limits":[{"kind":"weekly_scoped","percent":100,"resets_at":%[1]q,"scope":{"model":{"display_name":"Fable"}}}]}`, reset)
	windows, blocked := a.windows([]byte(body), now.UnixMilli())
	r := reading{Windows: windows, blocked: blocked, Connected: true, Healthy: true, ObservedAt: now.UnixMilli()}
	for _, id := range []string{sonnetModel, fableModel} {
		if a.fallbackMatches(r, r.ObservedAt, id, a.claudeFingerprint(r, id)) != (id == sonnetModel) {
			t.Fatal("wrong fallback eligibility", id)
		}
	}
}

func TestCodexUnits(t *testing.T) {
	a := slot{account: account{Provider: "codex"}}
	for percent, want := range map[string]int{"0": 10000, "0.4": 9960, "1": 9900, "1.5": 9850, "99.6": 40, "100": 0} {
		body := strings.ReplaceAll(quotaBody("codex", 10), `"used_percent":10`, `"used_percent":`+percent)
		windows, _ := a.windows([]byte(body), time.Now().UnixMilli())
		if len(windows) != 2 || windows[0].Remaining != want || windows[1].Remaining != want {
			t.Fatalf("%s: %+v", percent, windows)
		}
	}
}

func TestCommonDuplicateWithInvalidReset(t *testing.T) {
	a := slot{account: account{Provider: "claude"}}
	body := strings.TrimSuffix(quotaBody("claude", 10), "}") + `,"limits":[{"kind":"weekly_all","resets_at":"invalid","percent":100}]}`
	windows, _ := a.windows([]byte(body), time.Now().UnixMilli())
	if len(windows) != 2 || windows[1].Remaining != 0 {
		t.Fatal("ignored exhausted duplicate with malformed reset")
	}
}
