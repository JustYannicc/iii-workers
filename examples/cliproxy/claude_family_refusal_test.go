package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"
)

// refusing lets every request end in a refusal with these headers, and counts
// them. Everything else goes on as it was.
func refusing(a *slot, h http.Header) (sent *int) {
	inner := a.transport
	sent = new(int)
	a.transport = transportFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path != "/v1/messages" {
			return inner.RoundTrip(r)
		}
		*sent++
		h := h.Clone()
		h.Set("Content-Type", "application/json")
		return &http.Response{StatusCode: 429, Header: h, Request: r, Body: io.NopCloser(strings.NewReader(`{"error":{"type":"rate_limit_error","message":"no"}}`))}, nil
	})
	return sent
}

// How long a refusal tells the caller to wait, and whether that is about the
// model's own family alone.
func waitTold(t *testing.T, h http.Header) (wait time.Duration, family bool) {
	t.Helper()
	n, err := strconv.Atoi(h.Get("Retry-After"))
	if err != nil {
		t.Fatal("no wait:", h)
	}
	return time.Duration(n) * time.Second, h.Get("X-Pool-Rests") == "family"
}

func about(got, want time.Duration) bool { return (got - want).Abs() <= time.Minute }

// Fable's week is used up for 33 hours. Its request hears that, and is not sent
// again. The other families go on at once.
func TestARefusalForOneFamilyRestsThatFamilyAlone(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		c.showsFable, c.fable, c.weekEnd = true, 90, time.Now().Add(33*time.Hour).Truncate(time.Minute)
		f.row(t, fableModel)
		c.refuseFor(48 * time.Hour)
		c.set(func() { c.fable = 100 })
		w := f.send(t, a, fableModel)
		if wait, family := waitTold(t, w.Header()); w.Code != 429 || !family || !about(wait, 33*time.Hour) {
			t.Fatalf("got %d, wait %s, family alone=%t", w.Code, wait, family)
		}
		if row := f.row(t, fableModel); serves(row, time.Now()) || left(row.reading, "seven_day_fable") != 0 {
			t.Fatal("the family is still offered")
		}
		posts := c.posts
		if w := f.send(t, a, fableModel); w.Code != 503 || w.Header().Get(refusalHeader) != "quota" || c.posts != posts {
			t.Fatalf("the same request went out again: %d", w.Code)
		}
		last := func(name string) string { return a.claudeFingerprint(f.row(t, name).reading, name) }
		for _, name := range []string{opusModel, sonnetModel} {
			if w := f.send(t, a, name, last(name)); w.Code != 200 {
				t.Fatalf("%s has to wait: %d", name, w.Code)
			}
		}
		// A limit of all models still rests the account.
		c.set(func() { c.session = 100 })
		w = f.send(t, a, opusModel, last(opusModel))
		if wait, family := waitTold(t, w.Header()); w.Code != 429 || family || wait != 600*time.Second {
			t.Fatalf("an empty account: got %d, wait %s, family alone=%t", w.Code, wait, family)
		}
		time.Sleep(time.Until(c.weekEnd) + 2*time.Minute)
		if !serves(f.row(t, fableModel), time.Now()) {
			t.Error("the family never came back")
		}
	})
}

