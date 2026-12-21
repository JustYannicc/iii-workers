package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// A refresh claim waits as long as someone's request stays open on the
// account. Probes meanwhile report the slot from real readings on the
// credential still in force (pending.go), so how long that request runs never
// shows in what Watch reads.

// heldClaim signs slot one in on a due credential and starts a probe whose
// refresh claim the vault double holds until release is called; with refuse,
// the gateway then answers it as a refused drain.
func heldClaim(t *testing.T, f *lab, refuse bool) (release func()) {
	t.Helper()
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, time.Hour)
	if refuse {
		refuseDrains(f, drainRefusal, "claim")
	}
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
	var released atomic.Bool
	release = func() {
		if released.CompareAndSwap(false, true) {
			close(hold)
			<-done
		}
	}
	t.Cleanup(func() {
		release()
		awaitRotationEnd(t, a)
	})
	return release
}

// awaitRotationEnd waits until no rotation holds the slot. Every test that
// starts one waits for it before returning: the SDK joins concurrent refreshes
// of the same grant process-wide, and every lab's first grant has one name, so
// a rotation left running would hand the next test its outcome.
func awaitRotationEnd(t *testing.T, a *slot) {
	t.Helper()
	deadline := time.Now().Add(15 * time.Second)
	for a.gate.during() != nil {
		if time.Now().After(deadline) {
			t.Error("a rotation did not end")
			return
		}
		time.Sleep(time.Millisecond)
	}
}

func rowOfOne(t *testing.T, f *lab, path string) map[string]any {
	t.Helper()
	r := httptest.NewRequestWithContext(t.Context(), "POST", path, nil)
	r.Header.Set("Authorization", "Bearer "+f.key)
	w := httptest.NewRecorder()
	f.ServeHTTP(w, r)
	var rows []map[string]any
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &rows) != nil {
		t.Fatalf("%s: %d", path, w.Code)
	}
	for _, row := range rows {
		if row["account"] == "one" {
			return row
		}
	}
	t.Fatal("slot one is missing from", path)
	return nil
}

func TestWaitingClaimKeepsTheSlotsReading(t *testing.T) {
	f := setup(t)
	before := time.Now().UnixMilli()
	release := heldClaim(t, f, false)
	taken := f.slots["one"].gate.during().current().ObservedAt
	if taken < before {
		t.Fatal("the refresh did not read the slot before it claimed")
	}
	// Probes keep answering at once, from the reading on the old credential,
	// and never stamp it with a later time than it was taken.
	for range 3 {
		if got := capabilityNowOfOne(t, f); got != "connected" {
			t.Fatal("a slot whose claim waits reported", got)
		}
		row := rowOfOne(t, f, "/inventory")
		windows, _ := row["windows"].([]any)
		if row["connected"] != true || row["healthy"] != true || len(windows) == 0 || int64(row["observedAt"].(float64)) != taken {
			t.Fatal("the inventory row of a slot whose claim waits changed", row)
		}
	}
	// Requests are still refused while the claim is out.
	hits := f.hits.Load()
	if w := f.request("one", false); w.Code != 503 || f.hits.Load() != hits {
		t.Fatal("a request reached a slot whose claim waits", w.Code)
	}
	release()
	if got := statusOfOne(t, f); got != "connected" {
		t.Fatal("after the commit the slot reported", got)
	}
	if _, c, err := f.slots["one"].read(t.Context()); err != nil || c.Access == "old" {
		t.Fatal("the refresh did not commit")
	}
}

// usageSeen records which access token each usage read carried.
func usageSeen(f **lab, revoked *atomic.Bool, seen *atomic.Value) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/backend-api/wham/usage" {
			seen.Store(r.Header.Get("Authorization"))
			if revoked.Load() {
				w.WriteHeader(401)
				return
			}
		}
		(*f).vendor(w, r)
	})
}

// ageView makes the waiting refresh's reading look as old as one an ordinary
// probe would no longer reuse, keeping it otherwise valid.
func ageView(a *slot) {
	view := a.gate.during()
	view.mu.Lock()
	defer view.mu.Unlock()
	view.shown.ObservedAt -= reuseMs + 1000
}

