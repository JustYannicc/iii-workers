package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// One made-up ChatGPT subscription, as OpenAI's own program and public
// recordings describe the real one: every answer carries the limits as they
// were before the request, and says whether credits can be spent. With credits
// it goes on answering once a limit is empty, and spends them.
type strictChatGPT struct {
	mu    sync.Mutex
	asked []time.Time
	// What is used, in percent. A zero end is a limit that nobody uses yet.
	session, week       float64
	sessionEnd, weekEnd time.Time
	weekOnly            bool
	plan                string
	cost                float64
	credits             bool
	// What the page does instead of answering, and what is wrong with its word
	// or with the headers of an answer.
	trouble   func(http.ResponseWriter, *http.Request)
	pageField string
	headers   func(http.Header)
	// Answer every request with this instead.
	status int
	stream string
	// Requests arrive, but their answers never do. The page is this far behind.
	cut bool
	// Only an error page from in between comes back, with this status.
	errorPage                      int
	behind                         time.Duration
	past                           []pastPage
	posts, paid, sentEmpty, tokens int
}

const gptModel = "gpt-5"

type pastPage struct {
	at   time.Time
	body string
}

// word is what the report says of the account.
func (f *lab) word() string {
	word, _, _ := strings.Cut(strings.TrimPrefix(f.answers(time.Now()), "v1;one="), ",")
	return word
}

func newStrictChatGPT() *strictChatGPT {
	return &strictChatGPT{plan: "plus", session: 10, week: 5, cost: 0.02,
		sessionEnd: time.Now().Add(2 * time.Hour), weekEnd: time.Now().Add(100 * time.Hour)}
}

func (c *strictChatGPT) set(change func()) {
	c.mu.Lock()
	defer c.mu.Unlock()
	change()
}

func (c *strictChatGPT) questions(since time.Time) (n int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, at := range c.asked {
		if !at.Before(since) {
			n++
		}
	}
	return n
}

// Called with the lock held.
func (c *strictChatGPT) roll(now time.Time) {
	if !now.Before(c.sessionEnd) {
		c.session, c.sessionEnd = 0, time.Time{}
	}
	if !now.Before(c.weekEnd) {
		c.week, c.weekEnd = 0, time.Time{}
	}
}

// An unused limit is dated a full period ahead of every answer.
func (c *strictChatGPT) ends(now time.Time) (session, week int64) {
	date := func(end time.Time, period time.Duration) int64 {
		if end.IsZero() {
			end = now.Add(period)
		}
		return end.Unix()
	}
	return date(c.sessionEnd, 5*time.Hour), date(c.weekEnd, 7*24*time.Hour)
}

func (c *strictChatGPT) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	c.mu.Lock()
	now := time.Now()
	c.roll(now)
	switch r.URL.Path {
	case "/backend-api/wham/usage":
		c.asked = append(c.asked, now)
		if trouble := c.trouble; trouble != nil {
			c.mu.Unlock()
			trouble(w, r)
			return
		}
		c.page(w, now)
	case "/backend-api/codex/responses":
		c.answer(w, now)
	case "/oauth/token":
		c.tokens++
		jwt := "e30." + base64.RawURLEncoding.EncodeToString([]byte(`{"https://api.openai.com/auth":{"chatgpt_account_id":"test"}}`)) + ".test"
		fmt.Fprintf(w, `{"access_token":"access-%d","refresh_token":%q,"expires_in":7200,"id_token":%q}`, c.tokens, freshToken(), jwt)
	default:
		w.WriteHeader(404)
	}
	c.mu.Unlock()
}

func shown(used float64) string { return strconv.Itoa(int(min(100, math.Floor(used)))) }

func (c *strictChatGPT) page(w http.ResponseWriter, now time.Time) {
	session, week := c.ends(now)
	limit := func(used float64, seconds, end int64) string {
		return fmt.Sprintf(`{"used_percent":%s,"limit_window_seconds":%d,"reset_at":%d}`, shown(used), seconds, end)
	}
	first, second := limit(c.session, 18000, session), limit(c.week, 604800, week)
	if c.weekOnly {
		first, second = second, "null"
	}
	full := !c.weekOnly && c.session >= 100 || c.week >= 100
	credits := fmt.Sprintf(`"credits":{"has_credits":%t,"unlimited":false,"balance":"0"},"spend_control":{"reached":false,"individual_limit":null}`, c.credits)
	if c.pageField != "" {
		credits = c.pageField
	}
	if full {
		credits += `,"rate_limit_reached_type":{"type":"rate_limit_reached"}`
	}
	body := fmt.Sprintf(`{"plan_type":%q,"rate_limit":{"allowed":%t,"limit_reached":%t,"primary_window":%s,"secondary_window":%s},%s}`, c.plan, !full, full, first, second, credits)
	c.past = append(slices.DeleteFunc(c.past, func(p pastPage) bool { return now.Sub(p.at) > time.Hour }), pastPage{now, body})
	for _, p := range c.past {
		if !p.at.Before(now.Add(-c.behind)) {
			io.WriteString(w, p.body)
			return
		}
	}
}

