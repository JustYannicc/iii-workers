package main

import (
	"context"
	"errors"
	"sync"
	"time"
)

// A refresh holds its slot from the claim to the commit, and the claim may
// wait as long as someone's request stays open on the account. Probes other
// than the refresh's own must not read the slot as unavailable for that time:
// how long one person's request runs would then move what Watch publishes.
// Requests are still refused through the gate, and the gateway's journal keeps
// the account out of routing until the refresh resolves.
//
// So a refresh publishes a rotation, and those probes report its reading. Until
// the claim is answered the record and the credential are unchanged, and a
// probe that finds the reading at least as old as an ordinary probe would
// reuse reads the provider again with that credential, on a path that leaves
// the gate holder's state alone. Once the claim is answered the credential may
// be replaced at any moment, so the reading taken right after the answer is
// the last one, and it keeps its own observation time until the gate opens.
type rotation struct {
	mu      sync.Mutex
	version string
	cred    credential
	// The claim is unanswered: the record and credential are unchanged.
	open bool
	// The slot reads unavailable for this whole rotation: its last claim
	// failed, or its credential is in its last minute.
	blank bool
	shown reading
	// Closed when the read on the old credential now out comes back.
	reading chan struct{}
}

// A reading younger than this is reused, as an ordinary probe reuses one.
const reuseMs = 45000

// lastReadCap bounds the read right after a claim is answered, as an ordinary
// probe's read is bounded. It comes before the provider exchange and its own
// budget, so a rotation past its claim takes at most lastReadCap +
// finishDeadline + the 12-second first read after the commit, inside
// stopBudget.
const lastReadCap = 12 * time.Second

func newRotation(version string, c credential, shown reading) *rotation {
	return &rotation{version: version, cred: c, open: true, shown: shown}
}

// answered records the claim's answer. A refused drain wrote nothing: the
// record and credential stay unchanged, so probes may go on reading on it
// until the gate opens. Any other answer may have replaced the record, so
// probes stop reading on the old credential. After a written claim the refresh
// reads once more on it, which nothing has replaced at the provider yet; that
// read is the one out, and probes that need a newer reading wait for it.
func (a *slot) answered(ctx context.Context, r *rotation, err error) {
	if errors.Is(err, notRotated) {
		r.mu.Lock()
		defer r.mu.Unlock()
		r.shown.notRotated = true
		return
	}
	r.mu.Lock()
	r.open = false
	if err != nil || r.blank {
		r.mu.Unlock()
		return
	}
	out := make(chan struct{})
	r.reading = out
	version, c, held := r.version, r.cred, r.shown.notRotated
	r.mu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, lastReadCap)
	defer cancel()
	order := a.beginObservation()
	last := a.observeActive(ctx, version, c, held, order)
	r.mu.Lock()
	defer r.mu.Unlock()
	if !a.outlasts(r.shown, last) {
		a.rememberDuring(last, r, order)
	}
	r.shown = a.settle(r.shown, last)
	if r.reading == out {
		r.reading = nil
	}
	close(out)
}

// settle is what a refresh's own extra read leaves: the new reading, unless
// that read failed where an ordinary probe would still reuse the reading it
// has, which then stays, with its own time. A credential the provider
// refused never keeps the old reading, and neither does an account whose use
// beyond the plan is paid or whose complete answer closes it.
func (a *slot) settle(had, next reading) reading {
	now := time.Now().UnixMilli()
	if a.outlasts(had, next) || next.Connected && !next.fresh(now) && next.paidAt == 0 && next.closedAt == 0 && had.version == next.version && had.reusable(now) && !(had.Healthy && a.ended(had)) {
		had.notRotated = next.notRotated
		return had
	}
	return next
}

// outlasts reports whether a reading goes on counting for as long as it is
// fresh, since the look after it brought no answer. An answer that cannot be
// used, or that refuses the sign-in, ends it, whoever got that answer. Claude's
// readings have rules of their own (claude_evidence.go).
func (a *slot) outlasts(had, next reading) bool {
	return !a.ended(had) && a.quota.evidence() == nil && next.Connected && !next.Healthy && next.paidAt == 0 && next.closedAt == 0 && !next.blocked.said() &&
		next.version != "" && had.version == next.version && had.fresh(time.Now().UnixMilli())
}

