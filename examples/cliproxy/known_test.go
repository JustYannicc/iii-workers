package main

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

var labAccounts = []string{"one", "two", "three"}

// signedIn gives every slot a credential that needs no renewal, then lets
// readiness and one inventory read each record.
func signedIn(t *testing.T) *lab {
	t.Helper()
	f := setup(t)
	for _, name := range labAccounts {
		c := credential{Access: "access", Refresh: "refresh", Subject: "fake", Organization: "org", Expires: time.Now().Add(8 * time.Hour)}
		if _, err := f.slots[name].swap(t.Context(), "empty", c, signIn); err != nil {
			t.Fatal(err)
		}
	}
	if !f.vaultReady(t.Context()) {
		t.Fatal("not ready")
	}
	for _, row := range f.inventory(t.Context()) {
		if !row.Healthy {
			t.Fatal("no reading for", row.Account)
		}
	}
	return f
}

// The same vector is in workers/gateway/tests/vault-marks.test.ts.
func TestMarkVector(t *testing.T) {
	v := &vault{marking: markingKey(strings.Repeat("a", 64))}
	if got := v.mark("synthetic-record"); got != "11c4245778e03bbcf7dfe5624625fd35100a942b6a2f2f31073c32e3ffcbb4b8" {
		t.Fatal("the gateway would not recognize this mark:", got)
	}
	if v.mark("") != "" || (&vault{}).mark("synthetic-record") != "" {
		t.Fatal("a mark without a record or a key")
	}
}

func TestKnownRecordsAreNotReadAgain(t *testing.T) {
	f := signedIn(t)
	before := f.store.sentRecords()
	for range 20 {
		if !f.vaultReady(t.Context()) {
			t.Fatal("not ready")
		}
		f.inventory(t.Context())
		f.capabilities(t.Context())
	}
	a := f.slots["one"]
	if _, _, err := a.admit(t.Context(), nil); err != nil {
		t.Fatal(err)
	}
	if _, err := a.readRaw(t.Context(), "", a.reading.version); err != nil {
		t.Fatal(err)
	}
	if got := f.store.sentRecords() - before; got != 0 {
		t.Fatalf("%d records read again", got)
	}
}

func TestGatewayWithoutMarks(t *testing.T) {
	f := signedIn(t)
	f.store.mu.Lock()
	f.store.noMarks = true
	f.store.mu.Unlock()
	before := f.store.sentRecords()
	if !f.vaultReady(t.Context()) {
		t.Fatal("not ready")
	}
	if _, _, err := f.slots["one"].admit(t.Context(), nil); err != nil {
		t.Fatal(err)
	}
	if got := f.store.sentRecords() - before; got != 4 {
		t.Fatalf("%d records read, want 4", got)
	}
}

func TestLiveWatchSeesAnotherWriter(t *testing.T) {
	f := signedIn(t)
	a := f.slots["one"]
	ended := make(chan error, 1)
	release := a.hold(a.reading.version, func(cause error) { ended <- cause })
	defer release()
	before := f.store.sentRecords()
	looks := make(chan look, 1)
	poll := func() look {
		a.poll(t.Context(), time.Second, time.Now(), looks)
		return <-looks
	}
	if l := poll(); l.err != nil || l.raw != a.reading.version || f.store.sentRecords() != before {
		t.Fatal("an unchanged record was read again or not recognized")
	}
	f.store.mu.Lock()
	f.store.data["one"] = "empty"
	f.store.mu.Unlock()
	if l := poll(); l.err != nil || l.raw != "empty" {
		t.Fatal("the watch missed another writer's change")
	}
	if _, _, err := a.admit(t.Context(), nil); err == nil {
		t.Fatal("a request was admitted on a record that is gone")
	}
}

func TestUselessRecordsAreKeptByMarkAlone(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	claimed, err := a.swap(t.Context(), "empty", credential{Subject: "fake"}, refreshClaim)
	if err != nil {
		t.Fatal(err)
	}
	f.inventory(t.Context())
	before := f.store.sentRecords()
	for range 10 {
		for _, row := range f.inventory(t.Context()) {
			if row.Connected {
				t.Fatal("a slot without a grant is connected")
			}
		}
	}
	if got := f.store.sentRecords() - before; got != 0 {
		t.Fatalf("%d useless records read again", got)
	}
	if a.useless.mark == "" || a.useless.vacant != "" || a.reading.version != "" || strings.Contains(a.useless.mark, claimed) {
		t.Fatal("a claimed record is kept as more than its mark")
	}
	if !f.slots["two"].reading.empty {
		t.Fatal("a vacant slot no longer reads as empty")
	}
}

