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
// account tries for all of them, ever more rarely, until one gets a decision.
type renewals struct {
	mu      sync.Mutex
	running int
	failed  map[string]bool
	lost    bool
	tries   int
	until   time.Time
}

// Renewals of one provider at the same time, unless the access has run out.
const togetherAtMost = 4

func (r *renewals) begin(now time.Time, urgent bool) bool {
	if r == nil {
		return true
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	trouble := len(r.failed) > 0
	if trouble && r.running > 0 || !urgent && r.running >= togetherAtMost ||
		(len(r.failed) > 1 || r.lost) && now.Before(r.until) {
		return false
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

func (r *renewals) decided() {
	if r != nil {
		r.mu.Lock()
		r.failed, r.lost, r.tries = nil, false, 0
		r.mu.Unlock()
	}
}

func (r *renewals) undecided(account string, lost bool, after time.Duration) {
	if r == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.failed == nil {
		r.failed = map[string]bool{}
	}
	r.failed[account] = true
	r.lost = r.lost || lost
	r.until = time.Now().Add(max(retryWait("", r.tries), after))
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
