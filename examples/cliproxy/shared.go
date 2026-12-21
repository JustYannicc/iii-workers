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
	group             *quotaGroup
	index             int
	started           atomic.Uint64
	fenced, published uint64 // under group.mu
}

type quotaView []contribution

// Keep neither credentials nor the sealed record version in this view.
type contribution struct {
	at             int64
	windows        []window
	exhaustedUntil int64
	// A new sign-in's positive observation cannot vouch for a request
	// still using a reading older than the departed member's last zero.
	departed []exhaustion
}

// A second departure may have an earlier reset. Keep the time bounds
// independently until the corresponding observations expire.
type exhaustion struct {
	at, until int64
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

func (m *quotaMember) begin() uint64 {
	if m == nil {
		return 0
	}
	return m.started.Add(1)
}

// A refresh commit or forget fences old reads without replenishing quota.
// Forget precedes the vault clear. Only a confirmed empty record or a
// replacement sign-in withdraws the previous member's terms.
func (m *quotaMember) fence(order uint64, withdraw bool) {
	if m == nil {
		return
	}
	g := m.group
	g.mu.Lock()
	defer g.mu.Unlock()
	// A watch or readiness read can outlive a new sign-in or probe.
	if order <= m.fenced || order <= m.published {
		return
	}
	m.fenced = order
	if !withdraw {
		return
	}
	prior := (*g.view.Load())[m.index]
	if len(prior.windows) == 0 {
		return
	}
	if prior.exhaustedUntil > 0 {
		zero := exhaustion{prior.at, min(prior.exhaustedUntil, prior.at+quotaAgeMs+1)}
		keep := []exhaustion{zero}
		for _, old := range prior.departed {
			// This zero also covers all earlier observations that expire first.
			if old.until > zero.until {
				keep = append(keep, old)
			}
		}
		prior.departed = keep
	}
	prior.windows = nil
	prior.exhaustedUntil = 0
	m.store(prior)
}

// Failed reads add no evidence. A late positive cannot undo a later-started
// read, but a zero returned by an overlapping active probe still counts
// while the credential is current. ObservedAt, not lock acquisition, dates it.
func (m *quotaMember) publish(order uint64, r reading) {
	if !r.Healthy || !r.Connected {
		return
	}
	g := m.group
	g.mu.Lock()
	defer g.mu.Unlock()
	prior := (*g.view.Load())[m.index]
	if order <= m.fenced || r.ObservedAt < prior.at {
		return
	}
	var until int64
	for _, w := range r.Windows {
		if w.Remaining <= 0 {
			until = max(until, w.ResetAt)
		}
	}
	if order <= m.published && until == 0 {
		return
	}
	m.published = max(m.published, order)
	if prior.at == r.ObservedAt {
		until = max(until, prior.exhaustedUntil)
	}
	prior.at, prior.windows, prior.exhaustedUntil = r.ObservedAt, slices.Clone(r.Windows), until
	m.store(prior)
}

// Writers hold group.mu. Readers only load the published slice.
func (m *quotaMember) store(next contribution) {
	updated := slices.Clone(*m.group.view.Load())
	updated[m.index] = next
	m.group.view.Store(&updated)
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
		for _, zero := range peer.departed {
			if selected.ObservedAt <= zero.at && now < zero.until {
				return false
			}
		}
		if len(peer.windows) == 0 || now < peer.at || now-peer.at > quotaAgeMs {
			continue
		}
		if peer.exhaustedUntil > now {
			return false
		}
		if slices.ContainsFunc(peer.windows, func(w window) bool { return w.ResetAt <= now }) {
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
