package main

import (
	"context"
	"sync"
)

// Serialize access to a slot's reading and credentials. An ordinary reader
// waits for another reader, but must not wait behind a credential change.
// The reader that finds a grant due for refresh wakes its waiters before CAS.
type activity struct {
	mu       sync.Mutex
	done     chan struct{}
	changing bool
	// What probes report while a refresh holds the slot, from rotatingAs
	// until leave (pending.go). A sign-in or enrolment sets none.
	view     *rotation
	observer *observer
	reads    map[chan struct{}]context.CancelFunc
	// Scheduled and rotation reads can outlive an active cache fill.
	// Only a new fill started with no such reads can restore fallback.
	fallbackStale bool
}

func (g *activity) enter(ctx context.Context, change bool) bool {
	ok, _ := g.enterOr(ctx, change)
	return ok
}

// enterOr is enter that, refused by a refresh, also returns its view. The
// view is read under the same lock as the refusal, so it is never one that
// leave has already ended.
func (g *activity) enterOr(ctx context.Context, change bool) (bool, *rotation) {
	for ctx.Err() == nil {
		g.mu.Lock()
		if g.changing {
			view := g.view
			g.mu.Unlock()
			return false, view
		}
		wait := g.done
		if wait == nil {
			g.done = make(chan struct{})
			g.changing = change
			if change {
				g.cancelObservation()
			}
			g.mu.Unlock()
			return true, nil
		}
		g.mu.Unlock()
		select {
		case <-ctx.Done():
			return false, nil
		case <-wait:
		}
	}
	return false, nil
}

func (g *activity) rotating() { g.rotatingAs(nil) }

// rotatingAs marks the slot changing and, for a refresh, publishes what
// probes report until leave.
func (g *activity) rotatingAs(view *rotation) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.changing = true
	g.cancelObservation()
	g.view = view
	close(g.done)
	g.done = make(chan struct{})
}

// during returns the view of the refresh holding the slot, if any.
func (g *activity) during() *rotation {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.view
}

func (g *activity) leave() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.changing = false
	g.view = nil
	if g.observer != nil {
		g.observer.checking = ""
		g.observer.invalidated = false
	}
	close(g.done)
	g.done = nil
}

// busyOr reports, without waiting, whether a credential change holds the
// slot or, failing that, what held says. Every change of state that held reads
// happens while a change holds the slot, so this one lock makes both one
// consistent look.
func (g *activity) busyOr(held func() bool) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.changing || held()
}
