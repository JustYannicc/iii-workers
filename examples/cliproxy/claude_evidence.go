package main

import (
	"fmt"
	"math"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
)

// What is known about one Claude subscription. Its usage page may be asked
// about 30 times an hour and can refuse for hours after that, while requests
// go on as ever and every answer carries the limits it used. So the page says
// which limits there are, answers keep the figures, and between two answers an
// account that nobody uses here stays as it is.
type claudeEvidence struct {
	mu sync.Mutex
	claudeState
}

type claudeState struct {
	page pageClock
	// Counts sign-ins. An answer to an earlier one says nothing here.
	generation uint64
	identity   string
	// The page has answered for this sign-in. Its last complete answer.
	known  bool
	plan   reading
	limits []claudeLimit
	out    outage
	extra  extraUsage
	// When something last said anything, and last that extra usage is off.
	heardAt, offAt int64
	// Requests refused with 403 since the last one that was served. What the page
	// says changes nothing about that.
	forbidden int
	// When the request went that finds out alone how the account stands.
	scout int64
}

// A time by both clocks. Claude's dates go by the wall. How long ago something
// happened here goes by a clock that nobody can set back.
type moment struct{ wall, run int64 }

// Zero stands for never, so it lies before every time that anybody can meet,
// also before the year 2000, in which the clock of a synctest bubble starts.
var clockStart = time.Now().Add(-100 * 365 * 24 * time.Hour)

func momentOf(at time.Time) moment {
	return moment{at.UnixMilli(), at.Sub(clockStart).Milliseconds()}
}

// counts reports whether a word from a time says anything about what is known
// since another. A word is from when the page was asked or the request was sent,
// never from when the answer came. The page and the answers can lag, so some
// words count only that much later. Nothing else here compares the two.
func counts(from, since, lag int64) bool { return from >= since+lag }

// Whether use beyond the plan can be spent. Unless that is off, no request
// leaves, whatever else is known. It has a record of its own, so that nothing
// that says something else about the account can end it.
type extraUsage struct {
	is extraState
	// When something last said that it can be spent.
	since int64
	// An answer said so then, and none has said since that it is off. If the
	// page says off and an answer says it again, nobody can tell which is right.
	doubt bool
}

type extraState int

const (
	spendOff extraState = iota
	spendOn
	spendUnclear
)