func TestWaitingClaimReadsAgainOnTheOldCredential(t *testing.T) {
	var f *lab
	var revoked atomic.Bool
	var seen atomic.Value
	f = setupWithHandler(t, usageSeen(&f, &revoked, &seen))
	heldClaim(t, f, false)
	a := f.slots["one"]
	ageView(a)
	seen.Store("")
	before := time.Now().UnixMilli()
	if got := capabilityNowOfOne(t, f); got != "connected" {
		t.Fatal("a slot whose claim waits reported", got)
	}
	if seen.Load() != "Bearer old" {
		t.Fatal("the probe did not read the provider again on the credential in force", seen.Load())
	}
	if at := a.gate.during().current().ObservedAt; at < before || at > time.Now().UnixMilli() {
		t.Fatal("the new reading does not carry its own time", at)
	}
	// A credential the provider stops accepting reads unavailable, claim or not.
	revoked.Store(true)
	ageView(a)
	asked := time.Now()
	if got := capabilityNowOfOne(t, f); got != "unavailable" {
		t.Fatal("a revoked credential whose claim waits reported", got)
	}
	// One read, then the answer: never read after read until the budget ends.
	if waited := time.Since(asked); waited > 4*time.Second {
		t.Fatal("a probe kept reading again instead of answering", waited)
	}
}

// holdCommit makes the vault double hold the next commit; it returns a
// channel closed once the commit arrives, and the release.
func holdCommit(t *testing.T, f *lab) (reached <-chan struct{}, release func()) {
	t.Helper()
	hold, arrived := make(chan struct{}), make(chan struct{})
	f.store.mu.Lock()
	f.store.commitHold, f.store.commitReached = hold, arrived
	f.store.mu.Unlock()
	var once atomic.Bool
	release = func() {
		if once.CompareAndSwap(false, true) {
			close(hold)
		}
	}
	t.Cleanup(release)
	return arrived, release
}

// Once the claim is answered the credential may be replaced at any moment: no
// probe reads on it again, and the reading taken right after the answer
// stands, with its own time, until the commit.
func TestAnsweredClaimShowsTheLastReading(t *testing.T) {
	var f *lab
	var usage atomic.Int32
	f = setupWithHandler(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/backend-api/wham/usage" {
			usage.Add(1)
		}
		f.vendor(w, r)
	}))
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, time.Hour)
	reached, release := holdCommit(t, f)
	before := usage.Load()
	done := make(chan struct{})
	go func() {
		defer close(done)
		a.probe(t.Context())
	}()
	select {
	case <-reached:
	case <-done:
		t.Fatal("the rotation ended before its commit")
	}
	answeredBy := time.Now().UnixMilli()
	view := a.gate.during()
	view.mu.Lock()
	open, last := view.open, view.shown
	view.mu.Unlock()
	// One read before the claim, one after its answer, both on the old
	// credential, before the exchange replaced it.
	if open || usage.Load() != before+2 || last.ObservedAt <= 0 || last.ObservedAt > answeredBy {
		t.Fatal("no reading was taken after the claim's answer", open, usage.Load()-before, last.ObservedAt)
	}
	reads := usage.Load()
	ageView(a)
	aged := last.ObservedAt - reuseMs - 1000
	if got := capabilityNowOfOne(t, f); got != "connected" || usage.Load() != reads || a.gate.during().current().ObservedAt != aged {
		t.Fatal("a probe read again on a credential that may be replaced, or re-stamped the reading", got)
	}
	release()
	<-done
	if got := statusOfOne(t, f); got != "connected" {
		t.Fatal("after the commit the slot reported", got)
	}
}

func TestRefusedWaitingClaimKeepsTheSlotsReading(t *testing.T) {
	f := setup(t)
	release := heldClaim(t, f, true)
	if got := capabilityNowOfOne(t, f); got != "connected" {
		t.Fatal("a slot whose claim waits reported", got)
	}
	release()
	if got := statusOfOne(t, f); got != "not_rotated" {
		t.Fatal("after the refusal the slot reported", got)
	}
}