func TestNothingIsKeptAfterForget(t *testing.T) {
	f := signedIn(t)
	a := f.slots["one"]
	if !a.forget(t.Context()) {
		t.Fatal("not forgotten")
	}
	if a.reading.version != "" || a.useless != (useless{}) || a.found.Load() != nil {
		t.Fatal("a disconnect left something of the record")
	}
	// The gateway refuses reads of a slot it holds. Nothing comes back.
	f.store.refuse.Store(true)
	a.probe(t.Context())
	if a.reading.version != "" || a.useless != (useless{}) {
		t.Fatal("a refused read left something of the record")
	}
}

func TestLimitedStoreTakesOutOnlyTheUnconfirmed(t *testing.T) {
	f := signedIn(t)
	ticket := strings.Repeat("b", 64)
	f.store.mu.Lock()
	f.store.wantProbe, f.store.limited = ticket, true
	f.store.mu.Unlock()
	f.slots["one"].found.Store(nil)
	if !f.checkRecords(t.Context(), ticket) {
		t.Fatal("one unconfirmed slot took the pool down")
	}
	if f.slots["one"].found.Load() != nil {
		t.Fatal("a refusal counted as a finding")
	}
	// Without a ticket the same answer means nothing.
	v := f.slots["one"].vault
	if _, err := v.ask(t.Context(), question{account: "one"}); errors.Is(err, limited) {
		t.Fatal("a plain read was told of the limit")
	}
}

func TestOnlyReadsNameARecord(t *testing.T) {
	f := setup(t)
	v := f.slots["one"].vault
	mark := strings.Repeat("c", 64)
	for _, q := range []question{
		{account: "one", expected: "empty", known: mark},
		{account: "one", expected: "empty", value: "x", operation: signIn, known: mark},
	} {
		if _, err := v.ask(t.Context(), q); !errors.Is(err, unavailable) {
			t.Fatal("a write named a record")
		}
	}
	if f.store.writes != 0 {
		t.Fatal("a write was sent")
	}
}

// A caller that leaves in the middle of a probe is no evidence against the
// record. A gateway without marks sends every record, so nothing is kept.
func TestALeavingCallerKeepsTheRecord(t *testing.T) {
	for _, marks := range []bool{true, false} {
		synctest.Test(t, func(t *testing.T) {
			f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
				io.WriteString(w, quotaBody("codex", 1))
			})
			f.store.noMarks = !marks
			first := a.probe(t.Context())
			a.probe(t.Context())
			f.store.delay.Store(int64(time.Second))
			ctx, cancel := context.WithCancel(t.Context())
			done := make(chan struct{})
			go func() { a.probe(ctx); close(done) }()
			time.Sleep(500 * time.Millisecond)
			cancel()
			<-done
			if kept := a.reading.version == first.version; kept != marks {
				t.Fatalf("marks %v, record kept %v", marks, kept)
			}
		})
	}
}

// A proxy that restarts alone at the limit has decoded nothing itself.
func TestAFreshProxyIsNotReadyAtTheLimit(t *testing.T) {
	f := setup(t)
	ticket := strings.Repeat("b", 64)
	f.store.mu.Lock()
	f.store.wantProbe, f.store.limited = ticket, true
	f.store.mu.Unlock()
	if f.checkRecords(t.Context(), ticket) {
		t.Fatal("ready without one record found good")
	}
}

func TestAReplacedRecordEndsItsLiveAnswer(t *testing.T) {
	f := signedIn(t)
	a := f.slots["one"]
	a.watchTimes.every = 20 * time.Millisecond
	ended := make(chan struct{})
	release := a.hold(a.reading.version, func(error) { close(ended) })
	defer release()
	f.store.gone.Store(true)
	select {
	case <-ended:
	case <-time.After(10 * time.Second):
		t.Fatal("the answer went on")
	}
	if a.probe(t.Context()); a.reading.version != "" {
		t.Fatal("the replaced record is still held")
	}
}

