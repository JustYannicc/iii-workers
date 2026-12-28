package main

import (
	"cmp"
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
	// Limits that were seen empty and that the page does not list, by name.
	held map[string]heldUntil
	// Its last answer, if that was no use. Then it counts instead, and from
	// when on a request may try whether it still does.
	odd      *reading
	oddUntil int64
	// The same for models that its last complete answer closed without an end.
	blocksUntil int64
	// When an answer last gave figures, last said that extra usage is off, and
	// last said anything.
	figureAt, offAt, heardAt int64
	// Extra usage: it can be spent, the page said so itself, the page has
	// contradicted an answer once, and once more after that.
	paid, pagePaid, doubted, disputed bool
	// When an answer to a request last said that it can be spent.
	paidAt int64
	ended  endedSignIn
	// Requests refused with 403 since the last one that was served.
	forbidden int
	// The latest time seen, to notice a clock that was set back.
	latest int64
	// Goes up when a limit opens or closes and when a period changes. A reading
	// from before that is not used again.
	turns uint64
	// The limits that kept somebody out when that was last looked at.
	shutBy []string
	scout  *byte
}

type claudeLimit struct {
	window
	name string
	// When an answer to a request last gave its figure.
	heardAt int64
	// Answers since then that used it without naming it.
	unnamed int
	// It ended empty, and this long nobody relies on the end.
	restUntil int64
	// Nearly empty and without a date: the end of a full period since then.
	// Its real end is no later. Never shown as its date.
	overBy int64
	// When requests that used it ended, for as long as no figure can include
	// them: an answer's figures are from before its own request.
	open []int64
}

type heldUntil struct {
	// heardAt is when an answer to a request said so, zero if the page did.
	until, heardAt int64
	// The answer gave no date.
	estimated bool
}

// The page or a request was refused because the sign-in or its access is over.
// If the page is silent after that, one request may try again now and then.
type endedSignIn struct {
	is, denied bool
	// Only requests were forbidden. Then one may try again without waiting for
	// the page to be silent.
	byRequests bool
	tries      int
	// When it was refused last, and from when on a request may try again.
	at, retryAt int64
}

const (
	// What one answer takes from a limit it does not name, as the Gateway
	// books it: `POOL_ATTEMPT_BPS`.
	unnamedCost = 100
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
	// A figure keeps its own time this long. Then the time moves on with it.
	figureStandsMs = reuseMs
	// A reading made of it is reused this long even so.
	standingReuseMs = 10000
	endedRetry      = 10 * time.Minute
	// Requests alone can also be forbidden for what one client asks. Then the
	// account is tried again sooner.
	forbiddenRetry = time.Minute
	// One request can be forbidden for what it asks. This many in a row are
	// about the account.
	forbiddenFrom = 3
	// How long a refusal by a limit nobody knows holds without a date.
	unknownHoldMs = int64(time.Hour / time.Millisecond)
	// How far back a clock may step without notice.
	clockSlackMs = 5000
)

func (l claudeLimit) left() int { return max(0, l.Remaining-l.unnamed*unnamedCost) }

// besides is what is left if every request that ended before a time, and that no
// figure can include yet, took as much as it books. The Gateway stops booking a
// request once a reading is from after its end.
func (l claudeLimit) besides(at int64) int {
	left := l.left()
	for _, ended := range l.open {
		if ended < at {
			left -= unnamedCost
		}
	}
	return max(0, left)
}

// covered drops the requests that ended before a figure was asked for.
func (l *claudeLimit) covered(asked int64) {
	l.open = slices.DeleteFunc(slices.Clone(l.open), func(ended int64) bool { return ended < asked })
}

// Which models a limit covers: a family, or "" for all of them. One that
// nobody knows is named after the model it refused.
func limitScope(name string) string {
	if name == "five_hour" || strings.HasPrefix(name, "seven_day") {
		return familyScope(name)
	}
	return name
}

// closed names the limits that keep somebody out now.
func (e *claudeEvidence) closed(now int64) []string {
	var names []string
	unworded := now-e.offAt > wordHolds
	for _, l := range e.limits {
		if l.left() == 0 || now < l.restUntil || unworded && l.besides(now) <= unwordedRest {
			names = append(names, l.name)
		}
	}
	for name := range e.held {
		names = append(names, name)
	}
	slices.Sort(names)
	return names
}

