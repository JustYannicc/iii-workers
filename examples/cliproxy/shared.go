package main

import (
	"slices"
	"sync"
	"sync/atomic"
	"time"
)

const infiniteQuotaExpiry int64 = 1<<63 - 1

// Every completed subscription read publishes here, before anything decides
// whether to display it. An unshared subscription is a group of one. Readers
// take one immutable view of the bucket, even during a slow vault read or drain.
type quotaGroup struct {
	mu   sync.Mutex
	view atomic.Pointer[quotaView]
	// Under mu, by member and by the models covered: weeks seen empty.
	weeks map[int]map[string]emptyWeek
	// Under mu, by member: when its last new sign-in was, by our own clock.
	joined map[int]int64
	// What is known of a Claude subscription between two answers of its page.
	claude *claudeEvidence
	// The same of a ChatGPT subscription, beside its page.
	codex *codexEvidence
}

type quotaMember struct {
	group            *quotaGroup
	index            int
	started          atomic.Uint64
	fenced, replaced uint64 // under group.mu
	// Under group.mu: reads from before it may be of another subscription.
	signedIn uint64
}

type quotaView []contribution

// Keep neither credentials nor the sealed record version in this view.
type contribution struct {
	active []quotaSample
	// A new sign-in's positive observation cannot vouch for a request
	// still using a reading older than the departed member's last zero.
	departed []exhaustion
	session  sessionZero
}

// The last exhausted window shorter than a week. A plan can stop reporting
// it, and that answer says nothing about the balance it no longer carries.
// Only an active read that started after publication, observed later and
// still reports the window can replace this before it ends.
type sessionZero struct {
	at, until int64
	published uint64
	// An unclear answer counts until a clean one has shown a plan without a
	// session. After that, an error page says nothing about the session.
	unclear bool
	weekly  bool
	// No answer has shown this session empty. Keep the warning beside it.
	assumed bool
	// The end of a full period, since the provider gave no reset.
	estimated bool
}

// Only a read started after publication can supersede a sample.
// Overlapping reads keep their independent observation and reset times.
// A veto is a scheduled read's zero. It carries no windows, since it can
// only refuse a request, never confirm the terms of another reading.
type quotaSample struct {
	published uint64
	exhaustion
	windows   []window
	veto      bool
	noSession bool
}

// A second departure may have an earlier reset. Keep the time bounds
// independently until the corresponding observations expire.
type exhaustion struct {
	at, until   int64
	commonUntil int64
	blocked     usageBlocks
}

func (p *pool) linkQuotas() {
	groups := make(map[string][]*slot)
	for _, name := range p.order {
		a := p.slots[name]
		if a.meter == nil && a.supported() {
			key := a.Provider + ":" + a.Bucket
			groups[key] = append(groups[key], a)
		}
	}
	for _, members := range groups {
		g := new(quotaGroup)
		if members[0].Provider == "claude" {
			g.claude = &claudeEvidence{claudeState: claudeState{page: pageClock{pace: claudePace}}}
		}
		if members[0].Provider == "codex" {
			g.codex = new(codexEvidence)
		}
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
	m.signedIn = m.fenced
	delete(m.group.weeks, m.index)
	m.withdrawEvidence(false)
}

// A new or missing sign-in may be another account, so nothing known counts for
// it. While another key of the subscription is signed in and was looked at, what
// is known is that key's as well, also if it is out. Only if every key has signed
// in anew since extra usage could be spent, that is over for all of them. Call it
// with group.mu held.
func (m *quotaMember) withdrawEvidence(anew bool) {
	for i, c := range *m.group.view.Load() {
		if joined := m.group.joined[i]; i != m.index && len(c.active) > 0 && !(anew && (m.group.claude.outlived(joined) || m.group.codex.outlived(joined))) {
			if anew {
				m.group.codex.forgetProof()
			}
			return
		}
	}
	m.group.claude.clear()
	m.group.codex.clear()
}

// A refresh keeps the subscription. A confirmed vacancy or sign-in
// withdraws the previous member's terms, preserving its fresh zeros.
func (m *quotaMember) fence(order uint64, withdraw bool) { m.replace(order, withdraw, false) }

// vacate notes that nobody is signed in with this key. Every look at its record
// says so again, so it takes away only what the key itself has brought.
func (m *quotaMember) vacate(order uint64) { m.replace(order, true, true) }

func (m *quotaMember) replace(order uint64, withdraw, vacant bool) {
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
		m.group.claude.renewed(time.Now())
		return
	}
	m.signedIn = max(m.signedIn, order)
	delete(m.group.weeks, m.index)
	prior := (*m.group.view.Load())[m.index]
	if !vacant {
		if m.group.joined == nil {
			m.group.joined = map[int]int64{}
		}
		m.group.joined[m.index] = momentOf(time.Now()).run
	}
	if !vacant || len(prior.active) > 0 {
		m.withdrawEvidence(!vacant)
	}
	if len(prior.active) == 0 {
		return
	}
	next := contribution{departed: unexpired(prior.departed), session: prior.session}
	next.session.weekly = false
	for _, sample := range prior.active {
		if sample.until > 0 {
			next.departed = append(next.departed, sample.exhaustion)
		}
	}
	m.store(next)
}

