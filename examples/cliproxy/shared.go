package main

import (
	"slices"
	"sync"
	"sync/atomic"
)

// Only active subscription probes publish here. Readers take one immutable
// view of the whole bucket, even during a slow vault read or drain.
type quotaGroup struct {
	mu   sync.Mutex
	view atomic.Pointer[quotaView]
}

type quotaMember struct {
	group     *quotaGroup
	index     int
	started   atomic.Uint64
	published uint64 // under group.mu
}

type quotaView []contribution

// Keep neither credentials nor the sealed record version in this view.
type contribution struct {
	at      int64
	windows []window
	// After departure only the time and expiry of a zero can still matter.
	exhaustedUntil int64
}

func (p *pool) linkQuotas() {
	groups := make(map[string][]*slot)
	for _, name := range p.order {
		a := p.slots[name]
		if a.Shared && a.meter == nil {
			key := a.Provider + ":" + a.Bucket
			groups[key] = append(groups[key], a)
		}
	}
	for _, members := range groups {
		if len(members) < 2 {
			continue
		}
		g := new(quotaGroup)
		initial := make(quotaView, len(members))
		g.view.Store(&initial)
		for i, a := range members {
			a.quota = &quotaMember{group: g, index: i}
		}
	}
}

// A swap fences late responses. Refresh keeps the same subscription.
// Forget precedes the vault clear, so only an actual empty record or a
// replacement sign-in withdraws the old member.
func (m *quotaMember) fence(withdraw bool) {
	if m != nil {
		m.update(m.started.Add(1), reading{empty: withdraw})
	}
}

func (m *quotaMember) publish(order uint64, r reading) {
	// A failed read adds no evidence, even if another read is still out.
	if r.empty || r.Healthy && r.Connected {
		m.update(order, r)
	}
}

func (m *quotaMember) update(order uint64, r reading) {
	g := m.group
	g.mu.Lock()
	defer g.mu.Unlock()
	if order <= m.published {
		return
	}
	m.published = order
	current := *g.view.Load()
	prior := current[m.index]
	var next contribution
	switch {
	case r.empty:
		// A disconnected peer no longer contributes terms. Its last zero
		// still rules out any selected reading that isn't strictly newer.
		if len(prior.windows) == 0 {
			return
		}
		next = contribution{at: prior.at, exhaustedUntil: prior.exhaustedUntil}
	case r.Healthy && r.Connected && r.ObservedAt >= prior.at:
		next = contribution{at: r.ObservedAt, windows: slices.Clone(r.Windows)}
		for _, w := range r.Windows {
			if w.Remaining <= 0 {
				next.exhaustedUntil = max(next.exhaustedUntil, w.ResetAt)
			}
		}
		// Millisecond timestamps can tie. A positive answer must be newer
		// before it can displace exhaustion.
		if prior.at == next.at {
			next.exhaustedUntil = max(prior.exhaustedUntil, next.exhaustedUntil)
		}
	default:
		// A refresh claim or commit fences older reads without replenishing quota.
		return
	}
	updated := slices.Clone(current)
	updated[m.index] = next
	g.view.Store(&updated)
}

func (m *quotaMember) snapshot() quotaView {
	if m == nil {
		return nil
	}
	return *m.group.view.Load()
}

// The minimum is positive exactly when every fresh contributor agrees on
// the windows and has capacity in each. Include the selected member too:
// a drain can have a newer observation than its ordinary cache.
func (v quotaView) allows(selected reading, now int64) bool {
	for _, peer := range v {
		if peer.at == 0 || now < peer.at || now-peer.at > quotaAgeMs {
			continue
		}
		if peer.exhaustedUntil > now && (len(peer.windows) > 0 || selected.ObservedAt <= peer.at) {
			return false
		}
		if len(peer.windows) == 0 || slices.ContainsFunc(peer.windows, func(w window) bool { return w.ResetAt <= now }) {
			continue
		}
		if !slices.EqualFunc(selected.Windows, peer.windows, sameWindow) {
			return false
		}
	}
	return true
}

func sameWindow(a, b window) bool {
	return a.Bucket == b.Bucket && a.Cadence == b.Cadence && a.PeriodMs == b.PeriodMs && a.ResetAt == b.ResetAt &&
		a.Kind == b.Kind && a.Unit == b.Unit && a.Shared == b.Shared && a.Limit == b.Limit && a.TimeZone == b.TimeZone
}