// reshut notes which limits keep somebody out now and reports a change.
func (e *claudeEvidence) reshut(now int64) bool {
	by := e.closed(now)
	if slices.Equal(by, e.shutBy) {
		return false
	}
	e.shutBy = by
	e.turns++
	return true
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
	e.claudeState = claudeState{page: pageClock{pace: e.page.pace}, generation: e.generation + 1, turns: e.turns + 1}
}

// setBack moves the times taken here along with a clock that was set back. The
// dates that Claude gave stay. Otherwise an account would be out, or its figures
// not count, for as long as the clock went back.
func (e *claudeEvidence) setBack(by int64) {
	earlier := func(times ...*int64) {
		for _, at := range times {
			if *at != 0 && *at != math.MaxInt64 {
				*at -= by
			}
		}
	}
	earlier(&e.figureAt, &e.offAt, &e.heardAt, &e.paidAt, &e.ended.at, &e.ended.retryAt, &e.oddUntil, &e.blocksUntil)
	for i := range e.limits {
		l := &e.limits[i]
		earlier(&l.heardAt, &l.restUntil, &l.overBy)
		l.open = slices.Clone(l.open)
		for n := range l.open {
			l.open[n] -= by
		}
	}
	for name, h := range e.held {
		earlier(&h.heardAt)
		if h.estimated {
			earlier(&h.until)
		}
		e.held[name] = h
	}
	e.turns++
}

// roll ends the periods that are over. A limit is whole then and has no date
// until its next use, as the page itself shows it.
func (e *claudeEvidence) roll(now int64) {
	if back := e.latest - now; back > clockSlackMs {
		e.setBack(back)
	}
	e.latest = now
	for i := range e.limits {
		l := &e.limits[i]
		if l.ResetAt == 0 && l.overBy == 0 && l.besides(now) <= unwordedRest {
			l.overBy = now + l.PeriodMs
		}
		end := cmp.Or(l.ResetAt, l.overBy)
		if end == 0 || end > now {
			continue
		}
		if l.left() == 0 {
			l.restUntil = end + endSlackMs
		}
		l.Remaining, l.ResetAt, l.unnamed, l.overBy, l.open = l.Limit, 0, 0, 0, nil
		e.turns++
	}
	for name, h := range e.held {
		if h.until+endSlackMs <= now {
			delete(e.held, name)
		}
	}
}

// why is the word the reports have for it.
func (s endedSignIn) why() string {
	if s.denied {
		return deniedSignIn
	}
	return refusedSignIn
}

// standing is the reading as it stands now. False if the page never answered.
// A capture asks for the current time, since the account was looked at now. An
// inventory gets the figures' own time for as long as finished requests that
// they may not include still have to be booked beside them.
func (e *claudeEvidence) standing(version string, notRotated bool, now int64, capture bool) (reading, bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.standingLocked(version, notRotated, now, capture)
}

func (e *claudeEvidence) standingLocked(version string, notRotated bool, now int64, capture bool) (reading, bool) {
	// First, since a clock that was set back moves what is asked about below.
	e.roll(now)
	r := reading{version: version, Connected: true, notRotated: notRotated, madeAt: now, turn: e.turns, Windows: []window{}}
	switch {
	// A capture says what is known. Only an inventory lets the one request
	// through that may find out more.
	case e.ended.is && (capture || !e.mayTryAgain(now)):
		r.Connected, r.denied, r.why = false, e.ended.denied, e.ended.why()
		return r, true
	case e.paid:
		// Closes a reading that another key of the subscription still holds.
		r.blocked.all, r.ObservedAt = true, now
		r.blocked.flags, r.paidAt = extraEnabled, now
		if e.disputed {
			r.blocked.flags |= extraDisputed
		}
		return r, true
	case e.odd != nil && (capture || !e.mayRetry(e.oddUntil, now)):
		r.blocked, r.closedAt = e.odd.blocked, now
		if r.blocked.all {
			r.ObservedAt = now
		}
		return r, true
	case !e.known:
		return r, false
	}
	e.reshut(now)
	r.turn = e.turns
	at := max(e.figureAt, now-figureStandsMs)
	if capture {
		at = now
	}
	r.Healthy, r.ObservedAt = true, at
	r.NoSession, r.NoWeek = e.plan.NoSession, e.plan.NoWeek
	if e.ended.is {
		// It may be tried, and still counts as out until that worked.
		r.why = e.ended.why()
	}
	r.blocked = e.plan.blocked.after(now)
	r.blocked.session = sessionZero{}
	if r.blocked.flags&unknownExhausted == 0 && e.mayRetry(e.blocksUntil, now) {
		// One row of the page made no sense, and the page is silent since then.
		// Every answer names the limits, so requests find out by themselves.
		r.blocked = r.blocked.heldOnly()
	}
	for _, l := range e.limits {
		w := l.window
		w.Remaining, w.ObservedAt = l.left(), at
		// A capture keeps what was measured. An inventory leaves room for one
		// request at least, since only an answer can tell how much is left.
		if !capture && w.Remaining > 0 {
			w.Remaining = max(min(w.Remaining, unnamedCost), l.besides(at))
		}
		if w.ResetAt-at > w.PeriodMs+resetLeadMs {
			// Only a clock that was set back shows this. Such a date would
			// make the whole reading invalid, and a capture with it.
			w.ResetAt = 0
		}
		r.Windows = append(r.Windows, w)
		// A limit at zero says so itself, and may leave a last resort.
		if w.Remaining > 0 && slices.Contains(e.shutBy, l.name) {
			r.blocked.shut(limitScope(l.name))
		}
	}
	for name, h := range e.held {
		scope := limitScope(name)
		// One that nobody knows is about the model it refused, not its siblings.
		single := scope == name
		if single {
			r.blocked.single = append(r.blocked.single, name)
		} else {
			r.blocked.shut(scope)
		}
		r.blocked.held = append(r.blocked.held, heldLimit{scope: scope, single: single, until: h.until, estimated: h.estimated})
	}
	return r, true
}

