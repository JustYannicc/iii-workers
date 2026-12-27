package main

import (
	"cmp"
	"context"
	"errors"
	"slices"
)

type descriptor struct {
	Account  string `json:"account"`
	Provider string `json:"provider"`
	Service  bool   `json:"service"`
	Inactive bool   `json:"inactive"`
}

func (p *pool) descriptors() []descriptor {
	slots := make([]descriptor, 0, len(p.slots))
	for _, a := range p.slots {
		slots = append(slots, descriptor{a.Account, a.Provider, a.Service, a.Inactive})
	}
	slices.SortFunc(slots, func(a, b descriptor) int { return cmp.Compare(a.Account, b.Account) })
	return slots
}

// Check only the grants and readability of the encrypted records. A slot
// awaiting operator sign-in is different from an inaccessible vault.
func (a *slot) readable(ctx context.Context, ticket string) bool {
	if !a.supported() {
		return true
	}
	config := a.activation("")
	last := a.found.Load()
	if last == nil || last.config != config {
		last = &finding{}
	}
	metered := a.meter != nil && !a.Inactive
	raw, err := a.readNamed(ctx, question{account: a.Account, ticket: ticket, known: last.record, ended: last.over()}, last.vacant)
	same := errors.Is(err, unchanged)
	if errors.Is(err, limited) {
		// The gateway proved this record before and takes only this slot out.
		return a.proven.Load()
	}
	if err != nil && !same {
		return false
	}
	if !same {
		next := &finding{config: config, record: a.vault.mark(raw), vacant: vacant(raw)}
		_, activation, err := a.decodeRecord(raw)
		switch {
		case errors.Is(err, foreign):
			// The vault answered and the key is right; only this slot is out.
			next.ready = true
		case err != nil:
		case a.Inactive:
			next.ready = raw == "empty"
		case metered:
			key, err := a.vault.exchange(ctx, a.Account, "", "key", "", ticket)
			if err != nil {
				return false
			}
			next.key = a.vault.mark(key)
			next.ready = a.meter.ValidKey(key) && (raw == "empty" || activation.Subject == a.activation(key))
		default:
			next.ready = true
			if !next.vacant {
				next.ends = activation.accessEnds()
			}
		}
		if metered && !next.ready {
			// Another key can still fit this record, so ask for both again.
			next = nil
		}
		a.found.Store(next)
		return next != nil && next.ready
	}
	if !metered || !last.ready {
		return last.ready
	}
	// The activation names its key, so another key needs both read again. A
	// ticket has one read of each: the next check makes them.
	_, err = a.vault.ask(ctx, question{account: a.Account, value: "key", ticket: ticket, known: last.key})
	if errors.Is(err, unchanged) || errors.Is(err, limited) {
		return true
	}
	a.found.CompareAndSwap(last, nil)
	return false
}

func (p *pool) vaultReady(ctx context.Context) bool {
	return p.checkRecords(ctx, "")
}

// Only this private operation can use gateway-issued tickets. Values stay
// local to readable. A failed normal read never falls back to a probe.
func (p *pool) checkRecords(ctx context.Context, ticket string) bool {
	results := make(chan bool, len(p.slots))
	for _, a := range p.slots {
		go func() { results <- a.readable(ctx, ticket) }()
	}
	ready := len(p.slots) > 0
	for range p.slots {
		if !<-results {
			ready = false
		}
	}
	if !ready || ctx.Err() != nil {
		return false
	}
	for _, a := range p.slots {
		a.proven.Store(true)
	}
	return true
}
