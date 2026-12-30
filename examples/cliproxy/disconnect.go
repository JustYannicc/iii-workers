package main

import (
	"context"
	"fmt"
	"regexp"
	"strings"
	"time"
)

// A disconnect changes the version even on a slot that was already empty.
// A sign-in must compare the whole original version, including the nonce.
func retired(raw string) bool {
	nonce, ok := strings.CutPrefix(raw, "pool-v1.empty.")
	return ok && digest.MatchString(nonce)
}

func vacant(raw string) bool { return raw == "empty" || retired(raw) }

// A tagged record, `pool-v<n>.<kind>.<64 hex>`, is never a credential: the
// dot is outside the sealed envelope's alphabet. One this slot cannot use,
// a kind written by a later release among them, takes only this slot out;
// an untagged record that does not decode still means a wrong vault key.
var tag = regexp.MustCompile(`^pool-v[1-9][0-9]{0,3}\.[a-z][a-z0-9-]{0,31}\.[0-9a-f]{64}$`)

var foreign = fmt.Errorf("%w: record of another format", unavailable)

// A record the store did answer with, but that holds no sign-in to use.
type unusable struct{ why string }

func (unusable) Error() string   { return "record without a usable sign-in" }
func (unusable) Is(e error) bool { return e == unavailable }

// Marks a look without a caller. Only a change of the credential ends one early,
// so that says nothing about the provider.
type trackedLook struct{}

// Called under the gate lock. A read can outlive the rotation that
// started it. Keep it reachable until its transport has returned.
func (g *activity) trackRead(parent context.Context) (context.Context, func()) {
	ctx, cancel := context.WithCancel(context.WithValue(parent, trackedLook{}, true))
	if g.reads == nil {
		g.reads = make(map[chan struct{}]context.CancelFunc)
	}
	done := make(chan struct{})
	g.reads[done] = cancel
	return ctx, func() {
		cancel()
		g.mu.Lock()
		defer g.mu.Unlock()
		delete(g.reads, done)
		close(done)
	}
}

// The writer has excluded the slot. Wait for the current rotation or login
// to leave before forgetting its local state. Only the writer clears the
// vault, and only after this reader acknowledges the versioned format.
func (a *slot) forget(ctx context.Context) bool {
	if a.meter != nil || a.Inactive || !a.supported() {
		return false
	}
	g := &a.gate
	for ctx.Err() == nil {
		g.mu.Lock()
		wait := g.done
		if wait == nil {
			g.done, g.changing = make(chan struct{}), true
			defer g.leave()
			var reads []chan struct{}
			for done, cancel := range g.reads {
				cancel()
				reads = append(reads, done)
			}
			// Keep an unconfirmed replacement: until the writer clears the
			// record, a probe may still read it and must withdraw its zeros.
			a.quota.forget()
			a.pending.Store(nil)
			a.reading = reading{}
			a.useless = useless{}
			a.found.Store(nil)
			a.refused, a.failed = "", ""
			a.claimAfter, a.tries, a.looks = time.Time{}, 0, 0
			a.renewals.forget(a.Account)
			a.trouble.Store(nil)
			if o := g.observer; o != nil {
				o.latest = evidence{}
			}
			g.mu.Unlock()
			a.end("", "changed", time.Now())
			for _, done := range reads {
				select {
				case <-done:
				case <-ctx.Done():
					return false
				}
			}
			return true
		}
		g.mu.Unlock()
		select {
		case <-wait:
		case <-ctx.Done():
			return false
		}
	}
	return false
}