// absorb takes over a complete answer of the page. Only a figure that an answer
// to a request gave after the page was asked is newer, or just before, since
// the page can lag. It must not open an account that was closed a moment ago.
func (e *claudeEvidence) absorb(r reading, askedAt, now int64) {
	e.roll(now)
	before, contradicted := e.limits, false
	e.limits = make([]claudeLimit, 0, len(r.Windows))
	for _, w := range r.Windows {
		l := claudeLimit{window: w, name: w.Bucket[strings.LastIndex(w.Bucket, "-")+1:]}
		if i := slices.IndexFunc(before, func(o claudeLimit) bool { return o.name == l.name }); i >= 0 {
			if o := before[i]; o.heardAt >= askedAt-pageLagMs {
				switch {
				case samePeriod(o.ResetAt, w.ResetAt):
					l.Remaining, l.unnamed, l.heardAt = min(w.Remaining, o.Remaining), o.unnamed, o.heardAt
					l.ResetAt, l.overBy = cmp.Or(w.ResetAt, o.ResetAt), o.overBy
					// Closed against the page's word, so do not wait long for the next.
					contradicted = contradicted || l.left() == 0 && w.Remaining > 0
				case o.ResetAt > w.ResetAt:
					l = o
				}
			}
			l.open = before[i].open
			l.covered(askedAt - pageLagMs)
			before = slices.Delete(before, i, i+1)
		}
		// One that an answer closed while the page was asked, or just before,
		// is news to the page.
		if e.held[l.name].heardAt < askedAt-pageLagMs {
			delete(e.held, l.name)
		}
		e.limits = append(e.limits, l)
	}
	// The page was asked after these had ended, and still does not list them.
	for name, h := range e.held {
		if h.until <= askedAt {
			delete(e.held, name)
		}
	}
	// On a plan without a session or a common week nothing stands behind an
	// empty limit that vanishes from the page. Nor has one vanished whose row
	// made no sense.
	for _, o := range before {
		alone := r.NoWeek
		if o.name == "five_hour" {
			alone = r.NoSession
		} else if scope := familyScope(o.name); scope != "" {
			alone = alone || r.blocked.denies(scope)
		}
		if alone && o.left() == 0 && o.ResetAt > now {
			e.hold(o.name, heldUntil{until: o.ResetAt})
		}
	}
	e.plan, e.known, e.odd, e.blocksUntil = r, true, nil, now+int64(endedRetry/time.Millisecond)
	// A sign-in that was refused while the page was asked is over all the same.
	endedSince := e.ended.is && e.ended.at >= askedAt
	if !endedSince {
		e.ended, e.forbidden = endedSignIn{}, 0
	}
	e.figureAt, e.offAt, e.heardAt = now, now, now
	e.turns++
	// An answer said that extra usage can be spent, and the page says that it
	// is off. Whoever switched it off again gets the account back. If the next
	// answer says it again, the two contradict each other, and nobody can tell
	// which of them is right.
	if e.paid && !e.disputed && e.paidAt < askedAt {
		e.doubted = !e.pagePaid
		e.paid, e.pagePaid = false, false
	}
	// Blocks without an end wait for the page alone.
	endless := len(r.blocked.after(math.MaxInt64-endSlackMs).models) > 0
	if contradicted || endless || endedSince || e.paid && !e.disputed {
		e.page.sooner(time.UnixMilli(now))
	}
}

