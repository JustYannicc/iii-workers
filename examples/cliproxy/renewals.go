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
// account. So once two accounts got no decision, or one was lost, a single
// account at a time tries, ever more rarely, until one gets a new sign-in.
type renewals struct {
	mu      sync.Mutex
	running int
	failed  map[string]bool
	lost    bool
	tries   int
	// Accounts refused in a row. One is that account's own trouble.
	ended map[string]bool
	last  time.Time
	until time.Time
}

const (
	// Renewals of one provider at the same time.
	togetherAtMost = 4
	// An account that has not failed itself waits no longer than this behind
	// others that have: they may be the trouble, not the provider.
	behindOthers = 5 * time.Minute
)

func (r *renewals) begin(account string, now time.Time) bool {
	if r == nil {
		return true
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.failed) > 0 && r.running > 0 || r.running >= togetherAtMost {
		return false
	}
	if len(r.failed) > 1 || r.lost {
		until := r.until
		if own := r.last.Add(behindOthers); !r.lost && !r.failed[account] && own.Before(until) {
			until = own
		}
		if now.Before(until) {
			return false
		}
	}
	r.running++
	return true
}

func (r *renewals) done() {
	if r != nil {
		r.mu.Lock()
		r.running--
		r.mu.Unlock()
	}
}

// renewed: the provider works, so nobody has to wait for the others.
func (r *renewals) renewed() {
	if r != nil {
		r.mu.Lock()
		r.failed, r.ended, r.lost, r.tries = nil, nil, false, 0
		r.mu.Unlock()
	}
}

// forget drops an account that was signed out or signed in anew.
func (r *renewals) forget(account string) {
	if r != nil {
		r.mu.Lock()
		delete(r.failed, account)
		delete(r.ended, account)
		r.lost = r.lost && len(r.failed) > 0
		r.mu.Unlock()
	}
}

func (r *renewals) undecided(account string, lost bool, after time.Duration) {
	if r != nil {
		r.mu.Lock()
		r.hold(account, lost, after)
		r.mu.Unlock()
	}
}

// refused: this sign-in is over. A second account refused right after it, with
// nobody renewed between, may be somebody else answering for the provider, so
// the others then go one by one, as after a lost answer.
func (r *renewals) refused(account string) {
	if r == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.ended == nil {
		r.ended = map[string]bool{}
	}
	r.ended[account] = true
	if len(r.ended) > 1 {
		r.hold(account, true, 0)
	}
}

// hold needs r.mu held.
func (r *renewals) hold(account string, lost bool, after time.Duration) {
	if r.failed == nil {
		r.failed = map[string]bool{}
	}
	r.failed[account] = true
	r.lost = r.lost || lost
	r.last = time.Now()
	r.until = r.last.Add(max(retryWait("", r.tries), after))
	r.tries++
}

// postpone sets when this account tries again: ever later, no sooner than the
// provider asked, and once more before the access runs out.
func (a *slot) postpone(reason string, c credential, after time.Duration) {
	now := time.Now()
	a.claimAfter = now.Add(retryWait(a.Account, a.tries))
	a.tries++
	if last := c.Expires.Add(-lastProbeLead); last.After(now.Add(firstRetry)) && last.Before(a.claimAfter) {
		a.claimAfter = last
	}
	if asked := now.Add(after); asked.After(a.claimAfter) {
		a.claimAfter = asked
	}
	a.tell("not renewed yet, it will try again: " + reason)
}
