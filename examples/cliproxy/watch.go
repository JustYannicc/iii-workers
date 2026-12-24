package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"slices"
	"sync"
	"time"
)

// A request in flight keeps the credential it was authorized with. It must
// end once that credential stops being the slot's record, even when the
// gateway that started it can no longer end anything itself: a successor
// gateway runs in another task with its own sidecar, so this sidecar never
// sees the successor's swap. Three things end a slot's live requests:
//
//   - a swap this sidecar confirmed (a refresh claim or commit, a sign-in or
//     an enrollment). The gateway drains a slot before such a swap, so on the
//     normal path nothing is live then. An unconfirmed claim cuts nothing.
//   - a refresh drain that timed out inside the final window (rotation.go).
//   - the watch. While a slot has live requests, the sidecar reads its record
//     through its own gateway's vault socket every watchEvery. A record that
//     changed or is empty ends the requests authorized under the old one. No
//     answer at all for watchMisses polls in a row, spanning watchSilence,
//     means the gateway is frozen and ends them all. A refusal is an answer:
//     the gateway refuses reads of a slot while it drains it, so refusals end
//     requests only after watchRefusals, past the longest drain it allows.
//     A changed record ends only requests admitted before the read that saw
//     it began, so a late answer never ends a request on a newer record. An
//     admission reads the record as well, so one on a newer record ends the
//     requests on older ones; until a probe has taken in a record this sidecar
//     did not write, admissions on it are refused and the next poll ends them.
//
// A gateway that lost its lease but still answers refuses every read, and its
// refusals look like a drain's, so only watchRefusals ends its requests. It
// is running, and ends its own streams when it loses its lease.
//
// These numbers are a contract with the gateway's settings, which the
// sidecar cannot see:
//
//   - watchSilence + watchEvery (20 s) must stay below POOL_LEASE_MS minus
//     POOL_RENEW_MS (30 s - 5 s on the gateway's defaults): a frozen
//     gateway's lease still has that long to run after its last renewal, and
//     no successor can swap before the lease runs out. With a shorter lease the
//     watch still cuts, up to about 20 s after the successor could swap.
//   - the watch's poll timeout (watchSilence) must stay equal to the vault
//     client's 15 s timeout, which admission reads use too; otherwise an
//     admission can answer while every poll times out.
//   - the gateway's reads must never return an older record after a newer
//     one, which the late-answer and admission rules both rely on.
//   - watchRefusals must stay above the gateway's drain bound (under two
//     minutes), plus the time from the last good read to the drain's start
//     (a poll period) and from its end to the next good read (a poll period
//     and one read, at most 5 s on a gateway that bounds plain reads), or a
//     long drain would cut the traffic it waits for. Three minutes leaves
//     about 45 s.
const (
	watchEvery    = 5 * time.Second
	watchMisses   = 3
	watchSilence  = watchMisses * watchEvery
	watchRefusals = 3 * time.Minute
)

type watchTimes struct {
	every, refusals time.Duration
	misses          int
}

var defaultWatch = watchTimes{every: watchEvery, misses: watchMisses, refusals: watchRefusals}

// The cause a cut request's context carries.
var ended = errors.New("credential no longer current")

type held struct {
	version  string
	admitted time.Time
	end      context.CancelCauseFunc
}

type flight struct {
	mu       sync.Mutex
	live     map[*held]struct{}
	watching bool
	// When the gateway last answered a read at all, and last returned the
	// record. An admission read the record, so it counts for both.
	answered, current time.Time
}

// hold records a request authorized under version until release, which
// reports whether the request was cut first. Call it while holding the
// slot's gate, so no swap of this sidecar falls between the authorization
// and the record. The admission just read the record, so live requests on
// any other record are on an old one and end here, as if a poll had seen it.
func (a *slot) hold(version string, end context.CancelCauseFunc) (release func() bool) {
	f := &a.flight
	now := time.Now()
	h := &held{version: version, admitted: now, end: end}
	f.mu.Lock()
	if f.live == nil {
		f.live = map[*held]struct{}{}
	}
	cut := false
	for other := range f.live {
		if other.version != version {
			other.end(ended)
			delete(f.live, other)
			cut = true
		}
	}
	f.live[h] = struct{}{}
	f.answered, f.current = now, now
	if !f.watching && a.vault != nil {
		f.watching = true
		go a.watch()
	}
	f.mu.Unlock()
	if cut {
		a.say("changed")
	}
	return func() bool {
		f.mu.Lock()
		defer f.mu.Unlock()
		_, live := f.live[h]
		delete(f.live, h)
		return !live
	}
}