func (e *claudeEvidence) hold(name string, h heldUntil) {
	if e.held == nil {
		e.held = map[string]heldUntil{}
	}
	if h.until > e.held[name].until {
		e.held[name] = h
	}
}

// end takes the account out for a refused sign-in or access, and lets one
// request try again after a while, ever more rarely.
//
// Requests that were out together are refused together. All of them are one
// refusal.
func (e *claudeEvidence) end(denied bool, retry time.Duration, sent, now int64) {
	if e.ended.is && sent < e.ended.at {
		return
	}
	e.ended.is, e.ended.denied, e.ended.at = true, denied, now
	e.ended.byRequests = retry == forbiddenRetry
	e.ended.retryAt = now + int64(min(time.Hour, retry<<min(e.ended.tries, 6))/time.Millisecond)
	e.ended.tries++
	e.turns++
}

// renewed notes a new credential for the same sign-in. What was refused was the
// old one, so the next request or the page may find out at once.
func (e *claudeEvidence) renewed(at time.Time) {
	if e == nil {
		return
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.forbidden = 0
	if e.ended.is {
		e.ended.retryAt, e.ended.tries = at.UnixMilli(), 0
		if !at.Before(e.page.refused) {
			// The last answer was about the old credential.
			e.page.next = at
		}
		e.turns++
	}
}

// Dates of one period differ by at most this, and one without a date can be
// any period.
func samePeriod(a, b int64) bool {
	return a == 0 || b == 0 || max(a, b)-min(a, b) <= resetLeadMs
}

// hear takes over what an answer says to a request that was sent at a time. It
// reports whether the account, or one of its limits, was closed by it, and which
// limits the request used and the answer named.
func (e *claudeEvidence) hear(generation uint64, model string, status int, h http.Header, sent int64, at time.Time) (closed bool, used []string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if generation != e.generation || !e.known {
		return false, nil
	}
	now := at.UnixMilli()
	if sent > now {
		// The clock was set back meanwhile. Nobody knows what came first.
		sent = 0
	}
	e.scout = nil
	e.roll(now)
	e.reshut(now)
	words := readClaudeWords(h, model)
	if status == http.StatusOK || status == http.StatusTooManyRequests && words.anyFigure() {
		// Claude took the sign-in, whatever is left of its limits.
		e.accepted(sent, now)
	}
	switch status {
	case http.StatusUnauthorized:
		e.end(false, endedRetry, sent, now)
		e.page.sooner(at)
		return true, nil
	case http.StatusForbidden:
		e.page.sooner(at)
		if e.forbidden++; e.forbidden >= forbiddenFrom {
			e.end(true, forbiddenRetry, sent, now)
			return true, nil
		}
	case http.StatusOK:
		e.forbidden = 0
	}
	for name, word := range words.limits {
		if !e.take(name, word, sent, now) {
			// Its date cannot be right, so it says nothing about the limit.
			delete(words.limits, name)
		}
	}
	if status == http.StatusOK {
		for i := range e.limits {
			l := &e.limits[i]
			word, named := words.limits[l.name]
			switch {
			case !claudeBinds(model, l.name):
			case named && word.remaining >= 0:
				used = append(used, l.name)
			case words.leavesOut(l.name):
				l.unnamed++
				e.figureAt = now
			}
		}
	}
	if status == http.StatusOK || len(words.limits) > 0 || words.extra != extraUnsaid {
		e.heardAt = now
	}
	switch words.extra {
	case extraOff:
		e.offAt, e.doubted = now, false
	case extraPossible:
		e.disputed = e.disputed || e.doubted
		e.paid, e.paidAt = true, now
		e.turns++
		e.page.sooner(at)
		return true, used
	}
	// What just became empty without a date ends a full period from now.
	e.roll(now)
	return e.reshut(now), used
}

// over notes the end of a request, with the limits that its answer named. A
// request that left and got no answer may have used every limit of its model. It
// counts on those that a later answer can correct.
func (e *claudeEvidence) over(generation uint64, model string, used []string, heard bool, at int64) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if generation != e.generation {
		return
	}
	for i := range e.limits {
		if l := &e.limits[i]; heard && slices.Contains(used, l.name) || !heard && hasHeader(l.name) && claudeBinds(model, l.name) {
			l.open = append(slices.Clone(l.open), at)
		}
	}
}

