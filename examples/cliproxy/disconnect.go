package main

import (
	"context"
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
			g.cancelObservation()
			a.pending.Store(nil)
			a.reading = reading{}
			a.refused, a.failed = "", ""
			a.claimAfter = time.Time{}
			if o := g.observer; o != nil {
				o.latest = evidence{}
			}
			g.mu.Unlock()
			a.end("", "changed", time.Now())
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
