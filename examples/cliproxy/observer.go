package main

import (
	"context"
	"net/http"
	"strconv"
	"time"
)

// Only the scheduled reader uses this state. The ordinary probe contributes
// observations but never consults them. Admission sees only the zero of a
// scheduled reading, through the quota group (shared.go). Protected by activity.mu. No network
// operation, credential decoding or snapshot encoding under that lock.
type observer struct {
	latest             evidence
	activeAt           int64
	started, published uint64
	// The mark of the record this gate holder's vault answers agree on.
	checking    string
	invalidated bool
	permits     chan struct{}
	next        time.Time
	cancel      context.CancelFunc
}

type evidence struct {
	reading
	at int64
}

func (p *pool) enableSnapshot(value string) error {
	switch value {
	case "":
		return nil
	case "1":
		// Leave room for requests on the shared SOCKS bridge. An occupied
		// permit skips a tick, never queues a dial.
		permits := make(chan struct{}, 8)
		for _, a := range p.slots {
			a.gate.observer = &observer{permits: permits}
		}
		return nil
	default:
		return refuse("POOL_PROXY_SNAPSHOT must be 1 or unset")
	}
}

// Called on completion of a real probe, never on a cache hit. A failed
// attempt has a capability time but no balance time.
func (a *slot) remember(r reading) {
	a.rememberDuring(r, nil, a.beginObservation())
}

type observationOrder struct{ active, snapshot uint64 }