func (c *strictChatGPT) answer(w http.ResponseWriter, now time.Time) {
	c.posts++
	if c.status != 0 {
		w.WriteHeader(c.status)
		io.WriteString(w, `{"error":{"type":"some_error","message":"no"}}`)
		return
	}
	// An unused limit begins with this request, but its headers are from before.
	h := w.Header()
	session, week := c.ends(now)
	one := func(position string, used float64, minutes int, end int64) {
		h.Set("X-Codex-"+position+"-Used-Percent", shown(used))
		h.Set("X-Codex-"+position+"-Window-Minutes", strconv.Itoa(minutes))
		h.Set("X-Codex-"+position+"-Reset-At", strconv.FormatInt(end, 10))
	}
	if c.weekOnly {
		one("Primary", c.week, 10080, week)
		h.Set("X-Codex-Secondary-Used-Percent", "0")
		h.Set("X-Codex-Secondary-Window-Minutes", "0")
	} else {
		one("Primary", c.session, 300, session)
		one("Secondary", c.week, 10080, week)
	}
	word := map[bool]string{true: "True", false: "False"}[c.credits]
	h.Set("X-Codex-Credits-Has-Credits", word)
	h.Set("X-Codex-Credits-Unlimited", "False")
	h.Set("X-Codex-Credits-Balance", "0")
	h.Set("X-Codex-Active-Limit", "premium")
	h.Set("X-Codex-Plan-Type", c.plan)
	if c.headers != nil {
		c.headers(h)
	}
	if !c.weekOnly && c.session >= 100 || c.week >= 100 {
		c.sentEmpty++
		if !c.credits {
			until := week
			if c.week < 100 {
				until = session
			}
			w.WriteHeader(429)
			fmt.Fprintf(w, `{"error":{"type":"usage_limit_reached","message":"The usage limit has been reached","resets_at":%d}}`, until)
			return
		}
		c.paid++
	}
	c.sessionEnd, c.weekEnd = time.Unix(session, 0), time.Unix(week, 0)
	c.session, c.week = c.session+c.cost, c.week+c.cost/10
	h.Set("Content-Type", "text/event-stream")
	if c.stream != "" {
		io.WriteString(w, "data: "+c.stream+"\n\n")
		return
	}
	io.WriteString(w, "data: "+`{"type":"response.completed","response":{"id":"resp","model":"gpt-5","status":"completed","output":[]}}`+"\n\n")
}

// The library joins renewals with the same token across the whole process, and
// these accounts live side by side.
var tokensMade atomic.Int64

func freshToken() string { return fmt.Sprint("refresh-", tokensMade.Add(1)) }

// A ChatGPT sign-in names no organization.
func chatSignIn(t *testing.T, a *slot, lasts time.Duration) {
	t.Helper()
	version, _, err := a.read(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.swap(t.Context(), version, credential{Access: "test", Refresh: freshToken(), Subject: "test", Issued: time.Now(), Expires: time.Now().Add(lasts)}, signIn); err != nil {
		t.Fatal(err)
	}
}

func chatSlot(t *testing.T, c *strictChatGPT, lasts time.Duration) (*lab, *slot) {
	t.Helper()
	f, a := quotaSlot(t, "codex", c.ServeHTTP)
	a.vault.patient.Transport = a.vault.client.Transport
	inner := a.transport
	a.transport = transportFunc(func(r *http.Request) (*http.Response, error) {
		res, err := inner.RoundTrip(r)
		c.mu.Lock()
		defer c.mu.Unlock()
		if r.URL.Path != "/backend-api/codex/responses" {
			return res, err
		}
		if c.cut {
			return nil, unavailable
		}
		if c.errorPage != 0 {
			return &http.Response{StatusCode: c.errorPage, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("<html>")), Request: r}, nil
		}
		return res, err
	})
	chatSignIn(t, a, lasts)
	a.MaxStreams = 3
	a.watchTimes = defaultWatch
	a.Models = nil
	for _, name := range []string{gptModel, sparkModel} {
		a.Models = append(a.Models, model{Model: name, Aliases: []string{}, Restriction: json.RawMessage("null")})
	}
	if err := f.enableSnapshot("1"); err != nil {
		t.Fatal(err)
	}
	return f, a
}

// work is an hour or more with a page that answers, in steps of its requests.
// Nothing happens in between that live would have to look at.
func (f *lab) work(t *testing.T, a *slot, long, every time.Duration) (n lived) {
	t.Helper()
	for begin := time.Now(); time.Since(begin) < long; time.Sleep(every) {
		n.wanted++
		if serves(f.row(t, gptModel), time.Now()) && f.send(t, a, gptModel).Code == 200 {
			n.served++
		}
	}
	return n
}

// withProven gives an account whose answers have agreed with its page for a
// little over an hour, and then a page that brings nothing.
func withProven(t *testing.T, run func(*testing.T, *strictChatGPT, *lab, *slot)) {
	t.Helper()
	bubble(t, func(t *testing.T) {
		c := newStrictChatGPT()
		f, a := chatSlot(t, c, 1000*time.Hour)
		f.work(t, a, 70*time.Minute, time.Minute)
		if word := f.word(); word != "proven" {
			t.Fatalf("after an hour: %s", word)
		}
		c.set(func() { c.trouble = withStatus(500) })
		f.live(t, a, gptModel, 2*time.Minute, time.Minute)
		if !serves(f.row(t, gptModel), time.Now()) {
			t.Fatalf("out right after the page went: %+v", f.row(t, gptModel).reading)
		}
		run(t, c, f, a)
	})
}

