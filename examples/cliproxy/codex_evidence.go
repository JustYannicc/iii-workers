package main

import (
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	ex "github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/executor"
)

// What is known of one ChatGPT subscription beside its usage page. While the
// page answers, it decides, as ever. While it brings nothing, an account may
// serve on by what the answers to requests say, if its own answers have shown
// before that they say the same as the page.
//
// Codex goes on with credits by itself once a limit is empty, and nothing
// announces credits that arrive between two answers. So the room that is left
// is the first protection here, and the word on credits the second.
type codexEvidence struct {
	mu sync.Mutex
	codexState
}

type codexState struct {
	// Counts sign-ins. An answer to an earlier one says nothing here.
	generation uint64
	identity   string
	// The first look since this sign-in, and the page's last complete answer,
	// with when it was asked. Zero stands for never. Times without a wall are by
	// our own clock (moment.run).
	begun, pageAsked int64
	pageAt           moment
	page             codexPage
	shown            reading
	// When it last answered at all, also that the account is closed.
	heardAt int64
	// The last look brought nothing. How many did so in a row, when any key may
	// look again, and when, as long as the account serves meanwhile.
	quiet      bool
	misses     int
	soon, late time.Time
	// A sign-in was refused, or something said that money or an answer is not
	// as it should be. Only a page asked later ends that.
	out      bool
	outSince int64
	credits  creditRecord
	proof    codexProof
	limits   []codexLimit
	// When something last said how the account stands, when the request went that
	// brought it, and when the one went that finds it out alone.
	wordAt          moment
	wordSent, scout int64
	// Since that word a request left and ended before its answer began. Nobody
	// knows what it met. How many have gone alone and ended so.
	unheard bool
	lost    int
	// When the last of these went. Only an answer to a later one knows what it met.
	unheardSent int64
	// Nobody goes before this: a refusal named no limit, only how long to wait,
	// or one that went alone brought no word.
	shutUntil int64
}

// since is how long ago something was. A machine that slept stops our own clock,
// and somebody can set the wall's back, so the longer of the two counts.
func since(then, at moment) int64 { return max(at.run-then.run, at.wall-then.wall) }

const (
	// How long an account serves after the page's last complete answer. Blocks
	// and spending limits are only there.
	codexServesMs = int64(24 * time.Hour / time.Millisecond)
	// Without a word for this long, one request goes first.
	codexWordMs = int64(10 * time.Minute / time.Millisecond)
	// What an account's own answers have to show before that.
	codexProofCount = 20
	codexProofMs    = int64(time.Hour / time.Millisecond)
	// Both are whole percents, and either can be behind a little.
	codexProofSlack = 200
	// A page can show credits and use this much later than the answers do.
	codexPageBehindMs = int64(30 * time.Minute / time.Millisecond)
	// How many may go alone and bring no word before only the page can help.
	codexLostMost = 3
	// From when on the report names a page that brings nothing.
	codexSilentMs = int64(5 * time.Minute / time.Millisecond)
	sparkModel    = "gpt-5.3-codex-spark"
)

// A plan whose answers somebody has recorded with credits and without. The
// members of a workspace can spend its credits, and nobody has shown that
// their answers say so. An unknown name counts as a workspace.
func personalPlan(plan string) bool { return slices.Contains([]string{"plus", "pro", "prolite"}, plan) }

// A limit goes by its length, never by its position in an answer.
type codexLimit struct {
	claudeLimit
	// Nobody uses it before this, just after its end.
	from int64
}

// Whether credits can be spent. It has a record of its own, so that nothing
// that says something else about the account can end it.
type creditRecord struct {
	is extraState
	// When something last said that they can be, and whether an answer did.
	since    int64
	byAnswer bool
	// When something last said that they can't.
	noneAt int64
	// An answer said so, and none has said since that there are none.
	doubt bool
	// That answer gave no figures to hold against a page that is behind.
	bare bool
}

func (c *creditRecord) possible(sent, at int64, bare bool) {
	switch {
	case c.is != spendOff && !counts(sent, c.since, 0):
		return
	case c.is == spendOff && c.doubt && counts(sent, c.noneAt, 0):
		// The page has said since that there are none. Nobody can tell.
		c.is = spendUnclear
	case c.is == spendOff:
		c.is = spendOn
	}
	c.since, c.byAnswer, c.doubt, c.bare = at, true, true, bare
}

