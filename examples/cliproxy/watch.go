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
// sees the successor's swap. Two things end a slot's live requests:
//
//   - a swap this sidecar confirmed (a refresh claim or commit, a sign-in or
//     an enrollment). The gateway drains a slot before such a swap, so on the
//     normal path nothing is live then. A claim the gateway refused (409
//     not_rotated) or left unconfirmed writes nothing here and cuts nothing:
//     an unconfirmed claim is also what a drain the gateway gave up on looks
//     like.
//   - the watch. While a slot has live requests, the sidecar reads its record
//     through its own gateway's vault socket every watchEvery. A record that
//     changed or is empty ends the requests authorized under the old one. No
//     answer at all for watchMisses polls in a row, spanning watchSilence,
//     means the gateway is frozen and ends them all. A refusal is an answer:
//     the gateway refuses reads of a slot while it drains it, so refusals end
//     requests only after watchRefusals, past the longest drain it allows.
//     A changed record ends only requests admitted before the read that saw
//     it began, so a late answer never ends a request on a newer record.
//
// These numbers are a contract with the gateway's settings, which the
// sidecar cannot see:
//
//   - watchSilence + watchEvery (20 s) must stay below POOL_LEASE_MS minus
//     POOL_RENEW_MS (30 s - 5 s on the gateway's defaults): a frozen
//     gateway's lease still has that long to run after its last renewal, and
//     no successor can swap before the lease runs out. With a shorter lease the
//     watch still cuts, up to about 20 s after the successor could swap.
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
// and the record.
func (a *slot) hold(version string, end context.CancelCauseFunc) (release func() bool) {
	f := &a.flight
	now := time.Now()
	h := &held{version: version, admitted: now, end: end}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.live == nil {
		f.live = map[*held]struct{}{}
	}
	f.live[h] = struct{}{}
	f.answered, f.current = now, now
	if !f.watching && a.vault != nil {
		f.watching = true
		go a.watch()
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
	if cut && a.report != nil {
		// The slot's opaque name and the reason, nothing from the request.
		fmt.Fprintf(a.report, "pool-proxy: ended live requests on slot %s: %s\n", a.Account, reason)
	}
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
// each waiting up to watchSilence for an answer. Once anything answers, polls
// started before that answer prove nothing more: they are let go, so a frozen
// gateway is always met by fresh polls. Silence is counted from the last
// answer and needs watchMisses polls started since, so one lost or slow poll
// never cuts.
func (a *slot) watch() {
	w := a.watchTimes
	silence := time.Duration(w.misses) * w.every
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	tick := time.NewTicker(w.every)
	defer tick.Stop()
	looks := make(chan look)
	outstanding := map[time.Time]context.CancelFunc{}
	var lost []time.Time
	f := &a.flight
	for {
		select {
		case l := <-looks:
			delete(outstanding, l.started)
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
			if l.err == nil && l.raw == "empty" {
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
			for at, cancel := range outstanding {
				if !at.After(answered) {
					cancel()
					delete(outstanding, at)
				}
			}
			lost = slices.DeleteFunc(lost, func(at time.Time) bool { return !at.After(answered) })
			switch {
			case len(lost)+len(outstanding) >= w.misses && now.Sub(answered) >= silence:
				a.end("", "unanswered", now)
			case now.Sub(current) >= w.refusals:
				a.end("", "refused", now)
			}
			if len(outstanding) < w.misses {
				pollCtx, cancel := context.WithTimeout(ctx, silence)
				outstanding[now] = cancel
				go a.poll(pollCtx, cancel, now, looks)
			}
		}
	}
}

func (a *slot) poll(ctx context.Context, cancel context.CancelFunc, started time.Time, looks chan<- look) {
	defer cancel()
	raw, err := a.vault.exchange(ctx, a.Account, "", "", "", "")
	select {
	case looks <- look{started: started, raw: raw, err: err}:
	case <-ctx.Done():
		// Let go, timed out or the watch stopped: send what came only while
		// the watch still reads.
		select {
		case looks <- look{started: started, raw: raw, err: err}:
		default:
		}
	}
}

// Reports of a cut go to stderr without ever making the cut wait: a line that
// does not fit the buffer is dropped.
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