// The outcome itself, over several ends of five hours and renewals: an account
// serves for a day after the page's last answer, and then no more.
func TestChatGPTServesWhileItsPageBringsNothing(t *testing.T) {
	for name, tc := range map[string]struct {
		change  func(*strictChatGPT)
		trouble func(http.ResponseWriter, *http.Request)
		every   time.Duration
		most    int
	}{
		"429, busy":         {func(*strictChatGPT) {}, withStatus(429), 20 * time.Second, 34},
		"429, now and then": {func(*strictChatGPT) {}, withStatus(429), 13 * time.Minute, 34},
		"500, busy":         {func(*strictChatGPT) {}, withStatus(500), 20 * time.Second, 160},
		"500, a week alone": {func(c *strictChatGPT) { c.weekOnly = true }, withStatus(500), time.Minute, 160},
		"no answer":         {func(*strictChatGPT) {}, troubles()["no answer"], time.Minute, 160},
		"an old one":        {func(*strictChatGPT) {}, troubles()["an old one"], time.Minute, 160},
	} {
		t.Run(name, func(t *testing.T) {
			if worstDays == 2 && tc.every < time.Minute {
				t.Skip("too long with race detection")
			}
			t.Parallel()
			bubble(t, func(t *testing.T) {
				c := newStrictChatGPT()
				tc.change(c)
				f, a := chatSlot(t, c, 2*time.Hour)
				f.work(t, a, 70*time.Minute, time.Minute)
				c.set(func() { c.trouble = tc.trouble })
				begin := time.Now()
				got := f.live(t, a, gptModel, 23*time.Hour+58*time.Minute, tc.every)
				n := c.questions(begin)
				t.Logf("%+v, %d questions, %d renewals", got, n, c.tokens)
				// At most a minute at each end of five hours, and the renewals.
				if missed := got.wanted - got.served - got.renewing; missed > 6*int(time.Minute/tc.every+1) || got.renewing > c.tokens || got.refused != 0 || got.blind != 0 {
					t.Errorf("served %d of %d requests, %d met a renewal", got.served, got.wanted, got.renewing)
				}
				if n > tc.most || n < 10 {
					t.Errorf("asked the page %d times in a day", n)
				}
				if c.paid+c.sentEmpty != 0 || c.tokens < 5 {
					t.Errorf("%d paid, %d at an empty limit, %d renewals", c.paid, c.sentEmpty, c.tokens)
				}
				f.live(t, a, gptModel, 3*time.Minute, 0)
				if serves(f.row(t, gptModel), time.Now()) {
					t.Error("serves for more than a day after the page's last answer")
				}
				c.set(func() { c.trouble = nil })
				f.live(t, a, gptModel, 15*time.Minute, 0)
				if !serves(f.row(t, gptModel), time.Now()) {
					t.Error("not back with the page")
				}
			})
		})
	}
}

// Whatever is missing or not as on the page takes the account out at once, and
// the page has to be back before it can prove itself anew.
func TestAnAnswerThatLacksAnything(t *testing.T) {
	set := func(name, value string) func(http.Header) {
		return func(h http.Header) { h.Set("X-Codex-"+name, value) }
	}
	without := func(name string) func(http.Header) { return func(h http.Header) { h.Del("X-Codex-" + name) } }
	for name, headers := range map[string]func(http.Header){
		"no word on credits":   without("Credits-Has-Credits"),
		"one word on credits":  without("Credits-Unlimited"),
		"an unknown word":      set("Credits-Has-Credits", "maybe"),
		"no figure":            without("Primary-Used-Percent"),
		"no date":              without("Secondary-Reset-At"),
		"a date that is over":  set("Primary-Reset-At", "946684800"),
		"another plan":         set("Plan-Type", "team"),
		"no plan":              without("Plan-Type"),
		"no active limit":      without("Active-Limit"),
		"a limit of no length": set("Primary-Window-Minutes", "0"),
		"another length":       set("Primary-Window-Minutes", "1440"),
		"images without the credit": func(h http.Header) {
			h.Set("X-Codex-Active-Limit", "imagegen_premium")
			h.Del("X-Codex-Credits-Unlimited")
		},
		"twice": func(h http.Header) { h.Add("X-Codex-Credits-Has-Credits", "False") },
		"nothing at all": func(h http.Header) {
			for name := range h {
				h.Del(name)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
				c.set(func() { c.headers = headers })
				posts := c.posts
				f.live(t, a, gptModel, 10*time.Minute, 20*time.Second)
				if c.posts-posts != 1 || f.word() != "differs" {
					t.Fatalf("%d requests after it, %s", c.posts-posts-1, f.word())
				}
				c.set(func() { c.headers, c.trouble = nil, nil })
				f.live(t, a, gptModel, 5*time.Minute, 20*time.Second)
				if !serves(f.row(t, gptModel), time.Now()) {
					t.Fatal("not back with the page")
				}
				c.set(func() { c.trouble = withStatus(500) })
				f.live(t, a, gptModel, 3*time.Minute, 20*time.Second)
				if serves(f.row(t, gptModel), time.Now()) {
					t.Fatal("trusted again after five minutes")
				}
			})
		})
	}
}