// page takes over the page's own word. One that says that there are credits
// always counts. A complete answer without a word on them ends only what the
// page itself has said.
func (c *creditRecord) page(word extraWord, complete bool, asked, at int64) {
	switch word {
	case extraUnsaid:
		if complete && c.is == spendOn && !c.byAnswer {
			c.is = spendOff
		}
	case extraPossible:
		*c = creditRecord{is: spendOn, since: at}
	case extraOff:
		c.noneAt = at
		if lag := map[bool]int64{true: pageLagMs}[c.byAnswer]; c.is == spendOn && counts(asked, c.since, lag) {
			c.is = spendOff
		}
	}
}

// How an account proves that its answers say the same as its page.
type codexProof struct {
	// From the first to the last answer that the page has confirmed.
	since, until int64
	count        int
	differs      bool
	// Heard since the page last answered, for its next answer to judge.
	heard []codexHeard
}

type codexHeard struct {
	at     int64
	limits map[string]limitWord
}

func (p codexProof) stands() bool {
	return p.count >= codexProofCount && counts(p.until, p.since, codexProofMs)
}

// agrees compares an answer with the page before and after it. Within a period
// a figure lies between the two.
func (h codexHeard) agrees(before, after []window) bool {
	for name, word := range h.limits {
		known := false
		for i, page := range [][]window{before, after} {
			for _, w := range page {
				if codexName(w) != name {
					continue
				}
				unused := word.remaining == w.Limit && w.Remaining == w.Limit
				if !unused && !samePeriod(w.ResetAt, word.resetAt) {
					continue
				}
				known = true
				if i == 0 && word.remaining > w.Remaining+codexProofSlack || i == 1 && word.remaining < w.Remaining-codexProofSlack {
					return false
				}
			}
		}
		if !known {
			return false
		}
	}
	return true
}

func codexName(w window) string { return w.Bucket[strings.LastIndex(w.Bucket, "-")+1:] }

// codex is nil for everything but a ChatGPT subscription.
func (m *quotaMember) codex() *codexEvidence {
	if m == nil {
		return nil
	}
	return m.group.codex
}

