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
	raw, activation, err := a.readRecord(ctx, ticket)
	if errors.Is(err, foreign) {
		// The vault answered and the key is right; only this slot is out.
		return true
	}
	if err != nil {
		return false
	}
	if a.Inactive {
		return raw == "empty"
	}
	if a.meter == nil {
		return true
	}
	key, err := a.vault.exchange(ctx, a.Account, "", "key", "", ticket)
	return err == nil && a.meter.ValidKey(key) && (raw == "empty" || activation.Subject == a.activation(key))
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
	return ready && ctx.Err() == nil
}
