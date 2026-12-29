package main

import (
	"context"
	"math/rand/v2"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
)

// How often Claude's usage page is asked, for one subscription. Public reports
// put its limit at about 30 questions an hour, all programs of the account
// together. Nobody has found a rate that is always safe.
type pagePace struct {
	every, spread time.Duration
	// After a refusal, doubled up to the longest. Nothing is asked meanwhile.
	refused, refusedAtMost time.Duration
	// After an answer that did not help, doubled up to soonest. That is also
	// the least time between two questions that something else calls for.
	failed, soonest time.Duration
	// Ask for every reading. Only tests of the page's answers do.
	always bool
}

var claudePace = pagePace{
	every: 30 * time.Minute, spread: 5 * time.Minute,
	refused: 30 * time.Minute, refusedAtMost: 2 * time.Hour,
	failed: 15 * time.Second, soonest: 10 * time.Minute,
}

// Every reader of the subscription goes by this one clock.
type pageClock struct {
	pace pagePace
	// Until when the page refuses, as far as anybody knows.
	refused     time.Time
	next, asked time.Time
	backoff     time.Duration
	failures    int
	// The last complete answer, and the first question since this sign-in. An
	// account serves on after that answer, and without one it does not serve.
	heard, begun time.Time
	// Closed when the question that is out has its answer.
	out chan struct{}
}

func jitter(most time.Duration) time.Duration {
	if most <= 0 {
		return 0
	}
	return rand.N(most)
}

func (p *pageClock) answered(now time.Time) {
	p.heard = now
	p.backoff, p.failures = 0, 0
	p.next = now.Add(p.pace.every - p.pace.spread + jitter(2*p.pace.spread))
}

// failed is about a question without an answer, or without a useful one.
func (p *pageClock) failed(now time.Time) {
	p.next = now.Add(min(p.pace.soonest, p.pace.failed<<min(p.failures, 10)))
	p.failures++
}

// No refusal is believed for longer than this, whatever it says.
const longestRefusal = 6 * time.Hour

// "Retry-After: 0" beside a refusal says nothing about when it ends. An account
// that serves can wait longer for the page than one that needs its first answer.
func (p *pageClock) refusedAt(now time.Time, retryAfter string, serves bool) {
	p.backoff = min(p.pace.refusedAtMost, max(p.pace.refused, 2*p.backoff))
	if !serves {
		p.backoff = p.pace.refused
	}
	wait := max(p.backoff, min(longestRefusal, retryTime(retryAfter, now).Sub(now)))
	p.refused = now.Add(wait + jitter(wait/10))
	p.next = p.refused
}

// sooner brings the next question forward, but never into a refusal.
func (p *pageClock) sooner(now time.Time) {
	at := p.asked.Add(p.pace.soonest)
	if now.After(at) {
		at = now
	}
	if at.Before(p.next) && !at.Before(p.refused) {
		p.next = at
	}
}

// retryTime is the end that a Retry-After names, or a time long past.
func retryTime(value string, now time.Time) time.Time {
	if until, err := http.ParseTime(value); err == nil {
		return until
	}
	if seconds, err := strconv.ParseUint(value, 10, 32); err == nil {
		return now.Add(time.Duration(seconds) * time.Second)
	}
	return time.Time{}
}

// evidence is nil for everything but a Claude subscription.
func (m *quotaMember) evidence() *claudeEvidence {
	if m == nil {
		return nil
	}
	return m.group.claude
}

// outrun reports a reading that something, or time alone, has opened or closed
// since.
func (m *quotaMember) outrun(r reading) bool {
	if c := m.codex(); c != nil {
		return c.changed(r)
	}
	e := m.evidence()
	if e == nil || r.shut == "" {
		return false
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	return !e.page.pace.always && e.shut(momentOf(time.Now())) != r.shut
}

// turn says whether to ask the page now. If so, no one else does until settled.
// If not, it returns what to wait for when nothing is known yet.
func (e *claudeEvidence) turn(identity string, now time.Time) (ask bool, generation uint64, out chan struct{}) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if identity != "" && e.identity != "" && identity != e.identity {
		e.forgetLocked()
	}
	if identity != "" {
		e.identity = identity
	}
	p := &e.page
	switch {
	case p.pace.always:
	case p.out != nil:
		if e.known {
			return false, e.generation, nil
		}
		return false, e.generation, p.out
	case now.Before(p.next):
		return false, e.generation, nil
	default:
		p.out = make(chan struct{})
	}
	p.asked = now
	if p.begun.IsZero() {
		p.begun = now
	}
	return true, e.generation, p.out
}