// Nobody has to say these on purpose, and they change nothing.
func TestAnswersThatStillCount(t *testing.T) {
	for name, headers := range map[string]func(http.Header){
		"small letters": func(h http.Header) {
			h.Set("X-Codex-Credits-Has-Credits", "false")
			h.Set("X-Codex-Credits-Unlimited", "0")
		},
		"no balance": func(h http.Header) { h.Set("X-Codex-Credits-Balance", "") },
		"positions swapped": func(h http.Header) {
			for _, field := range []string{"Used-Percent", "Window-Minutes", "Reset-At"} {
				first, second := "X-Codex-Primary-"+field, "X-Codex-Secondary-"+field
				one, two := h.Get(first), h.Get(second)
				h.Set(first, two)
				h.Set(second, one)
			}
		},
		"an image, which has a limit of its own": func(h http.Header) {
			h.Set("X-Codex-Active-Limit", "imagegen_premium")
			h.Set("X-Codex-Primary-Used-Percent", "99")
			h.Set("X-Codex-Primary-Window-Minutes", "1440")
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
				c.set(func() { c.headers = headers })
				if got := f.live(t, a, gptModel, 5*time.Minute, 20*time.Second); got.served != got.wanted {
					t.Fatalf("%+v", got)
				}
			})
		})
	}
}

// Credits that arrive while the page is silent. As long as something is left
// nothing is paid, and the first answer that knows of them is the last.
func TestCreditsWhileThePageIsSilent(t *testing.T) {
	for name, headers := range map[string]func(http.Header){
		"True": nil,
		"true": func(h http.Header) { h.Set("X-Codex-Credits-Has-Credits", "true") },
		"1":    func(h http.Header) { h.Set("X-Codex-Credits-Has-Credits", "1") },
		"unlimited": func(h http.Header) {
			h.Set("X-Codex-Credits-Has-Credits", "False")
			h.Set("X-Codex-Credits-Unlimited", "True")
		},
		"only one word": func(h http.Header) { h.Del("X-Codex-Credits-Unlimited") },
		"on an image":   func(h http.Header) { h.Set("X-Codex-Active-Limit", "imagegen_premium") },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
				c.set(func() { c.credits, c.headers = true, headers })
				posts := c.posts
				f.live(t, a, gptModel, 10*time.Minute, 20*time.Second)
				if c.posts-posts != 1 || c.paid != 0 {
					t.Fatalf("%d requests, %d paid", c.posts-posts, c.paid)
				}
				if out := leftOutHeader(f.inventory(t.Context())); out != "v1;one=credits_available" {
					t.Fatal(out)
				}
				// They are gone, but only the page can say so.
				c.set(func() { c.credits, c.headers = false, nil })
				f.live(t, a, gptModel, 10*time.Minute, 20*time.Second)
				if c.posts-posts != 1 {
					t.Fatal("opened without the page")
				}
				c.set(func() { c.trouble = nil })
				// Without figures of that answer no page opens it for half an hour.
				f.live(t, a, gptModel, 15*time.Minute, 0)
				if got := f.live(t, a, gptModel, 5*time.Minute, 20*time.Second); got.served < 9 {
					t.Fatalf("not back with the page: %+v", got)
				}
			})
		})
	}
	t.Run("the worst gap", func(t *testing.T) {
		t.Parallel()
		withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
			// Both between two answers: credits arrive and everything is used up
			// outside the pool. Only an answer can tell.
			c.set(func() { c.credits, c.session = true, 100 })
			f.live(t, a, gptModel, 30*time.Minute, 20*time.Second)
			if c.paid > 1 {
				t.Fatalf("%d requests paid", c.paid)
			}
		})
	})
	t.Run("while the page answers", func(t *testing.T) {
		t.Parallel()
		withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
			c.set(func() { c.trouble = nil })
			f.live(t, a, gptModel, 5*time.Minute, 20*time.Second)
			c.set(func() { c.credits, c.pageField = true, `"credits":{"has_credits":false,"unlimited":false}` })
			posts := c.posts
			f.live(t, a, gptModel, 50*time.Second, 5*time.Second)
			if c.posts-posts != 1 {
				t.Fatalf("%d requests after the word", c.posts-posts-1)
			}
			// The page says no, then an answer says yes again. Nobody can tell.
			f.live(t, a, gptModel, 20*time.Minute, 20*time.Second)
			if c.posts-posts > 2 || c.paid != 0 {
				t.Fatalf("%d requests, %d paid", c.posts-posts, c.paid)
			}
		})
	})
}

