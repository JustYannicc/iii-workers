package main

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
)

// A report never costs the inventory: with the longest names and every account
// out, this list goes first, and the others stay as they are.
func TestTheListStaysAwayBeforeTheHeadersGetTooLong(t *testing.T) {
	var rows []route
	renewals := "v1"
	for i := range 100 {
		name := fmt.Sprintf("a%047d", i)
		blocked := usageBlocks{held: []heldLimit{{scope: "claude-fable", until: 1790000000000, estimated: true}}}
		for _, id := range []string{fableModel, opusModel} {
			rows = append(rows, route{model: model{Model: id}, Account: name, Provider: "claude", Billing: "quota", reading: reading{Connected: true, blocked: blocked}})
		}
		renewals += ";" + name + "=waits_for_others,1790000000000"
	}
	for _, tc := range []struct {
		name, renewals string
		named          int
	}{
		{"all of them out", "v1", 100},
		{"and none of them renewed", renewals, 0},
	} {
		header := http.Header{}
		header.Set("X-Pool-Usage-Shape", usageHeader(rows))
		header.Set(renewalsHeader, tc.renewals)
		header.Set(leftOutName, leftOutHeader(rows))
		before := header.Clone()
		nameAccountsOut(header, rows)
		list := header.Get("X-Pool-Accounts-Out")
		if got := strings.Count(list, "=empty_limit,1790000000000,estimated,partly"); got != tc.named || (list == "") != (tc.named == 0) {
			t.Errorf("%s: %d named in %q", tc.name, got, list)
		}
		for name := range before {
			if header.Get(name) != before.Get(name) {
				t.Errorf("%s: %s changed", tc.name, name)
			}
		}
	}
}

// An account is in one list only, and paid use is what somebody can act on.
func TestAnAccountLeftOutForPaidUseIsNamedOnlyThere(t *testing.T) {
	blocked := usageBlocks{flags: extraEnabled, held: []heldLimit{{until: 1790000000000}}}
	rows := []route{{model: model{Model: opusModel}, Account: "one", Provider: "claude", Billing: "quota", reading: reading{Connected: true, blocked: blocked}}}
	if out, left := accountsOutHeader(rows), leftOutHeader(rows); out != "v1" || left != "v1;one=extra_usage_enabled" {
		t.Fatalf("out %q, left out %q", out, left)
	}
}
