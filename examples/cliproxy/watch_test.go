package main

import (
	"context"
	"errors"
	"testing"
	"time"
)

// The gap: a successor's sidecar replaces the record through the successor's
// gateway, which this sidecar never sees as its own swap.
func TestRecordReplacedElsewhereEndsLiveRequest(t *testing.T) {
	for _, tc := range []struct{ name, record, reason string }{
		{"changed", "", "changed"},
		{"empty", "empty", "empty"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := watchSetup(t, quick)
			a := f.slots["one"]
			_, done := f.open(t, "one")
			record := tc.record
			if record == "" {
				record = successor(t, a)
			}
			f.store.mu.Lock()
			f.store.data["one"] = record
			f.store.mu.Unlock()
			if e := f.ending(t); !e.gone {
				t.Fatal("the provider request outlived the replaced record")
			}
			broken(t, done)
			if a.liveCount() != 0 {
				t.Fatal("a cut request is still held")
			}
			if got := f.said.String(); got != "pool-proxy: ended live requests on slot one: "+tc.reason+"\n" {
				t.Fatalf("reported %q", got)
			}
		})
	}
}

func TestFrozenGatewayEndsLiveRequest(t *testing.T) {
	f := watchSetup(t, quick)
	_, done := f.open(t, "one")
	f.store.silent.Store(true)
	if e := f.ending(t); !e.gone {
		t.Fatal("the provider request outlived a silent gateway")
	}
	broken(t, done)
	if got := f.said.String(); got != "pool-proxy: ended live requests on slot one: unanswered\n" {
		t.Fatalf("reported %q", got)
	}
}

func TestOwnSwapEndsLiveRequestAtOnce(t *testing.T) {
	// No poll lands during the test, so only the swap can cut.
	f := watchSetup(t, watchTimes{every: time.Hour, misses: 3, refusals: time.Hour})
	a := f.slots["one"]
	_, done := f.open(t, "one")
	plant(t, a, "replaced", time.Now(), time.Hour)
	if e := f.ending(t); !e.gone {
		t.Fatal("a confirmed swap left the request running")
	}
	broken(t, done)
	if got := f.said.String(); got != "pool-proxy: ended live requests on slot one: changed\n" {
		t.Fatalf("reported %q", got)
	}
}

func TestRefusalsPastTheBoundEndLiveRequest(t *testing.T) {
	f := watchSetup(t, watchTimes{every: 30 * time.Millisecond, misses: 3, refusals: 300 * time.Millisecond})
	_, done := f.open(t, "one")
	f.store.refuse.Store(true)
	if e := f.ending(t); !e.gone {
		t.Fatal("a slot refused past the drain bound kept its request")
	}
	broken(t, done)
	if got := f.said.String(); got != "pool-proxy: ended live requests on slot one: refused\n" {
		t.Fatalf("reported %q", got)
	}
}

// What must not cut: each case ends with the stream finishing cleanly and
// nothing reported.
func TestNothingCutsAHealthyStream(t *testing.T) {
	every := 30 * time.Millisecond
	for _, tc := range []struct {
		name  string
		times watchTimes
		cause func(f *watchLab)
		until func(f *watchLab) bool
	}{
		{"refusals as long as a drain, then answers", watchTimes{every: every, misses: 3, refusals: 3 * time.Second},
			func(f *watchLab) { f.store.refuse.Store(true) },
			func(f *watchLab) bool {
				if f.store.refused.Load() < 20 {
					return false
				}
				f.store.refuse.Store(false)
				return true
			}},
		{"every answer late, inside the bound", quick,
			func(f *watchLab) { f.store.delay.Store(int64(2 * every)) },
			func(f *watchLab) bool { return f.store.readsOf("one") >= 15 }},
		{"two polls lost, the next answers", quick,
			func(f *watchLab) { f.store.drop.Store(2) },
			func(f *watchLab) bool { return f.store.drop.Load() == 0 && f.store.readsOf("one") >= 8 }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := watchSetup(t, tc.times)
			_, done := f.open(t, "one")
			tc.cause(f)
			waitFor(t, "the watch to poll", func() bool { return tc.until(f) })
			start := f.store.readsOf("one")
			waitFor(t, "more polls", func() bool { return f.store.readsOf("one") >= start+5 })
			close(f.up.release)
			if e := f.ending(t); e.gone {
				t.Fatal("a healthy stream was cut")
			}
			clean(t, done)
			if got := f.said.String(); got != "" {
				t.Fatalf("reported %q", got)
			}
		})
	}
}