// An account that is left out because of credits stays so while its page brings
// nothing, and every capture says it anew. So Watch calls nothing stale, and of
// what the proxy says only this list tells that the page is silent.
func TestASilentPageOfAnAccountThatIsLeftOut(t *testing.T) {
	bubble(t, func(t *testing.T) {
		c := newStrictChatGPT()
		c.credits = true
		f, a := chatSlot(t, c, 1000*time.Hour)
		f.live(t, a, gptModel, 2*time.Minute, 0)
		check := func(pages string) {
			t.Helper()
			if got := f.answers(time.Now()); got != pages {
				t.Errorf("the page: got %s, want %s", got, pages)
			}
			if out := leftOutHeader(f.inventory(t.Context())); out != "v1;one=credits_available" {
				t.Error("left out:", out)
			}
			kept := getSnapshot(t, f.pool).Capabilities[0]
			if age := time.Now().UnixMilli() - kept.ObservedAt; kept.Status != "paid_usage" || age > 2000 {
				t.Errorf("the capture says %s, %d ms old", kept.Status, age)
			}
		}
		check("v1;one=learning")
		c.set(func() { c.trouble = withStatus(500) })
		last := c.asked[len(c.asked)-1]
		f.live(t, a, gptModel, 4*time.Minute, 0)
		check("v1;one=learning")
		silent := fmt.Sprintf("v1;one=learning,silent,%d", last.UnixMilli())
		f.live(t, a, gptModel, 3*time.Minute, 0)
		check(silent)
		begin := time.Now()
		f.live(t, a, gptModel, 6*time.Hour, 0)
		check(silent)
		// Nobody is served meanwhile, so the page is asked as often as ever.
		if n := c.questions(begin); n < 350 || n > 370 {
			t.Errorf("asked %d times in six hours", n)
		}
		if f.send(t, a, gptModel); c.posts != 0 {
			t.Error("a request went out")
		}
		// A refused sign-in is said instead, for as long as it is refused.
		c.set(func() { c.trouble = withStatus(403) })
		f.live(t, a, gptModel, 2*time.Minute, 0)
		if out := leftOutHeader(f.inventory(t.Context())); out != "v1" {
			t.Error("left out, although the page refuses the sign-in:", out)
		}
		c.set(func() { c.trouble = withStatus(500) })
		f.live(t, a, gptModel, 2*time.Minute, 0)
		check(silent)
		c.set(func() { c.trouble, c.credits = nil, false })
		f.live(t, a, gptModel, 2*time.Minute, 0)
		if out := leftOutHeader(f.inventory(t.Context())); out != "v1" || !serves(f.row(t, gptModel), time.Now()) || f.answers(time.Now()) != "v1;one=learning" {
			t.Error("not back with the page:", out, f.answers(time.Now()))
		}
	})
}

// It stops well before the end of a limit, whichever comes first, and is back
// by itself after that end.
func TestChatGPTStopsBeforeALimitEnds(t *testing.T) {
	for name, tc := range map[string]struct {
		change func(*strictChatGPT)
		back   bool
	}{
		"five hours": {func(c *strictChatGPT) { c.session, c.cost = 85, 0.5 }, true},
		"the week":   {func(c *strictChatGPT) { c.week, c.cost = 90, 2 }, false},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
				c.set(func() { tc.change(c) })
				end := c.sessionEnd
				got := f.live(t, a, gptModel, time.Until(end)-time.Second, 20*time.Second)
				if c.session > 96 || c.week > 96 || c.sentEmpty != 0 || got.served < 5 || got.blind != 0 {
					t.Fatalf("session %.1f, week %.1f, %+v", c.session, c.week, got)
				}
				c.set(func() { c.cost = 0.01 })
				got = f.live(t, a, gptModel, 10*time.Minute, 20*time.Second)
				if (got.served > 20) != tc.back || c.sentEmpty != 0 || got.blind != 0 {
					t.Fatalf("after its end: %+v", got)
				}
			})
		})
	}
}

// Refusals, also in the middle of an answer.
func TestRefusalsWhileThePageIsSilent(t *testing.T) {
	failed := func(code string) string {
		return fmt.Sprintf(`{"type":"response.failed","response":{"error":{"type":%q,"code":%[1]q,"message":"no"}}}`, code)
	}
	for name, change := range map[string]func(*strictChatGPT){
		"401":                    func(c *strictChatGPT) { c.status = 401 },
		"402":                    func(c *strictChatGPT) { c.status = 402 },
		"empty after all":        func(c *strictChatGPT) { c.session = 100 },
		"insufficient_quota":     func(c *strictChatGPT) { c.stream = failed("insufficient_quota") },
		"credits are used up":    func(c *strictChatGPT) { c.stream = failed("credit_balance_exhausted") },
		"spend_limit_reached":    func(c *strictChatGPT) { c.stream = failed("spend_limit_reached") },
		"usage_not_included":     func(c *strictChatGPT) { c.stream = failed("usage_not_included") },
		"used up without a date": func(c *strictChatGPT) { c.stream = failed("usage_limit_reached") },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
				c.set(func() { change(c) })
				posts := c.posts
				f.live(t, a, gptModel, 20*time.Minute, 20*time.Second)
				if c.posts-posts != 1 {
					t.Fatalf("%d requests after the refusal", c.posts-posts-1)
				}
			})
		})
	}
}