// Which refusals rest the family alone, and what the caller hears. In every
// other case the account rests for as long as Claude says.
func TestWhatRestsAfterARefusal(t *testing.T) {
	const said = 40 * time.Hour
	none := func(*strictClaude) {}
	unlisted := func(c *strictClaude) { c.showsFable = false }
	undated := func(c *strictClaude) {
		c.oddAlways = fmt.Sprintf(`{"five_hour":{"utilization":40,"resets_at":%q},"seven_day":{"utilization":20,"resets_at":%q},"seven_day_fable":{"utilization":0,"resets_at":null},"extra_usage":{"is_enabled":false}}`, stamp(c.sessionEnd), stamp(c.weekEnd))
	}
	noSession := func(c *strictClaude) { c.noSession = true }
	noWeek := func(c *strictClaude) {
		c.oddAlways = fmt.Sprintf(`{"five_hour":{"utilization":10,"resets_at":%q},"seven_day":null,"limits":[{"kind":"weekly_scoped","percent":50,"resets_at":%q,"scope":{"model":{"display_name":"Fable"}}}],"extra_usage":{"is_enabled":false}}`, stamp(c.sessionEnd), stamp(c.weekEnd))
	}
	room := []string{"status", "rejected", "representative-claim", "seven_day_overage_included", "5h-utilization", "0.00", "7d-status", "allowed", "7d-utilization", "0.69", "overage-status", "rejected", "overage-disabled-reason", "org_spend_cap_reached"}
	in := func(d time.Duration) string { return seconds(time.Now().Add(d)) }
	for name, tc := range map[string]struct {
		plan   func(*strictClaude)
		model  string
		words  func() []string
		family bool
		wait   time.Duration
	}{
		"as reported":                {none, fableModel, func() []string { return append(room, "7d_oi-status", "rejected", "7d_oi-utilization", "1.02") }, true, 33 * time.Hour},
		"only its claim":             {none, fableModel, func() []string { return room }, true, 33 * time.Hour},
		"a date far too late":        {none, fableModel, func() []string { return append(room, "7d_oi-status", "rejected", "7d_oi-reset", in(700*time.Hour)) }, true, 33 * time.Hour},
		"a date that has passed":     {none, fableModel, func() []string { return append(room, "7d_oi-status", "rejected", "7d_oi-reset", in(-time.Hour)) }, false, said},
		"not on the page, with date": {unlisted, fableModel, func() []string { return append(room, "7d_oi-status", "rejected", "7d_oi-reset", in(20*time.Hour)) }, true, 20 * time.Hour},
		"not on the page, no date":   {unlisted, fableModel, func() []string { return append(room, "7d_oi-status", "rejected") }, true, said},
		"on the page, no date":       {undated, fableModel, func() []string { return append(room, "7d_oi-status", "rejected") }, true, said},
		"no five hours in the plan":  {noSession, fableModel, func() []string { return []string{"7d-utilization", "0.7", "7d_oi-status", "rejected"} }, true, 33 * time.Hour},
		"no common week in the plan": {noWeek, fableModel, func() []string { return []string{"5h-utilization", "0.2", "7d_oi-status", "rejected"} }, true, 33 * time.Hour},
		"Opus' own week": {none, opusModel, func() []string {
			return []string{"5h-utilization", "0.2", "7d-utilization", "0.7", "7d_opus-status", "rejected", "7d_opus-reset", in(20 * time.Hour)}
		}, true, 20 * time.Hour},
		"no word on the five hours":  {none, fableModel, func() []string { return []string{"7d-utilization", "0.7", "7d_oi-status", "rejected"} }, false, said},
		"no word on the common week": {none, fableModel, func() []string { return []string{"5h-utilization", "0.2", "7d_oi-status", "rejected"} }, false, said},
		"the five hours too":         {none, fableModel, func() []string { return append(room, "5h-status", "rejected", "7d_oi-status", "rejected") }, false, said},
		"the common week too":        {none, fableModel, func() []string { return append(room, "7d-utilization", "1", "7d_oi-status", "rejected") }, false, said},
		"a limit nobody knows too":   {none, fableModel, func() []string { return append(room, "7d_oi-status", "rejected", "7d_new-status", "rejected") }, false, said},
		"another limit as its claim": {none, fableModel, func() []string {
			return append(room, "representative-claim", "five_hour", "5h-utilization", "0.99", "7d_oi-status", "rejected")
		}, false, said},
		"a claim nobody knows": {none, fableModel, func() []string {
			return append(room, "representative-claim", "something_new", "7d_oi-status", "rejected")
		}, false, said},
		"its week has room": {none, fableModel, func() []string {
			return []string{"5h-utilization", "0.2", "7d-utilization", "0.7", "7d_oi-utilization", "0.9"}
		}, false, said},
		"another family's request":    {none, opusModel, func() []string { return []string{"5h-utilization", "0.2", "7d-utilization", "0.7"} }, false, said},
		"nothing at all":              {none, fableModel, func() []string { return nil }, false, said},
		"extra usage can be spent":    {none, fableModel, func() []string { return append(room, "7d_oi-status", "rejected", "overage-status", "allowed") }, false, said},
		"extra usage is being spent":  {none, fableModel, func() []string { return append(room, "7d_oi-status", "rejected", "overage-in-use", "true") }, false, said},
		"extra usage was nearly gone": {none, fableModel, func() []string { return append(room, "7d_oi-status", "rejected", "overage-status", "allowed_warning") }, false, said},
	} {
		t.Run(name, func(t *testing.T) {
			withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
				c.showsFable, c.fable, c.weekEnd = true, 50, time.Now().Add(33*time.Hour).Truncate(time.Minute)
				tc.plan(c)
				f.row(t, tc.model)
				c.refuseFor(48 * time.Hour)
				time.Sleep(time.Second)
				h := unified(tc.words()...)
				h.Set("Retry-After", fmt.Sprint(int(said.Seconds())))
				sent := refusing(a, h)
				w := f.send(t, a, tc.model)
				wait, family := waitTold(t, w.Header())
				if w.Code != 429 || *sent != 1 || family != tc.family || !about(wait, tc.wait) {
					t.Errorf("got %d after %d requests, wait %s, family alone=%t", w.Code, *sent, wait, family)
				}
				if !tc.family {
					return
				}
				if f.send(t, a, tc.model); *sent != 1 {
					t.Error("the same request went out again")
				}
				// Sonnet may leave, whatever comes back.
				row := f.row(t, sonnetModel)
				var last []string
				if row.Healthy && !row.usableAt(time.Now().UnixMilli()) {
					last = []string{a.claudeFingerprint(row.reading, sonnetModel)}
				}
				if f.send(t, a, sonnetModel, last...); *sent != 2 {
					t.Error("another family has to wait")
				}
				// Whoever comes later hears the same end, and it is kept.
				end := time.Now().Add(tc.wait)
				time.Sleep(time.Until(end) - 2*time.Minute)
				row = f.row(t, tc.model)
				if serves(row, time.Now()) {
					t.Error("the family came back too early")
				}
				for _, w := range row.Windows {
					if strings.HasSuffix(w.Bucket, "-seven_day_fable") && w.Remaining == 0 && !about(time.Until(time.UnixMilli(w.ResetAt)), 2*time.Minute) {
						t.Errorf("told %s, two minutes before the end", time.Until(time.UnixMilli(w.ResetAt)))
					}
				}
				time.Sleep(5 * time.Minute)
				if !serves(f.row(t, tc.model), time.Now()) {
					t.Error("the family never came back")
				}
			})
		})
	}
}

