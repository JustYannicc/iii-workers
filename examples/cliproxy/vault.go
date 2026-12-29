package main

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sync/atomic"
	"time"
)

// The gateway knows only encrypted envelopes and a fixed list of slots.
// A claim replaces the old refresh grant BEFORE any provider request.
// The claim's owner puts the old sign-in back when the provider can't have
// taken it (exchange.go). Any other unresolved claim keeps the account out.
type vault struct {
	client *http.Client
	key    string
	cipher cipher.AEAD
	// Keys the marks of records (known.go), apart from the bearer key.
	marking []byte
	// This gateway has confirmed a record by its mark. One that never does
	// sends every record, so nothing is kept for it.
	marks atomic.Bool
	// Only refresh claims use it, under the rotation deadline.
	patient *http.Client
}

func newVault(s socket, key string, master []byte) (*vault, error) {
	block, err := aes.NewCipher(master)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &vault{client: s.client(), key: key, cipher: aead, marking: markingKey(key), patient: s.patientClient()}, nil
}

type credential struct {
	Access, Refresh, Subject, Organization string
	Expires                                time.Time
	// When this credential was committed. Older records lack it.
	Issued time.Time
}

// Requests never refresh: a request holds its account, and the gateway drains
// an account before it changes the record. A probe (inventory or capability
// read) refreshes once
// the remaining lifetime is at most the lead, or half the credential's
// lifetime when that is shorter, so a busy slot gets several drain attempts
// before it expires. The lead is a default: it should exceed the gateway's
// drain bound plus its longest turn, and provider lifetimes vary.
//
// A rotation runs detached from the probe that found it due, so a claim
// waiting on the gateway's drain is never abandoned midway by a probe's
// shorter budget (see rotation.go). After a refused drain the slot waits
// before claiming again.
const (
	refreshLead  = 2 * time.Hour
	expiryFloor  = time.Minute
	claimBackoff = 5 * time.Minute
)

func leadOf(c credential) time.Duration {
	if !c.Issued.IsZero() && c.Expires.After(c.Issued) {
		return min(refreshLead, c.Expires.Sub(c.Issued)/2)
	}
	return refreshLead
}

// accessOver reports whether requests are refused for the end of an access.
// Readiness goes by the same word, so the two never differ.
func accessOver(ends time.Time) bool { return time.Until(ends) <= expiryFloor }

func refreshDue(c credential, now time.Time) bool {
	return c.Expires.Sub(now) <= max(leadOf(c), expiryFloor)
}

// The gateway gave up draining the account before the change. Nothing was
// written and the old record is unchanged.
var notRotated = errors.New("not rotated")

// No HTTP answer came from the vault socket: it was not reached, or it took
// too long. A refusal is an answer.
var unanswered = errors.New("unanswered")

const drainRefusal = `{"status":"not_rotated","reason":"drain_timeout"}`

// The gateway sent no claim, because the store would not take it. The slot was
// not busy, so ending its live requests would change nothing.
var notSent = fmt.Errorf("%w: not sent", notRotated)

const unsentRefusal = `{"status":"not_rotated","reason":"not_sent"}`

// Only the caller knows whether a sealed replacement is an administrator
// action or automatic rotation. Never derive that distinction from its bytes.
type mutation string

// A refresh is two writes. The claim drains the account first; the commit
// follows only its own claim and is not drained. Both are sent as the refresh
// operation with their step, and no refresh goes without one.
const (
	signIn        mutation = "account.sign_in"
	enroll        mutation = "account.enroll"
	refreshClaim  mutation = "refresh claim"
	refreshCommit mutation = "refresh commit"
)

func (m mutation) wire() (operation, step string) {
	switch m {
	case refreshClaim:
		return "refresh", "claim"
	case refreshCommit:
		return "refresh", "commit"
	}
	return string(m), ""
}

func (v *vault) request(ctx context.Context, account, expected, value string) (string, error) {
	return v.exchange(ctx, account, expected, value, "", "")
}

func (v *vault) exchange(ctx context.Context, account, expected, value string, operation mutation, ticket string) (string, error) {
	return v.ask(ctx, question{account: account, expected: expected, value: value, operation: operation, ticket: ticket})
}

