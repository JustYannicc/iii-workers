package main

import (
	"slices"
	"sync"
	"sync/atomic"
	"time"
)

// Only active subscription probes publish here. Readers take one immutable
// view of the whole bucket, even during a slow vault read or drain.
type quotaGroup struct {
	mu   sync.Mutex
	view atomic.Pointer[quotaView]
}

type quotaMember struct {
	group            *quotaGroup
	index            int
	started          atomic.Uint64
	fenced, replaced uint64 // under group.mu
}

type quotaView []contribution

// Keep neither credentials nor the sealed record version in this view.
type contribution struct {
	active []quotaSample
	// A new sign-in's positive observation cannot vouch for a request
	// still using a reading older than the departed member's last zero.
	departed []exhaustion
}

// Only a read started after publication can supersede a sample.
// Overlapping reads keep their independent observation and reset times.
type quotaSample struct {
	published      uint64
	at             int64
	windows        []window
	exhaustedUntil int64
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

// Forget cancels outstanding usage reads. It does not itself replace a
// grant, or invalidate a concurrent vault read that confirms the clear.
func (m *quotaMember) forget() {
	if m == nil {
		return
	}
	m.group.mu.Lock()
	defer m.group.mu.Unlock()
	m.fenced = m.begin()
}

// A refresh keeps the subscription. A confirmed vacancy or sign-in
// withdraws the previous member's terms, preserving its fresh zeros.
func (m *quotaMember) fence(order uint64, withdraw bool) {
	if m == nil {
		return
	}
	m.group.mu.Lock()
	defer m.group.mu.Unlock()
	if order <= m.replaced {
		return
	}
	m.replaced = order
	m.fenced = max(m.fenced, order)
	if !withdraw {
		return
	}
	prior := (*m.group.view.Load())[m.index]
	if len(prior.active) == 0 {
		return
	}
	next := contribution{departed: unexpired(prior.departed)}
	for _, sample := range prior.active {
		if sample.exhaustedUntil > 0 {
			next.departed = append(next.departed, exhaustion{sample.at, sample.exhaustedUntil})
		}
	}
	m.store(next)
}

// The start order fences old credentials. Publication order establishes
// overlap even if a goroutine pauses after dating its response. No lock
// is held during the provider call.
func (m *quotaMember) publish(order uint64, r reading) {
	if !r.Healthy || !r.Connected {
		return
	}
	m.group.mu.Lock()
	defer m.group.mu.Unlock()
	sample := quotaSample{at: r.ObservedAt, windows: slices.Clone(r.Windows)}
	for _, w := range r.Windows {
		if w.Remaining <= 0 {
			sample.exhaustedUntil = max(sample.exhaustedUntil, min(w.ResetAt, r.ObservedAt+quotaAgeMs+1))
		}
	}
	prior := (*m.group.view.Load())[m.index]
	// A late read never raises what the group believes. Its zero was still
	// observed through this subscription, so it bounds older readings.
	if order <= m.fenced {
		if sample.exhaustedUntil > 0 {
			prior.departed = append(unexpired(prior.departed), exhaustion{sample.at, sample.exhaustedUntil})
			m.store(prior)
		}
		return
	}
	sample.published = m.begin()
	next := contribution{active: []quotaSample{sample}, departed: prior.departed}
	for _, old := range prior.active {
		if order <= old.published || sample.at <= old.at {
			next.active = append(next.active, old)
		}
	}
	m.store(next)
}

// Returns a new slice, so appending never writes into a published view.
func unexpired(bounds []exhaustion) []exhaustion {
	now := time.Now().UnixMilli()
	var kept []exhaustion
	for _, b := range bounds {
		if b.until > now {
			kept = append(kept, b)
		}
	}
	return kept
}

// Writers hold group.mu. Readers only load the published slice.
func (m *quotaMember) store(next contribution) {
	updated := slices.Clone(*m.group.view.Load())
	updated[m.index] = next
	m.group.view.Store(&updated)
}

// The clock read is the admission point. A peer publishing across that
// read could renew a zero just as the old one expires. Take a new sample
// once on a change, then refuse rather than wait for a quiet group.
func (a *slot) quotaAvailable() bool {
	if a.quota == nil {
		at := a.clock.time()
		return a.admissionReading(at).usableAt(at.UnixMilli())
	}
	view := &a.quota.group.view
	before := view.Load()
	for range 2 {
		now := a.clock.time().UnixMilli()
		after := view.Load()
		if before == after {
			return a.reading.usableAt(now) && before.allows(a.reading, now)
		}
		before = after
	}
	return false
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
		for _, sample := range peer.active {
			if now < sample.at || now-sample.at > quotaAgeMs {
				continue
			}
			if sample.exhaustedUntil > now {
				return false
			}
			if slices.ContainsFunc(sample.windows, func(w window) bool { return w.ResetAt <= now }) {
				continue
			}
			if !slices.EqualFunc(selected.Windows, sample.windows, sameWindow) {
				return false
			}
		}
	}
	return true
}

func sameWindow(a, b window) bool {
	return a.Bucket == b.Bucket && a.Cadence == b.Cadence && a.PeriodMs == b.PeriodMs && a.ResetAt == b.ResetAt &&
		a.Kind == b.Kind && a.Unit == b.Unit && a.Shared == b.Shared && a.Limit == b.Limit && a.TimeZone == b.TimeZone
}