// The gateway decodes these fields as lists and refuses the whole inventory
// over a null.
var listFields = []string{"windows", "aliases"}

func assertNoNullLists(t *testing.T, f *lab, label string) {
	t.Helper()
	for _, path := range []string{"/inventory", "/accounting"} {
		r := httptest.NewRequestWithContext(t.Context(), "POST", path, nil)
		r.Header.Set("Authorization", "Bearer "+f.key)
		w := httptest.NewRecorder()
		f.ServeHTTP(w, r)
		var rows []map[string]json.RawMessage
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &rows) != nil {
			t.Fatalf("%s %s: %d", label, path, w.Code)
		}
		for _, row := range rows {
			for _, field := range listFields {
				if !strings.HasPrefix(string(row[field]), "[") {
					t.Fatalf("%s %s: %s is %s", label, path, field, row[field])
				}
			}
		}
	}
}

func TestNoInventoryRowCarriesANullList(t *testing.T) {
	budget := inventoryBudget
	inventoryBudget = 300 * time.Millisecond
	t.Cleanup(func() { inventoryBudget = budget })
	base := setup(t)
	data := strings.Replace(configJSON, "\n]", ",\n"+geminiSlot+",\n"+`{"inactive":true,`+strings.Replace(geminiSlot, `"slot-a"`, `"slot-b"`, 1)[1:]+"\n]", 1)
	p, err := configure([]byte(data), base.key, base.slots["one"].vault, base.slots["one"].transport)
	if err != nil {
		t.Fatal(err)
	}
	f := &lab{pool: p, store: base.store, proxy: base.proxy}
	loginSlot(t, f.slots["three"])
	// Signed out, metered without a key, inactive, and settled slots.
	assertNoNullLists(t, f, "settled")
	// A slot whose refresh claim waits past the budget.
	heldClaim(t, f, false)
	assertNoNullLists(t, f, "claim waiting")
	// Every probe outlasting its budget: a vault that never answers.
	f.store.silent.Store(true)
	t.Cleanup(func() { f.store.silent.Store(false) })
	assertNoNullLists(t, f, "vault silent")
}

