package main

import (
	"context"
	"errors"
	"net/http"
	"sync/atomic"
	"testing"
	"time"
)

// Wait until the slot's record no longer holds the planted credential.
func awaitCommit(t *testing.T, a *slot) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if _, c, err := a.read(t.Context()); err == nil && c.Access != "old" && c.Access != "" {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("the rotation did not commit")
}

// Wait until the fixture has received a claim, without a fixed sleep.
func awaitClaim(t *testing.T, f *lab, done <-chan struct{}) {
	t.Helper()
	for {
		f.store.mu.Lock()
		claimed := len(f.store.steps) > 0 && f.store.steps[len(f.store.steps)-1] == "claim"
		f.store.mu.Unlock()
		if claimed {
			return
		}
		select {
		case <-done:
			t.Fatal("the probe ended before claiming")
		case <-time.After(time.Millisecond):
		}
	}
}

func TestOnlyAClaimWaitsPastTheVaultTimeout(t *testing.T) {
	f := setup(t)
	v := f.slots["one"].vault
	if v.clientFor(refreshClaim).Timeout != 0 {
		t.Fatal("a claim is cut off by the ordinary vault timeout")
	}
	for _, m := range []mutation{refreshCommit, signIn, enroll, ""} {
		if v.clientFor(m).Timeout != 15*time.Second {
			t.Fatal("only a claim may wait past fifteen seconds", m)
		}
	}
}

func TestOnlyAClaimConflictMeansNothingWritten(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	loginSlot(t, a)
	raw, c, err := a.read(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	f.store.mu.Lock()
	f.store.drain = drainRefusal
	f.store.mu.Unlock()
	if _, err := a.swap(t.Context(), raw, c, refreshCommit); err == nil || errors.Is(err, notRotated) {
		t.Fatal("a refused commit was read as nothing written")
	}
	if _, err := a.swap(t.Context(), raw, c, refreshClaim); !errors.Is(err, notRotated) {
		t.Fatal("a refused claim was not read as nothing written")
	}
}

func TestRefusedDrainLetsReadersWaitInstead(t *testing.T) {
	inUsage, release := make(chan struct{}), make(chan struct{})
	var f *lab
	var armed bool
	f = setupWithHandler(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if armed && r.URL.Path == "/backend-api/wham/usage" {
			inUsage <- struct{}{}
			<-release
		}
		f.vendor(w, r)
	}))
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, time.Hour)
	f.store.mu.Lock()
	f.store.drain = drainRefusal
	f.store.mu.Unlock()
	armed = true
	done := make(chan struct{})
	go func() {
		defer close(done)
		a.probe(t.Context())
	}()
	<-inUsage
	a.gate.mu.Lock()
	changing := a.gate.changing
	a.gate.mu.Unlock()
	close(release)
	<-done
	if changing {
		t.Fatal("readers stayed refused after the gateway wrote nothing")
	}
}

func TestFloorIsCheckedAfterTheClaim(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	loginSlot(t, a)
	expires := time.Now().Add(expiryFloor + 300*time.Millisecond)
	plant(t, a, "old", time.Time{}, time.Until(expires))
	hold := make(chan struct{})
	f.store.mu.Lock()
	f.store.hold, f.store.drain = hold, drainRefusal
	f.store.mu.Unlock()
	done := make(chan struct{})
	var connected bool
	go func() {
		defer close(done)
		connected = a.probe(t.Context()).Connected
	}()
	awaitClaim(t, f, done)
	// The credential crosses the floor while the gateway drains; the margin
	// covers the stored expiry being set a little after this one.
	for time.Until(expires) > expiryFloor-100*time.Millisecond {
		time.Sleep(10 * time.Millisecond)
	}
	close(hold)
	<-done
	if connected {
		t.Fatal("a credential that crossed the floor during the claim was kept")
	}
}

func TestBackoffIsAQuarterOfAShortRemainder(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, 10*time.Minute)
	f.store.mu.Lock()
	f.store.drain = drainRefusal
	f.store.mu.Unlock()
	a.probe(t.Context())
	wait := time.Until(a.claimAfter)
	if wait < 2*time.Minute || wait > 150*time.Second {
		t.Fatal("backoff should be a quarter of ten minutes", wait)
	}
}

