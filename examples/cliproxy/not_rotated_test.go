package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// Read slot one's settled status: a call whose probe makes a refresh claim
// answers at once from the rotation's reading, so when the call sent a claim,
// wait for the gate to open and ask again. Use only with no rotation out.
func statusOfOne(t *testing.T, f *lab) string {
	t.Helper()
	a := f.slots["one"]
	writes := func() int {
		f.store.mu.Lock()
		defer f.store.mu.Unlock()
		return f.store.writes
	}
	before := writes()
	status := capabilityNowOfOne(t, f)
	deadline := time.Now().Add(10 * time.Second)
	// A rotation ends only after its claim was answered, so once the gate
	// holds none, every claim this call sent has reached the vault.
	for a.gate.during() != nil {
		if time.Now().After(deadline) {
			t.Fatal("a rotation did not end")
		}
		select {
		case <-t.Context().Done():
			t.Fatal(t.Context().Err())
		case <-time.After(time.Millisecond):
		}
	}
	if writes() == before {
		return status
	}
	// What the rotation left, as the next probe reports it.
	return capabilityNowOfOne(t, f)
}

// Read slot one's row from the loopback /capabilities answer. The row must
// carry the four public fields and nothing else.
func capabilityNowOfOne(t *testing.T, f *lab) string {
	t.Helper()
	r := httptest.NewRequestWithContext(t.Context(), "POST", "/capabilities", nil)
	r.Header.Set("Authorization", "Bearer "+f.key)
	w := httptest.NewRecorder()
	f.ServeHTTP(w, r)
	var rows []map[string]string
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &rows) != nil {
		t.Fatalf("capabilities: %d", w.Code)
	}
	for _, row := range rows {
		if row["account"] != "one" {
			continue
		}
		if len(row) != 4 || row["provider"] != "codex" {
			t.Fatalf("capability row carries more than its public fields: %v", row)
		}
		if row["status"] == "not_rotated" && row["method"] != "loopback" {
			t.Fatalf("a slot that could not rotate changed its method: %v", row)
		}
		return row["status"]
	}
	t.Fatal("slot one is missing from the capabilities")
	return ""
}

func refuseDrains(f *lab, body, step string) {
	f.store.mu.Lock()
	defer f.store.mu.Unlock()
	f.store.drain, f.store.drainStep = body, step
}

func storedRecord(f *lab) string {
	f.store.mu.Lock()
	defer f.store.mu.Unlock()
	return f.store.data["one"]
}

// A signed-in slot whose credential is due, after one refused drain.
func refusedOnce(t *testing.T, expires time.Duration) (*lab, *slot) {
	t.Helper()
	f := setup(t)
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, expires)
	refuseDrains(f, drainRefusal, "")
	if got := statusOfOne(t, f); got != "not_rotated" {
		t.Fatal("a refused drain above the floor reported", got)
	}
	return f, a
}

// Stands for the backoff having passed, so the next probe claims again.
func backoffPassed(a *slot) { a.claimAfter = time.Time{} }

func TestRefusedDrainAboveTheFloorIsNotRotated(t *testing.T) {
	f, a := refusedOnce(t, time.Hour)
	// The old credential still serves requests while it waits.
	if w := f.request("one", false); w.Code != 200 || f.credential.Load() != "Bearer old" {
		t.Fatal("a slot that could not rotate stopped serving", w.Code)
	}
	// Later probes inside the backoff keep reporting it without claiming.
	f.store.mu.Lock()
	writes := f.store.writes
	f.store.mu.Unlock()
	a.reading.ObservedAt = 0
	if got := statusOfOne(t, f); got != "not_rotated" {
		t.Fatal("the next probe forgot the refused drain", got)
	}
	f.store.mu.Lock()
	defer f.store.mu.Unlock()
	if f.store.writes != writes {
		t.Fatal("a probe inside the backoff claimed again")
	}
}

func TestRefusedDrainAtTheFloorIsUnavailable(t *testing.T) {
	expires := time.Now().Add(expiryFloor + 2*time.Second)
	f, a := refusedOnce(t, time.Until(expires))
	// The margin covers the stored expiry being set a little after this one.
	for time.Until(expires) > expiryFloor-100*time.Millisecond {
		time.Sleep(10 * time.Millisecond)
	}
	backoffPassed(a)
	f.store.mu.Lock()
	writes := f.store.writes
	f.store.mu.Unlock()
	if got := statusOfOne(t, f); got != "unavailable" {
		t.Fatal("a refused drain at the floor reported", got)
	}
	f.store.mu.Lock()
	defer f.store.mu.Unlock()
	if f.store.writes != writes+1 {
		t.Fatal("the probe did not claim again at the floor")
	}
}

func TestExpiryEndsNotRotated(t *testing.T) {
	expires := time.Now().Add(expiryFloor + 2*time.Second)
	f, _ := refusedOnce(t, time.Until(expires))
	for time.Until(expires) > expiryFloor-100*time.Millisecond {
		time.Sleep(10 * time.Millisecond)
	}
	// Still inside the backoff: no claim, the credential just ran out.
	if got := statusOfOne(t, f); got != "unavailable" {
		t.Fatal("an expired credential reported", got)
	}
}