// settled takes over the page's answer, or the lack of one.
func (e *claudeEvidence) settled(r reading, said usageAnswer, generation uint64, askedAt, now time.Time) reading {
	e.mu.Lock()
	defer e.mu.Unlock()
	if generation != e.generation {
		// It was about the sign-in before this one.
		return reading{version: r.version, Connected: r.Connected, Windows: []window{}}
	}
	if e.page.out != nil {
		close(e.page.out)
		e.page.out = nil
	}
	at, asked := momentOf(now), momentOf(askedAt).run
	switch {
	case said.status == http.StatusTooManyRequests:
		e.page.refusedAt(now, said.retryAfter, e.known)
	case said.status == http.StatusUnauthorized:
		e.page.failed(now)
		e.leave(outRefused, asked, at.run+refusedOutMs, at)
	case said.status == http.StatusForbidden:
		e.page.failed(now)
		e.leave(outDenied, asked, at.run+refusedOutMs, at)
	case said.unread:
		e.page.failed(now)
	case r.paidAt != 0:
		e.page.answered(now)
		e.page.sooner(now)
		e.extra, e.heardAt = extraUsage{is: spendOn, since: at.run}, at.run
	case !r.Healthy:
		e.page.failed(now)
		// To an account that is out already it is no news, or no request would
		// ever try while the page goes on like that. It moves something only if it
		// closes for longer. An end is worked out anew each time, never the same
		// to the millisecond.
		if until := r.blocked.closedUntil(at); e.out.why == inService || until-resetLeadMs > e.out.until {
			e.leave(outUnusable, asked, until, at)
		}
		if e.out.why == outUnusable {
			e.out.blocked = r.blocked
		}
	default:
		e.page.answered(now)
		if said.extra == extraOff {
			e.off(asked, at)
		}
		e.absorb(r, asked, at)
	}
	if until := retryTime(said.retryAfter, now); said.status != http.StatusTooManyRequests && until.After(e.page.next) && until.Sub(now) <= longestRefusal {
		e.page.next = until
	}
	standing, known := e.standingLocked(r.version, r.notRotated, at, false)
	if !known {
		return r
	}
	// What the page showed of the session counts beside later readings too.
	standing.blocked.session = r.blocked.session
	return standing
}

func (a *slot) observeClaude(ctx context.Context, e *claudeEvidence, version string, c credential, held bool, order uint64) reading {
	identity := ""
	if !a.Shared {
		identity = c.Subject + " " + c.Organization
	}
	now := time.Now()
	ask, generation, out := e.turn(identity, now)
	if ask {
		r, said := a.askUsage(ctx, version, c, held, order)
		return e.settled(r, said, generation, now, time.Now())
	}
	if out != nil {
		select {
		case <-out:
		case <-ctx.Done():
		}
	}
	r, _ := e.standing(version, held, momentOf(time.Now()), false)
	return r
}

// hear takes over what Claude's answer to a request says of its subscription.
// What it closes refuses other requests at once, whatever they were shown.
func (t *attempt) hear(res *http.Response) {
	a := t.account
	e := a.quota.evidence()
	if e == nil {
		return
	}
	now := time.Now()
	changed, used := e.hear(t.generation, t.model, res.StatusCode, res.Header, t.sent, now)
	t.spent.Store(&used)
	if t.left.Load() {
		// Nobody waited for this answer.
		t.over()
	}
	if !changed {
		return
	}
	r, _ := e.standing("", false, momentOf(now), true)
	if !r.Healthy {
		r = reading{Connected: true, ObservedAt: now.UnixMilli(), blocked: usageBlocks{all: true}}
	}
	a.quota.veto(a.quota.begin(), r)
}