func TestWaitingClaimFixtureForWatch(t *testing.T) {
	// The shapes Watch's identity test feeds its collector
	// (workers/watch/tests/waiting-claim.test.ts) are what this sidecar
	// answers while a claim waits and after it is refused.
	f := setup(t)
	release := heldClaim(t, f, true)
	type shape struct {
		Method       string `json:"method"`
		Status       string `json:"status"`
		Connected    bool   `json:"connected"`
		Healthy      bool   `json:"healthy"`
		Windows      bool   `json:"windows"`
		ObservedAtIs string `json:"observedAt"`
	}
	read := func() shape {
		capability := map[string]string{}
		r := httptest.NewRequestWithContext(t.Context(), "POST", "/capabilities", nil)
		r.Header.Set("Authorization", "Bearer "+f.key)
		w := httptest.NewRecorder()
		f.ServeHTTP(w, r)
		var rows []map[string]string
		if json.Unmarshal(w.Body.Bytes(), &rows) != nil {
			t.Fatal("capabilities")
		}
		for _, row := range rows {
			if row["account"] == "one" {
				capability = row
			}
		}
		row := rowOfOne(t, f, "/inventory")
		windows, _ := row["windows"].([]any)
		at := int64(row["observedAt"].(float64))
		observed := "the reading's own time"
		if at <= 0 || at > time.Now().UnixMilli() {
			observed = "none"
		}
		return shape{capability["method"], capability["status"], row["connected"] == true, row["healthy"] == true, len(windows) > 0, observed}
	}
	waiting := read()
	release()
	got := map[string]shape{"waiting": waiting, "refused": read()}
	want, err := os.ReadFile("testdata/waiting-claim.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture map[string]shape
	if json.Unmarshal(want, &fixture) != nil {
		t.Fatal("testdata/waiting-claim.json")
	}
	for k, v := range got {
		if fixture[k] != v {
			t.Fatalf("the sidecar's %s answer is %+v, the fixture Watch tests says %+v", k, v, fixture[k])
		}
	}
}

// A sign-in after a rotation holds the slot as before: probes read it as not
// connected, never as the finished rotation's reading.
func TestSignInAfterARotationShowsNoOldReading(t *testing.T) {
	f := setup(t)
	release := heldClaim(t, f, false)
	release()
	a := f.slots["one"]
	if !a.gate.enter(t.Context(), true) {
		t.Fatal("no change could take the slot")
	}
	defer a.gate.leave()
	if r := a.probe(t.Context()); r.Connected || len(r.Windows) != 0 {
		t.Fatal("a probe during a sign-in reported a reading", r.Connected, len(r.Windows))
	}
}

// A read on the old credential still out when the claim is answered must not
// replace the reading taken after the answer: the exchange may already have
// replaced that credential, so what it sees says nothing about the slot.
func TestLateReadAfterTheAnswerIsDropped(t *testing.T) {
	var f *lab
	var blockRead atomic.Bool
	readOut, readBack := make(chan struct{}), make(chan struct{})
	f = setupWithHandler(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/backend-api/wham/usage" && blockRead.CompareAndSwap(true, false) {
			close(readOut)
			<-readBack
			w.WriteHeader(401)
			return
		}
		f.vendor(w, r)
	}))
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, time.Hour)
	hold := make(chan struct{})
	f.store.mu.Lock()
	f.store.hold = hold
	f.store.mu.Unlock()
	reached, release := holdCommit(t, f)
	rotated := make(chan struct{})
	go func() {
		defer close(rotated)
		a.probe(t.Context())
	}()
	awaitClaim(t, f, rotated)
	ageView(a)
	blockRead.Store(true)
	late := make(chan reading, 1)
	go func() { late <- a.probe(t.Context()) }()
	<-readOut
	close(hold)
	<-reached
	shown := a.gate.during().current()
	close(readBack)
	if r := <-late; !r.Connected || !a.gate.during().current().Connected || a.gate.during().current().ObservedAt != shown.ObservedAt {
		t.Fatal("a read that came back after the claim's answer replaced the reading taken after it", r.Connected, r.ObservedAt)
	}
	release()
	<-rotated
}

// Probes that ask while a read on the old credential is out wait for it, as
// an ordinary probe waits behind another, and never take the older reading.
func TestProbesWaitForTheReadOut(t *testing.T) {
	var f *lab
	var block atomic.Bool
	out, back := make(chan struct{}), make(chan struct{})
	f = setupWithHandler(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/backend-api/wham/usage" && block.CompareAndSwap(true, false) {
			close(out)
			<-back
		}
		f.vendor(w, r)
	}))
	heldClaim(t, f, false)
	a := f.slots["one"]
	// Older than any reading the sidecar calls fresh.
	view := a.gate.during()
	view.mu.Lock()
	view.shown.ObservedAt -= 2 * reuseMs
	view.mu.Unlock()
	block.Store(true)
	answers := make(chan string, 2)
	go func() { answers <- capabilityNowOfOne(t, f) }()
	<-out
	go func() { answers <- capabilityNowOfOne(t, f) }()
	close(back)
	for range 2 {
		if got := <-answers; got != "connected" {
			t.Fatal("a probe took the older reading while a read was out", got)
		}
	}
}

