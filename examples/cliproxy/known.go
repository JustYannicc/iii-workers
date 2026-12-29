package main

import (
	"cmp"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"time"
)

// The gateway reads a slot's record from its store only when something can
// have changed. A read names the record this process already knows by its
// mark, a keyed hash, and the gateway answers "unchanged" when that is still
// the slot's record. The mark only asks: the gateway vouches from its own read
// of the store, and refuses or sends the record otherwise.
//
// A mark is not a credential and doesn't stand in for one. A request still
// needs the sealed record, which only slot.reading holds between reads.
const knownHeader = "X-Pool-Known"

// Beside it on a readiness read: the access in the record named has ended.
const endedHeader = "X-Pool-Ended"

// The gateway sent no record because the one named is still the slot's.
var unchanged = errors.New("unchanged")

// The store refuses requests for its limit, and nobody has confirmed this
// slot's record. Only a readiness ticket gets this answer.
var limited = errors.New("limited")

// The gateway found nothing against the record. It only could not answer: a
// change is under way, or its lease, its journal or the secrets worker did not
// reply in time.
const unsureHeader = "X-Pool-Unsure"

var unsure = fmt.Errorf("%w: not refused", unavailable)

// How long a probe that got no word, or whose caller left, keeps the record it has, counted from the
// gateway's last confirmation. Without it, one such moment while the store
// refuses requests for its limit would lose the account until the limit ends,
// since only the store could send the record again. The record serves no
// request meanwhile: an admission asks the gateway itself. A refusal, a
// sign-out and a replacement still clear it at once.
const recordKept = time.Hour

// The slot's record is no longer the one named, and the gateway could not read
// the new one. Requests on the one named have to end now.
var replaced = fmt.Errorf("%w: replaced", unavailable)

func markingKey(key string) []byte {
	raw, err := hex.DecodeString(key)
	if err != nil {
		return nil
	}
	h := hmac.New(sha256.New, raw)
	h.Write([]byte("pool-record-mark"))
	return h.Sum(nil)
}

// mark is empty for no record, which asks nothing and matches nothing.
func (v *vault) mark(raw string) string {
	if raw == "" || v == nil || v.marking == nil {
		return ""
	}
	h := hmac.New(sha256.New, v.marking)
	h.Write([]byte(raw))
	return hex.EncodeToString(h.Sum(nil))
}

// What readiness found in a record, kept by the record's mark alone. It holds
// for the configuration it was made under, and a service slot's for its key.
type finding struct {
	config      string
	record, key string
	vacant      bool
	ready       bool
	// When the access in the record ends. Zero if nobody signed in, or if the
	// record can't be opened.
	ends time.Time
}

// The access in the record has ended: requests on it are refused. The gateway
// can't know, since the time is sealed in the record.
func (f *finding) over() bool { return !f.ends.IsZero() && accessOver(f.ends) }

// accessEnds goes by the wall clock alone, as the sealed record does. A claim
// holds no access until its renewal is done, so that one is over.
func (c credential) accessEnds() time.Time {
	if c.Access == "" || c.Refresh == "" {
		return time.Unix(0, 0)
	}
	return c.Expires.Round(0)
}

// A record no request can use, whatever the time: vacant, without a grant, or
// one that does not decode.
// Only a vacant record's own text is kept, since it holds no credential.
type useless struct{ mark, vacant, why string }

// readMarked reads the record unless the one marked is still the slot's.
// Every vault reader can be the first to confirm a disconnect. Order the read
// before I/O so a late empty answer cannot retire a new grant.
func (a *slot) readMarked(ctx context.Context, ticket, mark string, vacantMark bool) (string, error) {
	return a.readNamed(ctx, question{account: a.Account, ticket: ticket, known: mark}, vacantMark)
}

func (a *slot) readNamed(ctx context.Context, q question, vacantMark bool) (string, error) {
	pending := a.unconfirmedReplacement.Load()
	order := a.quota.begin()
	raw, err := a.vault.ask(ctx, q)
	same, mark := errors.Is(err, unchanged), q.known
	if err != nil && !same {
		return raw, err
	}
	if !same {
		mark = a.vault.mark(raw)
	}
	if same && vacantMark || !same && vacant(raw) {
		a.quota.vacate(order)
	}
	// Only the exact sealed replacement confirms a lost write reply.
	// A refresh claim proves nothing about a previous sign-in.
	if pending != nil && mark != "" && a.vault.mark(pending.record) == mark {
		a.quota.fence(pending.order, pending.withdraw)
		if a.unconfirmedReplacement.CompareAndSwap(pending, nil) && pending.withdraw {
			a.forgetFailedLooks()
		}
	}
	a.stopObservationUnless(mark)
	return raw, err
}

// readRaw reads the record, or returns held when that is still the slot's.
func (a *slot) readRaw(ctx context.Context, ticket, held string) (string, error) {
	raw, err := a.readMarked(ctx, ticket, a.vault.mark(held), vacant(held))
	if errors.Is(err, unchanged) {
		return held, nil
	}
	return raw, err
}

// readHeld is read for a holder of the slot's gate, which may use the sealed
// record of the last probe.
// A slot whose renewal was refused or failed still has that record, so an
// expired credential doesn't need the store to be tried again.
func (a *slot) readHeld(ctx context.Context) (string, credential, error) {
	if a.useless.mark == "" {
		held := cmp.Or(a.reading.version, a.failed, a.refused)
		raw, err := a.readRaw(ctx, "", held)
		if err != nil {
			return "", credential{}, err
		}
		return a.decodeHeld(raw)
	}
	raw, err := a.readMarked(ctx, "", a.useless.mark, a.useless.vacant != "")
	if errors.Is(err, unchanged) {
		return a.useless.vacant, credential{}, nil
	}
	if err != nil {
		return "", credential{}, err
	}
	return a.decodeHeld(raw)
}

func (a *slot) decodeHeld(raw string) (string, credential, error) {
	a.confirmed = time.Now()
	version, c, err := a.decodeRecord(raw)
	a.noteUseless(raw, c, err)
	if err != nil {
		err = unusable{a.useless.why}
	}
	return version, c, err
}

// keeping is the record a probe without an answer may keep.
func (a *slot) keeping(err error) string {
	if a.vault.marks.Load() && (errors.Is(err, unsure) || errors.Is(err, unanswered)) && time.Since(a.confirmed) < recordKept {
		return a.reading.version
	}
	return ""
}

// Remember by its mark a record that no request can use, so probes of a
// slot nobody signed in don't each read the store.
func (a *slot) noteUseless(raw string, c credential, err error) {
	a.useless = useless{}
	if err != nil {
		a.useless = useless{mark: a.vault.mark(raw), why: unreadableRecord}
	} else if vacant(raw) {
		a.useless = useless{mark: a.vault.mark(raw), vacant: raw, why: neverSignedIn}
		if retired(raw) {
			a.useless.why = signedOut
		}
	} else if a.meter == nil && (c.Access == "" || c.Refresh == "") {
		a.useless = useless{mark: a.vault.mark(raw), why: unconfirmedSignIn}
	}
}