// end cuts every live request admitted before seen that is not authorized
// under keep, and reports it once. An empty keep cuts them all. A request
// admitted after seen read a record at least as new as what was seen then,
// so an old answer never cuts it.
func (a *slot) end(keep, reason string, seen time.Time) {
	f := &a.flight
	f.mu.Lock()
	cut := false
	for h := range f.live {
		if (keep == "" || h.version != keep) && h.admitted.Before(seen) {
			h.end(ended)
			delete(f.live, h)
			cut = true
		}
	}
	f.mu.Unlock()
	if cut {
		a.say(reason)
	}
}

// say reports a cut: the slot's opaque name and the reason, nothing from the
// request.
func (a *slot) say(reason string) {
	if a.report != nil {
		fmt.Fprintf(a.report, "pool-proxy: ended live requests on slot %s: %s\n", a.Account, reason)
	}
}

// newest is the record of the live request admitted last, empty without one.
func (f *flight) newest() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var last *held
	for h := range f.live {
		if last == nil || h.admitted.After(last.admitted) {
			last = h
		}
	}
	if last == nil {
		return ""
	}
	return last.version
}

func (a *slot) liveCount() int {
	a.flight.mu.Lock()
	defer a.flight.mu.Unlock()
	return len(a.flight.live)
}

type look struct {
	started time.Time
	raw     string
	err     error
}

// watch polls the slot's record while it has live requests, one poll a tick,
// each waiting up to watchSilence for an answer. Silence is counted from the
// last answer and needs watchMisses polls started since, so one lost or slow
// poll never cuts. Polls started before the last answer no longer count, but
// run on, since one may still bring back a changed record. Each ends within
// watchSilence, so at most watchMisses+1 run at once; the cap of twice
// watchMisses is only a guard.
func (a *slot) watch() {
	w := a.watchTimes
	silence := time.Duration(w.misses) * w.every
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	tick := time.NewTicker(w.every)
	defer tick.Stop()
	looks := make(chan look)
	running := map[time.Time]bool{}
	var lost []time.Time
	f := &a.flight
	for {
		select {
		case l := <-looks:
			delete(running, l.started)
			now := time.Now()
			f.mu.Lock()
			switch {
			case errors.Is(l.err, unanswered):
				lost = append(lost, l.started)
			case l.err != nil:
				f.answered = now
			default:
				f.answered, f.current = now, now
			}
			f.mu.Unlock()
			if errors.Is(l.err, replaced) {
				a.end("", "changed", l.started)
			} else if l.err == nil && vacant(l.raw) {
				a.end("", "empty", l.started)
			} else if l.err == nil {
				a.end(l.raw, "changed", l.started)
			}
		case <-tick.C:
			now := time.Now()
			f.mu.Lock()
			if len(f.live) == 0 {
				f.watching = false
				f.mu.Unlock()
				return
			}
			answered, current := f.answered, f.current
			f.mu.Unlock()
			lost = slices.DeleteFunc(lost, func(at time.Time) bool { return !at.After(answered) })
			missed := len(lost)
			for at := range running {
				if at.After(answered) {
					missed++
				}
			}
			switch {
			case missed >= w.misses && now.Sub(answered) >= silence:
				a.end("", "unanswered", now)
			case now.Sub(current) >= w.refusals:
				a.end("", "refused", now)
			}
			if len(running) < 2*w.misses {
				running[now] = true
				go a.poll(ctx, silence, now, looks)
			}
		}
	}
}

// poll reads the record once. Its look always reaches the watch while the
// watch runs, so no poll is left counted after it ended.
func (a *slot) poll(watching context.Context, limit time.Duration, started time.Time, looks chan<- look) {
	ctx, cancel := context.WithTimeout(watching, limit)
	defer cancel()
	raw, err := a.readRaw(ctx, "", a.flight.newest())
	select {
	case looks <- look{started: started, raw: raw, err: err}:
	case <-watching.Done():
	}
}

// Reports of a cut go to stderr without ever making the cut wait. They are
// best effort: a line that does not fit the buffer is dropped.
type reporter chan string

func newReporter(w io.Writer) reporter {
	r := make(reporter, 64)
	go func() {
		for line := range r {
			io.WriteString(w, line)
		}
	}()
	return r
}

func (r reporter) Write(p []byte) (int, error) {
	select {
	case r <- string(p):
	default:
	}
	return len(p), nil
}
