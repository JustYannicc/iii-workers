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
			// Without an answer from the store nobody knows what it holds now, and
			// an account that is out must not be missing from the list. The store
			// refuses the same way for a sign-out that was not finished.
			f.store.refuse.Store(true)
			for _, name := range []string{"one", "two"} {
				if got := toldOf(t, f, name); got != "not_read" {
					t.Fatalf("%s without an answer: got %q", name, got)
				}
			}
			f.store.refuse.Store(false)
			if got := toldOf(t, f, "two"); got != "" {
				t.Fatalf("still out with an answer: %q", got)
			}
		})
	}
}

func TestOnlyAnAccountThatShouldServeIsNotRead(t *testing.T) {
	for _, tc := range []struct {
		row  route
		want string
	}{
		{route{Provider: "claude", Billing: "quota"}, "not_read"},
		{route{Provider: "gemini-api", Billing: "metered"}, "not_read"},
		{route{Provider: "gemini-api", Billing: "metered", Inactive: true}, ""},
		// These slots are never read.
		{route{Provider: "meta", Billing: "quota"}, ""},
		{route{Provider: "codex", Billing: "quota", reading: reading{Connected: true}}, ""},
	} {
		if got, _ := tc.row.whyOut(); got != tc.want {
			t.Errorf("%+v: got %q, want %q", tc.row, got, tc.want)
		}
	}
}

// The pool keeps trying then, and the account comes back by itself. That is only
// said of a record that was read: a sign-in whose reply was lost leaves the old
// trouble behind, and nothing tries any more.
func TestAnEndedAccessIsToldOnlyOfARecordThatWasRead(t *testing.T) {
	f := setup(t)
	a := dueSlot(t, f, "one")
	b := breakRoute(t, f)
	b.at.Store(nameUnknown)
	plant(t, a, "old", time.Time{}, 30*time.Second)
	for look := range 3 {
		if got := toldOf(t, f, "one"); got != "expired" {
			t.Fatalf("look %d: got %q", look, got)
		}
		waitFor(t, "the end of the try", func() bool { return a.gate.during() == nil })
		retryNow(a)
	}
	if got := f.troubles(); !strings.HasPrefix(got, "v1;one=route_closed,") {
		t.Fatal("got", got)
	}
	f.store.refuse.Store(true)
	if got := toldOf(t, f, "one"); got != "not_read" {
		t.Fatalf("a record nobody gave: got %q", got)
	}
}

// A claim nobody answered leaves the account in doubt. Once its record was read
// unchanged it serves, also while it waits for the others to try again.
func TestAnAccountThatServesWhileItWaitsIsNotOut(t *testing.T) {
	f := setup(t)
	a := dueSlot(t, f, "one")
	breakRoute(t, f)
	f.store.mu.Lock()
	f.store.drain, f.store.drainStep = "gone", "claim"
	f.store.mu.Unlock()
	a.probe(t.Context())
	if got := f.troubles(); !strings.HasPrefix(got, "v1;one=unconfirmed,") {
		t.Fatal("got", got)
	}
	a.renewals.undecided("other", 0)
	a.renewals.undecided("another", 0)
	if !a.probe(t.Context()).usable() {
		t.Fatal("the unchanged sign-in does not serve")
	}
	if got := f.troubles(); !strings.HasPrefix(got, "v1;one=waits_for_others,") {
		t.Fatal("got", got)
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
				// What Claude said before still holds then.
				status = 500
				check("500", map[string]string{"claude": "denied"}[provider])
				status = 200
				check("connected again", "")
				if provider == "claude" {
					body = fmt.Sprintf(`{"five_hour":{"utilization":1,"resets_at":%[1]q},"seven_day":null,"limits":[{"kind":"weekly_scoped","percent":5,"resets_at":%[1]q,"scope":{"model":{"display_name":"Opus"}}}]}`, stamp(time.Now().Add(time.Hour)))
					check("no common week", "")
				}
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
				status = 429
				check("429", "")
			})
		})
	}
}