// known is the mark of the record a read already has. Only a read names one.
type question struct {
	account, expected, value string
	operation                mutation
	ticket, known            string
	// Only readiness says that the access in the record known has ended.
	ended bool
}

func (v *vault) ask(ctx context.Context, q question) (string, error) {
	expected, value, operation, ticket := q.expected, q.value, q.operation, q.ticket
	body, _ := json.Marshal(map[string]string{"account": q.account, "expected": expected, "value": value})
	req, err := http.NewRequestWithContext(ctx, "POST", "http://localhost/vault", bytes.NewReader(body))
	if err != nil {
		return "", unavailable
	}
	req.Header.Set("Authorization", "Bearer "+v.key)
	req.Header.Set("Content-Type", "application/json")
	if ticket != "" {
		if operation != "" || expected != "" || (value != "" && value != "key") {
			return "", unavailable
		}
		req.Header.Set("X-Pool-Probe", ticket)
	}
	if q.known != "" {
		if operation != "" || expected != "" {
			return "", unavailable
		}
		req.Header.Set(knownHeader, q.known)
		if q.ended && ticket != "" {
			req.Header.Set(endedHeader, "1")
		}
	}
	if operation != "" {
		name, step := operation.wire()
		if id, ok := ctx.Value(finalRetry{}).(string); operation == refreshClaim && ok {
			req.Header.Set(finalRetryHeader, id)
		}
		req.Header.Set("X-Pool-Operation", name)
		if step != "" {
			req.Header.Set("X-Pool-Step", step)
		}
	}
	res, err := v.clientFor(operation).Do(req)
	if err != nil {
		return "", unanswered
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusConflict && operation == refreshClaim {
		data, err := io.ReadAll(io.LimitReader(res.Body, int64(len(drainRefusal))+1))
		if err == nil && string(data) == drainRefusal {
			if ids := res.Header.Values(finalRetryHeader); len(ids) == 1 && retryID.MatchString(ids[0]) {
				return "", retryOffer{id: ids[0]}
			}
			return "", notRotated
		}
		if err == nil && string(data) == unsentRefusal {
			return "", notSent
		}
		return "", unavailable
	}
	switch {
	case res.StatusCode == http.StatusNoContent && q.known != "":
		v.marks.Store(true)
		return "", unchanged
	case res.StatusCode == http.StatusTooManyRequests && ticket != "":
		return "", limited
	case res.StatusCode == http.StatusGone && q.known != "":
		return "", replaced
	case res.StatusCode != 200 && res.Header.Get(unsureHeader) != "":
		return "", unsure
	case res.StatusCode != 200:
		return "", unavailable
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 65537))
	if err != nil {
		// Headers without a whole body are no answer either.
		return "", unanswered
	}
	if len(data) == 0 || len(data) > 65536 {
		return "", unavailable
	}
	return string(data), nil
}

// Only a refresh claim may wait on the gateway's drain beyond the ordinary
// fifteen seconds; its context bounds it instead.
func (v *vault) clientFor(operation mutation) *http.Client {
	if operation == refreshClaim && v.patient != nil {
		return v.patient
	}
	return v.client
}

// read always asks for the record itself. A sign-in or an enrollment starts
// from what the vault holds now.
func (a *slot) read(ctx context.Context) (string, credential, error) {
	raw, err := a.readRaw(ctx, "", "")
	if err != nil {
		return "", credential{}, err
	}
	return a.decodeRecord(raw)
}

type pendingReplacement struct {
	record   string
	order    uint64
	withdraw bool
}

func (a *slot) decodeRecord(raw string) (string, credential, error) {
	var c credential
	if raw == "empty" || a.meter == nil && retired(raw) {
		return raw, c, nil
	}
	if tag.MatchString(raw) {
		return "", c, foreign
	}
	blob, err := base64.RawURLEncoding.DecodeString(raw)
	n := a.vault.cipher.NonceSize()
	if err != nil || len(blob) <= n {
		return "", c, unavailable
	}
	plain, err := a.vault.cipher.Open(nil, blob[:n], blob[n:], a.binding())
	if err != nil || json.Unmarshal(plain, &c) != nil {
		return "", credential{}, unavailable
	}
	return raw, c, nil
}

