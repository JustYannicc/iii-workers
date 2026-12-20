package main

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestRefreshDue(t *testing.T) {
	now := time.Now()
	for _, tc := range []struct {
		name            string
		issued, expires time.Duration
		due             bool
	}{
		{"record from before issue times, within the lead", 0, time.Hour, true},
		{"record from before issue times, beyond the lead", 0, 3 * time.Hour, false},
		{"short lifetime, first half", -10 * time.Minute, 50 * time.Minute, false},
		{"short lifetime, second half", -40 * time.Minute, 20 * time.Minute, true},
		{"long lifetime, beyond the lead", -time.Hour, 7 * time.Hour, false},
		{"long lifetime, within the lead", -6 * time.Hour, 90 * time.Minute, true},
		{"tiny lifetime keeps the floor", -20 * time.Second, 50 * time.Second, true},
	} {
		c := credential{Expires: now.Add(tc.expires)}
		if tc.issued != 0 {
			c.Issued = now.Add(tc.issued)
		}
		if refreshDue(c, now) != tc.due {
			t.Error(tc.name)
		}
	}
}

// Rewrite the signed-in record's access token and times, keeping its identity,
// as a record written before issue times or long ago would look.
func plant(t *testing.T, a *slot, access string, issued time.Time, expires time.Duration) {
	t.Helper()
	raw, c, err := a.read(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	c.Access, c.Issued, c.Expires = access, issued, time.Now().Add(expires)
	if _, err := a.swap(t.Context(), raw, c, refreshCommit); err != nil {
		t.Fatal(err)
	}
}

func TestOnlyTheProbeRefreshes(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	record := func() string {
		f.store.mu.Lock()
		defer f.store.mu.Unlock()
		return f.store.data["one"]
	}
	loginSlot(t, a)
	// A pool starts on a record whose remaining lifetime is already inside
	// the lead and that carries no issue time.
	seen := a.reading
	plant(t, a, "old", time.Time{}, time.Hour)
	// Keep the last reading for the new record, so only the credential decides.
	seen.version = record()
	a.reading = seen
	grants := f.grants.Load()
	if w := f.request("one", false); w.Code != 200 || f.credential.Load() != "Bearer old" || f.grants.Load() != grants {
		t.Fatal("a request refreshed or refused a credential above the floor")
	}
	f.store.mu.Lock()
	written := len(f.store.steps)
	f.store.mu.Unlock()
	if r := a.probe(t.Context()); !r.usable() || f.grants.Load() != grants+1 {
		t.Fatal("the probe did not refresh a due credential once")
	}
	f.store.mu.Lock()
	steps := strings.Join(f.store.steps[written:], ",")
	operations := strings.Join(f.store.operations[written:], ",")
	f.store.mu.Unlock()
	if steps != "claim,commit" || operations != "refresh,refresh" {
		t.Fatal("a refresh did not mark its claim and commit", steps, operations)
	}
	_, c, err := a.read(t.Context())
	if err != nil || c.Issued.IsZero() || c.Access == "old" {
		t.Fatal("the refreshed record lacks its issue time")
	}
	a.reading.ObservedAt = 0
	if !a.probe(t.Context()).usable() || f.grants.Load() != grants+1 {
		t.Fatal("a fresh one-hour credential was refreshed again")
	}

	seen = a.reading
	plant(t, a, "expiring", time.Now().Add(-time.Hour), 30*time.Second)
	seen.version = record()
	a.reading = seen
	writes := func() int {
		f.store.mu.Lock()
		defer f.store.mu.Unlock()
		return f.store.writes
	}
	before, hits := writes(), f.hits.Load()
	if w := f.request("one", false); w.Code == 200 || f.hits.Load() != hits || f.grants.Load() != grants+1 || writes() != before {
		t.Fatal("a request used or refreshed a credential within the floor")
	}
}

func TestDrainRefusal(t *testing.T) {
	for _, tc := range []struct {
		name    string
		body    string
		expires time.Duration
		keeps   bool
	}{
		{"valid credential stays in use", drainRefusal, time.Hour, true},
		{"expiring credential is not used", drainRefusal, 30 * time.Second, false},
		{"another conflict is not a drain refusal", `{"status":"not_rotated","reason":"other"}`, time.Hour, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := setup(t)
			a := f.slots["one"]
			loginSlot(t, a)
			plant(t, a, "old", time.Time{}, tc.expires)
			f.store.mu.Lock()
			before := f.store.data["one"]
			f.store.mu.Unlock()
			grants := f.grants.Load()
			f.store.mu.Lock()
			f.store.drain = tc.body
			f.store.mu.Unlock()
			if a.probe(t.Context()).Connected != tc.keeps {
				t.Fatal("wrong answer after a refused drain")
			}
			f.store.mu.Lock()
			defer f.store.mu.Unlock()
			if f.grants.Load() != grants || f.store.data["one"] != before {
				t.Fatal("a refused drain reached the provider or changed the record")
			}
		})
	}
}

func TestRotationOutlivesTheProbe(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, time.Hour)
	grants := f.grants.Load()
	hold := make(chan struct{})
	f.store.mu.Lock()
	f.store.hold = hold
	f.store.mu.Unlock()
	// The probe's caller gives up while the gateway is still draining.
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() {
		defer close(done)
		a.probe(ctx)
	}()
	for {
		f.store.mu.Lock()
		claimed := len(f.store.steps) > 0 && f.store.steps[len(f.store.steps)-1] == "claim"
		f.store.mu.Unlock()
		if claimed {
			break
		}
		select {
		case <-done:
			t.Fatal("the probe ended before claiming")
		case <-time.After(time.Millisecond):
		}
	}
	cancel()
	close(hold)
	<-done
	_, c, err := a.read(t.Context())
	if err != nil || c.Access == "old" || c.Access == "" || f.grants.Load() != grants+1 {
		t.Fatal("a rotation was abandoned when its probe's caller left")
	}
}

func TestDrainRefusalBacksOff(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, time.Hour)
	f.store.mu.Lock()
	f.store.drain = drainRefusal
	before := f.store.writes
	f.store.mu.Unlock()
	if !a.probe(t.Context()).Connected {
		t.Fatal("a refused drain closed a valid slot")
	}
	a.reading.ObservedAt = 0
	if !a.probe(t.Context()).Connected {
		t.Fatal("a refused drain closed a valid slot on the next probe")
	}
	f.store.mu.Lock()
	defer f.store.mu.Unlock()
	if f.store.writes != before+1 {
		t.Fatal("the slot claimed again without waiting", f.store.writes-before)
	}
}

func TestOnlyAClaimCanBeRefusedAsADrain(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, time.Hour)
	f.store.mu.Lock()
	f.store.drain, f.store.drainStep = drainRefusal, "commit"
	f.store.mu.Unlock()
	if a.probe(t.Context()).Connected {
		t.Fatal("a refused commit was taken as nothing written")
	}
	_, c, err := a.read(t.Context())
	if err != nil || c.Access != "" {
		t.Fatal("the claim should remain for an operator to reconcile")
	}
}