// ended reports whether an answer since has ended a good reading. One that was
// put together from answers ends with what it stood on (codex_evidence.go).
func (a *slot) ended(had reading) bool {
	if e := a.quota.codex(); e != nil && e.changed(had) {
		return true
	}
	a.gate.mu.Lock()
	defer a.gate.mu.Unlock()
	return had.ObservedAt <= a.usage.endedAt
}

// claimant carries, to a probe that makes a claim, where to announce its
// rotation: an inventory or capability snapshot stops waiting for that probe
// once it has, and reports the rotation's reading (collectInventory).
type claimant struct{}

type announced struct {
	account string
	reading reading
}

func announce(ctx context.Context, account string, r *rotation) {
	if to, ok := ctx.Value(claimant{}).(chan<- announced); ok {
		select {
		case to <- announced{account, r.current()}:
		default:
		}
	}
}

// whileRotating is what a probe refused by a refresh reports. A reading an
// ordinary probe would no longer reuse is read again: on the old credential,
// once for all probes that ask, while the claim is unanswered or refused, and
// by the refresh itself right after a written claim. Each probe waits for the
// read out, as an ordinary probe waits behind another, never taking the older
// reading in its place, and reads as not connected if its budget ends first,
// as such a probe would. Only once no read is possible does the last reading
// stand, with its own time.
func (a *slot) whileRotating(ctx context.Context, r *rotation) reading {
	if r == nil {
		return reading{Windows: []window{}}
	}
	if time.Until(r.cred.Expires) <= expiryFloor {
		// As a request would refuse it, so does a probe.
		return reading{why: accessEnded, Windows: []window{}}
	}
	// A probe starts at most one read; after waiting for one it only waits
	// again for another read already out, such as the refresh's last read.
	waited := false
	for {
		r.mu.Lock()
		now := time.Now().UnixMilli()
		if r.shown.reusable(now) {
			defer r.mu.Unlock()
			return r.shown
		}
		out := r.reading
		if out == nil {
			if waited || !r.open {
				defer r.mu.Unlock()
				return r.shown
			}
			out = a.readAgain(r)
		}
		waited = true
		r.mu.Unlock()
		select {
		case <-out:
		case <-ctx.Done():
			// As a probe waiting behind an ordinary read that outlasts its budget.
			return reading{Windows: []window{}}
		}
	}
}

// readAgain starts a read on the old credential and returns the channel closed
// when it is back. It needs r.mu held. Detached, so a caller's shorter budget
// never cuts it short.
func (a *slot) readAgain(r *rotation) chan struct{} {
	out := make(chan struct{})
	g := &a.gate
	g.mu.Lock()
	if g.view != r {
		// The probe obtained this view before leave. It no longer
		// authorizes another read, even if the claim was refused.
		g.mu.Unlock()
		close(out)
		return out
	}
	order := a.beginLocked()
	ctx, finish := g.trackRead(context.Background())
	g.fallbackStale = true
	g.mu.Unlock()
	r.reading = out
	version, c, held := r.version, r.cred, r.shown.notRotated
	go func() {
		defer finish()
		next := a.observeActive(ctx, version, c, held, order)
		r.mu.Lock()
		defer r.mu.Unlock()
		// A claim answered meanwhile keeps the reading taken after its answer,
		// once that is in; until then, the credential this read used is still
		// the one in force. A refusal that came meanwhile still marks the slot.
		if r.open || r.reading != nil && r.reading != out {
			next.notRotated = next.notRotated || r.shown.notRotated
			if a.outlasts(r.shown, next) {
				r.shown.notRotated = next.notRotated
			} else {
				a.rememberDuring(next, r, order)
				r.shown = next
			}
		}
		if r.reading == out {
			r.reading = nil
		}
		close(out)
	}()
	return out
}

func (r *rotation) current() reading {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.shown
}