func (a *slot) binding() []byte { return []byte("v1:" + a.Provider + ":" + a.Account) }

func (a *slot) swap(ctx context.Context, expected string, c credential, operation mutation) (string, error) {
	plain, err := json.Marshal(c)
	if err != nil {
		return "", unavailable
	}
	nonce := make([]byte, a.vault.cipher.NonceSize())
	rand.Read(nonce)
	value := base64.RawURLEncoding.EncodeToString(a.vault.cipher.Seal(nonce, nonce, plain, a.binding()))
	a.stopObservationUnless("")
	result, err := a.vault.exchange(ctx, a.Account, expected, value, operation, "")
	if errors.Is(err, notRotated) {
		return "", err
	}
	// The write was sent: without "swapped" nobody knows whether it landed.
	if err != nil || result != "swapped" {
		if a.quota != nil && (operation == signIn || operation == refreshCommit) {
			a.unconfirmedReplacement.Store(&pendingReplacement{record: value, order: a.quota.begin(), withdraw: operation == signIn})
		}
		return "", unconfirmed
	}
	// A claim has not replaced the provider credential yet. The rotation
	// can still accept an outstanding usage read until its final read returns.
	if operation != refreshClaim {
		a.quota.fence(a.quota.begin(), operation == signIn)
	}
	if operation == signIn {
		a.forgetFailedLooks()
		a.claimAfter, a.tries, a.looks = time.Time{}, 0, 0
		a.renewals.forget(a.Account)
		a.trouble.Store(nil)
	}
	a.unconfirmedReplacement.Store(nil)
	a.reading = reading{}
	a.useless = useless{}
	if a.meter == nil {
		// Sealed here, for this slot: readiness has nothing left to find.
		a.found.Store(&finding{config: a.activation(""), record: a.vault.mark(value), ready: true, ends: c.accessEnds()})
	}
	// A confirmed local replacement is the new reference for any polls
	// still to come during this gate holder's work.
	if o := a.gate.observer; o != nil {
		a.gate.mu.Lock()
		if a.gate.done != nil {
			o.checking = a.vault.mark(value)
		}
		a.gate.mu.Unlock()
	}
	// The gateway drained the slot first, so on the normal path nothing is
	// live here. Anything that is was authorized under the old record.
	a.end(value, "changed", time.Now())
	return value, nil
}

