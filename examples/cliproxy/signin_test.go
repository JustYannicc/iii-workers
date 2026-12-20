package main

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func (f *lab) pending(account, body string) (int, string) {
	r := httptest.NewRequest("POST", "/sign-in/pending", strings.NewReader(body))
	r.Header.Set("Authorization", "Bearer "+f.key)
	r.Header.Set("X-Pool-Account", account)
	w := httptest.NewRecorder()
	f.ServeHTTP(w, r)
	return w.Code, w.Body.String()
}

func wantPending(t *testing.T, f *lab, account string, want bool) {
	t.Helper()
	code, body := f.pending(account, "{}")
	var got map[string]bool
	if code != 200 || json.Unmarshal([]byte(body), &got) != nil || len(got) != 1 || got["pending"] != want {
		t.Fatalf("%s: got %d %q, want pending %t", account, code, body, want)
	}
}

func TestSignInPending(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	wantPending(t, f, "one", false)
	callback := start(t, a)
	wantPending(t, f, "one", true)
	wantPending(t, f, "two", false)
	if err := a.complete(t.Context(), session, callback); err != nil {
		t.Fatal(err)
	}
	wantPending(t, f, "one", false)

	// A login past its five minutes no longer counts.
	start(t, a)
	a.pending.until = time.Now().Add(-time.Second)
	wantPending(t, f, "one", false)

	// The answer carries nothing of the login.
	start(t, a)
	_, body := f.pending("one", "{}")
	if strings.Contains(body, a.pending.state) || strings.Contains(body, session) || strings.Contains(body, "http") {
		t.Fatal("the pending answer carried part of the login")
	}

	// During a credential change the slot answers nothing rather than wait.
	if !a.gate.enter(t.Context(), true) {
		t.Fatal("gate")
	}
	if code, body := f.pending("one", "{}"); code != 403 || body != "" {
		t.Fatalf("during a change: got %d %q", code, body)
	}
	a.gate.leave()
	wantPending(t, f, "one", true)

	f.slots["three"].Provider = "xai"
	if code, body := f.pending("three", "{}"); code != 403 || body != "" {
		t.Fatalf("unsupported slot: got %d %q", code, body)
	}

	for _, tc := range []struct{ account, body string }{
		{"missing", "{}"},
		{"one", `{"session":"` + session + `"}`},
		{"one", `{"callback":"x"}`},
		{"one", `{"other":1}`},
	} {
		if code, body := f.pending(tc.account, tc.body); code < 400 || body != "" {
			t.Fatalf("%v: got %d %q", tc, code, body)
		}
	}
}