// The start order fences old credentials. Publication order establishes
// overlap even if a goroutine pauses after dating its response. No lock
// is held during the provider call.
func (m *quotaMember) publish(order uint64, r reading) {
	if !r.Healthy || !r.Connected {
		m.veto(order, r)
		return
	}
	m.group.mu.Lock()
	defer m.group.mu.Unlock()
	sample := quotaSample{exhaustion: bounds(r), windows: slices.Clone(r.Windows), noSession: r.NoSession}
	prior := (*m.group.view.Load())[m.index]
	// A late read never raises what the group believes. Its zero was still
	// observed through this subscription, so it bounds older readings.
	if order <= m.fenced {
		if sample.until > 0 {
			prior.departed = append(unexpired(prior.departed), sample.exhaustion)
			prior.session = prior.session.after(r, 0, m.begin())
			m.store(prior)
		}
		return
	}
	sample.published = m.begin()
	next := contribution{active: []quotaSample{sample}, departed: prior.departed, session: prior.session.after(r, order, sample.published)}
	for _, old := range prior.active {
		if order <= old.published || sample.at <= old.at {
			next.active = append(next.active, old)
		}
	}
	m.store(next)
}

// A scheduled read never authorizes a request, but its zero was observed
// through this subscription. Keep it beside every active sample until an
// active read starts after it and observes later, or until it expires.
func (m *quotaMember) veto(order uint64, r reading) {
	zero := bounds(r)
	refuses := (r.Healthy || r.blocked.all) && zero.until > 0
	if m == nil || !r.Connected || !refuses && r.blocked.session.until == 0 {
		return
	}
	m.group.mu.Lock()
	defer m.group.mu.Unlock()
	next := (*m.group.view.Load())[m.index]
	published := m.begin()
	// An answer unusable for another reason can still show an empty session.
	next.session = next.session.after(r, 0, published)
	if !refuses {
		m.store(next)
		return
	}
	if order <= m.fenced {
		next.departed = append(unexpired(next.departed), zero)
		m.store(next)
		return
	}
	now := time.Now().UnixMilli()
	active := []quotaSample{{published: published, exhaustion: zero, veto: true}}
	for _, old := range next.active {
		if !old.veto {
			active = append(active, old)
			continue
		}
		if old.commonUntil == infiniteQuotaExpiry {
			// A fresh perpetual common zero replaces the previous one. Keep
			// an older zero beside a transient veto until an active read clears it.
			if zero.commonUntil != infiniteQuotaExpiry {
				active = append(active, old)
			}
		} else if old.until > now {
			// Preserve ordinary finite vetoes only for their existing lifetime.
			active = append(active, old)
		}
	}
	next.active = active
	m.store(next)
}

func bounds(r reading) exhaustion {
	var until int64
	for _, w := range r.Windows {
		if w.Remaining <= 0 {
			if w.ResetAt == 0 {
				until = infiniteQuotaExpiry
			} else {
				until = max(until, min(w.ResetAt, r.ObservedAt+quotaAgeMs+1))
			}
		}
	}
	zero := exhaustion{at: r.ObservedAt, until: until, commonUntil: until, blocked: r.blocked}
	if r.blocked.all || r.blocked.shutAll || len(r.blocked.models)+len(r.blocked.single) > 0 {
		zero.until = r.ObservedAt + quotaAgeMs + 1
	}
	return zero
}

// Order is the start of an active read, or zero for one that can only add
// a refusal.
func (z sessionZero) after(r reading, order, published uint64) sessionZero {
	reported := slices.ContainsFunc(r.Windows, func(w window) bool { return w.PeriodMs < weekMs })
	if reported && order > z.published && r.ObservedAt > z.at {
		z = sessionZero{published: published}
	}
	if r.NoSession && order > z.published {
		z.weekly = true
	}
	if seen := r.blocked.session; seen.until > 0 && !(seen.unclear && z.weekly) {
		assumed := seen.assumed && seen.until >= z.until || z.assumed && z.until > seen.until
		estimated := z.estimated
		if seen.until >= z.until {
			estimated = seen.estimated
		}
		z = sessionZero{at: max(z.at, seen.at), until: max(z.until, seen.until), published: published, assumed: assumed, estimated: estimated}
	}
	return z
}

func (z exhaustion) denies(now int64, model string) bool {
	return now < z.commonUntil || now < z.until && z.blocked.denies(model)
}