// maySpend reports whether a request could be paid, as far as anybody knows.
func (e *claudeEvidence) maySpend() bool {
	if e == nil {
		return false
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.extra.is != spendOff
}

// outlived reports whether a sign-in from a time is newer than the last word
// that extra usage can be spent.
func (e *claudeEvidence) outlived(joined int64) bool {
	if e == nil {
		return false
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.extra.is != spendOff && counts(joined, e.extra.since, 0)
}

// off takes over the page's word that extra usage is off. If it is unclear, only
// somebody who switches it on and off can settle that.
func (e *claudeEvidence) off(asked int64, at moment) {
	e.offAt = at.run
	if e.extra.is == spendOn && counts(asked, e.extra.since, pageLagMs) {
		e.extra.is = spendOff
	}
}

// possible takes over an answer's word that extra usage can be spent.
func (e *claudeEvidence) possible(sent int64, at moment) {
	x := &e.extra
	switch {
	case x.is != spendOff && !counts(sent, x.since, 0):
		return
	case x.is == spendOff && x.doubt && counts(sent, e.offAt, 0):
		x.is = spendUnclear
	case x.is == spendOff:
		x.is = spendOn
	}
	x.since, x.doubt = at.run, true
}

// The account is out because of why, since then. From until on, one request may
// try. Only a word from since or later ends it or moves it. In service, since is
// from when the word was that ended the last one.
type outage struct {
	why                 outReason
	began, since, until int64
	// What the page's answer closes, if that was no use.
	blocked usageBlocks
}

type outReason int

const (
	inService outReason = iota
	outRefused
	outDenied
	outUnusable
)

const neverTried int64 = math.MaxInt64

// A limit of the plan, or one that is not on the page and was seen empty.
type claudeLimit struct {
	window
	name string
	// Not on the page, so it is never shown as a balance.
	unlisted bool
	// Nobody gave its end. ResetAt is a full period after it was nearly empty,
	// by our own clock, and never shown as its date.
	estimated bool
	// While estimated: a refusal said how long to wait, and ResetAt is the end
	// of that. It may be shown, but any date of the limit itself replaces it.
	said bool
	// When an answer to a request last gave its figure.
	heardAt int64
	// When requests that used it ended, for as long as its figure cannot
	// include them: an answer's figures are from before its own request.
	open []int64
}

const (
	// What a request takes from a limit until a figure shows it, as the
	// Gateway books it: `POOL_ATTEMPT_BPS`.
	unseenCost = 100
	// Without a word on extra usage for wordHolds the account stops this far
	// before the end of a limit, since only an empty one is paid for.
	unwordedRest = 500
	wordHolds    = int64(time.Hour / time.Millisecond)
	// How long after an empty limit's end nobody relies on that end.
	endSlackMs = 60000
	// The page can show a use this much later than the answers do.
	pageLagMs = 60000
	// And answers this much later than the end of another request.
	answerLagMs = 2000
	// An account is out for as long as it has been already, within these.
	shortestOutMs = 60000
	longestOutMs  = int64(time.Hour / time.Millisecond)
	// The least after a 401, since whoever tries then gets an error.
	refusedOutMs = 10 * shortestOutMs
	// One request can be forbidden for what it asks. This many in a row are
	// about the account.
	forbiddenFrom = 3
	// How long a refusal by a limit nobody knows holds without a date.
	unknownHoldMs = int64(time.Hour / time.Millisecond)
)

// date is the end that Claude gave, or zero.
func (l claudeLimit) date() int64 {
	if l.estimated {
		return 0
	}
	return l.ResetAt
}

// told is the end that somebody may hear by the wall, or zero: the date that
// Claude gave, or else the end of the wait that a refusal named.
func (l claudeLimit) told(at moment) int64 {
	if l.estimated && l.said {
		return l.ResetAt + at.wall - at.run
	}
	return l.date()
}

// over reports that its period has ended, this long ago.
func (l claudeLimit) over(at moment, slack int64) bool {
	now := at.wall
	if l.estimated {
		now = at.run
	}
	return l.ResetAt != 0 && l.ResetAt+slack <= now
}

// counted is what is left if every request that no figure can include yet took
// as much as the Gateway books. Room for one stays, since only an answer can
// tell how much is left.
func (l claudeLimit) counted() int {
	return max(l.Remaining-unseenCost*len(l.open), min(l.Remaining, unseenCost))
}

// covered drops the requests that a figure from a time includes.
func (l *claudeLimit) covered(from, lag int64) {
	l.open = slices.DeleteFunc(slices.Clone(l.open), func(ended int64) bool { return counts(from, ended, lag) })
}

// Which models a limit covers: a family, or "" for all of them. One that
// nobody knows is named after the model it refused.
func limitScope(name string) string {
	if name == "five_hour" || strings.HasPrefix(name, "seven_day") {
		return familyScope(name)
	}
	return name
}

// shuts reports whether a limit keeps its models out now.
func (e *claudeEvidence) shuts(l claudeLimit, at moment) bool {
	return l.Remaining == 0 || at.run-e.offAt > wordHolds && l.counted() <= unwordedRest
}

// shut says in one word what is closed now. A reading from when that was
// something else is not used again.
func (e *claudeEvidence) shut(at moment) string {
	word := fmt.Sprint(e.generation, e.extra.is, e.out.why, e.mayTry(at))
	for _, l := range e.limits {
		if e.shuts(l, at) {
			word += " " + l.name
		}
	}
	return word
}

// clear forgets everything, as for a new sign-in. It may ask the page at once.
func (e *claudeEvidence) clear() {
	if e == nil {
		return
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.forgetLocked()
}

func (e *claudeEvidence) forgetLocked() {
	if e.page.out != nil {
		// Its answer will be about the sign-in before, so nobody waits for it.
		close(e.page.out)
	}
	e.claudeState = claudeState{page: pageClock{pace: e.page.pace}, generation: e.generation + 1}
}

// roll ends the periods that are over. A limit is whole then and has no date
// until its next use, as the page itself shows it. An empty one waits a minute
// longer. One that is nearly empty and has no date ends after a full period.
func (e *claudeEvidence) roll(at moment) {
	limits := make([]claudeLimit, 0, len(e.limits))
	for _, l := range e.limits {
		if l.ResetAt == 0 && l.counted() <= unwordedRest {
			l.ResetAt, l.estimated, l.said = at.run+l.PeriodMs, true, false
		}
		if l.Remaining > 0 && l.over(at, 0) || l.over(at, endSlackMs) {
			l.Remaining, l.ResetAt, l.estimated, l.open = l.Limit, 0, false, nil
		}
		if !l.unlisted || l.Remaining == 0 {
			limits = append(limits, l)
		}
	}
	e.limits = limits
}

// standing is the reading as it stands now. False if the page never answered.
// A capture gets the figures as they were measured, and an account that is out
// counts as out in it until something has ended that. An inventory gets them
// with what is only counted, and lets the one request through that may try.
func (e *claudeEvidence) standing(version string, notRotated bool, at moment, capture bool) (reading, bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.standingLocked(version, notRotated, at, capture)
}

func (e *claudeEvidence) standingLocked(version string, notRotated bool, at moment, capture bool) (reading, bool) {
	e.roll(at)
	r := reading{version: version, Connected: true, notRotated: notRotated, shut: e.shut(at), Windows: []window{}}
	if e.extra.is != spendOff {
		// Named first, since it takes a person to change it.
		r.blocked.all, r.blocked.flags, r.paidAt, r.ObservedAt = true, extraEnabled, at.wall, at.wall
		if e.extra.is == spendUnclear {
			r.blocked.flags |= extraDisputed
		}
		return r, true
	}
	if e.out.why == inService && !e.known {
		return r, false
	}
	if e.out.why == outRefused || e.out.why == outDenied {
		r.why = refusedSignIn
		if e.out.why == outDenied {
			r.why = deniedSignIn
		}
	}
	if e.out.why != inService && (capture || !e.mayTry(at)) {
		return e.closed(r, at), true
	}
	r.Healthy, r.ObservedAt = true, at.wall
	r.NoSession, r.NoWeek = e.plan.NoSession, e.plan.NoWeek
	r.blocked = e.plan.blocked.after(at.wall)
	r.blocked.session = sessionZero{}
	if r.trying = e.out.why != inService; e.out.why == outUnusable {
		// Until something has ended it, the reports go on naming it.
		r.blocked.flags = e.out.blocked.flags
	}
	for _, l := range e.limits {
		if l.unlisted {
			r.blocked.hold(l, at)
			continue
		}
		w := l.window
		w.ObservedAt, w.ResetAt = at.wall, l.told(at)
		if w.ResetAt != l.date() {
			// To the next whole minute, so that it stays the same between readings.
			w.ResetAt = time.UnixMilli(w.ResetAt + 59999).Truncate(time.Minute).UnixMilli()
		}
		if !capture {
			w.Remaining = l.counted()
		}
		if l.over(at, 0) {
			w.Remaining, w.ResetAt = w.Limit, 0
		}
		if w.ResetAt-at.wall > w.PeriodMs+resetLeadMs {
			// Only a clock that was set back shows this. Such a date would
			// make the whole reading invalid, and a capture with it.
			w.ResetAt = 0
		}
		r.Windows = append(r.Windows, w)
		// A limit at zero says so itself, and may leave a last resort.
		if w.Remaining > 0 && e.shuts(l, at) {
			r.blocked.shut(limitScope(l.name))
		}
	}
	return r, true
}

// closed is the reading of an account that is out.
func (e *claudeEvidence) closed(r reading, at moment) reading {
	if e.out.why == outUnusable {
		r.blocked, r.closedAt = e.out.blocked, at.wall
	} else {
		r.Connected, r.denied = false, e.out.why == outDenied
	}
	if r.blocked.all {
		// Closes a reading that another key of the subscription still holds.
		r.ObservedAt = at.wall
	}
	return r
}

// hold closes the models of a limit that is not on the page.
func (b *usageBlocks) hold(l claudeLimit, at moment) {
	scope, until := limitScope(l.name), l.ResetAt
	if l.estimated {
		until += at.wall - at.run
	}
	// One that nobody knows is about the model it refused, not its siblings.
	single := scope == l.name
	if single {
		b.single = append(b.single, scope)
	} else {
		b.shut(scope)
	}
	b.held = append(b.held, heldLimit{scope: scope, single: single, until: until, estimated: l.estimated && !l.said})
}

// leave takes the account out on a word from a time. The newest reason is the
// one it goes by, and the longest wait holds. An older word changes nothing,
// unless it says that no request may try any more.
func (e *claudeEvidence) leave(why outReason, from, until int64, at moment) {
	if closes := until == neverTried && e.out.until != neverTried; !closes && !counts(from, e.out.since, 0) {
		return
	}
	if e.out.why == inService {
		e.out = outage{began: at.run}
	}
	wait := min(longestOutMs, max(shortestOutMs, at.run-e.out.began))
	e.out.why, e.out.since, e.out.blocked = why, at.run, usageBlocks{}
	e.out.until = max(e.out.until, until, at.run+wait)
}

// mayTry reports whether one request may find out if the account is still out.
// It must have been known before.
func (e *claudeEvidence) mayTry(at moment) bool {
	return e.extra.is == spendOff && e.out.why != inService && e.known && at.run >= e.out.until
}

// renewed notes a new credential for the same sign-in. What was refused was the
// old one, so the page or a request may find out at once, and nothing that is
// said of the old one counts any more.
func (e *claudeEvidence) renewed(now time.Time) {
	if e == nil {
		return
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.forbidden = 0
	run := momentOf(now).run
	if e.out.why == inService {
		e.out.since = run
	} else if e.out.why != outUnusable && e.out.until != neverTried {
		e.out.began, e.out.since, e.out.until = run, run, run
		if !now.Before(e.page.refused) {
			e.page.next = now
		}
	}
}

// absorb takes over a complete answer of the page, which was asked at a time.
// Only what an answer to a request said after that is newer, or just before,
// since the page can lag.
func (e *claudeEvidence) absorb(r reading, asked int64, at moment) {
	e.roll(at)
	before, contradicted := e.limits, false
	e.limits = make([]claudeLimit, 0, len(r.Windows))
	newer := func(l claudeLimit) bool { return !counts(asked, l.heardAt, pageLagMs) }
	for _, w := range r.Windows {
		l := claudeLimit{window: w, name: w.Bucket[strings.LastIndex(w.Bucket, "-")+1:]}
		if i := slices.IndexFunc(before, func(o claudeLimit) bool { return o.name == l.name }); i >= 0 {
			o := before[i]
			before = slices.Delete(before, i, i+1)
			if newer(o) && l.keep(o) {
				contradicted = contradicted || o.Remaining == 0 && w.Remaining > 0
			}
			l.open = o.open
			l.covered(asked, pageLagMs)
		}
		e.limits = append(e.limits, l)
	}
	for _, o := range before {
		// On a plan without a session or a common week nothing stands behind
		// an empty limit that vanishes from the page.
		alone := r.NoWeek
		if o.name == "five_hour" {
			alone = r.NoSession
		}
		if o.Remaining == 0 && !o.over(at, 0) && (o.unlisted || newer(o) || alone && o.told(at) != 0) {
			o.unlisted = true
			e.limits = append(e.limits, o)
		}
	}
	e.plan, e.known, e.heardAt = r, true, at.run
	if e.out.why != inService && counts(asked, e.out.since, 0) {
		e.out = outage{since: asked}
	}
	// Blocks without an end wait for the page alone.
	endless := len(r.blocked.after(neverTried-endSlackMs).models) > 0
	if contradicted || endless || e.out.why != inService || e.extra.is == spendOn {
		e.page.sooner(time.Now())
	}
}

// keep takes over what an answer to a request said of the same limit after the
// page was asked, and reports whether it says anything here.
func (l *claudeLimit) keep(o claudeLimit) bool {
	date := l.ResetAt
	switch {
	case o.Remaining == 0:
		// Empty, whatever the page's date says.
		l.Remaining, l.ResetAt, l.estimated, l.said = 0, o.ResetAt, o.estimated, o.said
		if o.date() == 0 && date != 0 {
			l.ResetAt, l.estimated = date, false
		}
	case samePeriod(o.date(), date):
		l.Remaining = min(l.Remaining, o.Remaining)
		if date == 0 {
			l.ResetAt, l.estimated, l.said = o.ResetAt, o.estimated, o.said
		}
	case o.date() > date:
		l.Remaining, l.ResetAt = o.Remaining, o.ResetAt
	default:
		return false
	}
	l.heardAt = o.heardAt
	return true
}

// Dates of one period differ by at most this, and one without a date can be
// any period.
func samePeriod(a, b int64) bool {
	return a == 0 || b == 0 || max(a, b)-min(a, b) <= resetLeadMs
}

// hear takes over what an answer says to a request that was sent at a time. It
// reports whether it closed or opened anything, and which limits the request
// used and the answer named.
func (e *claudeEvidence) hear(generation uint64, model string, status int, h http.Header, sent int64, now time.Time) (changed bool, used []string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if generation != e.generation || !e.known {
		return false, nil
	}
	at := momentOf(now)
	if counts(sent, e.scout, 0) {
		e.scout = 0
	}
	e.roll(at)
	before := e.shut(at)
	defer func() {
		// What just became empty without a date ends a full period from now.
		e.roll(at)
		changed = e.shut(at) != before
	}()
	words := readClaudeWords(h, model)
	switch words.extra {
	case extraOff:
		if counts(sent, e.extra.since, 0) {
			e.offAt, e.extra.doubt = at.run, false
		}
	case extraPossible:
		e.possible(sent, at)
		e.page.sooner(now)
	}
	served := status == http.StatusOK
	if served {
		e.forbidden = 0
	}
	// Claude names a limit only to somebody whose sign-in it took.
	if (served || status == http.StatusTooManyRequests && words.anyFigure()) && e.out.why != inService && e.out.until != neverTried && counts(sent, e.out.since, 0) {
		e.out = outage{since: sent}
	}
	switch status {
	case http.StatusUnauthorized:
		e.leave(outRefused, sent, at.run+refusedOutMs, at)
		e.page.sooner(now)
		return
	case http.StatusForbidden:
		e.page.sooner(now)
		if e.forbidden++; e.forbidden >= forbiddenFrom {
			e.leave(outDenied, sent, 0, at)
			return
		}
	}
	for name, word := range words.limits {
		if !e.take(name, word, sent, at) {
			// Its date cannot be right, so it says nothing about the limit.
			delete(words.limits, name)
		}
	}
	for i := range e.limits {
		l := &e.limits[i]
		switch word, named := words.limits[l.name]; {
		case !served || !claudeBinds(model, l.name):
		case named && word.remaining >= 0:
			used = append(used, l.name)
		case words.leavesOut(l.name):
			// It used this one all the same.
			l.Remaining = max(0, l.Remaining-unseenCost)
		}
	}
	if served || len(words.limits) > 0 || words.extra != extraUnsaid {
		e.heardAt = at.run
	}
	return
}

// take is one limit as an answer names it. Within a period a figure only ever
// goes down here: answers overlap, and one can arrive late or be behind. It
// reports false for a word that cannot be right.
func (e *claudeEvidence) take(name string, word limitWord, sent int64, at moment) bool {
	period := weekMs
	if name == "five_hour" {
		period = sessionMs
	}
	if word.remaining < 0 || word.resetAt != 0 && word.resetAt <= at.wall {
		return true
	}
	if word.resetAt-at.wall > period+resetLeadMs {
		if word.remaining > 0 {
			return false
		}
		// A refusal counts, whatever its date says.
		word.resetAt = 0
	}
	i := slices.IndexFunc(e.limits, func(l claudeLimit) bool { return l.name == name })
	if i < 0 {
		// It is not on the page. That matters only while it is empty.
		if word.remaining > 0 {
			return true
		}
		if limitScope(name) == name {
			period = unknownHoldMs
		}
		i = len(e.limits)
		e.limits = append(e.limits, claudeLimit{window: window{Limit: 10000, PeriodMs: period}, name: name, unlisted: true})
	}
	l := &e.limits[i]
	switch {
	case samePeriod(l.date(), word.resetAt):
		l.Remaining = min(l.Remaining, word.remaining)
		if l.date() == 0 && word.resetAt != 0 {
			l.ResetAt, l.estimated = word.resetAt, false
		}
	case word.resetAt > l.ResetAt || word.remaining == 0:
		l.Remaining, l.ResetAt = word.remaining, word.resetAt
	default:
		return false
	}
	l.heardAt = at.run
	l.covered(sent, answerLagMs)
	return true
}

// over notes the end of a request, with the limits that its answer named. One
// that left and got no answer may have used every limit of its model. It counts
// on those that a later answer can correct.
func (e *claudeEvidence) over(generation uint64, model string, used []string, heard bool, now time.Time) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if generation != e.generation {
		return
	}
	for i := range e.limits {
		if l := &e.limits[i]; heard && slices.Contains(used, l.name) || !heard && hasHeader(l.name) && claudeBinds(model, l.name) {
			l.open = append(slices.Clone(l.open), momentOf(now).run)
		}
	}
}

// refuses reports whether what is known now closes the account for a model. A
// reading from a moment ago may not show it yet.
func (e *claudeEvidence) refuses(model string, at moment) bool {
	r, _ := e.standing("", false, at, false)
	return !r.Healthy || r.blocked.denies(model) || slices.ContainsFunc(r.Windows, func(w window) bool {
		return w.Remaining <= 0 && claudeBinds(model, w.Bucket[strings.LastIndex(w.Bucket, "-")+1:])
	})
}

// alone lets one request go first where nobody knows how the account stands:
// after an hour without a word, or while it is out. Others follow once its
// answer has begun. It reports false for those, and for everybody while extra
// usage can be spent, else what ends the wait and which sign-in the request goes
// out on.
func (e *claudeEvidence) alone(at moment) (generation uint64, done func(), ok bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.extra.is != spendOff {
		return 0, nil, false
	}
	if !e.known || e.out.why == inService && at.run-e.heardAt <= wordHolds {
		return e.generation, func() {}, true
	}
	if e.scout != 0 {
		return 0, nil, false
	}
	mine := at.run
	e.scout = mine
	return e.generation, func() {
		e.mu.Lock()
		defer e.mu.Unlock()
		if e.scout == mine {
			e.scout = 0
		}
	}, true
}