// The refusal for Fable's week also says that extra usage can be spent. Then no
// request leaves, of any family and in any way.
func TestARefusalForOneFamilyWithAWordOnExtraUsage(t *testing.T) {
	for _, word := range [][]string{{"overage-status", "allowed"}, {"overage-status", "rejected", "overage-in-use", "true"}} {
		withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
			c.showsFable, c.fable = true, 50
			proofs := map[string]string{}
			for _, name := range []string{fableModel, opusModel, sonnetModel} {
				proofs[name] = a.claudeFingerprint(f.row(t, name).reading, name)
			}
			h := unified(append([]string{"5h-utilization", "0.2", "7d-utilization", "0.7", "7d_oi-status", "rejected"}, word...)...)
			h.Set("Retry-After", "118800")
			sent := refusing(a, h)
			if wait, family := waitTold(t, f.send(t, a, fableModel).Header()); family || wait != 33*time.Hour {
				t.Errorf("%v: wait %s, family alone=%t", word, wait, family)
			}
			for name, proof := range proofs {
				if serves(f.row(t, name), time.Now()) {
					t.Errorf("%v: %s is still offered", word, name)
				}
				f.send(t, a, name)
				f.send(t, a, name, proof)
				f.send(t, a, name, a.claudeFingerprint(f.row(t, name).reading, name))
			}
			if *sent != 1 {
				t.Errorf("%v: %d requests left after the word", word, *sent-1)
			}
			if out := leftOutHeader(f.inventory(t.Context())); out != "v1;one=extra_usage_enabled" {
				t.Errorf("%v: told %s", word, out)
			}
		})
	}
}

// Keys that share a subscription know the same at once. While a week on the
// page is empty, no family gets a last resort there, so nothing more opens.
func TestARefusalForOneFamilyOnSharedKeys(t *testing.T) {
	bubble(t, func(t *testing.T) {
		c := newStrictClaude()
		c.session, c.sessionEnd, c.week = 40, time.Now().Add(3*time.Hour).Truncate(10*time.Minute), 20
		c.showsFable, c.fable, c.weekEnd = true, 90, time.Now().Add(33*time.Hour).Truncate(time.Minute)
		f, a, b := sharedPair(t, "claude", c.ServeHTTP)
		usualPace(a)
		for _, key := range []*slot{a, b} {
			key.Models = nil
			for _, name := range []string{fableModel, opusModel} {
				key.Models = append(key.Models, model{Model: name, Aliases: []string{}, Restriction: json.RawMessage("null")})
			}
			signInFor(t, key, 1000*time.Hour)
		}
		f.inventory(t.Context())
		c.refuseFor(48 * time.Hour)
		c.set(func() { c.fable = 100 })
		w := f.send(t, a, fableModel)
		if wait, family := waitTold(t, w.Header()); w.Code != 429 || !family || !about(wait, 33*time.Hour) {
			t.Fatalf("got %d, wait %s, family alone=%t", w.Code, wait, family)
		}
		posts := c.posts
		for _, r := range f.inventory(t.Context()) {
			key := f.slots[r.Account]
			if serves(r, time.Now()) || left(r.reading, "seven_day_fable") != 0 {
				t.Errorf("%s offers %s", r.Account, r.Model)
			}
			f.send(t, key, r.Model)
			f.send(t, key, r.Model, key.claudeFingerprint(r.reading, r.Model))
		}
		if c.posts != posts {
			t.Errorf("%d requests left", c.posts-posts)
		}
	})
}