// familyAlone reports whether a refusal is about the week of the model's own
// family and nothing else, and when that week ends, or zero if nobody said. It
// goes by what is known after the answer was heard: that family is closed here
// then, so nobody sends the request again. Without a word that the five hours
// and the common week have room, the refusal counts for the whole account.
func (e *claudeEvidence) familyAlone(generation uint64, model string, h http.Header, now time.Time) (until int64, alone bool) {
	if e == nil {
		return 0, false
	}
	own := "seven_day_" + claudeFamilies[model]
	words := readClaudeWords(h, model).limits
	if word, named := words[own]; !named || word.remaining != 0 {
		return 0, false
	}
	for name, word := range words {
		if name != own && word.remaining == 0 {
			return 0, false
		}
	}
	switch strings.ToLower(strings.TrimSpace(h.Get(unifiedPrefix + "Representative-Claim"))) {
	case "", own, "seven_day_overage_included":
	default:
		// It was refused for something else as well.
		return 0, false
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if generation != e.generation || e.extra.is != spendOff ||
		!e.plan.NoSession && words["five_hour"].remaining <= 0 || !e.plan.NoWeek && words["seven_day"].remaining <= 0 {
		return 0, false
	}
	i := slices.IndexFunc(e.limits, func(l claudeLimit) bool { return l.name == own && l.Remaining == 0 })
	if i < 0 {
		return 0, false
	}
	l, at := &e.limits[i], momentOf(now)
	if wait := retryTime(h.Get("Retry-After"), now).Sub(now).Milliseconds(); l.date() == 0 && wait > 0 && wait <= weekMs {
		// Nobody has named the end of that week, so this is it for now. Of several
		// refusals the longest wait counts.
		if end := at.run + wait; !l.said || end > l.ResetAt {
			l.ResetAt, l.estimated, l.said = end, true, true
		}
	}
	return l.told(at), true
}

// over notes that the request has ended.
func (t *attempt) over() {
	first := !t.left.Swap(true)
	e, now := t.account.quota.evidence(), time.Now()
	if c := t.account.quota.codex(); c != nil && first && t.fate.Load() == fateSent {
		t.account.closeIf(c.over(t.generation, t.sent, t.answered.Load(), momentOf(now)))
	}
	if e == nil {
		return
	}
	if used := t.spent.Swap(nil); used != nil {
		e.over(t.generation, t.model, *used, true, now)
	} else if first && t.fate.Load() == fateSent {
		e.over(t.generation, t.model, nil, false, now)
	}
}

// goAlone lets a request through, or refuses it while another one finds out how
// the account stands. The request says what it heard to the same sign-in only.
func (a *slot) goAlone() (generation uint64, done func(), err error) {
	alone := a.quota.codex().alone
	if e := a.quota.evidence(); e != nil {
		alone = e.alone
	} else if a.quota.codex() == nil {
		return 0, func() {}, nil
	}
	generation, done, ok := alone(momentOf(time.Now()))
	if !ok {
		return 0, nil, quotaRefusal{wait: 1}
	}
	return generation, done, nil
}

// captured brings a slot's last observation up to now, for a capture. A record
// that nobody vouches for any more keeps the time it had.
func (a *slot) captured(last evidence, now time.Time) evidence {
	e := a.quota.evidence()
	if last.version == "" || !last.Connected {
		return last
	}
	if r, instead := a.quota.codex().stand(last.reading, momentOf(now), true); instead {
		return evidence{r, now.UnixMilli()}
	}
	if e == nil {
		return last
	}
	r, known := e.standing(last.version, last.notRotated, momentOf(now), true)
	if !known {
		return last
	}
	return evidence{r, now.UnixMilli()}
}

const usagePagesName = "X-Pool-Usage-Pages"

// Which Claude accounts have a usage page that was asked and gives no complete
// answer, and since when. Answers that nobody can use count as none. "never"
// means that no complete one came since this sign-in or this start of the
// proxy, so the account does not serve. "counted" means that answers
// have not named the limit of five hours or the common week for an hour either.
// The account then closes on what the pool counts.
func (p *pool) usagePages(now time.Time) string {
	parts := []string{"v1"}
	for _, name := range p.order {
		e := p.slots[name].quota.evidence()
		if e == nil || p.slots[name].Inactive {
			continue
		}
		e.mu.Lock()
		page, counted := e.page, ""
		if slices.ContainsFunc(e.limits, func(l claudeLimit) bool {
			named := max(l.heardAt, momentOf(e.page.heard).run)
			return limitScope(l.name) == "" && hasHeader(l.name) && e.heardAt > named && momentOf(now).run-named > wordHolds
		}) {
			counted = ",counted"
		}
		e.mu.Unlock()
		switch {
		case page.begun.IsZero():
		case page.heard.IsZero():
			parts = append(parts, name+"=never,"+strconv.FormatInt(page.begun.UnixMilli(), 10))
		case now.Sub(page.heard) > page.pace.every+2*page.pace.spread:
			parts = append(parts, name+"=silent,"+strconv.FormatInt(page.heard.UnixMilli(), 10)+counted)
		}
	}
	return strings.Join(parts, ";")
}