func TestShutdownLetsGoOfAWaitingClaim(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, time.Hour)
	grants := f.grants.Load()
	hold := make(chan struct{})
	f.store.mu.Lock()
	f.store.hold = hold
	f.store.mu.Unlock()
	done := make(chan struct{})
	go func() {
		defer close(done)
		a.probe(t.Context())
	}()
	awaitClaim(t, f, done)
	// Shutdown lets go of the claim while the gateway still drains, so the
	// stop needs no drain to end.
	f.rotations.stopClaims()
	bounded, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	if !f.rotations.wait(bounded) {
		t.Fatal("shutdown did not let go of the waiting claim")
	}
	<-done
	_, c, err := a.read(t.Context())
	if err != nil || c.Access != "old" || f.grants.Load() != grants {
		t.Fatal("a claim let go at shutdown changed the record or reached the provider")
	}
	close(hold)

	// After shutdown began, a due slot claims nothing and keeps serving.
	b := f.slots["three"]
	loginSlot(t, b)
	plant(t, b, "old", time.Time{}, time.Hour)
	f.store.mu.Lock()
	f.store.hold = nil
	before := f.store.writes
	f.store.mu.Unlock()
	if !b.probe(context.Background()).Connected {
		t.Fatal("a valid slot closed during shutdown")
	}
	f.store.mu.Lock()
	defer f.store.mu.Unlock()
	if f.store.writes != before {
		t.Fatal("a claim started after shutdown began")
	}
}

func TestShutdownWaitsForACommit(t *testing.T) {
	inExchange, release := make(chan struct{}), make(chan struct{})
	var f *lab
	var armed atomic.Bool
	f = setupWithHandler(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if armed.Load() && (r.URL.Path == "/oauth/token" || r.URL.Path == "/v1/oauth/token") {
			inExchange <- struct{}{}
			<-release
		}
		f.vendor(w, r)
	}))
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, time.Hour)
	grants := f.grants.Load()
	armed.Store(true)
	done := make(chan struct{})
	go func() {
		defer close(done)
		a.probe(t.Context())
	}()
	<-inExchange
	// The claim is written and the provider is exchanging: shutdown waits.
	f.rotations.stopClaims()
	settled := make(chan bool, 1)
	bounded, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	go func() { settled <- f.rotations.wait(bounded) }()
	select {
	case <-settled:
		t.Fatal("shutdown did not wait for a rotation past its claim")
	case <-time.After(100 * time.Millisecond):
	}
	close(release)
	if !<-settled {
		t.Fatal("wait gave up")
	}
	<-done
	_, c, err := a.read(t.Context())
	if err != nil || c.Access == "old" || c.Access == "" || f.grants.Load() != grants+1 {
		t.Fatal("a rotation past its claim was cut off at shutdown")
	}
}

func TestInventoryUsesItsBudget(t *testing.T) {
	budget := inventoryBudget
	inventoryBudget = 5 * time.Second
	t.Cleanup(func() { inventoryBudget = budget })
	f := setup(t)
	a := f.slots["one"]
	loginSlot(t, a)
	loginSlot(t, f.slots["three"])
	plant(t, a, "old", time.Time{}, time.Hour)
	hold := make(chan struct{})
	f.store.mu.Lock()
	f.store.hold = hold
	f.store.mu.Unlock()
	rows := make(chan []route, 1)
	returned := make(chan struct{})
	go func() {
		defer close(returned)
		rows <- f.inventory(t.Context())
	}()
	// The claim is held by the gateway's drain; the inventory still answers
	// once its budget is spent.
	awaitClaim(t, f, returned)
	var got []route
	select {
	case got = <-rows:
	case <-time.After(15 * time.Second):
		close(hold)
		t.Fatal("the inventory waited for a rotation past its budget")
	}
	connected := map[string]bool{}
	for _, r := range got {
		connected[r.Account] = r.Connected
	}
	close(hold)
	if connected["one"] || !connected["three"] {
		t.Fatal("the inventory waited for a rotation, or hid a settled slot", connected)
	}
	// The rotation goes on without its inventory.
	awaitCommit(t, a)
}