// The refresh reads the provider right before it claims, never reusing a
// reading an ordinary probe would still reuse.
func TestClaimStartsFromAFreshRead(t *testing.T) {
	var f *lab
	var usage atomic.Int32
	f = setupWithHandler(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/backend-api/wham/usage" {
			usage.Add(1)
		}
		f.vendor(w, r)
	}))
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, time.Hour)
	a.claimAfter = time.Now().Add(time.Hour)
	if !a.probe(t.Context()).Healthy {
		t.Fatal("no reading before the claim")
	}
	backoffPassed(a)
	hold := make(chan struct{})
	f.store.mu.Lock()
	f.store.hold = hold
	f.store.mu.Unlock()
	reads := usage.Load()
	done := make(chan struct{})
	go func() {
		defer close(done)
		a.probe(t.Context())
	}()
	defer func() {
		close(hold)
		<-done
		awaitRotationEnd(t, a)
	}()
	awaitClaim(t, f, done)
	if usage.Load() != reads+1 {
		t.Fatal("the claim reused a reading instead of reading the provider", usage.Load()-reads)
	}
}

// A failed read after the answer keeps a reading an ordinary probe would still
// reuse, with its own time, instead of blanking the slot until the commit.
func TestFailedLastReadKeepsAYoungReading(t *testing.T) {
	var f *lab
	var failing atomic.Bool
	f = setupWithHandler(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/backend-api/wham/usage" && failing.Load() {
			w.WriteHeader(503)
			return
		}
		f.vendor(w, r)
	}))
	releaseClaim := heldClaim(t, f, false)
	a := f.slots["one"]
	before := a.gate.during().current()
	failing.Store(true)
	reached, release := holdCommit(t, f)
	go releaseClaim()
	select {
	case <-reached:
	case <-time.After(10 * time.Second):
		f.store.mu.Lock()
		steps := slices.Clone(f.store.steps)
		f.store.mu.Unlock()
		t.Fatal("no commit arrived", steps, f.grants.Load())
	}
	if got := capabilityNowOfOne(t, f); got != "connected" || a.gate.during().current().ObservedAt != before.ObservedAt {
		t.Fatal("a failed read after the answer blanked a young reading", got)
	}
	failing.Store(false)
	release()
	awaitRotationEnd(t, a)
}

// A probe still waiting for the read on the old credential when its
// inventory's budget ends reads as not connected, as a probe waiting behind an
// ordinary read would: a rotation never makes the slot read better than the
// same probe would without it.
func TestBudgetEndsWhileTheReadIsOut(t *testing.T) {
	budget := inventoryBudget
	inventoryBudget = 300 * time.Millisecond
	t.Cleanup(func() { inventoryBudget = budget })
	var f *lab
	var block atomic.Bool
	back := make(chan struct{})
	f = setupWithHandler(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/backend-api/wham/usage" && block.CompareAndSwap(true, false) {
			<-back
		}
		f.vendor(w, r)
	}))
	defer close(back)
	heldClaim(t, f, false)
	a := f.slots["one"]
	ageView(a)
	block.Store(true)
	row := rowOfOne(t, f, "/inventory")
	if row["connected"] != false {
		t.Fatal("a probe whose budget ended while a read was out reported a reading", row)
	}
}

// The snapshot whose probe made the claim is gone long before the commit; the
// new credential's first reading is still taken, so requests are served as
// soon as the gate opens.
func TestRequestRightAfterARotationThroughASnapshot(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, time.Hour)
	if got := capabilityNowOfOne(t, f); got != "connected" {
		t.Fatal("the claiming snapshot reported", got)
	}
	for a.gate.during() != nil {
		select {
		case <-t.Context().Done():
			t.Fatal(t.Context().Err())
		case <-time.After(time.Millisecond):
		}
	}
	if w := f.request("one", false); w.Code != 200 || f.credential.Load() == "Bearer old" {
		t.Fatal("a request right after the rotation was not served on the new credential", w.Code)
	}
}

