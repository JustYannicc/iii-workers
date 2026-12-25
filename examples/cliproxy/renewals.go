package main

import (
	"hash/fnv"
	"io"
	"sync"
	"time"
)

// When an account renews, and when it tries again after a renewal that
// brought no decision (exchange.go).
const (
	firstRetry   = 30 * time.Second
	longestRetry = 30 * time.Minute
)

// share is a fixed part of span that differs from account to account.
func share(account string, span time.Duration) time.Duration {
	h := fnv.New32a()
	io.WriteString(h, account)
	return time.Duration(uint64(span) / 1024 * uint64(h.Sum32()%1024))
}

// stagger is how much later than its due time an account renews, so that
// accounts signed in together do not renew together.
func stagger(account string, c credential) time.Duration {
	return share(account, leadOf(c)/8)
}

func retryWait(account string, tries int) time.Duration {
	wait := longestRetry
	if tries < 6 {
		wait = firstRetry << tries
	}
	return wait + share(account, wait/4)
}

// renewals is what one provider's accounts know of its token host. Each try
// costs two writes in the secret store, and after an answer nobody got, an
// account. So once a second account got no decision, or one was lost, a single
// account at a time tries, ever more rarely, until one gets a new sign-in.
type renewals struct {
	mu      sync.Mutex
	running int
	// Since the last new sign-in: accounts without a decision, accounts whose
	// answer nobody got, and accounts the provider refused.
	undecidedBy, lostBy, refusedBy map[string]bool
	tries                          int
	last, until, lastLoss          time.Time
}

const (
	// Renewals of one provider at the same time.
	togetherAtMost = 4
	// An account waits no longer than this after the last try of others without
	// a decision, and a minute more for each failure of its own, until it has
	// failed more than fewTries times in a row: they may be the trouble, not
	// the provider.
	behindOthers = 5 * time.Minute
	fewTries     = 2
	// Three accounts refused in a row, with nobody renewed between: the others
	// wait this long. If all were signed out it costs nothing, and if somebody
	// else answers for the provider there is time to notice.
	manyRefused     = 3
	refusedByOthers = time.Hour
)

// losses needs r.mu held. One refused account is that account's own trouble.
// A second one, with nobody renewed between, may be somebody else answering
// for the provider, and counts like a lost answer.
func (r *renewals) losses() int {
	return len(r.lostBy) + max(0, len(r.refusedBy)-1)
}

// begin reports whether an account that failed this many times in a row, and
// whose access ends then, may renew now; done must follow a true answer.
func (r *renewals) begin(failures int, expires, now time.Time) bool {
	if r == nil {
		return true
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	losses := r.losses()
	if (len(r.undecidedBy) > 0 || losses > 0) && r.running > 0 || r.running >= togetherAtMost {
		return false
	}
	// Only another loss makes the wait after a loss longer.
	pause := retryWait("", losses+1)
	if len(r.refusedBy) >= manyRefused {
		pause = refusedByOthers
	}
	if losses > 0 && now.Before(r.lastLoss.Add(pause)) {
		return false
	}
	// An account that has not failed yet and is about to run out does not wait
	// behind the others: once, since a try without a decision counts.
	if urgent := failures == 0 && expires.Sub(now) <= finalWindow; len(r.undecidedBy) > 1 && !urgent {
		until := r.until
		if soon := r.last.Add(behindOthers + time.Duration(failures)*time.Minute); failures <= fewTries && soon.Before(until) {
			until = soon
		}
		if now.Before(until) {
			return false
		}
	}
	r.running++
	return true
}

// change runs f under the lock.
func (r *renewals) change(f func()) {
	if r != nil {
		r.mu.Lock()
		defer r.mu.Unlock()
		f()
	}
}

func with(set map[string]bool, account string) map[string]bool {
	if set == nil {
		set = map[string]bool{}
	}
	set[account] = true
	return set
}

func (r *renewals) done() { r.change(func() { r.running-- }) }

// renewed: the provider works, so nobody has to wait for the others.
func (r *renewals) renewed() {
	r.change(func() { r.undecidedBy, r.lostBy, r.refusedBy, r.tries = nil, nil, nil, 0 })
}

// forget drops an account that was signed out or signed in anew.
func (r *renewals) forget(account string) {
	r.change(func() {
		delete(r.undecidedBy, account)
		delete(r.lostBy, account)
		delete(r.refusedBy, account)
	})
}

func (r *renewals) undecided(account string, after time.Duration) {
	r.change(func() {
		r.undecidedBy = with(r.undecidedBy, account)
		r.last = time.Now()
		r.until = r.last.Add(max(retryWait("", r.tries), after))
		r.tries++
	})
}

func (r *renewals) lost(account string) {
	r.change(func() { r.lostBy, r.lastLoss = with(r.lostBy, account), time.Now() })
}

func (r *renewals) refused(account string) {
	r.change(func() { r.refusedBy, r.lastLoss = with(r.refusedBy, account), time.Now() })
}

// postpone sets when this account tries again after a try without a decision:
// ever later, and no sooner than the provider asked.
func (a *slot) postpone(reason string, c credential, after time.Duration) {
	a.schedule(reason, c, retryWait(a.Account, a.tries), after)
	a.tries++
}

// lookAgain is the same after a look that did not reach the token host. That
// cost no write and says nothing about the account, so it is back soon and
// does not count as a failure of its own.
func (a *slot) lookAgain(c credential) {
	a.schedule(routeClosed, c, min(retryWait(a.Account, a.looks), behindOthers+share(a.Account, time.Minute)), 0)
	a.looks++
}

func (a *slot) schedule(reason string, c credential, wait, after time.Duration) {
	now := time.Now()
	a.claimAfter = now.Add(wait)
	// Once more before the access runs out.
	if last := c.Expires.Add(-lastProbeLead); last.After(now.Add(firstRetry)) && last.Before(a.claimAfter) {
		a.claimAfter = last
	}
	if asked := now.Add(after); asked.After(a.claimAfter) {
		a.claimAfter = asked
	}
	a.trouble.Store(&trouble{reason, c.Expires})
	a.tell("not renewed yet, it will try again: " + reason)
}