func (e *codexEvidence) clear() {
	if e == nil {
		return
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.codexState = codexState{generation: e.generation + 1}
}

// forgetProof is for a new sign-in with one key while another one is still in.
// It may be another account, so what the answers have shown counts no more. The
// word on credits stays, since it may be about the other key.
func (e *codexEvidence) forgetProof() {
	if e == nil {
		return
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.codexState = codexState{generation: e.generation, credits: e.credits}
}

// outlived reports whether a sign-in from a time is newer than the last word
// that credits can be spent.
func (e *codexEvidence) outlived(joined int64) bool {
	if e == nil {
		return false
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.credits.is != spendOff && counts(joined, e.credits.since, 0)
}

// asks notes a look, and that it is about this sign-in.
func (e *codexEvidence) asks(identity string, at moment) uint64 {
	if e == nil {
		return 0
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if identity != "" && e.identity != "" && identity != e.identity {
		e.codexState = codexState{generation: e.generation + 1}
	}
	if identity != "" {
		e.identity = identity
	}
	if e.begun == 0 {
		e.begun = at.run
	}
	return e.generation
}

// looked takes over what a look at the page brought. Next is when this key may
// look again after one that brought nothing.
func (e *codexEvidence) looked(r reading, said usageAnswer, generation uint64, asked int64, now, next time.Time) {
	if e == nil {
		return
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if generation != e.generation {
		return
	}
	at := momentOf(now)
	e.roll(at)
	word := said.page.credits
	if word == extraOff && (!r.Healthy || e.behind(r.Windows, at)) {
		word = extraUnsaid
	}
	e.credits.page(word, r.Healthy, asked, at.run)
	if asked < e.pageAsked {
		// A later question has its answer already.
		return
	}
	if r.ObservedAt != 0 || r.paidAt != 0 {
		e.heardAt = at.run
	}
	if r.Healthy {
		e.answered(r, said.page, asked, at)
		return
	}
	if !r.Connected || r.blocked.said() || said.ends {
		// It refused the sign-in, closed the account, or said something that
		// nobody can use.
		e.leave(at.run)
		e.proof = codexProof{}
	}
	e.quiet = true
	e.misses++
	if r.Connected {
		e.soon = next
	}
	// Whoever serves meanwhile can leave the page alone for longer.
	wait := min(10*time.Minute, time.Minute<<min(max(0, e.misses-4), 5))
	if said.status == http.StatusTooManyRequests {
		wait = min(time.Hour, time.Minute<<min(e.misses, 7))
	}
	e.late = now.Add(wait)
}

// askAgain ends the pause that a look has started for every key.
func (e *codexEvidence) askAgain() {
	if e == nil {
		return
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.soon, e.late = time.Time{}, time.Time{}
}

// waits reports whether to leave the page alone for the sake of another key's
// look, or because the account serves without it.
func (e *codexEvidence) waits(now time.Time) bool {
	return e != nil && (e.serves(momentOf(now)) && now.Before(e.nextLook(true)) || now.Before(e.nextLook(false)))
}

func (e *codexEvidence) nextLook(serves bool) time.Time {
	e.mu.Lock()
	defer e.mu.Unlock()
	if serves {
		return e.late
	}
	return e.soon
}

// behind reports whether the page shows more room than an answer that said that
// credits can be spent. Then it does not know of that use yet, so its word on
// credits may be from before as well. Without figures of that answer nobody can
// tell.
func (e *codexEvidence) behind(page []window, at moment) bool {
	return e.credits.is != spendOff && e.credits.byAnswer && !counts(at.run, e.credits.since, codexPageBehindMs) &&
		(e.credits.bare || slices.ContainsFunc(e.limits, func(l codexLimit) bool {
			return slices.ContainsFunc(page, func(w window) bool {
				return codexName(w) == l.name && samePeriod(w.ResetAt, l.ResetAt) && w.Remaining > l.Remaining+codexProofSlack
			})
		}))
}

func (e *codexEvidence) leave(at int64) { e.out, e.outSince = true, at }

// answered takes over a complete answer of the page.
func (e *codexEvidence) answered(r reading, page codexPage, asked int64, at moment) {
	e.roll(at)
	judged := 0
	for _, h := range e.proof.heard {
		// Those after the question wait for the next answer.
		if h.at > asked {
			break
		}
		judged++
		switch {
		case e.pageAt.run == 0:
			// Nothing to compare it with yet.
		case !h.agrees(e.shown.Windows, r.Windows):
			e.proof = codexProof{differs: true, heard: e.proof.heard}
		default:
			if e.proof.count == 0 {
				e.proof.since = h.at
			}
			e.proof.until = h.at
			e.proof.count++
			e.proof.differs = false
		}
	}
	e.proof.heard = slices.Clone(e.proof.heard[judged:])
	if page.plan != e.page.plan && e.pageAt.run != 0 || !page.clear {
		e.proof = codexProof{}
	}
	before := e.limits
	e.limits = make([]codexLimit, 0, len(r.Windows))
	for _, w := range r.Windows {
		l := codexLimit{claudeLimit: claudeLimit{window: w, name: codexName(w)}}
		if i := slices.IndexFunc(before, func(o codexLimit) bool { return o.name == l.name }); i >= 0 {
			o := before[i]
			if !counts(asked, o.heardAt, pageLagMs) || e.credits.is != spendOff {
				// An answer to a request is newer, or the page can lag.
				if samePeriod(o.ResetAt, w.ResetAt) {
					l.Remaining = min(l.Remaining, o.Remaining)
				} else if o.ResetAt > w.ResetAt {
					l.Remaining, l.ResetAt = o.Remaining, o.ResetAt
				}
				l.heardAt = o.heardAt
			}
			l.open = o.open
			l.covered(asked, pageLagMs)
		}
		e.limits = append(e.limits, l)
	}
	e.page, e.shown = page, r
	e.pageAt, e.pageAsked, e.wordAt, e.wordSent, e.shutUntil = at, asked, at, asked, 0
	e.unheard, e.lost = false, 0
	e.quiet, e.misses, e.soon, e.late = false, 0, time.Time{}, time.Time{}
	if e.out && counts(asked, e.outSince, 0) {
		e.out = false
	}
}

// roll ends the periods that are over. A limit is whole then and has no date
// until its next use. Nobody uses it for a minute after that.
func (e *codexEvidence) roll(at moment) {
	for i := range e.limits {
		if l := &e.limits[i]; l.ResetAt != 0 && l.ResetAt <= at.wall {
			l.Remaining, l.from, l.open, l.ResetAt = l.Limit, at.run+l.ResetAt-at.wall+endSlackMs, nil, 0
		}
	}
}

// vouched reports whether the account's own answers count in place of the page.
func (e *codexEvidence) vouched(at moment) bool {
	return e.quiet && e.pageAt.run != 0 && since(e.pageAt, at) <= codexServesMs && !e.out && e.credits.is == spendOff &&
		e.page.clear && personalPlan(e.page.plan) && e.proof.stands()
}

// hasRoom reports whether a request may go by what is left. An empty limit is
// no end for Codex, so nothing goes near one.
func (e *codexEvidence) hasRoom(at moment) bool {
	return at.run >= e.shutUntil && !slices.ContainsFunc(e.limits, func(l codexLimit) bool {
		return at.run < l.from || l.counted() <= unwordedRest
	})
}

// serves reports whether requests go out although the page brings nothing.
func (e *codexEvidence) serves(at moment) bool {
	if e == nil {
		return false
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.roll(at)
	return e.vouched(at) && e.hasRoom(at)
}

// maySpend reports whether a request could be paid, as far as anybody knows.
func (e *codexEvidence) maySpend() bool {
	if e == nil {
		return false
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.credits.is != spendOff
}

// shut says in one word what decides now. A reading from when that was
// something else is not used again.
func (e *codexEvidence) shut(at moment) string {
	vouched := e.vouched(at)
	return fmt.Sprint(e.generation, e.credits.is, vouched, vouched && e.hasRoom(at))
}

// stand puts what is known here in the place of a look that brought nothing,
// and closes an account whose use could be paid, whatever the look said. It
// reports whether it did either.
func (e *codexEvidence) stand(r reading, at moment, capture bool) (reading, bool) {
	if e == nil {
		return r, false
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.roll(at)
	r.shut = e.shut(at)
	if e.credits.is != spendOff && r.Connected {
		return reading{version: r.version, notRotated: r.notRotated, shut: r.shut, Connected: true, Windows: []window{},
			ObservedAt: at.wall, paidAt: at.wall, blocked: usageBlocks{all: true, flags: creditsAvailable}}, true
	}
	if r.Healthy && !capture || !r.Connected || !e.vouched(at) {
		return r, false
	}
	s := reading{version: r.version, notRotated: r.notRotated, shut: r.shut, Connected: true, Healthy: true,
		ObservedAt: at.wall, NoSession: e.shown.NoSession, Windows: make([]window, 0, len(e.limits))}
	s.blocked.flags, s.blocked.noSession = e.shown.blocked.flags, e.shown.blocked.noSession
	// It has limits of its own, which only the page shows.
	s.blocked.refuse(sparkModel)
	for _, l := range e.limits {
		w := l.window
		w.ObservedAt = at.wall
		if !capture {
			w.Remaining = l.counted()
		}
		if w.ResetAt == 0 {
			// The page dates an unused limit a full period ahead as well.
			w.ResetAt = (at.wall/1000)*1000 + w.PeriodMs
		}
		s.Windows = append(s.Windows, w)
	}
	if !e.hasRoom(at) {
		s.blocked.shutAll = true
	}
	return s, true
}

// hear takes over what an answer to a request says. It reports whether that
// closed or opened anything.
func (e *codexEvidence) hear(generation uint64, status int, words codexWords, sent int64, at moment) (changed bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if generation != e.generation {
		return false
	}
	e.roll(at)
	before := e.shut(at)
	defer func() { changed = e.shut(at) != before }()
	figures := words.readable && !words.other && words.fits(e.shown.Windows)
	if words.credits == extraPossible {
		e.credits.possible(sent, at.run, !figures)
	}
	if status == 401 || status == 402 {
		e.leave(at.run)
		return
	}
	served := status == 200
	if words.other && words.credits == extraOff {
		// It is about another limit, for images or a single model.
		return
	}
	complete := figures && words.credits == extraOff && words.plan == e.page.plan
	for name, word := range words.limits {
		if word.resetAt <= at.wall {
			// That period ended while the answer was on its way.
			delete(words.limits, name)
		} else if figures && (served || status == 429) {
			e.take(name, word, sent, at)
		}
	}
	if served && !complete {
		// Something is missing or is not as on the page, so nothing of it counts
		// until the account has shown anew that its answers can be relied on.
		e.proof = codexProof{differs: true}
		return
	}
	if !served {
		return
	}
	if counts(sent, e.credits.since, 0) {
		e.credits.doubt, e.credits.noneAt = false, at.run
	}
	if counts(sent, e.scout, 0) {
		e.scout = 0
	}
	if counts(sent, e.wordSent, 0) {
		e.wordAt, e.wordSent = at, sent
	}
	if counts(sent, e.unheardSent, 1) {
		e.unheard, e.lost = false, 0
	}
	if !e.quiet {
		e.proof.heard = append(e.proof.heard, codexHeard{at.run, words.limits})
		if over := len(e.proof.heard) - 100; over > 0 {
			e.proof.heard = slices.Clone(e.proof.heard[over:])
		}
	}
	return
}

// take is one limit as an answer names it. Within a period a figure only goes
// down here, since answers overlap. A later date begins a new period.
func (e *codexEvidence) take(name string, word limitWord, sent int64, at moment) {
	for i := range e.limits {
		l := &e.limits[i]
		switch {
		case l.name != name:
			continue
		case samePeriod(l.ResetAt, word.resetAt):
			l.Remaining = min(l.Remaining, word.remaining)
			if l.ResetAt == 0 {
				l.ResetAt = word.resetAt
			}
		case word.resetAt > l.ResetAt:
			l.Remaining, l.ResetAt = word.remaining, word.resetAt
		default:
			continue
		}
		l.heardAt = at.run
		l.covered(sent, answerLagMs)
	}
}

// refused takes over a refusal that came as an error, also in the middle of an
// answer. A used-up plan ends when it says. Anything else about money or a
// plan that does not include the use is for the page to settle.
func (e *codexEvidence) refused(generation uint64, codes []string, wait time.Duration, at moment) (changed bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if generation != e.generation || len(codes) == 0 {
		return false
	}
	before := e.shut(at)
	if wait > 0 && !slices.ContainsFunc(codes, func(code string) bool { return code != "usage_limit_reached" }) {
		e.shutUntil = max(e.shutUntil, at.run+min(wait.Milliseconds(), weekMs))
	} else {
		e.leave(at.run)
	}
	return e.shut(at) != before
}

// over notes the end of a request that was sent at a time. No figure from before
// it includes it. One that ended before its answer began, since its caller gave
// up or the connection broke, may have met anything. Then only one goes at a
// time, and if such a one brings no word either, nobody for a while. It reports
// whether that closed the account.
func (e *codexEvidence) over(generation uint64, sent int64, answered bool, at moment) (changed bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if generation != e.generation {
		return
	}
	before := e.shut(at)
	defer func() { changed = e.shut(at) != before }()
	for i := range e.limits {
		e.limits[i].open = append(slices.Clone(e.limits[i].open), at.run)
	}
	if answered || !counts(sent, e.wordSent, 0) {
		return
	}
	e.unheard, e.unheardSent = true, max(e.unheardSent, sent)
	if e.scout == 0 || !counts(sent, e.scout, 0) {
		return
	}
	if e.lost++; e.lost >= codexLostMost {
		e.leave(at.run)
		return
	}
	e.shutUntil = max(e.shutUntil, at.run+(time.Minute<<(2*(e.lost-1))).Milliseconds())
	return
}

// alone lets one request go first where nobody knows how the account stands:
// after ten minutes without a word, after a request that ended before its answer
// began, or at the end of a limit. It reports false
// for the others, and for everybody while credits could be spent.
func (e *codexEvidence) alone(at moment) (generation uint64, done func(), ok bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.credits.is != spendOff {
		return 0, nil, false
	}
	e.roll(at)
	unsure := e.unheard || since(e.wordAt, at) > codexWordMs || slices.ContainsFunc(e.limits, func(l codexLimit) bool { return l.ResetAt == 0 })
	if !e.vouched(at) || !unsure {
		return e.generation, func() {}, true
	}
	if e.scout != 0 || at.run < e.shutUntil {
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

// Whether an account's answers can stand in for its page, in one fixed word.
func (e *codexEvidence) word() string {
	e.mu.Lock()
	defer e.mu.Unlock()
	switch {
	case e.pageAt.run != 0 && !personalPlan(e.page.plan):
		return "workspace"
	case e.proof.stands() && e.quiet && e.out:
		return "closed"
	case e.proof.stands():
		return "proven"
	case e.proof.differs:
		return "differs"
	}
	return "learning"
}

// silence says since when the page has brought no complete answer, or zero.
func (e *codexEvidence) silence(at moment) (since int64, answered bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	last := max(e.begun, e.heardAt)
	if last == 0 || !e.quiet || at.run-last <= codexSilentMs {
		return 0, false
	}
	return at.wall - (at.run - last), e.heardAt != 0
}

// changed reports that something, or time alone, has opened or closed the
// account since a reading was put together.
func (e *codexEvidence) changed(r reading) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	at := momentOf(time.Now())
	e.roll(at)
	return r.shut != "" && r.shut != e.shut(at)
}

// hearCodex takes over what an answer to a request says of its subscription.
// What it closes refuses other requests at once, whatever they were shown.
func (t *attempt) hearCodex(res *http.Response) {
	if e := t.account.quota.codex(); e != nil {
		now := momentOf(time.Now())
		words := readCodexWords(res.Header, now.wall-now.run+t.sent, now.wall)
		// An error page from in between, without a word on credits, says nothing
		// about what the request has met. A refusal of the request itself does.
		refused := res.StatusCode >= 400 && res.StatusCode < 500 && res.StatusCode != http.StatusRequestTimeout
		t.answered.Store(words.credits != extraUnsaid || refused)
		t.account.closeIf(e.hear(t.generation, res.StatusCode, words, t.sent, now))
	}
}

// learn takes over an error that ended a request, also in the middle of its
// answer.
func (t *attempt) learn(err error) {
	e := t.account.quota.codex()
	status, ok := errors.AsType[ex.StatusError](err)
	if e == nil || !ok {
		return
	}
	var wait time.Duration
	var retry interface{ RetryAfter() *time.Duration }
	if errors.As(err, &retry) && retry.RetryAfter() != nil {
		wait = *retry.RetryAfter()
	}
	t.account.closeIf(e.refused(t.generation, codexRefusal(status.Error()), wait, momentOf(time.Now())))
}

func (a *slot) closeIf(changed bool) {
	if !changed {
		return
	}
	now := time.Now()
	if r, _ := a.quota.codex().stand(reading{Connected: true, Windows: []window{}}, momentOf(now), false); !r.Healthy || r.blocked.shutAll {
		a.quota.veto(a.quota.begin(), reading{Connected: true, ObservedAt: now.UnixMilli(), blocked: usageBlocks{all: true}})
	}
}

const answersName = "X-Pool-Answers"

// Whether the answers of each ChatGPT account can stand in for its usage page,
// and since when that page has brought no complete answer, if it is silent. This
// has a list of its own, since an older host script refuses one about Claude's
// pages that names anybody else.
func (p *pool) answers(now time.Time) string {
	parts := []string{"v1"}
	for _, name := range p.order {
		e := p.slots[name].quota.codex()
		if e == nil || p.slots[name].Inactive {
			continue
		}
		entry := name + "=" + e.word()
		if since, answered := e.silence(momentOf(now)); since != 0 {
			entry += fmt.Sprintf(",%s,%d", map[bool]string{true: "silent", false: "never"}[answered], since)
		}
		parts = append(parts, entry)
	}
	return strings.Join(parts, ";")
}