func TestCommitEndsNotRotated(t *testing.T) {
	f, a := refusedOnce(t, time.Hour)
	before := storedRecord(f)
	refuseDrains(f, "", "")
	backoffPassed(a)
	if got := statusOfOne(t, f); got != "connected" {
		t.Fatal("a committed refresh still reported", got)
	}
	if _, c, err := a.read(t.Context()); err != nil || c.Access == "old" || storedRecord(f) == before {
		t.Fatal("the refresh did not commit")
	}
}

func TestOtherConflictsAreNotNotRotated(t *testing.T) {
	for _, tc := range []struct{ name, body, step string }{
		{"claim refused for another reason", `{"status":"not_rotated","reason":"other"}`, "claim"},
		{"commit refused a drain", drainRefusal, "commit"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f, a := refusedOnce(t, time.Hour)
			refuseDrains(f, tc.body, tc.step)
			backoffPassed(a)
			if got := statusOfOne(t, f); got != "unavailable" {
				t.Fatal("a conflict that is no refused claim reported", got)
			}
		})
	}
}

// The refusal lives in memory. A restarted sidecar claims at its first due
// probe and reports what that claim gets, never a remembered refusal.
func TestRestartReportsTheNextClaim(t *testing.T) {
	for _, tc := range []struct {
		name, drain, want string
	}{
		{"gateway still refuses", drainRefusal, "not_rotated"},
		{"gateway now drains", "", "connected"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f, a := refusedOnce(t, time.Hour)
			restarted, err := configure([]byte(configJSON), f.key, a.vault, a.transport)
			if err != nil {
				t.Fatal(err)
			}
			f.pool = restarted
			refuseDrains(f, tc.drain, "")
			f.store.mu.Lock()
			writes := f.store.writes
			f.store.mu.Unlock()
			if got := statusOfOne(t, f); got != tc.want {
				t.Fatal("after a restart the slot reported", got)
			}
			f.store.mu.Lock()
			defer f.store.mu.Unlock()
			if f.store.writes == writes {
				t.Fatal("the restarted sidecar reported without claiming")
			}
		})
	}
}

func TestSignInEndsNotRotated(t *testing.T) {
	f, a := refusedOnce(t, time.Hour)
	refuseDrains(f, "", "")
	loginSlot(t, a)
	if got := statusOfOne(t, f); got != "connected" {
		t.Fatal("a new sign-in still reported", got)
	}
}

// A refusal that leaves the last fresh reading in place, as a drain shorter
// than the 45-second reuse window does, still reports the slot.
func TestRefusalOverAFreshReading(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, time.Hour)
	a.claimAfter = time.Now().Add(time.Hour)
	if got := statusOfOne(t, f); got != "connected" {
		t.Fatal("a due slot inside its backoff reported", got)
	}
	refuseDrains(f, drainRefusal, "")
	backoffPassed(a)
	version := a.reading.version
	if got := statusOfOne(t, f); got != "not_rotated" || a.reading.version != version {
		t.Fatal("a refusal over a fresh reading reported", got)
	}
}

// A credential the provider stops accepting is unavailable, refused drain or not.
func TestRevokedCredentialOutranksNotRotated(t *testing.T) {
	var revoked atomic.Bool
	var f *lab
	f = setupWithHandler(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if revoked.Load() && r.URL.Path == "/backend-api/wham/usage" {
			w.WriteHeader(401)
			return
		}
		f.vendor(w, r)
	}))
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, time.Hour)
	refuseDrains(f, drainRefusal, "")
	if got := statusOfOne(t, f); got != "not_rotated" {
		t.Fatal("a refused drain above the floor reported", got)
	}
	revoked.Store(true)
	a.reading.ObservedAt = 0
	if got := statusOfOne(t, f); got != "unavailable" {
		t.Fatal("a revoked credential reported", got)
	}
}

// not_rotated stands only in place of connected. A quota read that fails
// still says unknown_quota, as it would without the refused drain, so the
// gateway never sees not_rotated without the balances it checks.
func TestStaleQuotaOutranksNotRotated(t *testing.T) {
	var failing atomic.Bool
	var f *lab
	f = setupWithHandler(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if failing.Load() && r.URL.Path == "/backend-api/wham/usage" {
			w.WriteHeader(503)
			return
		}
		f.vendor(w, r)
	}))
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, time.Hour)
	refuseDrains(f, drainRefusal, "")
	failing.Store(true)
	if got := statusOfOne(t, f); got != "unknown_quota" {
		t.Fatal("a refused drain with an unread quota reported", got)
	}
	failing.Store(false)
	a.reading.ObservedAt = 0
	a.forgetFailedLooks() // the pause after the failed read is over
	if got := statusOfOne(t, f); got != "not_rotated" {
		t.Fatal("a refused drain with a fresh quota reported", got)
	}
}
