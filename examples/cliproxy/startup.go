package main

import (
	"errors"
	"fmt"
	"io"
)

// A startup failure says what is wrong and, for a slot, which one. Every
// message is built from fixed text and a slot name that passed validation,
// never from file contents, keys or credentials.
type misconfigured struct{ what string }

func (m misconfigured) Error() string { return m.what }
func (misconfigured) Unwrap() error   { return unavailable }

func refuse(what string) error { return misconfigured{what} }

// A slot is named by its configured account when that is a valid name, and
// otherwise only by its position in the file.
func slotRef(i int, a account) string {
	if slug.MatchString(a.Account) {
		return fmt.Sprintf("slot %q", a.Account)
	}
	return fmt.Sprintf("slot %d", i+1)
}

func refuseSlot(i int, a account, what string) error {
	return refuse(fmt.Sprintf("POOL_ACCOUNTS_FILE: %s: %s", slotRef(i, a), what))
}

// Say once per inert slot that it is configured and will not be used.
func announceUnsupported(w io.Writer, p *pool, order []string) {
	for _, name := range order {
		if a := p.slots[name]; a != nil && !a.Inactive && !a.supported() {
			fmt.Fprintf(w, "iii-pool: slot %q (%s) is configured but its provider is not supported; it will not be used\n", name, a.Provider)
		}
	}
}

// What main prints when run fails, at startup or when a stop ends badly.
func startupMessage(err error) string {
	var m misconfigured
	if errors.As(err, &m) {
		return "iii-pool: " + m.what
	}
	return "iii-pool: stopped"
}
