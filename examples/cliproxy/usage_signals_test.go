package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func TestUsageHeader(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		calls := 0
		body := strings.TrimSuffix(quotaBody("claude", 10), "}") + `,"private":{"percent":100,"scope":{"model":{"display_name":"private"}}}}`
		f, a := quotaSlot(t, "claude", func(w http.ResponseWriter, _ *http.Request) {
			calls++
			fmt.Fprint(w, body)
		})
		a.Models = []model{{Model: "test"}, {Model: "other"}}
		check := func(path string, authorized bool, status int, want string) {
			t.Helper()
			req := httptest.NewRequest("POST", path, nil)
			if authorized {
				req.Header.Set("Authorization", "Bearer "+f.key)
			}
			w := httptest.NewRecorder()
			f.ServeHTTP(w, req)
			got := w.Header().Get("X-Pool-Usage-Shape")
			if w.Code != status || got != want || len(got) > 256 || strings.Contains(w.Body.String(), "private") || strings.Contains(w.Body.String(), "unknown_field") {
				t.Fatalf("%s status=%d header=%q", path, w.Code, got)
			}
		}
		check("/inventory", false, 403, "")
		check("/accounting", true, 200, "")
		for range 2 {
			check("/inventory", true, 200, "v1;claude=checked,unknown_field,unknown_exhausted;codex=unchecked")
		}
		if calls != 1 {
			t.Fatal("cached inventory made another usage request")
		}
		time.Sleep(time.Minute)
		body = quotaBody("claude", 10)
		check("/inventory", true, 200, "v1;claude=checked;codex=unchecked")
	})
}

func TestUsageCodes(t *testing.T) {
	base := strings.TrimSuffix(quotaBody("claude", 10), "}")
	for _, tc := range []struct{ provider, body, state, want string }{
		{"claude", base + `,"extra_usage":{"is_enabled":true}}`, "unchecked", "extra_usage_enabled"},
		{"claude", `{}`, "unchecked", "invalid_usage"},
		{"claude", base + fmt.Sprintf(`,"limits":[{"kind":"weekly_all","percent":70,"resets_at":%q}]}`, time.Now().Add(time.Hour).Format(time.RFC3339)), "checked", "conflicting_windows"},
		{"codex", `{}`, "unchecked", "invalid_usage"},
		{"codex", strings.TrimSuffix(quotaBody("codex", 10), "}") + `,"additional_rate_limits":[{}]}`, "checked", "additional_limit,additional_blocked"},
		{"codex", strings.TrimSuffix(quotaBody("codex", 10), "}") + `,"credits":{"has_credits":true,"unlimited":false,"balance":"9.99"}}`, "unchecked", "credits_available"},
		{"codex", strings.TrimSuffix(quotaBody("codex", 10), "}") + `,"credits":7}`, "unchecked", "credits_unclear"},
	} {
		a := slot{account: account{Provider: tc.provider}}
		_, blocks := a.windows([]byte(tc.body), time.Now().UnixMilli())
		row := route{Provider: tc.provider, Billing: "quota", reading: reading{blocked: blocks}}
		missing := route{Provider: tc.provider, Billing: "quota"}
		if !strings.Contains(usageHeader([]route{row, row}), tc.provider+"="+tc.state+","+tc.want) || !strings.Contains(usageHeader([]route{row, missing}), tc.provider+"=unchecked,"+tc.want) {
			t.Fatal(tc.want, usageHeader([]route{row, missing}))
		}
	}
}