// Returns a new slice, so appending never writes into a published view.
func unexpired(bounds []exhaustion) []exhaustion {
	now := time.Now().UnixMilli()
	var kept []exhaustion
	var latest exhaustion
	for _, b := range bounds {
		if b.commonUntil == infiniteQuotaExpiry {
			// Departed members veto only older readings. The newest
			// undated common zero covers every earlier one.
			if b.at >= latest.at {
				latest = b
			}
		} else if b.until > now {
			kept = append(kept, b)
		}
	}
	if latest.commonUntil != 0 {
		kept = append(kept, latest)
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
// A change is no evidence of exhaustion, so ask only for a short wait then.
// It needs the gate held.
func (a *slot) checkQuota(model string) error {
	if a.quota == nil {
		at := a.clock.time()
		if a.reading.blocked.denies(model) || !a.admissionReading(at).usableAt(at.UnixMilli()) {
			return unavailable
		}
		return nil
	}
	view := &a.quota.group.view
	before := view.Load()
	for range 2 {
		now := a.clock.time().UnixMilli()
		after := view.Load()
		if before == after {
			if !a.reading.usableAt(now) || a.reading.blocked.denies(model) || !before.allows(a.reading, now, model) {
				return a.reading.refusal(now)
			}
			return nil
		}
		before = after
	}
	return quotaRefusal{wait: 1}
}

// The minimum is positive exactly when every fresh contributor agrees on
// the windows and has capacity in each. Include the selected member too:
// a drain can have a newer observation than its ordinary cache. Only the
// credentials of a shared subscription have to agree. On a single one, a
// reset that moved between two of its own readings is no worse evidence.
func (v quotaView) allows(selected reading, now int64, model string) bool {
	knownResets := make(map[string]int64)
	if !includeKnownResets(knownResets, selected.Windows) {
		return false
	}
	for _, peer := range v {
		if peer.session.until > now && (selected.NoSession || slices.ContainsFunc(peer.active, func(s quotaSample) bool { return s.noSession })) {
			return false
		}
		for _, zero := range peer.departed {
			if selected.ObservedAt <= zero.at && zero.denies(now, model) {
				return false
			}
		}
		for _, sample := range peer.active {
			if now < sample.at || now-sample.at > quotaAgeMs && sample.until != infiniteQuotaExpiry && sample.commonUntil != infiniteQuotaExpiry {
				continue
			}
			if sample.denies(now, model) {
				return false
			}
			if len(v) == 1 || sample.veto || slices.ContainsFunc(sample.windows, func(w window) bool { return w.ResetAt != 0 && w.ResetAt <= now }) {
				continue
			}
			if !includeKnownResets(knownResets, sample.windows) {
				return false
			}
			if !slices.EqualFunc(selected.Windows, sample.windows, sameWindow) {
				return false
			}
		}
	}
	return true
}

// A reading without a session has no window that could show a zero seen
// earlier, on this subscription or on a peer that shares its balance.
func (a *slot) sessionExhausted(now int64) bool {
	return a.quota != nil && slices.ContainsFunc(*a.quota.group.view.Load(), func(c contribution) bool { return c.session.until > now })
}

// The session that keeps it out the longest.
func (a *slot) heldSession() heldLimit {
	var last heldLimit
	for _, c := range *a.quota.group.view.Load() {
		if c.session.until > last.until {
			last = heldLimit{until: c.session.until, estimated: c.session.estimated}
		}
	}
	return last
}

// Reports whether an answer it could not use is all that holds a session shut.
func (a *slot) sessionAssumed(now int64) bool {
	return !slices.ContainsFunc(*a.quota.group.view.Load(), func(c contribution) bool { return c.session.until > now && !c.session.assumed })
}

// Null means unknown. Known reset times must still agree across every active
// reading, even when an intervening member had no clock.
func includeKnownResets(known map[string]int64, windows []window) bool {
	for _, w := range windows {
		if w.ResetAt == 0 {
			continue
		}
		if at := known[w.Bucket]; at != 0 && at != w.ResetAt {
			return false
		}
		known[w.Bucket] = w.ResetAt
	}
	return true
}

func sameWindow(a, b window) bool {
	return a.Bucket == b.Bucket && a.Cadence == b.Cadence && a.PeriodMs == b.PeriodMs && (a.ResetAt == 0 || b.ResetAt == 0 || a.ResetAt == b.ResetAt) &&
		a.Kind == b.Kind && a.Unit == b.Unit && a.Shared == b.Shared && a.Limit == b.Limit && a.TimeZone == b.TimeZone
}

// A shared reading with no reset time cannot inherit another member's clock.
func conservativeReset(a, b int64) int64 {
	if a == 0 || b == 0 {
		return 0
	}
	return min(a, b)
}

// Set on a refusal made before any provider byte, because this process's own
// quota evidence does not support the request. The Gateway can then release
// its hold without a charge. One that does not know it sees a plain 503.
const refusalHeader = "X-Pool-Refusal"

type quotaRefusal struct{ wait int64 }

func (quotaRefusal) Error() string { return "quota refused" }

// Seconds until a probe stops reusing the slot's reading or one of its
// windows resets. Until then an inventory row can still look eligible.
func (r reading) refusal(now int64) quotaRefusal {
	until := r.ObservedAt + reuseMs
	for _, w := range r.Windows {
		if w.ResetAt != 0 {
			until = min(until, w.ResetAt)
		}
	}
	return quotaRefusal{max(1, (until-now+999)/1000)}
}
