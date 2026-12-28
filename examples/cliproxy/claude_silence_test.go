package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

// One made-up Claude subscription, as public reports describe the real one: its
// usage page answers about 30 questions an hour, then refuses for hours and
// says "retry-after: 0", while every answer to a request carries the limits.
type strictClaude struct {
	mu sync.Mutex
	// Questions to the page, and since when and until when it refuses.
	asked    []time.Time
	refusing time.Time
	// What is used, in percent, and when it ends. A zero time is no period yet.
	session, week, fable    float64
	sessionEnd, weekEnd     time.Time
	noSession, showsFable   bool
	cost                    float64
	extra                   bool   // extra usage is switched on
	pageHidesExtra          bool   // the page says that it is off all the same
	overage                 string // what answers say about it, "-" for nothing
	silentAnswers           bool   // answers carry no limits at all
	status                  int    // answer every request with this
	pageStatus              int    // answer every question with this
	oddOnce                 string // answer one question with this, or this status, then refuse
	oddAlways               string // answer every question with this
	extraField              string // what the page has instead of its word on extra usage, "-" for nothing
	listsApps               bool   // the page lists a week that no answer names
	tokens                  int
	posts, paid, sentEmpty  int
	pageHeaders, sentHeader []string
}

func newStrictClaude() *strictClaude {
	return &strictClaude{weekEnd: time.Now().Add(100 * time.Hour).Truncate(time.Minute), cost: 0.05}
}

// Called with the lock held.
func (c *strictClaude) roll(now time.Time) {
	if !c.sessionEnd.IsZero() && !now.Before(c.sessionEnd) {
		c.session, c.sessionEnd = 0, time.Time{}
	}
	for !now.Before(c.weekEnd) {
		c.week, c.fable = 0, 0
		c.weekEnd = c.weekEnd.Add(7 * 24 * time.Hour)
	}
}

func (c *strictClaude) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	c.roll(now)
	w.Header().Set("Content-Type", "application/json")
	switch r.URL.Path {
	case "/api/oauth/usage":
		c.page(w, now)
	case "/v1/messages":
		c.answer(w, r, now)
	case "/v1/oauth/token":
		c.tokens++
		fmt.Fprintf(w, `{"access_token":"access-%d","refresh_token":"refresh-%[1]d","expires_in":7200,"account":{"uuid":"test"},"organization":{"uuid":"org"}}`, c.tokens)
	case "/api/oauth/profile", "/api/oauth/claude_cli/roles":
		io.WriteString(w, `{"account":{"uuid":"test"},"organization":{"uuid":"org"}}`)
	default:
		w.WriteHeader(404)
	}
}

func (c *strictClaude) page(w http.ResponseWriter, now time.Time) {
	c.asked = append(c.asked, now)
	recent := 0
	for _, at := range c.asked {
		if now.Sub(at) < time.Hour {
			recent++
		}
	}
	if recent > 30 {
		c.refusing = now.Add(6 * time.Hour)
	}
	if now.Before(c.refusing) {
		w.Header().Set("Retry-After", "0")
		w.WriteHeader(429)
		io.WriteString(w, `{"error":{"type":"rate_limit_error","message":"Rate limited. Please try again later."}}`)
		return
	}
	if odd := c.oddOnce; odd != "" {
		c.oddOnce, c.refusing = "", now.Add(24*time.Hour)
		if status, err := strconv.Atoi(odd); err == nil {
			w.WriteHeader(status)
			return
		}
		io.WriteString(w, odd)
		return
	}
	if c.oddAlways != "" {
		io.WriteString(w, c.oddAlways)
		return
	}
	if c.pageStatus != 0 {
		w.WriteHeader(c.pageStatus)
		return
	}
	limit := func(used float64, end time.Time) string {
		date := "null"
		if !end.IsZero() {
			date = strconv.Quote(stamp(end))
		}
		return fmt.Sprintf(`{"utilization":%v,"resets_at":%s}`, min(100, math.Floor(used)), date)
	}
	session, fable := limit(c.session, c.sessionEnd), "null"
	if c.noSession {
		session = "null"
	}
	if c.showsFable {
		fable = limit(c.fable, c.weekEnd)
	}
	apps := "null"
	if c.listsApps {
		apps = limit(3, c.weekEnd)
	}
	word := fmt.Sprintf(`,"extra_usage":{"is_enabled":%t}`, c.extra && !c.pageHidesExtra)
	if c.extraField == "-" {
		word = ""
	} else if c.extraField != "" {
		word = `,"extra_usage":` + c.extraField
	}
	fmt.Fprintf(w, `{"five_hour":%s,"seven_day":%s,"seven_day_fable":%s,"seven_day_oauth_apps":%s%s}`,
		session, limit(c.week, c.weekEnd), fable, apps, word)
}

