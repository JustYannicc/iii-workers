package main

import (
	"fmt"
	"net/http"
	"strings"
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
	synctest.Test(t, func(t *testing.T) {
		body := withCodex(10, "")
		f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, body) })
		a.Models = []model{{Model: "test"}}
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
		body = withCodex(10, `,"credits":{"has_credits":true,"unlimited":false,"balance":"5"}`)
		time.Sleep(time.Minute)
		check(false)
		time.Sleep(time.Minute)
		check(false)
		body = withCodex(10, `,"credits":{"has_credits":false,"unlimited":false,"balance":"0"}`)
		time.Sleep(time.Minute)
		check(true)
	})
}
