package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

// saysOver reports for which accounts readiness says that the access in the
// record it names has ended. Every other read has to stay without that word.
func saysOver(t *testing.T, f *lab) func() string {
	t.Helper()
	client := f.slots["one"].vault.client
	transport := client.Transport
	var mu sync.Mutex
	said := map[string]bool{}
	client.Transport = transportFunc(func(r *http.Request) (*http.Response, error) {
		if over := r.Header.Get(endedHeader); over != "" {
			body, _ := r.GetBody()
			var in struct{ Account string }
			if over != "1" || r.Header.Get("X-Pool-Probe") == "" || r.Header.Get(knownHeader) == "" || json.NewDecoder(body).Decode(&in) != nil {
				t.Error("the word was sent without a ticket or a record")
			}
			mu.Lock()
			said[in.Account] = true
			mu.Unlock()
		}
		return transport.RoundTrip(r)
	})
	ticket := strings.Repeat("b", 64)
	return func() string {
		t.Helper()
		f.store.mu.Lock()
		f.store.wantProbe = ticket
		f.store.mu.Unlock()
		if !f.checkRecords(t.Context(), ticket) {
			t.Fatal("not ready")
		}
		f.store.mu.Lock()
		f.store.wantProbe = ""
		f.store.mu.Unlock()
		mu.Lock()
		defer mu.Unlock()
		var names []string
		for _, name := range labAccounts {
			if said[name] {
				names = append(names, name)
			}
		}
		clear(said)
		return strings.Join(names, " ")
	}
}

func TestReadinessSaysWhoseAccessHasEnded(t *testing.T) {
	f := signedIn(t)
	over := saysOver(t, f)
	if got := over(); got != "" {
		t.Fatal("a live access counts as ended:", got)
	}
	plant(t, f.slots["one"], "old", time.Time{}, expiryFloor-time.Second)
	plant(t, f.slots["two"], "old", time.Time{}, expiryFloor+time.Minute)
	if got := over(); got != "one" {
		t.Fatal("want one, got", got)
	}
	// Another proxy process finds the same in the records themselves. It knows
	// no record at its first look, so it names none.
	for _, a := range f.slots {
		a.found.Store(nil)
	}
	if got := over(); got != "" {
		t.Fatal("said of a record that was not named:", got)
	}
	if got := over(); got != "one" {
		t.Fatal("want one from its record, got", got)
	}
	// Other reads name records too, and say nothing of it.
	f.vaultReady(t.Context())
	f.slots["one"].admit(t.Context(), nil)
	plant(t, f.slots["one"], "new", time.Time{}, time.Hour)
	if got := over(); got != "" {
		t.Fatal("still said after the renewal:", got)
	}
}

// Readiness must never call an access ended that requests are served on, nor
// the other way round.
func TestReadinessAndRequestsAgreeOnTheEnd(t *testing.T) {
	f := signedIn(t)
	over := saysOver(t, f)
	a := f.slots["one"]
	for _, left := range []time.Duration{-time.Hour, 0, expiryFloor - time.Second, expiryFloor + 30*time.Second, time.Hour} {
		plant(t, a, "access", time.Time{}, left)
		a.found.Store(nil)
		over()
		_, _, err := a.current(t.Context(), false)
		if said := over() == "one"; said != (err != nil) {
			t.Fatalf("%v left: readiness says ended=%t, a request gets %v", left, said, err)
		}
	}
	// A record has its end by the wall clock. What a write leaves behind must
	// not go by another one, or the two part when the clock is set.
	plant(t, a, "access", time.Time{}, time.Hour)
	if ends := a.found.Load().ends; ends.IsZero() || ends != ends.Round(0) {
		t.Fatal("the end is kept with a reading of the other clock")
	}
}

func TestAClaimHasNoAccessAndNobodysHasNoEnd(t *testing.T) {
	f := signedIn(t)
	over := saysOver(t, f)
	a := f.slots["one"]
	raw, _, err := a.read(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.swap(t.Context(), raw, credential{Subject: "fake"}, refreshClaim); err != nil {
		t.Fatal(err)
	}
	f.store.mu.Lock()
	f.store.data["two"] = "empty"
	f.store.data["three"] = "pool-v1.empty." + strings.Repeat("d", 64)
	f.store.mu.Unlock()
	for range 2 {
		over()
		if got := over(); got != "one" {
			t.Fatal("want the claim alone, got", got)
		}
		// The same for a process that finds them in the records.
		for _, a := range f.slots {
			a.found.Store(nil)
		}
	}
}
