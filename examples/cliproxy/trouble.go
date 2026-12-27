package main

import (
	"fmt"
	"strings"
	"time"
)

// trouble says why a due sign-in has not been renewed yet and when its access
// ends. The account serves until then. Read by the inventory without the gate.
type trouble struct {
	reason string
	until  time.Time
}

// Beside the reasons of a try without a decision (exchange.go).
const (
	accountBusy  = "account_busy"
	storeRefuses = "secret_store"
	othersFirst  = "waits_for_others"
	// It is out for good. Said until it is signed out or in again.
	signInLost = "lost"
	// The store may have its sign-in or still take it. The status knows more.
	unconfirmedSignIn = "unconfirmed"
)

// Why an account has no working sign-in, as its last look found it. Beside
// these unconfirmedSignIn, for a renewal that nobody finished.
const (
	neverSignedIn    = "no_sign_in"
	signedOut        = "signed_out"
	refusedSignIn    = "refused"
	deniedSignIn     = "denied"
	unreadableRecord = "unreadable"
	// Its record was read, and no renewal has worked in time.
	accessEnded = "expired"
	// It brought no record this proxy may use: the store or the gateway gave
	// none, or the look took too long.
	notRead = "not_read"
)

// gone reports a sign-in that was out or in doubt. A readable one ends that.
func (t *trouble) gone() bool {
	return t != nil && (t.reason == signInLost || t.reason == unconfirmedSignIn)
}

const renewalsHeader = "X-Pool-Renewals"

// The writer reads headers of 16 KB at most. An entry has at most 90 bytes.
const troublesAtMost = 100

func (p *pool) troubles() string {
	parts := []string{"v1"}
	for _, name := range p.order {
		if t := p.slots[name].trouble.Load(); t != nil && len(parts) <= troublesAtMost {
			parts = append(parts, fmt.Sprintf("%s=%s,%d", name, t.reason, t.until.UnixMilli()))
		}
	}
	return strings.Join(parts, ";")
}