// At the store's limit only the store could send a lost record again, so one
// moment without an answer must not lose it.
func TestAnUnsureAnswerKeepsTheRecord(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
			io.WriteString(w, quotaBody("codex", 1))
		})
		first := a.probe(t.Context())
		a.probe(t.Context())
		before := f.store.sentRecords()
		f.store.unsure.Store(true)
		if r := a.probe(t.Context()); r.Connected || r.Healthy || a.reading.version != first.version {
			t.Fatal("the slot stayed usable, or lost its record")
		}
		if _, _, err := a.admit(t.Context(), nil); err == nil {
			t.Fatal("a request was admitted without the gateway's word")
		}
		f.store.unsure.Store(false)
		if r := a.probe(t.Context()); !r.Healthy || f.store.sentRecords() != before {
			t.Fatal("the account did not come back without a read")
		}
		// Kept for an hour from the last word, however often it is asked.
		f.store.unsure.Store(true)
		for range 6 {
			time.Sleep(9 * time.Minute)
			a.probe(t.Context())
		}
		if a.reading.version == "" {
			t.Fatal("lost within the hour")
		}
		time.Sleep(7 * time.Minute)
		a.probe(t.Context())
		if a.reading.version != "" {
			t.Fatal("kept for more than an hour")
		}
	})
}

func TestARefusalClearsAKeptRecord(t *testing.T) {
	f := signedIn(t)
	a := f.slots["one"]
	f.store.unsure.Store(true)
	a.probe(t.Context())
	if a.reading.version == "" {
		t.Fatal("not kept")
	}
	f.store.unsure.Store(false)
	f.store.refuse.Store(true)
	a.probe(t.Context())
	if a.reading.version != "" {
		t.Fatal("a refusal left the record")
	}
}

func TestUnusableRecordsAreReadOnce(t *testing.T) {
	expired := credential{Access: "a", Refresh: "r", Subject: "test", Expires: time.Now().Add(-time.Hour), Issued: time.Now().Add(-9 * time.Hour)}
	for _, which := range []string{"undecodable", "expired"} {
		t.Run(which, func(t *testing.T) {
			f := setup(t)
			a := f.slots["one"]
			if which == "expired" {
				f.store.unsent.Store(true)
				if _, err := a.swap(t.Context(), "empty", expired, signIn); err != nil {
					t.Fatal(err)
				}
			} else {
				f.store.mu.Lock()
				f.store.data["one"] = strings.Repeat("A", 64)
				f.store.mu.Unlock()
			}
			f.inventory(t.Context())
			before := f.store.sentRecords()
			for range 10 {
				f.inventory(t.Context())
			}
			if got := f.store.sentRecords() - before; got != 0 {
				t.Fatalf("%d more reads for ten probes", got)
			}
		})
	}
}

func TestAnUnsentClaimEndsNoLiveAnswer(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	c := credential{Access: "a", Refresh: "r", Subject: "fake", Expires: time.Now().Add(8 * time.Minute), Issued: time.Now().Add(-8 * time.Hour)}
	version, err := a.swap(t.Context(), "empty", c, signIn)
	if err != nil {
		t.Fatal(err)
	}
	var cut atomic.Bool
	release := a.hold(version, func(error) { cut.Store(true) })
	defer release()
	f.store.unsent.Store(true)
	f.store.mu.Lock()
	writes := f.store.writes
	f.store.mu.Unlock()
	r := a.probe(t.Context())
	f.store.mu.Lock()
	claims := f.store.writes - writes
	f.store.mu.Unlock()
	if cut.Load() || claims != 1 || !r.Healthy {
		t.Fatalf("cut %v, claims %d, healthy %v", cut.Load(), claims, r.Healthy)
	}
	if _, _, err := a.admit(t.Context(), nil); err != nil {
		t.Fatal("the credential still in force stopped serving")
	}
	// Not at every probe until it expires: nothing was busy.
	if a.probe(t.Context()); f.store.writesNow() != writes+1 {
		t.Fatal("claimed again at once")
	}
}