// A credential in its last minute reads unavailable while its claim waits, as
// a request would refuse it.
func TestLastMinuteWhileTheClaimWaits(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	loginSlot(t, a)
	expires := time.Now().Add(expiryFloor + 1500*time.Millisecond)
	plant(t, a, "old", time.Time{}, time.Until(expires))
	hold := make(chan struct{})
	f.store.mu.Lock()
	f.store.hold = hold
	f.store.mu.Unlock()
	done := make(chan struct{})
	go func() {
		defer close(done)
		a.probe(t.Context())
	}()
	defer func() {
		close(hold)
		<-done
		awaitRotationEnd(t, a)
	}()
	awaitClaim(t, f, done)
	if got := capabilityNowOfOne(t, f); got != "connected" {
		t.Fatal("a credential above the floor whose claim waits reported", got)
	}
	for time.Until(expires) > expiryFloor-100*time.Millisecond {
		select {
		case <-t.Context().Done():
			t.Fatal(t.Context().Err())
		case <-time.After(10 * time.Millisecond):
		}
	}
	if got := capabilityNowOfOne(t, f); got != "unavailable" {
		t.Fatal("a credential in its last minute whose claim waits reported", got)
	}
}

// After a claim failed for another reason than a refused drain, every probe,
// not only the claiming one, reads the slot unavailable while it is retried.
func TestFailedClaimReadsUnavailableToEveryProbe(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, time.Hour)
	refuseDrains(f, `{"status":"not_rotated","reason":"other"}`, "claim")
	if got := statusOfOne(t, f); got != "unavailable" {
		t.Fatal("a failed claim reported", got)
	}
	hold := make(chan struct{})
	f.store.mu.Lock()
	f.store.hold = hold
	f.store.mu.Unlock()
	done := make(chan struct{})
	go func() {
		defer close(done)
		a.probe(t.Context())
	}()
	defer func() {
		close(hold)
		<-done
		awaitRotationEnd(t, a)
	}()
	awaitClaim(t, f, done)
	if got := capabilityNowOfOne(t, f); got != "unavailable" {
		t.Fatal("another probe during the retry of a failed claim reported", got)
	}
}

// The same after a refused drain that outlasted the reuse age: the old
// credential's reading is renewed on the refresh's own budget.
func TestRequestRightAfterARefusalThroughASnapshot(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, time.Hour)
	refuseDrains(f, drainRefusal, "claim")
	hold := make(chan struct{})
	f.store.mu.Lock()
	f.store.hold = hold
	f.store.mu.Unlock()
	if got := capabilityNowOfOne(t, f); got != "connected" {
		t.Fatal("the claiming snapshot reported", got)
	}
	awaitClaim(t, f, make(chan struct{}))
	ageView(a)
	a.reading.ObservedAt = a.gate.during().current().ObservedAt
	close(hold)
	for a.gate.during() != nil {
		select {
		case <-t.Context().Done():
			t.Fatal(t.Context().Err())
		case <-time.After(time.Millisecond):
		}
	}
	if w := f.request("one", false); w.Code != 200 || f.credential.Load() != "Bearer old" {
		t.Fatal("a request right after a refused drain was not served on the old credential", w.Code)
	}
}

// staleView makes the waiting refresh's reading older than the sidecar calls
// fresh, so a probe handed it would report unknown_quota.
func staleView(a *slot) {
	view := a.gate.during()
	view.mu.Lock()
	defer view.mu.Unlock()
	view.shown.ObservedAt -= 2 * reuseMs
}

// Right after a written claim the refresh's own last read is the one out: a
// probe that needs a newer reading waits for it, never taking the older one.
func TestProbesWaitForTheLastRead(t *testing.T) {
	var f *lab
	var block atomic.Bool
	out, back := make(chan struct{}), make(chan struct{})
	f = setupWithHandler(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/backend-api/wham/usage" && block.CompareAndSwap(true, false) {
			close(out)
			<-back
		}
		f.vendor(w, r)
	}))
	releaseClaim := heldClaim(t, f, false)
	a := f.slots["one"]
	staleView(a)
	reached, releaseCommit := holdCommit(t, f)
	block.Store(true)
	go releaseClaim()
	<-out
	answer := make(chan string, 1)
	go func() { answer <- capabilityNowOfOne(t, f) }()
	// It waits for that read: no answer while the read is held.
	select {
	case got := <-answer:
		close(back)
		t.Fatal("a probe answered from the older reading while the last read was out", got)
	case <-time.After(300 * time.Millisecond):
	}
	close(back)
	if got := <-answer; got != "connected" {
		t.Fatal("after the last read the probe reported", got)
	}
	<-reached
	releaseCommit()
	awaitRotationEnd(t, a)
}

