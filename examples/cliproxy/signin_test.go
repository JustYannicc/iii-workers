package main

import (
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

var otherSession = strings.Repeat("c", 64)

func (f *lab) post(path, account, body string) (int, string) {
	r := httptest.NewRequest("POST", path, strings.NewReader(body))
	r.Header.Set("Authorization", "Bearer "+f.key)
	r.Header.Set("X-Pool-Account", account)
	w := httptest.NewRecorder()
	f.ServeHTTP(w, r)
	return w.Code, w.Body.String()
}

func startBody(session string) string { return `{"session":"` + session + `"}` }

func completeBody(session, callback string) string {
	data, _ := json.Marshal(map[string]string{"session": session, "callback": callback})
	return string(data)
}

// startOver starts a sign-in through the handler and returns its callback.
func startOver(t *testing.T, f *lab, account, session string) string {
	t.Helper()
	code, body := f.post("/start", account, startBody(session))
	var reply map[string]string
	if code != 200 || json.Unmarshal([]byte(body), &reply) != nil {
		t.Fatalf("start: got %d %q", code, body)
	}
	u, err := url.Parse(reply["url"])
	if err != nil {
		t.Fatal(err)
	}
	return u.Query().Get("redirect_uri") + "?code=test&state=" + u.Query().Get("state")
}

func wantAnswer(t *testing.T, what string, code int, body string, want int) {
	t.Helper()
	if code != want || body != "" {
		t.Fatalf("%s: got %d %q, want %d with an empty body", what, code, body, want)
	}
}

func wantPending(t *testing.T, f *lab, account string, want bool) {
	t.Helper()
	code, body := f.post("/sign-in/pending", account, "{}")
	var got map[string]bool
	if code != 200 || json.Unmarshal([]byte(body), &got) != nil || len(got) != 1 || got["pending"] != want {
		t.Fatalf("%s: got %d %q, want pending %t", account, code, body, want)
	}
}

func (f *lab) writes() int {
	f.store.mu.Lock()
	defer f.store.mu.Unlock()
	return f.store.writes
}

func TestStartHeldByAnotherBinding(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	first := startOver(t, f, "one", session)
	held := a.pending.Load()

	// Another binding cannot take over an unexpired sign-in, and learns nothing
	// beyond the refusal.
	code, body := f.post("/start", "one", startBody(otherSession))
	wantAnswer(t, "start by another binding", code, body, 409)
	if a.pending.Load() != held {
		t.Fatal("a refused start replaced the pending sign-in")
	}
	// The other slot is not held.
	startOver(t, f, "two", otherSession)

	// The same binding replaces its own, so a lost reply never locks it out;
	// the replaced sign-in can no longer complete.
	second := startOver(t, f, "one", session)
	if a.pending.Load() == held {
		t.Fatal("the same binding did not replace its own sign-in")
	}
	code, body = f.post("/complete", "one", completeBody(session, first))
	wantAnswer(t, "complete of a replaced sign-in", code, body, 409)
	if code, body := f.post("/complete", "one", completeBody(session, second)); code != 204 || body != "" {
		t.Fatalf("complete: got %d %q", code, body)
	}

	// Once a sign-in expires, another binding may start.
	startOver(t, f, "one", session)
	a.pending.Load().until = time.Now().Add(-time.Second)
	startOver(t, f, "one", otherSession)
}

func TestSignInRefusals(t *testing.T) {
	f := setup(t)
	a := f.slots["three"]

	// Nothing pending at all.
	code, body := f.post("/complete", "three", completeBody(session, "https://example.com/?code=x&state=y"))
	wantAnswer(t, "complete with nothing pending", code, body, 409)

	cb := startOver(t, f, "three", session)
	held := a.pending.Load()
	for what, in := range map[string]string{
		"another binding":   completeBody(otherSession, cb),
		"a malformed one":   completeBody("short", cb),
		"a different state": completeBody(session, strings.Replace(cb, "state=", "state=x", 1)),
		"a second code":     completeBody(session, cb+"&code=2"),
		"another host":      completeBody(session, strings.Replace(cb, "localhost", "127.0.0.1", 1)),
		"a fragment":        completeBody(session, cb+"#x"),
		"no callback":       completeBody(session, ""),
	} {
		code, body := f.post("/complete", "three", in)
		wantAnswer(t, "complete with "+what, code, body, 409)
		if a.pending.Load() != held {
			t.Fatalf("complete with %s changed the pending sign-in", what)
		}
	}
	if f.grants.Load() != 0 || f.writes() != 0 {
		t.Fatal("a refused complete reached the provider or the vault")
	}

	// Expired, then spent: both refused as a state that no longer holds.
	a.pending.Load().until = time.Now().Add(-time.Second)
	code, body = f.post("/complete", "three", completeBody(session, cb))
	wantAnswer(t, "complete after expiry", code, body, 409)
	cb = startOver(t, f, "three", session)
	if code, _ := f.post("/complete", "three", completeBody(session, cb)); code != 204 {
		t.Fatalf("complete: got %d", code)
	}
	code, body = f.post("/complete", "three", completeBody(session, cb))
	wantAnswer(t, "a spent state", code, body, 409)

	// A running credential change holds every step without waiting.
	cb = startOver(t, f, "three", session)
	if !a.gate.enter(t.Context(), true) {
		t.Fatal("gate")
	}
	code, body = f.post("/start", "three", startBody(session))
	wantAnswer(t, "start during a change", code, body, 409)
	code, body = f.post("/complete", "three", completeBody(session, cb))
	wantAnswer(t, "complete during a change", code, body, 409)
	a.gate.leave()

	// A provider that never answers spends the sign-in and writes nothing.
	writes := f.writes()
	f.proxy.Close()
	code, body = f.post("/complete", "three", completeBody(session, cb))
	wantAnswer(t, "complete without the provider", code, body, 409)
	if f.writes() != writes || a.pending.Load() != nil {
		t.Fatal("a failed exchange wrote or kept the sign-in")
	}

	// Slots this command does not sign in stay 403.
	f.slots["two"].Provider = "xai"
	for _, path := range []string{"/start", "/complete"} {
		code, body = f.post(path, "missing", startBody(session))
		wantAnswer(t, path+" for an unknown slot", code, body, 403)
		code, body = f.post(path, "two", startBody(session))
		wantAnswer(t, path+" for an unsupported slot", code, body, 403)
	}
	code, body = f.post("/start", "one", startBody("short"))
	wantAnswer(t, "start with a malformed binding", code, body, 403)
}

func TestSignInServiceSlot(t *testing.T) {
	f := setup(t)
	base := f.slots["one"]
	p, err := configure([]byte("["+geminiSlot+"]"), f.key, base.vault, base.transport)
	if err != nil {
		t.Fatal(err)
	}
	service := &lab{pool: p, store: f.store, proxy: f.proxy}
	for _, path := range []string{"/start", "/complete", "/sign-in/pending"} {
		body := startBody(session)
		if path == "/sign-in/pending" {
			body = "{}"
		}
		code, reply := service.post(path, "slot-a", body)
		wantAnswer(t, path+" for a service slot", code, reply, 403)
	}
}

func TestSignInUnconfirmedWrite(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]

	// The provider issued a credential and the vault did not confirm storing
	// it: the answer must not read as "nothing happened".
	cb := startOver(t, f, "one", session)
	f.store.mu.Lock()
	f.store.failAt = f.store.writes + 1
	f.store.mu.Unlock()
	code, body := f.post("/complete", "one", completeBody(session, cb))
	wantAnswer(t, "an unconfirmed write", code, body, 502)
	if f.grants.Load() != 1 || f.writes() != 1 || a.pending.Load() != nil {
		t.Fatal("expected one exchange, one attempted write and a spent sign-in")
	}

	// A record the vault will not read stops the step before the exchange:
	// nothing was written.
	cb = startOver(t, f, "one", session)
	f.store.mu.Lock()
	f.store.denied = true
	f.store.mu.Unlock()
	code, body = f.post("/complete", "one", completeBody(session, cb))
	wantAnswer(t, "an unreadable record before the exchange", code, body, 409)
	if f.grants.Load() != 1 {
		t.Fatal("exchanged a code without reading the record")
	}
}