// Who has not proven anything serves only with the page, as before.
func TestWhoMayNotServeWithoutThePage(t *testing.T) {
	for name, tc := range map[string]struct {
		change func(*strictChatGPT)
		long   time.Duration
		every  time.Duration
		word   string
	}{
		"too soon":            {func(*strictChatGPT) {}, 50 * time.Minute, 20 * time.Second, "learning"},
		"too few answers":     {func(*strictChatGPT) {}, 3 * time.Hour, 13 * time.Minute, "learning"},
		"a team":              {func(c *strictChatGPT) { c.plan = "team" }, 70 * time.Minute, 20 * time.Second, "workspace"},
		"a plan nobody knows": {func(c *strictChatGPT) { c.plan = "plus_2027" }, 70 * time.Minute, 20 * time.Second, "workspace"},
		"no plan":             {func(c *strictChatGPT) { c.plan = "" }, 70 * time.Minute, 20 * time.Second, "workspace"},
		"figures of another kind": {func(c *strictChatGPT) {
			c.headers = func(h http.Header) { h.Set("X-Codex-Primary-Used-Percent", "60") }
		}, 70 * time.Minute, 20 * time.Second, "differs"},
		"a page without its credit": {func(c *strictChatGPT) { c.pageField = `"credits":null` }, 70 * time.Minute, 20 * time.Second, "learning"},
		"a spending limit": {func(c *strictChatGPT) {
			c.pageField = `"credits":{"has_credits":false,"unlimited":false},"spend_control":{"reached":true,"individual_limit":{"limit":"5"}}`
		}, 70 * time.Minute, 20 * time.Second, "learning"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			bubble(t, func(t *testing.T) {
				c := newStrictChatGPT()
				tc.change(c)
				f, a := chatSlot(t, c, 1000*time.Hour)
				if got := f.work(t, a, tc.long, tc.every); got.served != got.wanted {
					t.Fatalf("with the page: %+v", got)
				}
				if word := f.word(); word != tc.word {
					t.Fatal(word)
				}
				c.set(func() { c.trouble = withStatus(500) })
				f.live(t, a, gptModel, 2*time.Minute, 20*time.Second)
				if serves(f.row(t, gptModel), time.Now()) {
					t.Fatal("serves without its page")
				}
			})
		})
	}
	t.Run("after a new sign-in", func(t *testing.T) {
		t.Parallel()
		withProven(t, func(t *testing.T, _ *strictChatGPT, f *lab, a *slot) {
			chatSignIn(t, a, 1000*time.Hour)
			f.live(t, a, gptModel, 10*time.Minute, time.Minute)
			if serves(f.row(t, gptModel), time.Now()) || f.word() != "learning" {
				t.Fatal("another sign-in serves on what the last one has shown")
			}
			if pages := f.answers(time.Now()); !strings.HasPrefix(pages, "v1;one=learning,never,") || f.usagePages(time.Now()) != "v1" {
				t.Fatal(pages)
			}
		})
	})
	t.Run("after a page with only a monthly limit", func(t *testing.T) {
		t.Parallel()
		withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
			c.set(func() {
				c.trouble, c.pageField = nil, `"spend_control":{"reached":false,"individual_limit":{"limit":"5"}}`
			})
			f.live(t, a, gptModel, 15*time.Minute, 0)
			if out := leftOutHeader(f.inventory(t.Context())); out != "v1;one=credits_available" {
				t.Fatal(out)
			}
			c.set(func() { c.trouble = withStatus(500) })
			posts := c.posts
			f.live(t, a, gptModel, 2*time.Hour, 20*time.Second)
			f.send(t, a, gptModel)
			if c.posts != posts || serves(f.row(t, gptModel), time.Now()) {
				t.Fatalf("%d requests while nobody knows what they cost", c.posts-posts)
			}
			// No answer has said that there are credits, so this one counts as unread.
			if kept := getSnapshot(t, f.pool).Capabilities[0]; kept.Status != "unknown_quota" || leftOutHeader(f.inventory(t.Context())) != "v1" {
				t.Fatal(kept.Status)
			}
		})
	})
	t.Run("Spark", func(t *testing.T) {
		t.Parallel()
		withProven(t, func(t *testing.T, _ *strictChatGPT, f *lab, _ *slot) {
			if serves(f.row(t, sparkModel), time.Now()) || !serves(f.row(t, gptModel), time.Now()) {
				t.Fatal("Spark has a limit of its own, which only the page shows")
			}
		})
	})
	for _, status := range []int{401, 403} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			t.Parallel()
			withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
				c.set(func() { c.trouble = withStatus(status) })
				f.live(t, a, gptModel, 11*time.Minute, 0)
				if serves(f.row(t, gptModel), time.Now()) {
					t.Fatal("serves although the page refuses the sign-in")
				}
			})
		})
	}
}

// After ten quiet minutes one request finds out alone how the account stands.
func TestOneRequestGoesFirst(t *testing.T) {
	withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
		_, first, err := a.goAlone()
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := a.goAlone(); err != nil {
			t.Fatal("held back right after an answer")
		}
		first()
		f.live(t, a, gptModel, 11*time.Minute, 0)
		_, done, err := a.goAlone()
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := a.goAlone(); err == nil {
			t.Fatal("two went into the dark")
		}
		done()
		if got := f.live(t, a, gptModel, time.Minute, 20*time.Second); got.served != 3 {
			t.Fatalf("%+v", got)
		}
		if pages := f.answers(time.Now()); !strings.HasPrefix(pages, "v1;one=proven,silent,") || f.usagePages(time.Now()) != "v1" {
			t.Fatal(pages)
		}
	})
}

// A period can end while an answer is on its way. That answer is no reason to
// doubt the account, and its figure says nothing about the new period.
func TestAnAnswerThatCrossesTheEndOfItsPeriod(t *testing.T) {
	t.Run("while the page answers", func(t *testing.T) {
		t.Parallel()
		withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
			c.set(func() { c.trouble = nil })
			f.live(t, a, gptModel, time.Until(c.sessionEnd)-5*time.Second, 20*time.Second)
			inner := a.transport
			a.transport = transportFunc(func(r *http.Request) (*http.Response, error) {
				res, err := inner.RoundTrip(r)
				if r.URL.Path == "/backend-api/codex/responses" {
					time.Sleep(70 * time.Second)
				}
				return res, err
			})
			done := make(chan int)
			go func() { done <- f.send(t, a, gptModel).Code }()
			f.live(t, a, gptModel, 65*time.Second, 0)
			if code := <-done; code != 200 {
				t.Fatal(code)
			}
			a.transport = inner
			f.live(t, a, gptModel, 3*time.Minute, 20*time.Second)
			if word := f.word(); word != "proven" {
				t.Fatal(word)
			}
		})
	})
	withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
		f.live(t, a, gptModel, time.Until(c.sessionEnd)-20*time.Second, 20*time.Second)
		c.set(func() { c.session = 93 })
		inner := a.transport
		a.transport = transportFunc(func(r *http.Request) (*http.Response, error) {
			res, err := inner.RoundTrip(r)
			if r.URL.Path == "/backend-api/codex/responses" {
				time.Sleep(40 * time.Second)
			}
			return res, err
		})
		if w := f.send(t, a, gptModel); w.Code != 200 {
			t.Fatal(w.Code)
		}
		a.transport = inner
		if word := f.word(); word != "proven" {
			t.Fatal(word)
		}
		if got := f.live(t, a, gptModel, 10*time.Minute, 20*time.Second); got.served < 26 {
			t.Fatalf("after the end: %+v", got)
		}
	})
}

