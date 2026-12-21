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
	"io"
	"net/http"
	"time"
)

// The gateway knows only encrypted envelopes and a fixed list of slots.
// A claim replaces the old refresh grant BEFORE any provider request.
// An unresolved claim requires operator reconciliation before a new sign-in.
type vault struct {
	client *http.Client
	key    string
	cipher cipher.AEAD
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
	return &vault{client: s.client(), key: key, cipher: aead, patient: s.patientClient()}, nil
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

func refreshDue(c credential, now time.Time) bool {
	lead := refreshLead
	if !c.Issued.IsZero() && c.Expires.After(c.Issued) {
		lead = min(lead, c.Expires.Sub(c.Issued)/2)
	}
	return c.Expires.Sub(now) <= max(lead, expiryFloor)
}

// The gateway gave up draining the account before the change. Nothing was
// written and the old record is unchanged.
var notRotated = errors.New("not rotated")

// No HTTP answer came from the vault socket: it was not reached, or it took
// too long. A refusal is an answer.
var unanswered = errors.New("unanswered")

const drainRefusal = `{"status":"not_rotated","reason":"drain_timeout"}`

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
	body, _ := json.Marshal(map[string]string{"account": account, "expected": expected, "value": value})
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
		return "", unavailable
	}
	if res.StatusCode != 200 {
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

func (a *slot) read(ctx context.Context) (string, credential, error) {
	return a.readRecord(ctx, "")
}

func (a *slot) readRecord(ctx context.Context, ticket string) (string, credential, error) {
	raw, err := a.readRaw(ctx, ticket)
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

// Every vault reader can be the first to confirm a disconnect. Order
// the read before I/O so a late empty answer cannot retire a new grant.
func (a *slot) readRaw(ctx context.Context, ticket string) (string, error) {
	pending := a.unconfirmedReplacement.Load()
	order := a.quota.begin()
	raw, err := a.vault.exchange(ctx, a.Account, "", "", "", ticket)
	if err == nil {
		if vacant(raw) {
			a.quota.fence(order, true)
		}
		// Only the exact sealed replacement confirms a lost write reply.
		// A refresh claim proves nothing about a previous sign-in.
		if pending != nil && raw == pending.record {
			a.quota.fence(pending.order, pending.withdraw)
			a.unconfirmedReplacement.CompareAndSwap(pending, nil)
		}
		a.stopObservationUnless(raw)
	}
	return raw, err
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
	a.unconfirmedReplacement.Store(nil)
	a.reading = reading{}
	// A confirmed local replacement is the new reference for any polls
	// still to come during this gate holder's work.
	if o := a.gate.observer; o != nil {
		a.gate.mu.Lock()
		if a.gate.done != nil {
			o.checking = value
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
	raw, c, err := a.read(ctx)
	if err != nil {
		a.stopObservationUnless("")
	}
	if err == nil && vacant(raw) {
		return raw, credential{}, unavailable
	}
	if err != nil || c.Access == "" || c.Refresh == "" {
		return "", credential{}, unavailable
	}
	usable := func() bool { return time.Until(c.Expires) > expiryFloor }
	now := time.Now()
	if !rotate || !refreshDue(c, now) || now.Before(a.claimAfter) || !a.rotations.begin() {
		if !usable() {
			return "", credential{}, unavailable
		}
		return raw, c, nil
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
	} else {
		order := a.beginObservation()
		next := a.observeActive(detached, raw, c, a.refused == raw, order)
		a.rememberDuring(next, nil, order)
		a.reading = settle(a.reading, next)
	}
	view := newRotation(raw, c, a.reading)
	if blank {
		view.open, view.blank = false, true
	}
	a.gate.rotatingAs(view)
	announce(ctx, a.Account, view)
	claim, err := a.claim(detached, raw, c, view)
	if errors.Is(err, notRotated) {
		// Nothing was written. The old credential serves while it is above the
		// floor; probes report the rotation's reading until the gate opens.
		a.failed = ""
		a.claimAfter = time.Now().Add(min(claimBackoff, time.Until(c.Expires)/4))
		if _, offered := errors.AsType[retryOffer](err); offered || a.liveCount() > 0 {
			a.limitBackoff(c.Expires)
		}
		a.refused = raw
		if usable() {
			// The snapshot that made the claim may be gone: read on our own
			// budget, so requests find a usable reading when the gate opens.
			a.look(detached, raw, c)
			return raw, c, nil
		}
		return "", credential{}, unavailable
	}
	if err != nil {
		a.failed = raw
		return "", credential{}, unavailable
	}
	ctx, cancel := context.WithTimeout(detached, finishDeadline)
	defer cancel()
	fresh, err := a.refresh(ctx, c)
	if err != nil {
		return "", credential{}, unavailable
	}
	version, err := a.commit(ctx, claim, c, fresh, refreshCommit)
	if err == nil {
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
