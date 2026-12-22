package main

import (
	"fmt"
	"testing"
	"time"
)

func TestFableWeek(t *testing.T) {
	const now = int64(1800000000000)
	at := time.UnixMilli(now).UTC()
	common := at.Add(time.Hour).Format(time.RFC3339)
	reset := at.Add(24 * time.Hour)
	for _, usage := range []string{
		`"seven_day_fable":{"utilization":%[1]d,"resets_at":%[2]q}`,
		`"limits":[{"kind":"weekly_scoped","percent":%[1]d,"resets_at":%[2]q,"scope":{"model":{"display_name":"Fable 5.2"}}}]`,
	} {
		for _, used := range []int{0, 80, 100} {
			body := fmt.Sprintf(`{"five_hour":{"utilization":10,"resets_at":%[1]q},"seven_day":{"utilization":10,"resets_at":%[1]q},%[2]s}`, common, fmt.Sprintf(usage, used, reset.Format(time.RFC3339)))
			a := slot{account: account{Provider: "claude", Account: "a", Bucket: "a"}}
			windows, blocked := a.windows([]byte(body), now)
			if len(windows) != 3 || windows[2].Bucket != "a-seven_day_fable" || windows[2].Remaining != 10000-used*100 || windows[2].ResetAt != reset.UnixMilli() || windows[2].PeriodMs != weekMs {
				t.Fatalf("wrong Fable week: %+v", windows)
			}
			r := reading{Connected: true, Healthy: true, ObservedAt: now, Windows: windows, blocked: blocked}
			if r.usableAt(now) != (used < 100) {
				t.Fatal("wrong ordinary eligibility")
			}
			for _, id := range []string{fableModel, sonnetModel, "claude-opus-4-6", "claude-haiku-5-5"} {
				proof := a.claudeFingerprint(r, id)
				if a.fallbackMatches(r, now, id, proof) != (used == 100 && id != fableModel) {
					t.Fatal("wrong fallback eligibility", id)
				}
				a.Shared = true
				if a.fallbackMatches(r, now, id, proof) {
					t.Fatal("shared quota qualified")
				}
				a.Shared = false
			}
			windows[1].Remaining = 0
			if r.usableAt(now) || a.fallbackMatches(r, now, fableModel, a.claudeFingerprint(r, fableModel)) {
				t.Fatal("empty common week ignored")
			}
		}
	}
}