// Requests that end before their answer begins teach nothing. Then one goes at
// a time, and after three of those nobody, until the page answers.
func TestRequestsWithoutAnAnswer(t *testing.T) {
	for _, errorPage := range []int{0, 502, 520} {
		t.Run(fmt.Sprint("while credits are spent, ", errorPage), func(t *testing.T) {
			t.Parallel()
			withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
				c.set(func() { c.cut, c.errorPage, c.credits, c.session = errorPage == 0, errorPage, true, 100 })
				f.live(t, a, gptModel, 30*time.Minute, 20*time.Second)
				if c.paid > 1+codexLostMost {
					t.Fatalf("%d requests paid", c.paid)
				}
				if f.word() != "closed" {
					t.Fatal(f.word())
				}
				c.set(func() { c.cut, c.errorPage, c.credits, c.session, c.trouble = false, 0, false, 5, nil })
				if got := f.live(t, a, gptModel, 5*time.Minute, 20*time.Second); got.served < 10 {
					t.Fatalf("not back with the page: %+v", got)
				}
			})
		})
	}
	t.Run("a request that is refused for what it asks", func(t *testing.T) {
		t.Parallel()
		withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
			c.set(func() { c.errorPage = 400 })
			f.live(t, a, gptModel, 3*time.Minute, 20*time.Second)
			c.set(func() { c.errorPage = 0 })
			if got := f.live(t, a, gptModel, 3*time.Minute, 20*time.Second); got.served != got.wanted {
				t.Fatalf("%+v", got)
			}
		})
	})
	t.Run("an earlier one's answer", func(t *testing.T) {
		t.Parallel()
		withProven(t, func(t *testing.T, _ *strictChatGPT, f *lab, a *slot) {
			e, now := a.quota.codex(), momentOf(time.Now())
			good := codexWords{credits: extraOff, plan: "plus", readable: true, limits: map[string]limitWord{}, periods: map[string]int64{}}
			for _, w := range e.shown.Windows {
				good.limits[codexName(w)], good.periods[codexName(w)] = limitWord{w.Remaining, w.ResetAt}, w.PeriodMs
			}
			unsure := func() bool {
				_, done, _ := e.alone(now)
				defer done()
				_, again, ok := e.alone(now)
				if ok {
					again()
				}
				return !ok
			}
			e.over(e.generation, now.run-1000, false, now)
			e.hear(e.generation, 200, good, now.run-2000, now)
			if !unsure() {
				t.Fatal("an answer to an earlier request says nothing about what the later one met")
			}
			e.hear(e.generation, 200, good, now.run, now)
			if unsure() {
				t.Fatal("an answer to a later one does")
			}
		})
	})
	t.Run("for a while", func(t *testing.T) {
		t.Parallel()
		withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
			c.set(func() { c.cut = true })
			f.live(t, a, gptModel, 3*time.Minute, 20*time.Second)
			c.set(func() { c.cut = false })
			f.live(t, a, gptModel, 4*time.Minute, 20*time.Second)
			if got := f.live(t, a, gptModel, 5*time.Minute, 20*time.Second); got.served != got.wanted {
				t.Fatalf("not back after a break: %+v", got)
			}
		})
	})
	t.Run("somebody gives up", func(t *testing.T) {
		t.Parallel()
		withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
			for range 20 {
				c.set(func() { c.cut = true })
				f.send(t, a, gptModel)
				c.set(func() { c.cut = false })
				if got := f.live(t, a, gptModel, time.Minute, 20*time.Second); got.served != got.wanted {
					t.Fatalf("%+v", got)
				}
			}
		})
	})
}

// A page can show credits and use later than the answers do. It opens nothing
// as long as it shows more room than they did.
func TestAPageThatIsBehind(t *testing.T) {
	t.Run("and an answer without figures", func(t *testing.T) {
		t.Parallel()
		bubble(t, func(t *testing.T) {
			c := newStrictChatGPT()
			f, a := chatSlot(t, c, 1000*time.Hour)
			f.work(t, a, 70*time.Minute, time.Minute)
			c.set(func() {
				c.behind, c.credits, c.session = 10*time.Minute, true, 100
				c.headers = func(h http.Header) { h.Del("X-Codex-Primary-Used-Percent"); h.Del("X-Codex-Secondary-Used-Percent") }
			})
			f.live(t, a, gptModel, 25*time.Minute, 20*time.Second)
			if c.paid > 1 {
				t.Fatalf("%d requests paid", c.paid)
			}
		})
	})
	bubble(t, func(t *testing.T) {
		c := newStrictChatGPT()
		f, a := chatSlot(t, c, 1000*time.Hour)
		f.work(t, a, 70*time.Minute, time.Minute)
		c.set(func() { c.behind, c.credits, c.session = 10*time.Minute, true, 100 })
		f.live(t, a, gptModel, 25*time.Minute, 20*time.Second)
		if c.paid > 1 {
			t.Fatalf("%d requests paid", c.paid)
		}
		c.set(func() { c.behind, c.credits, c.session = 0, false, 5 })
		if got := f.live(t, a, gptModel, 45*time.Minute, 20*time.Second); got.served < 20 {
			t.Fatalf("never came back: %+v", got)
		}
	})
}