// current reads the slot's credential. Only a probe passes rotate;
// a request refuses a credential within the floor instead of refreshing it.
func (a *slot) current(ctx context.Context, rotate bool) (string, credential, error) {
	if a.meter != nil {
		return a.serviceKey(ctx)
	}
	raw, c, err := a.readHeld(ctx)
	if err != nil {
		a.stopObservationUnless("")
	}
	if errors.Is(err, unsure) || errors.Is(err, unanswered) {
		return "", credential{}, err
	}
	if err == nil && (c.Access == "" || c.Refresh == "") {
		err = unusable{a.useless.why}
	}
	if _, answered := errors.AsType[unusable](err); answered {
		if !vacant(raw) {
			raw = ""
		}
		return raw, credential{}, err
	}
	if err != nil {
		return "", credential{}, unavailable
	}
	usable := func() bool { return !accessOver(c.Expires) }
	now := time.Now()
	if !refreshDue(c, now) || a.trouble.Load().gone() && a.failed != raw {
		// A sign-in whose reply was lost, for one, leaves the old word behind.
		// The record a claim was just refused on says nothing new.
		a.trouble.Store(nil)
	}
	keep := func() (string, credential, error) {
		if !usable() {
			return "", credential{}, unusable{accessEnded}
		}
		return raw, c, nil
	}
	if !rotate || !refreshDue(c, now.Add(-stagger(a.Account, c))) || now.Before(a.claimAfter) {
		return keep()
	}
	if !a.renewals.begin(a.tries, c.Expires, now) {
		// Its record was read just now, so a sign-in in doubt until then serves.
		if t := a.trouble.Load(); t == nil || t.gone() {
			a.trouble.Store(&trouble{othersFirst, c.Expires})
		}
		return keep()
	}
	defer a.renewals.done()
	if !a.rotations.begin() {
		return keep()
	}
	defer a.rotations.done()
	detached := context.WithoutCancel(ctx)
	// Read the provider on the credential still in force, never reusing an
	// older reading: other probes report this one while the refresh holds the
	// slot (pending.go).
	// A claim on this record that failed for any other reason than a refused
	// drain, or a credential in its last minute, shows the slot unavailable
	// while the refresh holds it, and no probe reads on that credential.
	blank := a.failed == raw || !usable()
	if blank {
		a.reading = reading{Windows: []window{}}
		if !usable() {
			a.reading.why = accessEnded
		}
	} else {
		order := a.beginObservation()
		next := a.observeActive(detached, raw, c, a.refused == raw, order)
		if !a.outlasts(a.reading, next) {
			a.rememberDuring(next, nil, order)
		}
		a.reading = a.settle(a.reading, next)
	}
	view := newRotation(raw, c, a.reading)
	if blank {
		view.open, view.blank = false, true
	}
	a.gate.rotatingAs(view)
	announce(ctx, a.Account, view)
	if !a.reachable(detached) {
		a.answered(detached, view, notRotated)
		a.lookAgain(c)
		a.refused, a.failed = raw, ""
		return keep()
	}
	a.looks = 0
	claim, err := a.claim(detached, raw, c, view)
	if errors.Is(err, notRotated) {
		// Nothing was written. The old credential serves while it is above the
		// floor; probes report the rotation's reading until the gate opens.
		a.failed = ""
		reason := accountBusy
		if errors.Is(err, notSent) {
			reason = storeRefuses
		}
		a.trouble.Store(&trouble{reason, c.Expires})
		a.claimAfter = time.Now().Add(min(claimBackoff, time.Until(c.Expires)/4))
		if _, offered := errors.AsType[retryOffer](err); offered || a.liveCount() > 0 && !errors.Is(err, notSent) {
			a.limitBackoff(c.Expires)
		}
		a.refused = raw
		if usable() {
			// The snapshot that made the claim may be gone: read on our own
			// budget, so requests find a usable reading when the gate opens.
			a.look(detached, raw, c)
			return raw, c, nil
		}
		return "", credential{}, unusable{accessEnded}
	}
	if err != nil {
		a.trouble.Store(&trouble{unconfirmedSignIn, time.Now()})
		a.failed = raw
		return "", credential{}, unavailable
	}
	ctx, cancel := context.WithTimeout(detached, finishDeadline)
	defer cancel()
	trial := &exchange{}
	fresh, err := a.refresh(ctx, c, trial)
	if err != nil {
		return a.unrenewed(detached, claim, c, trial)
	}
	a.renewals.renewed()
	a.tries = 0
	a.trouble.Store(nil)
	version, err := a.commit(ctx, claim, c, fresh, refreshCommit)
	if err != nil {
		a.trouble.Store(&trouble{unconfirmedSignIn, time.Now()})
	} else {
		// As above: the new credential's first reading, on our own budget.
		a.look(detached, version, fresh)
	}
	return version, fresh, err
}

func (a *slot) commit(ctx context.Context, raw string, old, c credential, operation mutation) (string, error) {
	c.Issued = time.Now()
	if c.Access == "" || c.Refresh == "" || time.Until(c.Expires) <= expiryFloor || c.Subject == "" ||
		(old.Subject != "" && c.Subject != old.Subject) || (old.Organization != "" && c.Organization != old.Organization) {
		return "", unavailable
	}
	return a.swap(ctx, raw, c, operation)
}

// The vault CAS in current owns the durable claim and commit. Scope the SDK's
// receipt to this one acquisition instead of keeping all grants in its global
// in-memory journal. Never release a failed claim for an automatic retry.
type acquisition struct{ claimed bool }

func (j *acquisition) RefreshClaim(context.Context, string) (bool, error) {
	if j.claimed {
		return false, unavailable
	}
	j.claimed = true
	return true, nil
}
func (*acquisition) RefreshRead(context.Context, string) ([]byte, error)   { return nil, unavailable }
func (*acquisition) RefreshComplete(context.Context, string, []byte) error { return nil }
func (*acquisition) RefreshRelease(context.Context, string) error          { return unavailable }
