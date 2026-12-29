package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"
)

// The word is asked for again right before the proxy connects for a request, so
// one that was let through before it does not leave either.
func TestNothingLeavesForChatGPTAfterTheWord(t *testing.T) {
	for _, said := range []bool{false, true} {
		t.Run(fmt.Sprintf("said=%t", said), func(t *testing.T) {
			withProven(t, func(t *testing.T, c *strictChatGPT, _ *lab, a *slot) {
				_, own, err := a.read(t.Context())
				if err != nil {
					t.Fatal(err)
				}
				e, posts := a.quota.codex(), c.posts
				turn := &attempt{account: a, credential: own, model: gptModel, generation: e.generation}
				if said {
					e.hear(e.generation, 200, codexWords{credits: extraPossible}, momentOf(time.Now()).run, momentOf(time.Now()))
				}
				req, _ := http.NewRequestWithContext(t.Context(), "POST", "https://chatgpt.com/backend-api/codex/responses", strings.NewReader(fmt.Sprintf(`{"model":%q}`, gptModel)))
				req.Header.Set("Authorization", "Bearer "+own.Access)
				req.Header.Set("ChatGPT-Account-ID", own.Subject)
				res, err := turn.RoundTrip(req)
				if !said {
					if err != nil || c.posts != posts+1 {
						t.Fatal("a good request has to leave:", err)
					}
					res.Body.Close()
					return
				}
				w := httptest.NewRecorder()
				turn.failure(w, err)
				if err == nil || c.posts != posts || w.Code != 503 || w.Header().Get(unsentHeader) != "1" {
					t.Errorf("%d left, answered %d", c.posts-posts, w.Code)
				}
			})
		})
	}
}

// What the pool knows of an account never shows in a request, and the question
// to the page is the one it always was.
func TestRequestsToChatGPTStayTheSame(t *testing.T) {
	withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
		sent := everythingSent(a)
		send := func() string {
			t.Helper()
			from := len(sent())
			if !serves(f.row(t, gptModel), time.Now()) || f.send(t, a, gptModel).Code != 200 {
				t.Fatal("not served")
			}
			got := slices.DeleteFunc(slices.Clone(sent()[from:]), func(r string) bool { return strings.HasPrefix(r, "GET ") })
			if len(got) != 1 {
				t.Fatalf("%q", got)
			}
			return got[0]
		}
		silent := send()
		c.set(func() { c.trouble = nil })
		f.live(t, a, gptModel, 5*time.Minute, 0)
		if answered := send(); answered != silent {
			t.Errorf("a request depends on what the pool knows:\n%q\n%q", silent, answered)
		}
		const question = "GET https://chatgpt.com/backend-api/wham/usage\nAuthorization: Bearer test\r\nCache-Control: no-cache\r\nChatgpt-Account-Id: test\r\n\n"
		if i := slices.IndexFunc(sent(), func(r string) bool { return strings.HasPrefix(r, "GET ") }); i < 0 || sent()[i] != question {
			t.Errorf("the question changed: %q", sent())
		}
	})
}

// Nobody uses a limit for a minute after its end, and then one goes first.
func TestTheMinuteAfterAChatGPTLimit(t *testing.T) {
	withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
		f.live(t, a, gptModel, time.Until(c.sessionEnd)+30*time.Second, 20*time.Second)
		if serves(f.row(t, gptModel), time.Now()) {
			t.Fatal("used half a minute after the end")
		}
		f.live(t, a, gptModel, 40*time.Second, 0)
		if !serves(f.row(t, gptModel), time.Now()) {
			t.Fatal("not back after the minute")
		}
		_, done, err := a.goAlone()
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := a.goAlone(); err == nil {
			t.Fatal("two went before anybody knew the new period")
		}
		done()
	})
}

// A finished request counts until a figure can include it.
func TestFinishedChatGPTRequestsCount(t *testing.T) {
	withProven(t, func(t *testing.T, _ *strictChatGPT, f *lab, a *slot) {
		e, before := a.quota.codex(), left(f.row(t, gptModel).reading, "secondary")
		for range 3 {
			e.over(e.generation, momentOf(time.Now()).run, true, momentOf(time.Now()))
		}
		time.Sleep(46 * time.Second)
		if after := left(f.row(t, gptModel).reading, "secondary"); after != before-300 {
			t.Fatalf("%d, then %d", before, after)
		}
	})
}

// An answer has to name the very limits of the page. The one that a workspace
// billed by use really gave names two of no length, 0% used, and that is no room.
func TestOnlyThePagesOwnLimitsCount(t *testing.T) {
	now := time.Now().UnixMilli()
	week := window{Bucket: "one-secondary", PeriodMs: weekMs}
	session := window{Bucket: "one-primary", PeriodMs: sessionMs}
	limit := func(used, minutes, reset string) []string { return []string{used, minutes, reset} }
	soon := fmt.Sprint(now/1000 + 3600)
	five, seven, none := limit("0", "300", soon), limit("0", "10080", soon), limit("0", "0", "")
	for name, tc := range map[string]struct {
		first, second []string
		page          []window
		fits          bool
	}{
		"both":                          {five, seven, []window{session, week}, true},
		"swapped":                       {seven, five, []window{session, week}, true},
		"a week alone":                  {seven, none, []window{week}, true},
		"billed by use":                 {none, none, []window{session, week}, false},
		"billed by use, a week alone":   {none, none, []window{week}, false},
		"the five hours are gone":       {seven, none, []window{session, week}, false},
		"five hours that nobody showed": {five, seven, []window{week}, false},
		"another length":                {limit("0", "1440", soon), seven, []window{session, week}, false},
		"a page without limits":         {five, seven, nil, false},
	} {
		t.Run(name, func(t *testing.T) {
			h := http.Header{}
			h.Set("X-Codex-Active-Limit", "premium")
			for position, values := range map[string][]string{"Primary": tc.first, "Secondary": tc.second} {
				for i, field := range []string{"Used-Percent", "Window-Minutes", "Reset-At"} {
					h.Set("X-Codex-"+position+"-"+field, values[i])
				}
			}
			words := readCodexWords(h, now, now)
			if got := words.readable && words.fits(tc.page); got != tc.fits {
				t.Fatalf("%t: %+v", got, words)
			}
		})
	}
}

// What was put together from answers is over with what it stood on. No look
// after it shows it for the 60 seconds that a reading of the page has.
func TestAClosedChatGPTAccountIsShownSo(t *testing.T) {
	withProven(t, func(t *testing.T, _ *strictChatGPT, f *lab, a *slot) {
		if !serves(f.row(t, gptModel), time.Now()) {
			t.Fatal("out from the start")
		}
		e := a.quota.codex()
		e.mu.Lock()
		e.leave(momentOf(time.Now()).run)
		e.mu.Unlock()
		if serves(f.row(t, gptModel), time.Now()) || a.reading.Healthy {
			t.Fatal("the reading from before still counts")
		}
	})
}