// Only what the page has confirmed counts, from the first answer to the last.
func TestAProofDoesNotRipen(t *testing.T) {
	for _, silent := range []bool{false, true} {
		t.Run(fmt.Sprint("silent=", silent), func(t *testing.T) {
			t.Parallel()
			bubble(t, func(t *testing.T) {
				c := newStrictChatGPT()
				f, a := chatSlot(t, c, 1000*time.Hour)
				f.work(t, a, 10*time.Minute, 20*time.Second)
				if silent {
					c.set(func() { c.trouble = withStatus(500) })
				}
				f.live(t, a, gptModel, 2*time.Hour, 0)
				if f.word() != "learning" {
					t.Fatal(f.word())
				}
			})
		})
	}
}

// A used-up plan is no reason to doubt what the account has shown.
func TestAUsedUpPlanKeepsTheProof(t *testing.T) {
	withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
		c.set(func() { c.trouble, c.session = nil, 100 })
		f.live(t, a, gptModel, 10*time.Minute, 20*time.Second)
		if f.word() != "proven" {
			t.Fatal(f.word())
		}
	})
}

// Two keys of one subscription, each with requests of its own.
func TestTwoKeysOfOneChatGPTSubscription(t *testing.T) {
	bubble(t, func(t *testing.T) {
		c := newStrictChatGPT()
		f, a := chatSlot(t, c, 1000*time.Hour)
		b := &slot{vault: a.vault, transport: a.transport, account: a.account, watchTimes: a.watchTimes}
		b.Account, a.Shared, b.Shared = "two", true, true
		if _, err := b.swap(t.Context(), "empty", credential{Access: "test", Refresh: "test", Subject: "test", Issued: time.Now(), Expires: time.Now().Add(1000 * time.Hour)}, signIn); err != nil {
			t.Fatal(err)
		}
		f.slots["two"], f.order = b, append(f.order, "two")
		f.linkQuotas()
		if err := f.enableSnapshot("1"); err != nil {
			t.Fatal(err)
		}
		f.work(t, a, 70*time.Minute, time.Minute)
		c.set(func() { c.trouble = withStatus(500) })
		f.live(t, a, gptModel, 10*time.Minute, time.Minute)
		if a.quota.codex() != b.quota.codex() || !a.quota.codex().serves(momentOf(time.Now())) || f.answers(time.Now()) == "v1" {
			t.Fatal("the keys do not share what is known")
		}
		// One hears of credits, and neither sends any more.
		c.set(func() { c.credits = true })
		f.send(t, b, gptModel)
		posts := c.posts
		f.send(t, a, gptModel)
		f.send(t, b, gptModel)
		if c.posts != posts {
			t.Fatal("the other key went on")
		}
		// The page says no and an answer yes: nobody can tell. A new sign-in with
		// one key ends the proof, with both also that.
		e := a.quota.codex()
		e.mu.Lock()
		e.credits.is = spendUnclear
		e.mu.Unlock()
		c.set(func() { c.credits, c.trouble = false, nil })
		chatSignIn(t, a, 1000*time.Hour)
		if !e.maySpend() || e.word() != "learning" {
			t.Fatal("one new sign-in", e.maySpend(), e.word())
		}
		f.live(t, a, gptModel, 2*time.Minute, 0)
		chatSignIn(t, b, 1000*time.Hour)
		if e.maySpend() {
			t.Fatal("out for good, although both keys signed in anew")
		}
	})
}

// A later question has its answer already, and a machine that slept has not
// stopped the time.
func TestWhatIsOlderChangesNothing(t *testing.T) {
	withProven(t, func(t *testing.T, c *strictChatGPT, f *lab, a *slot) {
		e := a.quota.codex()
		now := time.Now()
		e.mu.Lock()
		stale := e.shown
		stale.Windows, stale.ObservedAt = nil, now.UnixMilli()
		plan, asked, generation := e.page, e.pageAsked-1, e.generation
		plan.plan = "team"
		e.mu.Unlock()
		e.looked(stale, usageAnswer{status: 200, page: plan}, generation, asked, now, now)
		at := momentOf(now)
		if e.word() != "proven" || !e.serves(at) {
			t.Fatal("an older answer of the page counts")
		}
		if _, done, ok := e.alone(moment{at.wall + codexWordMs + 1, at.run}); !ok {
			t.Fatal("nobody may go")
		} else if _, _, ok := e.alone(moment{at.wall + codexWordMs + 1, at.run}); ok {
			t.Fatal("two went after a sleep of ten minutes")
		} else {
			done()
		}
		if e.serves(moment{at.wall + codexServesMs + 1, at.run}) {
			t.Fatal("serves for more than a day, most of it asleep")
		}
	})
}