// Provider reads may overlap during a refused drain. A response can
// publish until a later-started read publishes, regardless of which of
// the two was detached or whether they finish in the same millisecond.
func (a *slot) beginObservation() observationOrder {
	g := &a.gate
	if g.observer == nil && a.quota == nil {
		return observationOrder{}
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	return a.beginLocked()
}

// Call with gate.mu held so a detached read gets its order before the
// rotation can leave and a new sign-in or disconnect can supersede it.
func (a *slot) beginLocked() observationOrder {
	order := observationOrder{active: a.quota.begin()}
	if o := a.gate.observer; o != nil {
		o.started++
		order.snapshot = o.started
	}
	return order
}

func (a *slot) rememberDuring(r reading, owner *rotation, order observationOrder) {
	g := &a.gate
	if g.observer == nil {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	// A side read may outlive the rotation or return after a newer
	// observation under the same gate, including a provider rejection.
	if !r.paused && !g.observer.invalidated && (owner == nil || g.view == owner) {
		if g.observer.record(r, order.snapshot) {
			// An answer that keeps the account out needs no second look either.
			if r.Healthy {
				g.observer.activeAt = r.ObservedAt
			} else if at := max(r.paidAt, r.closedAt); at != 0 {
				g.observer.activeAt = at
			}
		}
	}
}

func (o *observer) record(r reading, order uint64) bool {
	if order <= o.published {
		return false
	}
	o.published = order
	at := r.ObservedAt
	if at == 0 {
		at = time.Now().UnixMilli()
	}
	r.notRotated = false
	if !r.Connected {
		r.version = ""
	}
	o.latest = evidence{r, at}
	return true
}

// A credential change never waits for an observation. Discard a late
// response even if its transport completed at the instant of cancellation.
func (g *activity) cancelObservation() {
	if o := g.observer; o != nil && o.cancel != nil {
		o.cancel()
	}
}

// A conflicting vault answer disables scheduled use until a new active
// observation. Even a late answer may do so. A usage timestamp can never
// prove that the vault still authorizes the record.
// keep is the mark of the record the vault answered with, empty for none.
func (a *slot) stopObservationUnless(keep string) {
	g := &a.gate
	if g.observer == nil {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	o := g.observer
	// Compare all vault answers during this admission or probe, even
	// before its own read returns. The permission from an earlier probe
	// may already be gone. An unchanged poll must not prevent recovery.
	if keep != "" && g.done != nil {
		if o.checking != "" && o.checking != keep {
			o.invalidated = true
		}
		o.checking = keep
	}
	if keep != "" && a.vault.mark(o.latest.version) == keep && !o.invalidated {
		return
	}
	g.cancelObservation()
	o.latest.version = ""
}

// The provider's pause is shared. The observer's own cadence and local
// failure delay must never block an ordinary inventory read.
type usagePause struct {
	until   time.Time
	backoff time.Duration
}

func (a *slot) usagePaused() bool {
	a.gate.mu.Lock()
	defer a.gate.mu.Unlock()
	return time.Now().Before(a.usage.until)
}

func (a *slot) usageSucceeded() {
	a.gate.mu.Lock()
	defer a.gate.mu.Unlock()
	if !time.Now().Before(a.usage.until) {
		a.usage.backoff = 0
	}
}

func (a *slot) deferObservation(value string, status int) {
	g := &a.gate
	o := &a.usage
	now := time.Now()
	until, err := http.ParseTime(value)
	if err != nil {
		if seconds, err := strconv.ParseUint(value, 10, 32); err == nil {
			until = now.Add(time.Duration(seconds) * time.Second)
		}
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if status == http.StatusTooManyRequests {
		o.backoff = min(15*time.Minute, max(2*time.Minute, 2*o.backoff))
		if pause := now.Add(o.backoff); pause.After(until) {
			until = pause
		}
	}
	if until.After(o.until) {
		o.until = until
	}
}

// Check for idle slots locally every second. A busy slot misses just this
// opportunity. No provider work is queued behind admission or a change.
func (a *slot) scheduleObservation(ctx context.Context) {
	g := &a.gate
	if !g.mu.TryLock() {
		return
	}
	defer g.mu.Unlock()
	o := g.observer
	now := time.Now()
	if g.done != nil || o.cancel != nil || now.Before(o.next) || now.Before(a.usage.until) || ctx.Err() != nil {
		return
	}
	// The only credential source is the sealed record already held by the
	// ordinary cache. A failed or uncertain change revokes its use here.
	version := a.reading.version
	// Give a minute probe 15 seconds of slack. A cache hit does not
	// advance ObservedAt, and a failed read has no balance timestamp.
	if version == "" || version != o.latest.version || now.UnixMilli()-o.activeAt < 75_000 {
		return
	}
	select {
	case o.permits <- struct{}{}:
	default:
		return
	}
	ctx, cancel := context.WithCancel(ctx)
	o.cancel = cancel
	ctx, finish := g.trackRead(ctx)
	started := o.started
	go func() {
		defer finish()
		a.observeOnce(ctx, version, started)
	}()
}

func (a *slot) observeOnce(ctx context.Context, version string, started uint64) {
	g := &a.gate
	o := g.observer
	defer func() {
		g.mu.Lock()
		defer g.mu.Unlock()
		o.cancel()
		o.cancel = nil
		<-o.permits
	}()
	_, c, err := a.decodeRecord(version)
	if err != nil || c.Access == "" || time.Until(c.Expires) <= finalWindow {
		g.mu.Lock()
		if o.latest.version == version {
			o.latest.version = ""
		}
		g.mu.Unlock()
		return
	}
	g.mu.Lock()
	now := time.Now()
	if g.done != nil || ctx.Err() != nil || started != o.started || now.Before(o.next) || now.Before(a.usage.until) {
		g.mu.Unlock()
		return
	}
	// A late response can report exhaustion even if a newer active
	// probe wins publication. The observer can only revoke fallback.
	g.fallbackStale = true
	o.next = now.Add(time.Minute)
	order := a.beginLocked()
	g.mu.Unlock()

	r := a.observe(ctx, version, c, false, order.active)
	// A completed zero counts even if a change has since canceled the read
	// or a later-started active reading wins the display below.
	a.quota.veto(order.active, r)
	g.mu.Lock()
	defer g.mu.Unlock()
	if r.paused {
		return
	}
	// An attempted GET consumes its retry budget even if a change
	// canceled it or a later active observation superseded the answer.
	if pause := time.Now().Add(2 * time.Minute); !r.Healthy && pause.After(o.next) {
		o.next = pause
	}
	if ctx.Err() != nil {
		return
	}
	// A later active observation wins even when this GET completed last.
	o.record(r, order.snapshot)
}

func (p *pool) observeUsage(ctx context.Context) {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for ctx.Err() == nil {
		for _, a := range p.slots {
			if a.meter == nil && a.supported() && !a.Inactive {
				a.scheduleObservation(ctx)
			}
		}
		p.publishSnapshot()
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}