func (c *strictClaude) answer(w http.ResponseWriter, r *http.Request, now time.Time) {
	var body struct {
		Model string `json:"model"`
	}
	json.NewDecoder(r.Body).Decode(&body)
	c.posts++
	if c.status != 0 {
		w.WriteHeader(c.status)
		io.WriteString(w, `{"error":{"type":"some_error","message":"no"}}`)
		return
	}
	isFable := strings.Contains(body.Model, "fable")
	empty := !c.noSession && c.session >= 100 || c.week >= 100 || isFable && c.showsFable && c.fable >= 100
	if !c.noSession && c.sessionEnd.IsZero() {
		c.sessionEnd = now.Add(5 * time.Hour).Truncate(10 * time.Minute)
	}
	if !c.silentAnswers {
		c.limits(w.Header(), isFable, empty)
	}
	if empty {
		c.sentEmpty++
		if !c.extra {
			w.Header().Set("Retry-After", "600")
			w.WriteHeader(429)
			io.WriteString(w, `{"error":{"type":"rate_limit_error","message":"This request would exceed your account's rate limit."}}`)
			return
		}
		c.paid++
	}
	// The limits above are from before this request.
	c.session, c.week = c.session+c.cost, c.week+c.cost/10
	if isFable {
		c.fable += c.cost / 5
	}
	io.WriteString(w, `{"id":"msg","type":"message","role":"assistant","content":[{"type":"text","text":"hello"}]}`)
}

func (c *strictClaude) limits(h http.Header, isFable, empty bool) {
	set := func(name, value string) { h.Set("Anthropic-Ratelimit-Unified-"+name, value) }
	one := func(name string, used float64, end time.Time) {
		status := "allowed"
		if used >= 100 {
			status = "rejected"
		}
		set(name+"-Utilization", strconv.FormatFloat(math.Floor(used)/100, 'f', -1, 64))
		set(name+"-Reset", strconv.FormatInt(end.Unix(), 10))
		set(name+"-Status", status)
	}
	if !c.noSession {
		one("5h", c.session, c.sessionEnd)
	}
	one("7d", c.week, c.weekEnd)
	if isFable && c.showsFable {
		one("7d_oi", c.fable, c.weekEnd)
	}
	switch {
	case c.overage == "-":
	case c.overage != "":
		set("Overage-Status", c.overage)
	case c.extra:
		set("Overage-Status", "allowed")
		set("Overage-In-Use", strconv.FormatBool(empty))
	default:
		set("Overage-Status", "rejected")
		set("Overage-Disabled-Reason", "org_level_disabled")
	}
	status := "allowed"
	if empty && !c.extra {
		status = "rejected"
	}
	set("Status", status)
}

func (c *strictClaude) questions(since time.Time) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	n := 0
	for _, at := range c.asked {
		if !at.Before(since) {
			n++
		}
	}
	return n
}

func (c *strictClaude) set(change func()) {
	c.mu.Lock()
	defer c.mu.Unlock()
	change()
}

func (c *strictClaude) refuseFor(d time.Duration) {
	c.set(func() { c.refusing = time.Now().Add(d) })
}

// The executor's usage manager starts a lasting goroutine on its first served
// request. Start it outside the bubbles, once.
var warmExecutor sync.Once

func bubble(t *testing.T, run func(*testing.T)) {
	t.Helper()
	warmExecutor.Do(func() {
		warm, _ := ordinaryPool(t, false, "one")
		warm.slots["one"].probe(t.Context())
		if ordinaryPost(t, warm, "one").Code != 200 {
			t.Fatal("warm-up request was not served")
		}
	})
	synctest.Test(t, func(t *testing.T) {
		// Let the watch over the last request finish.
		defer time.Sleep(15 * time.Second)
		run(t)
	})
}

// strictSlot signs one account in at a made-up Claude, with the pace of a real
// pool. The account serves once the first inventory has read it.
func strictSlot(t *testing.T, c *strictClaude, lasts time.Duration) (*lab, *slot) {
	t.Helper()
	f, a := quotaSlot(t, "claude", c.ServeHTTP)
	usualPace(a)
	// Claims of a renewal go through the patient client.
	a.vault.patient.Transport = a.vault.client.Transport
	signInFor(t, a, lasts)
	a.MaxStreams = 3
	a.watchTimes = defaultWatch
	a.Models = nil
	for _, name := range []string{sonnetModel, opusModel, fableModel} {
		a.Models = append(a.Models, model{Model: name, Aliases: []string{}, Restriction: json.RawMessage("null")})
	}
	if err := f.enableSnapshot("1"); err != nil {
		t.Fatal(err)
	}
	return f, a
}