func TestSignInRefusedCredentialWritesNothing(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	loginSlot(t, a)
	// The record now holds a credential for one provider account; a sign-in
	// that comes back as another account is refused before any write.
	raw, old, err := a.read(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	old.Subject = "someone-else"
	if _, err := a.swap(t.Context(), raw, old, signIn); err != nil {
		t.Fatal(err)
	}
	writes := f.writes()
	cb := startOver(t, f, "one", session)
	code, body := f.post("/complete", "one", completeBody(session, cb))
	wantAnswer(t, "a credential for another provider account", code, body, 409)
	if f.writes() != writes {
		t.Fatal("wrote a credential commit refused")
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

	// A sign-in past its five minutes no longer counts.
	start(t, a)
	a.pending.Load().until = time.Now().Add(-time.Second)
	wantPending(t, f, "one", false)

	// The answer carries nothing of the sign-in.
	start(t, a)
	_, body := f.post("/sign-in/pending", "one", "{}")
	if strings.Contains(body, a.pending.Load().state) || strings.Contains(body, session) || strings.Contains(body, "http") {
		t.Fatal("the pending answer carried part of the sign-in")
	}

	// A running credential change is pending, answered at once rather than
	// after it: a refresh or a sign-in step in flight.
	a.pending.Store(nil)
	if !a.gate.enter(t.Context(), false) {
		t.Fatal("gate")
	}
	a.gate.rotating()
	wantPending(t, f, "one", true)
	a.gate.leave()
	wantPending(t, f, "one", false)

	// An ordinary reader holding the slot does not make it pending, and the
	// read does not wait for it.
	if !a.gate.enter(t.Context(), false) {
		t.Fatal("gate")
	}
	wantPending(t, f, "one", false)
	a.gate.leave()

	f.slots["three"].Provider = "xai"
	code, reply := f.post("/sign-in/pending", "three", "{}")
	wantAnswer(t, "unsupported slot", code, reply, 403)

	for _, tc := range []struct{ account, body string }{
		{"missing", "{}"},
		{"one", startBody(session)},
		{"one", `{"callback":"x"}`},
		{"one", `{"other":1}`},
	} {
		if code, body := f.post("/sign-in/pending", tc.account, tc.body); code < 400 || body != "" {
			t.Fatalf("%v: got %d %q", tc, code, body)
		}
	}
}