func TestOtherSlotIsUntouched(t *testing.T) {
	f := watchSetup(t, quick)
	first, doneOne := f.open(t, "one")
	_, doneTwo := f.open(t, "two")
	record := successor(t, f.slots["one"])
	f.store.mu.Lock()
	f.store.data["one"] = record
	f.store.mu.Unlock()
	if e := f.ending(t); !e.gone || e.credential != first {
		t.Fatal("the cut did not end the replaced slot's request first")
	}
	broken(t, doneOne)
	start := f.store.readsOf("two")
	waitFor(t, "the other slot's polls", func() bool { return f.store.readsOf("two") >= start+5 })
	close(f.up.release)
	if e := f.ending(t); e.gone {
		t.Fatal("the other slot's request was cut")
	}
	clean(t, doneTwo)
	if got := f.said.String(); got != "pool-proxy: ended live requests on slot one: changed\n" {
		t.Fatalf("reported %q", got)
	}
}

// A claim the gateway refused, or one whose answer was lost, writes nothing
// here: the request it was protecting keeps running.
func TestUnwrittenClaimCutsNothing(t *testing.T) {
	for _, tc := range []struct {
		name  string
		setup func(s *store)
	}{
		{"refused as a drain", func(s *store) { s.drain = drainRefusal }},
		{"unconfirmed", func(s *store) { s.failAt = s.writes + 1 }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := watchSetup(t, quick)
			a := f.slots["one"]
			// A due credential, with the reading kept so a request is admitted.
			seen := a.reading
			plant(t, a, "due", time.Time{}, time.Hour)
			f.store.mu.Lock()
			seen.version = f.store.data["one"]
			f.store.mu.Unlock()
			a.reading = seen
			_, done := f.open(t, "one")
			f.store.mu.Lock()
			tc.setup(f.store)
			before, writes := f.store.data["one"], f.store.writes
			f.store.mu.Unlock()
			a.probe(t.Context())
			f.store.mu.Lock()
			if f.store.writes != writes+1 || f.store.data["one"] != before {
				f.store.mu.Unlock()
				t.Fatal("the claim was not attempted once, or it changed the record")
			}
			f.store.mu.Unlock()
			start := f.store.readsOf("one")
			waitFor(t, "polls after the claim", func() bool { return f.store.readsOf("one") >= start+5 })
			close(f.up.release)
			if e := f.ending(t); e.gone {
				t.Fatal("an unwritten claim cut the request")
			}
			clean(t, done)
			if got := f.said.String(); got != "" {
				t.Fatalf("reported %q", got)
			}
		})
	}
}

func TestFinishedRequestIsUnaffected(t *testing.T) {
	f := watchSetup(t, quick)
	a := f.slots["one"]
	_, done := f.open(t, "one")
	close(f.up.release)
	f.ending(t)
	clean(t, done)
	if a.liveCount() != 0 {
		t.Fatal("a finished request is still held")
	}
	waitFor(t, "the watch to stop", func() bool {
		a.flight.mu.Lock()
		defer a.flight.mu.Unlock()
		return !a.flight.watching
	})
	plant(t, a, "replaced", time.Now(), time.Hour)
	if got := f.said.String(); got != "" {
		t.Fatalf("reported %q after a request finished", got)
	}
}

func TestManyStreamsUnderWatch(t *testing.T) {
	f := watchSetup(t, quick)
	const streams = 24
	var dones []chan answer
	for i := range streams {
		_, done := f.open(t, []string{"one", "two"}[i%2])
		dones = append(dones, done)
	}
	if f.slots["one"].liveCount()+f.slots["two"].liveCount() != streams {
		t.Fatal("not every stream is held")
	}
	start := f.store.readsOf("one")
	waitFor(t, "polls under load", func() bool { return f.store.readsOf("one") >= start+10 })
	close(f.up.release)
	for range streams {
		if e := f.ending(t); e.gone {
			t.Fatal("a stream under load was cut")
		}
	}
	for _, done := range dones {
		clean(t, done)
	}
	if got := f.said.String(); got != "" {
		t.Fatalf("reported %q", got)
	}
}

// An idle sidecar reads nothing, and a slot without a vault never watches.
func TestNoRequestNoWatch(t *testing.T) {
	f := watchSetup(t, quick)
	before := f.store.readsOf("one")
	// Several poll periods with nothing in flight.
	time.Sleep(10 * quick.every)
	if f.store.readsOf("one") != before || f.slots["one"].flight.watching {
		t.Fatal("a slot with nothing in flight was polled")
	}
	a := &slot{watchTimes: quick}
	_, cancel := context.WithCancelCause(context.Background())
	release := a.hold("version", cancel)
	a.flight.mu.Lock()
	watching := a.flight.watching
	a.flight.mu.Unlock()
	if watching || release() {
		t.Fatal("a slot without a vault started a watch")
	}
}

