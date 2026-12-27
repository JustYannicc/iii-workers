package main

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

// What the writer is told of one account, or nothing.
func toldOf(t *testing.T, f *lab, account string) string {
	t.Helper()
	parts := strings.Split(accountsOut(t, f), ";")
	if parts[0] != "v1" {
		t.Fatalf("no list: %q", parts)
	}
	for _, part := range parts[1:] {
		if words, ok := strings.CutPrefix(part, account+"="); ok {
			return words
		}
	}
	return ""
}

// Whoever looks for an account without a working sign-in needs the reason too.
func TestARecordWithoutASignInSaysWhy(t *testing.T) {
	hex := strings.Repeat("c", 64)
	for _, tc := range []struct{ name, record, want string }{
		{"never signed in", "empty", "no_sign_in"},
		{"signed out by an administrator", "pool-v1.empty." + hex, "signed_out"},
		{"a later release's record", "pool-v2.empty." + hex, "unreadable"},
		{"not a record", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "unreadable"},
		{"a renewal nobody finished", "claim", "unconfirmed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := signedIn(t)
			a := f.slots["one"]
			if tc.record == "claim" {
				if _, err := a.swap(t.Context(), a.reading.version, credential{Subject: "fake"}, refreshClaim); err != nil {
					t.Fatal(err)
				}
			} else {
				f.store.mu.Lock()
				f.store.data["one"] = tc.record
				f.store.mu.Unlock()
			}
			// The second look knows the record by its mark alone.
			for look := range 2 {
				if got := toldOf(t, f, "one"); got != tc.want {
					t.Fatalf("look %d: got %q, want %q", look, got, tc.want)
				}
			}
			if got := toldOf(t, f, "two"); got != "" {
				t.Fatalf("a signed-in account is out: %q", got)
			}
			// Without an answer from the store nobody knows what it holds now.
			f.store.refuse.Store(true)
			if got := toldOf(t, f, "one"); got != "" {
				t.Fatalf("remembered %q without an answer", got)
			}
		})
	}
}

func TestARefusedSignInSaysSo(t *testing.T) {
	const paid = `,"extra_usage":{"is_enabled":true}`
	for _, provider := range []string{"codex", "claude"} {
		t.Run(provider, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				status, body := 200, ""
				f, _ := quotaSlot(t, provider, func(w http.ResponseWriter, _ *http.Request) {
					w.WriteHeader(status)
					fmt.Fprint(w, body)
				})
				check := func(what, want string) {
					t.Helper()
					if got := toldOf(t, f, "one"); got != want {
						t.Fatalf("%s: got %q, want %q", what, got, want)
					}
					time.Sleep(time.Hour / 60)
				}
				good := quotaBody(provider, 10)
				body = good
				check("connected", "")
				status = 401
				check("401", "refused")
				status = 403
				check("403", "denied")
				// Neither a fault nor a limit of the provider says anything of the sign-in.
				status = 500
				check("500", "")
				status = 200
				check("connected again", "")
				body = quotaBody(provider, 100)
				check("used up", "")
				body = `{}`
				check("no limits", "")
				if provider == "claude" {
					body = strings.TrimSuffix(good, "}") + paid + "}"
				} else {
					body = strings.TrimSuffix(good, "}") + `,"credits":{"has_credits":true,"unlimited":false}}`
				}
				// It has a list of its own.
				check("paid use", "")
				if provider == "claude" {
					body = fmt.Sprintf(`{"five_hour":{"utilization":1,"resets_at":%[1]q},"seven_day":null,"limits":[{"kind":"weekly_scoped","percent":5,"resets_at":%[1]q,"scope":{"model":{"display_name":"Opus"}}}]}`, stamp(time.Now().Add(time.Hour)))
					check("no common week", "")
				}
				status = 429
				check("429", "")
			})
		})
	}
}