// A refused drain wrote nothing, so until the gate opens probes still read
// again on the unchanged credential.
func TestRefusedClaimStaysOpenToReads(t *testing.T) {
	var f *lab
	var block atomic.Bool
	out, back := make(chan struct{}), make(chan struct{})
	f = setupWithHandler(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/backend-api/wham/usage" && block.CompareAndSwap(true, false) {
			close(out)
			<-back
		}
		f.vendor(w, r)
	}))
	releaseClaim := heldClaim(t, f, true)
	a := f.slots["one"]
	staleView(a)
	// The refresh's own reading is as old, so after the refusal it reads
	// again before the gate opens; that read is held here.
	a.reading.ObservedAt = a.gate.during().current().ObservedAt
	block.Store(true)
	go releaseClaim()
	<-out
	if got := capabilityNowOfOne(t, f); got != "not_rotated" {
		t.Fatal("after a refusal, before the gate opened, a probe reported", got)
	}
	close(back)
	awaitRotationEnd(t, a)
}

// A read on the old credential that comes back after the claim's answer, while
// the refresh's own last read is still out, is kept: the exchange has not
// begun, so the credential it used is still the one in force, and the probes
// waiting on it answer without waiting for the last read too.
func TestReadBackBeforeTheLastReadIsKept(t *testing.T) {
	var f *lab
	var blocks atomic.Int32
	sideOut, sideBack := make(chan struct{}), make(chan struct{})
	lastOut, lastBack := make(chan struct{}), make(chan struct{})
	f = setupWithHandler(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/backend-api/wham/usage" {
			switch blocks.Add(-1) {
			case 1:
				close(sideOut)
				<-sideBack
			case 0:
				close(lastOut)
				<-lastBack
			}
		}
		f.vendor(w, r)
	}))
	releaseClaim := heldClaim(t, f, false)
	a := f.slots["one"]
	staleView(a)
	blocks.Store(2)
	answer := make(chan string, 1)
	go func() { answer <- capabilityNowOfOne(t, f) }()
	<-sideOut
	go releaseClaim()
	<-lastOut
	close(sideBack)
	select {
	case got := <-answer:
		if got != "connected" {
			t.Fatal("a probe whose read came back before the last read reported", got)
		}
	case <-time.After(3 * time.Second):
		close(lastBack)
		t.Fatal("a probe whose read came back waited for the last read as well")
	}
	close(lastBack)
	awaitRotationEnd(t, a)
}

// After a failed claim, the retried claim being written does not make the slot
// read connected before its commit.
func TestRetriedFailedClaimStaysUnavailableUntilTheCommit(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, time.Hour)
	refuseDrains(f, `{"status":"not_rotated","reason":"other"}`, "claim")
	if got := statusOfOne(t, f); got != "unavailable" {
		t.Fatal("a failed claim reported", got)
	}
	// The second snapshot in statusOfOne can start another claim and
	// return before it ends. Let that claim fail too, so the probe below
	// owns the retry instead of just reading a rotation already in flight.
	awaitRotationEnd(t, a)
	refuseDrains(f, "", "")
	reached, release := holdCommit(t, f)
	done := make(chan struct{})
	go func() {
		defer close(done)
		a.probe(t.Context())
	}()
	select {
	case <-reached:
	case <-done:
		t.Fatal("the retry ended before its commit")
	case <-time.After(10 * time.Second):
		t.Fatal("the retry did not reach its commit")
	}
	got := capabilityNowOfOne(t, f)
	release()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("the retry did not finish after the commit was released")
	}
	awaitRotationEnd(t, a)
	if got != "unavailable" {
		t.Fatal("a retried failed claim read before its commit as", got)
	}
	if got := statusOfOne(t, f); got != "connected" {
		t.Fatal("after the commit the slot reported", got)
	}
}