// Cut before anything reached the gateway, the request answers 502 as any
// upstream failure does.
func TestCutBeforeOutputAnswersUnavailable(t *testing.T) {
	f := watchSetup(t, quick)
	f.up.early = true
	_, done := f.open(t, "one")
	f.store.silent.Store(true)
	if e := f.ending(t); !e.gone {
		t.Fatal("the provider request outlived a silent gateway")
	}
	select {
	case a := <-done:
		if a.err == nil || a.err.Error() != "status 502" {
			t.Fatalf("a request cut before output did not answer 502: %v %q", a.err, a.body)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the client still waits")
	}
}

// An answer about an older record never ends a request admitted after the
// read that returned it began, such as one admitted on a newer record while a
// slow read was still on its way.
func TestLateAnswerSparesNewerRequest(t *testing.T) {
	a := &slot{watchTimes: quick}
	began := time.Now()
	ctx, cancel := context.WithCancelCause(context.Background())
	release := a.hold("newer", cancel)
	a.end("older", "changed", began)
	if ctx.Err() != nil {
		t.Fatal("a late answer about an older record cut a newer request")
	}
	a.end("older", "changed", time.Now())
	if !release() || !errors.Is(context.Cause(ctx), ended) {
		t.Fatal("an answer read after admission did not cut a request on another record")
	}
}

// Polls left over from before the last answer free their places, so a gateway
// that answers once more and then goes silent is cut within the silence plus
// one poll period of that answer.
func TestSilenceAfterASlowSpellCutsInTime(t *testing.T) {
	every := 100 * time.Millisecond
	f := watchSetup(t, watchTimes{every: every, misses: 3, refusals: time.Hour})
	a := f.slots["one"]
	raw, _, err := a.readRecord(t.Context(), "")
	if err != nil {
		t.Fatal(err)
	}
	_, done := f.open(t, "one")
	f.store.silent.Store(true)
	start := f.store.readsOf("one")
	waitFor(t, "three polls in flight", func() bool { return f.store.readsOf("one") >= start+3 })
	// A new admission on the same record is an answer; nothing answers after it.
	ctx, cancel := context.WithCancelCause(context.Background())
	answered := time.Now()
	a.hold(raw, cancel)
	select {
	case <-ctx.Done():
	case <-time.After(10 * time.Second):
		t.Fatal("a silent gateway was never cut")
	}
	if took := time.Since(answered); took > 4*every+every/2 {
		t.Fatalf("cut %v after the last answer, past the silence plus one period", took)
	}
	f.ending(t)
	broken(t, done)
	if got := f.said.String(); got != "pool-proxy: ended live requests on slot one: unanswered\n" {
		t.Fatalf("reported %q", got)
	}
}

// An admission reads the record, so one on a newer record ends the requests
// on older ones; one on the same record ends nothing.
func TestAdmissionOnNewerRecordEndsOlder(t *testing.T) {
	said := &lines{}
	a := &slot{account: account{Account: "one"}, watchTimes: quick, report: said}
	older, cancel := context.WithCancelCause(context.Background())
	a.hold("first", cancel)
	same, keep := context.WithCancelCause(context.Background())
	a.hold("first", keep)
	if older.Err() != nil || same.Err() != nil {
		t.Fatal("an admission on the same record ended a request")
	}
	_, next := context.WithCancelCause(context.Background())
	a.hold("second", next)
	if !errors.Is(context.Cause(older), ended) || !errors.Is(context.Cause(same), ended) {
		t.Fatal("an admission on a newer record left requests on the older one")
	}
	if got := said.String(); got != "pool-proxy: ended live requests on slot one: changed\n" {
		t.Fatalf("reported %q", got)
	}
}

// Polls that started before a newer answer still bring back what they read:
// on a busy slot whose reads take longer than a poll period, a changed record
// still ends the old request.
func TestBusySlotStillSeesAChangedRecord(t *testing.T) {
	every := 50 * time.Millisecond
	f := watchSetup(t, watchTimes{every: every, misses: 3, refusals: time.Hour})
	a := f.slots["one"]
	raw, _, err := a.readRecord(t.Context(), "")
	if err != nil {
		t.Fatal(err)
	}
	_, done := f.open(t, "one")
	f.store.delay.Store(int64(every * 3 / 2))
	record := successor(t, a)
	f.store.mu.Lock()
	f.store.data["one"] = record
	f.store.mu.Unlock()
	// Short admissions keep answering, more often than a read comes back.
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		for {
			select {
			case <-stop:
				return
			case <-time.After(every / 3):
				_, cancel := context.WithCancelCause(context.Background())
				a.hold(raw, cancel)()
			}
		}
	}()
	if e := f.ending(t); !e.gone {
		t.Fatal("a changed record never reached the watch on a busy slot")
	}
	broken(t, done)
}