// Within a period a figure only ever goes down here. Answers overlap, and one
// can arrive late or be behind. It reports false for a word that cannot be right.
func (e *claudeEvidence) take(name string, word limitWord, sent, now int64) bool {
	i := slices.IndexFunc(e.limits, func(l claudeLimit) bool { return l.name == name })
	period := weekMs
	if name == "five_hour" {
		period = sessionMs
	}
	if word.remaining < 0 || word.resetAt != 0 && word.resetAt <= now {
		return true
	}
	if word.resetAt-now > period+resetLeadMs {
		if word.remaining == 0 {
			e.hold(name, heldUntil{until: now + period, heardAt: now, estimated: true})
		}
		return word.remaining == 0
	}
	if i < 0 {
		// The page lists no such limit. That matters once it is empty.
		if word.remaining == 0 {
			h := heldUntil{until: word.resetAt, heardAt: now}
			if h.until == 0 {
				h = heldUntil{until: now + period, heardAt: now, estimated: true}
				if limitScope(name) == name {
					h.until = now + unknownHoldMs
				}
			}
			e.hold(name, h)
		}
		return true
	}
	l := &e.limits[i]
	switch {
	case samePeriod(l.ResetAt, word.resetAt):
		l.Remaining = min(l.Remaining, word.remaining)
		if l.ResetAt == 0 && word.resetAt != 0 {
			l.ResetAt, l.overBy = word.resetAt, 0
			e.turns++
		}
	case word.resetAt > l.ResetAt:
		l.Remaining, l.ResetAt = word.remaining, word.resetAt
		e.turns++
	case word.remaining == 0:
		// A refusal counts, whatever its date says.
		e.hold(name, heldUntil{until: word.resetAt, heardAt: now})
		return true
	default:
		return false
	}
	l.unnamed, l.heardAt = 0, now
	l.covered(sent - answerLagMs)
	e.figureAt = now
	return true
}

// refuses reports whether what is known now closes the account for a model. A
// reading from a moment ago may not show it yet.
func (e *claudeEvidence) refuses(model string, now int64) bool {
	r, _ := e.standing("", false, now, false)
	return !r.Healthy || r.blocked.denies(model) || slices.ContainsFunc(r.Windows, func(w window) bool {
		return w.Remaining <= 0 && claudeBinds(model, w.Bucket[strings.LastIndex(w.Bucket, "-")+1:])
	})
}

// Whether a request may try what closed the account, since the page gave its
// last question no answer. It must have known the account before.
func (e *claudeEvidence) mayRetry(from, now int64) bool {
	return e.known && e.page.mute && now >= from
}

// mayTryAgain is mayRetry for a refused sign-in.
func (e *claudeEvidence) mayTryAgain(now int64) bool {
	if e.ended.byRequests {
		return e.known && now >= e.ended.retryAt
	}
	return e.mayRetry(e.ended.retryAt, now)
}

// accepted opens what a request was allowed to try. One that was already out
// when it was refused decides nothing.
func (e *claudeEvidence) accepted(sent, now int64) {
	if e.ended.is && sent >= e.ended.at {
		e.ended, e.forbidden = endedSignIn{}, 0
		e.turns++
	}
	if e.odd != nil && now >= e.oddUntil {
		e.odd = nil
		e.turns++
	}
}

// alone lets one request go first where nobody knows how the account stands:
// after an hour without a word, or after a refused sign-in. Others follow once
// its answer has begun. It reports false for those, else what ends the wait and
// which sign-in the request goes out on.
func (e *claudeEvidence) alone(now int64) (generation uint64, done func(), ok bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.known || now-e.heardAt <= wordHolds && !e.ended.is && e.odd == nil {
		return e.generation, func() {}, true
	}
	if e.scout != nil {
		return 0, nil, false
	}
	mine := new(byte)
	e.scout = mine
	return e.generation, func() {
		e.mu.Lock()
		defer e.mu.Unlock()
		if e.scout == mine {
			e.scout = nil
		}
	}, true
}
