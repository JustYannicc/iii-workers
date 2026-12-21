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
}

func (g *activity) enter(ctx context.Context, change bool) bool {
	for ctx.Err() == nil {
		g.mu.Lock()
		if g.changing {
			g.mu.Unlock()
			return false
		}
		wait := g.done
		if wait == nil {
			g.done = make(chan struct{})
			g.changing = change
			g.mu.Unlock()
			return true
		}
		g.mu.Unlock()
		select {
		case <-ctx.Done():
			return false
		case <-wait:
		}
	}
	return false
}

func (g *activity) rotating() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.changing = true
	close(g.done)
	g.done = make(chan struct{})
}

// The change did not happen: later readers wait for this one instead of
// being refused.
func (g *activity) unchanged() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.changing = false
}

func (g *activity) leave() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.changing = false
	close(g.done)
	g.done = nil
}

// busy reports, without waiting, whether a credential change holds the slot.
func (g *activity) busy() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.changing
}