func signInFor(t *testing.T, a *slot, lasts time.Duration) {
	t.Helper()
	version, _, err := a.read(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.swap(t.Context(), version, credential{Access: "test", Refresh: "test", Subject: "test", Organization: "org", Issued: time.Now(), Expires: time.Now().Add(lasts)}, signIn); err != nil {
		t.Fatal(err)
	}
}

func (f *lab) send(t *testing.T, a *slot, name string, proof ...string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequestWithContext(t.Context(), "POST", "/v1/messages", strings.NewReader(fmt.Sprintf(`{"model":%q,"max_tokens":32,"messages":[{"role":"user","content":"test"}]}`, name)))
	r.Header.Set("Authorization", "Bearer "+f.key)
	r.Header.Set("X-Pool-Model", name)
	r.Header.Set("X-Pool-Provider", a.Provider)
	r.Header.Set("X-Pool-Account", a.Account)
	for _, p := range proof {
		r.Header.Set(fallbackHeader, p)
	}
	w := httptest.NewRecorder()
	f.ServeHTTP(w, r)
	return w
}

func withStrict(t *testing.T, run func(*testing.T, *strictClaude, *lab, *slot)) {
	t.Helper()
	bubble(t, func(t *testing.T) {
		c := newStrictClaude()
		c.session, c.sessionEnd, c.week = 40, time.Now().Add(3*time.Hour).Truncate(10*time.Minute), 20
		// These tests jump ahead, so its sign-in has to last.
		f, a := strictSlot(t, c, 1000*time.Hour)
		run(t, c, f, a)
	})
}

// row is what the writer gets for a model, as it asks before every request.
func (f *lab) row(t *testing.T, name string) route {
	t.Helper()
	for _, r := range f.inventory(t.Context()) {
		if r.Model == name {
			return r
		}
	}
	t.Fatal("no row for", name)
	return route{}
}

func serves(r route, now time.Time) bool {
	return r.Healthy && r.usableAt(now.UnixMilli())
}

func left(r reading, name string) int {
	for _, w := range r.Windows {
		if strings.HasSuffix(w.Bucket, "-"+name) {
			return w.Remaining
		}
	}
	return -1
}

// live runs the pool for a while: the writer's inventory once a minute, the
// observer and its snapshot, and a request every so often if the row allows it.
// It returns how many requests were wanted, served, and refused by Claude, and
// for how many captures the account had no fresh balance.
// One that meets a renewal never leaves, and another account may have it.
type lived struct{ wanted, served, refused, renewing, blind, captures int }

func (f *lab) live(t *testing.T, a *slot, name string, long, every time.Duration) (n lived) {
	t.Helper()
	ctx, stop := context.WithCancel(t.Context())
	go f.observeUsage(ctx)
	defer func() { stop(); synctest.Wait() }()
	begin := time.Now()
	for second := time.Duration(0); second < long; second += time.Second {
		if second%time.Minute == 35*time.Second {
			f.inventory(ctx)
		}
		if every > 0 && second%every == 0 {
			n.wanted++
			if serves(f.row(t, name), time.Now()) {
				w := f.send(t, a, name)
				switch {
				case w.Code == 200:
					n.served++
				case w.Code == 429:
					n.refused++
				case w.Header().Get(unsentHeader) == "1":
					n.renewing++
				}
			}
		}
		if second%time.Minute == time.Second && second > time.Minute {
			n.captures++
			got := getSnapshot(t, f.pool)
			now := time.Now().UnixMilli()
			at := got.Capabilities[0].ObservedAt
			if got.Capabilities[0].Status != "connected" || now-at >= 60000 || len(got.Inventory[0].Windows) == 0 || now-got.Inventory[0].Windows[0].ObservedAt >= 60000 {
				n.blind++
			}
		}
		time.Sleep(time.Until(begin.Add(second + time.Second)))
	}
	return n
}

// The outcome itself. Each pool lives through two ends of its five hours and
// several renewals of its sign-in.
func TestClaudeServesAllDayWhileItsPageRefuses(t *testing.T) {
	for name, tc := range map[string]struct {
		change func(*strictClaude)
		every  time.Duration
		// Silent from minute five on, or just strict about the count.
		silent bool
	}{
		"strict page, busy":              {func(*strictClaude) {}, 20 * time.Second, false},
		"strict page, idle":              {func(*strictClaude) {}, 0, false},
		"silent page, busy":              {func(*strictClaude) {}, 20 * time.Second, true},
		"silent page, now and then":      {func(*strictClaude) {}, 13 * time.Minute, true},
		"silent page, idle":              {func(*strictClaude) {}, 0, true},
		"silent page, no five hours":     {func(c *strictClaude) { c.noSession = true }, 20 * time.Second, true},
		"silent page, no word on extras": {func(c *strictClaude) { c.overage = "-" }, 20 * time.Second, true},
	} {
		t.Run(name, func(t *testing.T) {
			bubble(t, func(t *testing.T) {
				c := newStrictClaude()
				tc.change(c)
				f, a := strictSlot(t, c, 2*time.Hour)
				begin := time.Now()
				first := f.live(t, a, sonnetModel, 5*time.Minute, tc.every)
				if tc.silent {
					c.refuseFor(24 * time.Hour)
				}
				got := f.live(t, a, sonnetModel, 12*time.Hour, tc.every)
				t.Logf("%+v, %d questions, %d renewals", got, c.questions(begin), c.tokens)
				if got.served+got.renewing != got.wanted || got.renewing > c.tokens || first.served != first.wanted || got.refused != 0 {
					t.Errorf("served %d of %d requests, %d met a renewal", got.served, got.wanted, got.renewing)
				}
				if got.blind != 0 || got.captures < 700 {
					t.Errorf("%d of %d captures had no balance", got.blind, got.captures)
				}
				if n := c.questions(begin); n > 12*2+4 || n < 2 {
					t.Errorf("asked the page %d times in twelve hours", n)
				}
				if c.tokens < 5 {
					t.Errorf("only %d renewals", c.tokens)
				}
				if row := f.row(t, sonnetModel); !serves(row, time.Now()) {
					t.Errorf("out at the end: %+v", row.reading)
				}
			})
		})
	}
}

// An empty limit is known from the answers alone. The one request that finds it
// empty is the only one Claude gets, and the account is back after its end.
func TestClaudeEmptyLimitWhileItsPageRefuses(t *testing.T) {
	bubble(t, func(t *testing.T) {
		c := newStrictClaude()
		c.cost = 0.4
		f, a := strictSlot(t, c, 2*time.Hour)
		f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
		c.refuseFor(24 * time.Hour)
		got := f.live(t, a, sonnetModel, 3*time.Hour, 20*time.Second)
		if c.session < 100 {
			t.Fatal("the five hours were to be used up")
		}
		if c.sentEmpty > 1 || got.served < 200 {
			t.Fatalf("%d requests to an empty account, %+v", c.sentEmpty, got)
		}
		end := c.sessionEnd
		c.set(func() { c.cost = 0 })
		got = f.live(t, a, sonnetModel, time.Until(end)-time.Second, 20*time.Second)
		if c.sentEmpty > 1 || got.served != 0 || got.blind != 0 {
			t.Fatalf("%d requests to an empty account, %+v", c.sentEmpty, got)
		}
		got = f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
		if c.sentEmpty > 1 || got.served < 11 || got.served == got.wanted || got.blind != 0 {
			t.Fatalf("around the end: %d requests to an empty account, %+v", c.sentEmpty, got)
		}
	})
}

// everythingSent notes what leaves for the provider, byte for byte.
func everythingSent(a *slot) func() []string {
	var mu sync.Mutex
	var sent []string
	inner := a.transport
	a.transport = transportFunc(func(r *http.Request) (*http.Response, error) {
		body := ""
		if r.Body != nil {
			raw, _ := io.ReadAll(r.Body)
			body = string(raw)
			r.Body = io.NopCloser(strings.NewReader(body))
		}
		var head strings.Builder
		r.Header.Write(&head)
		mu.Lock()
		sent = append(sent, r.Method+" "+r.URL.String()+"\n"+head.String()+"\n"+body)
		mu.Unlock()
		return inner.RoundTrip(r)
	})
	return func() []string {
		mu.Lock()
		defer mu.Unlock()
		return sent
	}
}

// What the pool knows of an account never shows in a request, and the question
// to the page is the one it always was.
func TestRequestsToClaudeStayTheSame(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		sent := everythingSent(a)
		f.row(t, sonnetModel)
		const question = "GET https://api.anthropic.com/api/oauth/usage\nAnthropic-Beta: oauth-2025-04-20\r\nAuthorization: Bearer test\r\nCache-Control: no-cache\r\n\n"
		if got := sent(); len(got) != 1 || got[0] != question {
			t.Fatalf("the question changed: %q", got)
		}
		send := func() []string {
			t.Helper()
			from := len(sent())
			for _, name := range []string{sonnetModel, opusModel, fableModel} {
				if !serves(f.row(t, name), time.Now()) || f.send(t, a, name).Code != 200 {
					t.Fatal("not served:", name)
				}
			}
			return slices.Clone(sent()[from:])
		}
		before := send()
		c.refuseFor(24 * time.Hour)
		time.Sleep(50 * time.Second)
		silent := send()
		c.set(func() { c.silentAnswers = true })
		time.Sleep(50 * time.Second)
		bare := send()
		// A renewal would change the token, so stay before it.
		if len(before) != 3 || !slices.Equal(before, silent) || !slices.Equal(before, bare) {
			t.Error("a request depends on what the pool knows")
		}
	})
}
