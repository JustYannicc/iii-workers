package main

import (
	"context"
	"errors"
	"regexp"
	"sync"
	"time"
)

const finalRetryHeader = "X-Pool-Final-Retry"

var retryID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

type retryOffer struct{ id string }

func (retryOffer) Error() string { return notRotated.Error() }
func (retryOffer) Unwrap() error { return notRotated }

type finalRetry struct{}

// A rotation's claim may wait on the gateway's drain; the provider exchange
// and the commit that follow get a budget of their own, so a long drain never
// starves them; the last reading on the old credential comes before them and
// takes at most lastReadCap (pending.go). The gateway keeps its drain bound
// under two minutes; the 30 seconds above that leave room for the claim's
// reply after a drain that ends just inside the bound. stopBudget is how long
// a stop may take in all: it fits a platform that kills a container 120
// seconds after SIGTERM.
const (
	claimDeadline  = 2*time.Minute + 30*time.Second
	finishDeadline = 45 * time.Second
	stopBudget     = 100 * time.Second
	finalWindow    = 9 * time.Minute
	lastProbeLead  = finalWindow - 30*time.Second
)

func (a *slot) limitBackoff(expires time.Time) {
	if latest := expires.Add(-lastProbeLead); !a.claimAfter.IsZero() && latest.Before(a.claimAfter) {
		a.claimAfter = latest
	}
}

func (a *slot) claim(ctx context.Context, raw string, c credential, view *rotation) (string, error) {
	identity := credential{Subject: c.Subject, Organization: c.Organization}
	hadRequests := a.liveCount() > 0
	claimCtx, cancel := a.rotations.claimContext(ctx)
	claim, err := a.swap(claimCtx, raw, identity, refreshClaim)
	cancel()
	a.answered(ctx, view, err)
	offer, offered := errors.AsType[retryOffer](err)
	if errors.Is(err, notSent) || !errors.Is(err, notRotated) || !(hadRequests || offered) || time.Until(c.Expires) > finalWindow {
		return claim, err
	}
	retry, stop := a.rotations.claimContext(ctx)
	defer stop()
	if retry.Err() != nil {
		return "", notRotated
	}
	if offered {
		retry = context.WithValue(retry, finalRetry{}, offer.id)
	}
	a.end("", "refresh", time.Now())
	claim, err = a.swap(retry, raw, identity, refreshClaim)
	a.answered(ctx, view, err)
	return claim, err
}

// Rotations in flight. Shutdown starts no claim, lets go of claims still
// waiting on the gateway's drain (the gateway abandons a drain whose client
// has gone, writing nothing), and waits for rotations past their claim, so a
// fresh grant is not lost between the provider exchange and the commit.
type rotations struct {
	mu       sync.Mutex
	stopping bool
	running  sync.WaitGroup
	quit     chan struct{}
}

// claimContext bounds a claim by claimDeadline and ends it when shutdown
// begins.
func (r *rotations) claimContext(parent context.Context) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithTimeout(parent, claimDeadline)
	if r == nil {
		return ctx, cancel
	}
	r.mu.Lock()
	quit, stopping := r.quitChannel(), r.stopping
	r.mu.Unlock()
	if stopping {
		cancel()
		return ctx, cancel
	}
	go func() {
		select {
		case <-quit:
			cancel()
		case <-ctx.Done():
		}
	}()
	return ctx, cancel
}

// quitChannel needs r.mu held.
func (r *rotations) quitChannel() chan struct{} {
	if r.quit == nil {
		r.quit = make(chan struct{})
	}
	return r.quit
}

// begin reports whether a claim may start; done must follow a true answer.
func (r *rotations) begin() bool {
	if r == nil {
		return true
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.stopping {
		return false
	}
	r.running.Add(1)
	return true
}

func (r *rotations) done() {
	if r != nil {
		r.running.Done()
	}
}

// stopClaims refuses every later claim and lets go of claims still waiting.
func (r *rotations) stopClaims() {
	if r == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.stopping {
		r.stopping = true
		close(r.quitChannel())
	}
}

// wait returns once every running rotation finished, or ctx ended first. Call
// it only after stopClaims, so no rotation can begin while it waits.
func (r *rotations) wait(ctx context.Context) bool {
	if r == nil {
		return true
	}
	finished := make(chan struct{})
	go func() {
		r.running.Wait()
		close(finished)
	}()
	select {
	case <-finished:
		return true
	case <-ctx.Done():
		return false
	}
}
