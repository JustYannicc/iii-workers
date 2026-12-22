package main

import (
	"cmp"
	"context"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"slices"
	"sync/atomic"
	"time"
)

type restriction struct {
	Organization string `json:"organization"`
	Workspace    string `json:"workspace"`
	Project      string `json:"project"`
	Product      string `json:"product"`
	Group        string `json:"group"`
	ExpiresAt    int64  `json:"expiresAt"`
}
type model struct {
	Model       string          `json:"model"`
	Aliases     []string        `json:"aliases"`
	Restriction json.RawMessage `json:"restriction"`
}
type account struct {
	Inactive   bool            `json:"inactive,omitempty"`
	Service    bool            `json:"service,omitempty"`
	Metered    json.RawMessage `json:"metered,omitempty"`
	Account    string          `json:"account"`
	Provider   string          `json:"provider"`
	Models     []model         `json:"models"`
	Bucket     string          `json:"bucket"`
	Shared     bool            `json:"shared"`
	MaxStreams int             `json:"maxStreams"`
}
type slot struct {
	quota *quotaMember
	meter meteredProvider
	clock *readingClock
	account
	gate      activity
	usage     usagePause // guarded by gate.mu, even without snapshots
	pending   atomic.Pointer[login]
	vault     *vault
	transport http.RoundTripper
	reading   reading
	// Ordinary backoff after a refused drain, shortened for live requests.
	claimAfter time.Time
	// The record version whose refresh claim the gateway last refused to
	// drain. Any write gives the record a new version, so this stops matching
	// once a refresh commits or the slot signs in again. Kept in memory only.
	refused string
	// The record version whose refresh claim last failed for another reason
	// than a refused drain. Kept in memory only, like refused.
	failed string
	// A lost write reply needs an exact match on a later vault read.
	// The sealed replacement stays on this slot, outside the quota group.
	unconfirmedReplacement atomic.Pointer[pendingReplacement]
	rotations              *rotations
	// Requests in flight and the watch over them (watch.go).
	flight     flight
	watchTimes watchTimes
	report     io.Writer
}
type window struct {
	TimeZone   string `json:"timeZone,omitempty"`
	Cadence    string `json:"cadence"`
	Bucket     string `json:"bucket"`
	Unit       string `json:"unit"`
	Kind       string `json:"kind"`
	Limit      int    `json:"limit"`
	Remaining  int    `json:"remaining"`
	ObservedAt int64  `json:"observedAt"`
	ResetAt    int64  `json:"resetAt"`
	PeriodMs   int64  `json:"periodMs"`
	Shared     bool   `json:"shared"`
}
type reading struct {
	version string
	paused  bool
	denied  bool
	empty   bool
	retired bool
	// The credential serves, but its refresh claim was refused a drain.
	notRotated bool
	Connected  bool     `json:"connected"`
	Healthy    bool     `json:"healthy"`
	ObservedAt int64    `json:"observedAt"`
	Windows    []window `json:"windows"`
}
type route struct {
	Inactive   bool   `json:"inactive"`
	QuotaScope string `json:"quotaScope,omitempty"`
	model
	reading
	Provider   string `json:"provider"`
	Account    string `json:"account"`
	Billing    string `json:"billing"`
	MaxStreams int    `json:"maxStreams"`
}

func (a *slot) probe(ctx context.Context) reading {
	ok, rotating := a.gate.enterOr(ctx, false)
	if !ok {
		return a.whileRotating(ctx, rotating)
	}
	defer a.gate.leave()
	if a.Inactive || !a.supported() {
		return reading{Windows: []window{}}
	}
	version, c, err := a.current(ctx, true)
	if err != nil {
		a.reading = reading{empty: vacant(version), retired: retired(version), Windows: []window{}}
		if ctx.Err() == nil || a.reading.empty {
			a.remember(a.reading)
		}
		return a.reading
	}
	if a.meter != nil {
		a.reading = a.serviceReading(ctx, version, c)
		if ctx.Err() == nil || a.reading.Healthy {
			a.remember(a.reading)
		}
		return a.reading
	}
	return a.look(ctx, version, c)
}

// look reuses the slot's reading of this record while it is young and fresh,
// else reads the provider again. It needs the gate held.
func (a *slot) look(ctx context.Context, version string, c credential) reading {
	held := a.refused != "" && a.refused == version
	now := time.Now().UnixMilli()
	if version == a.reading.version && now-a.reading.ObservedAt < reuseMs && a.reading.fresh(now) {
		a.reading.notRotated = held
		return a.reading
	}
	// Only an independent fill can restore fallback. A rotation read
	// starting during this call marks it stale even if it finishes first.
	a.gate.mu.Lock()
	a.gate.fallbackStale = len(a.gate.reads) != 0
	order := a.beginLocked()
	a.gate.mu.Unlock()
	a.reading = a.observeActive(ctx, version, c, held, order)
	// A detached rotation can finish after its caller left. An aborted
	// follow-up is no evidence against the rotation's provider answer.
	if ctx.Err() == nil || a.reading.Healthy || !a.reading.Connected {
		a.rememberDuring(a.reading, nil, order)
	}
	return a.reading
}

// A failed claim can stop a rotation from displaying a side read.
// Publish active quota independently while its credential is still current.
// Scheduled observations call observe and can only veto.
func (a *slot) observeActive(ctx context.Context, version string, c credential, held bool, order observationOrder) reading {
	r := a.observe(ctx, version, c, held)
	if a.quota != nil {
		a.quota.publish(order.active, r)
	}
	return r
}

// observe never writes admission state. A probe may call it while a
// refresh holds the gate (pending.go). Provider pauses cover every usage GET.
func (a *slot) observe(ctx context.Context, version string, c credential, held bool) reading {
	r := reading{version: version, Connected: true, notRotated: held, Windows: []window{}}
	if a.usagePaused() {
		r.paused = true
		return r
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	endpoint := "https://chatgpt.com/backend-api/wham/usage"
	if a.Provider == "claude" {
		endpoint = "https://api.anthropic.com/api/oauth/usage"
	}
	req, _ := http.NewRequestWithContext(ctx, "GET", endpoint, nil)
	req.Header.Set("Authorization", "Bearer "+c.Access)
	req.Header.Set("Cache-Control", "no-cache")
	if a.Provider == "codex" {
		req.Header.Set("ChatGPT-Account-Id", c.Subject)
	} else {
		req.Header.Set("Anthropic-Beta", "oauth-2025-04-20")
	}
	res, err := a.transport.RoundTrip(req)
	if err != nil {
		return r
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK || res.Header.Get("Retry-After") != "" {
		a.deferObservation(res.Header.Get("Retry-After"), res.StatusCode)
	}
	r.denied = res.StatusCode == 403
	if res.StatusCode == 401 || res.StatusCode == 403 {
		r.Connected = false
	}
	if res.StatusCode != 200 || res.Header.Get("Age") != "" && res.Header.Get("Age") != "0" {
		return r
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return r
	}
	now := time.Now().UnixMilli()
	if date := res.Header.Get("Date"); date != "" {
		at, err := http.ParseTime(date)
		if err != nil || now-at.UnixMilli() > 15000 || at.UnixMilli() > now+5000 {
			return r
		}
	}
	windows := a.windows(data, now)
	if len(windows) > 0 {
		r.Windows = windows
		r.ObservedAt = now
		r.Healthy = true
		a.usageSucceeded()
	}
	return r
}

const quotaAgeMs = 60000

// Exhaustion is a valid observation. Only admission requires spare capacity.
func (r reading) fresh(now int64) bool {
	if !r.Healthy || !r.Connected || len(r.Windows) == 0 || now-r.ObservedAt > quotaAgeMs || now < r.ObservedAt {
		return false
	}
	for _, w := range r.Windows {
		if w.ResetAt <= now || w.Remaining < 0 {
			return false
		}
	}
	return true
}

type readingClock struct {
	now func() time.Time
}

func (c *readingClock) time() time.Time {
	if c != nil && c.now != nil {
		return c.now()
	}
	return time.Now()
}

// Admission must not refresh the activation or change the cached observation.
// Only Gemini's configured ceilings can be reconstructed without a new probe.
func (a *slot) admissionReading(at time.Time) reading {
	r := a.reading
	api, local := a.meter.(*geminiAPI)
	if !local || !slices.ContainsFunc(r.Windows, func(w window) bool { return w.ResetAt <= at.UnixMilli() }) {
		return r
	}
	// Never replace a missing, depleted or otherwise different set of limits.
	if slices.Equal(r.Windows, api.Windows(a.Bucket, time.UnixMilli(r.ObservedAt))) {
		r.Windows = api.Windows(a.Bucket, at)
	}
	return r
}

func (r reading) usable() bool {
	return r.usableAt(time.Now().UnixMilli())
}

func (r reading) usableAt(now int64) bool {
	return r.fresh(now) && !slices.ContainsFunc(r.Windows, func(w window) bool { return w.Remaining <= 0 })
}

func (a *slot) windows(data []byte, now int64) []window {
	var result []window
	add := func(name string, percent *float64, period, reset int64) bool {
		if percent == nil || *percent < 0 || *percent > 100 || period <= 0 || period > 31*86400000 || reset <= now || reset-now > period+60000 {
			return false
		}
		result = append(result, window{Cadence: "fixed", Bucket: a.Bucket + "-" + name, Unit: "basis_points", Kind: "quota", Limit: 10000, Remaining: 10000 - int(math.Ceil(*percent*100)), PeriodMs: period, ResetAt: reset, ObservedAt: now, Shared: a.Shared})
		return true
	}
	switch a.Provider {
	case "codex":
		type limit struct {
			Used    *float64 `json:"used_percent"`
			Seconds int64    `json:"limit_window_seconds"`
			Reset   int64    `json:"reset_at"`
		}
		var body struct {
			Rate struct {
				Primary   limit `json:"primary_window"`
				Secondary limit `json:"secondary_window"`
				Reached   bool  `json:"limit_reached"`
				Allowed   *bool `json:"allowed"`
			} `json:"rate_limit"`
			Extra []json.RawMessage `json:"additional_rate_limits"`
		}
		if json.Unmarshal(data, &body) != nil || len(body.Extra) > 0 {
			return nil
		}
		for i, w := range []limit{body.Rate.Primary, body.Rate.Secondary} {
			if w.Seconds < 1 || w.Seconds > 31*86400 || w.Reset < 1 || w.Reset > 1e11 || !add([]string{"primary", "secondary"}[i], w.Used, w.Seconds*1000, w.Reset*1000) {
				return nil
			}
			if body.Rate.Reached || body.Rate.Allowed != nil && !*body.Rate.Allowed {
				result[i].Remaining = 0
			}
		}
	case "claude":
		var body map[string]json.RawMessage
		if json.Unmarshal(data, &body) != nil {
			return nil
		}
		for k, v := range body {
			if string(v) == "null" {
				continue
			}
			var duration time.Duration
			switch k {
			case "five_hour":
				duration = 5 * time.Hour
			case "seven_day", "seven_day_opus", "seven_day_sonnet", "seven_day_oauth_apps", "seven_day_cowork":
				duration = 7 * 24 * time.Hour
			case "extra_usage":
				var extra struct {
					Enabled bool `json:"is_enabled"`
				}
				if json.Unmarshal(v, &extra) != nil || extra.Enabled {
					return nil
				}
				continue
			default:
				return nil
			}
			var w struct {
				Used  *float64  `json:"utilization"`
				Reset time.Time `json:"resets_at"`
			}
			if json.Unmarshal(v, &w) != nil || w.Used == nil {
				return nil
			}
			// Match upstream's conservative handling of fraction and percent readings.
			if *w.Used <= 1 {
				*w.Used *= 100
			}
			if !add(k, w.Used, duration.Milliseconds(), w.Reset.UnixMilli()) {
				return nil
			}
		}
		if !slices.ContainsFunc(result, func(w window) bool { return w.PeriodMs == 18000000 }) || !slices.ContainsFunc(result, func(w window) bool { return w.Bucket == a.Bucket+"-seven_day" }) {
			return nil
		}
		slices.SortFunc(result, func(a, b window) int { return cmp.Compare(a.Bucket, b.Bucket) })
	}
	return result
}

// A slot still probing after this reads as not connected for this inventory,
// and so do its shared-bucket peers' quota. A probe that makes a refresh claim
// announces it first, and the inventory takes the rotation's reading instead
// of waiting (pending.go); the rotation goes on without the caller. A variable so tests can shorten it.
var inventoryBudget = 20 * time.Second

// Accounts sharing a grant must present one identical conservative snapshot.
func (p *pool) inventory(ctx context.Context) []route {
	return p.inventoryWithin(ctx, inventoryBudget)
}

func (p *pool) inventoryWithin(ctx context.Context, budget time.Duration) []route {
	ctx, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	return p.collectInventory(ctx, (*slot).probe, ctx.Done())
}

type observeSlot func(*slot, context.Context) reading

// An inventory or capability snapshot stops at its budget, but must still
// include the unfinished slots in shared quota checks.
func (p *pool) collectInventory(ctx context.Context, probe observeSlot, stop <-chan struct{}) []route {
	results := make(chan route, len(p.slots))
	// A probe that makes a refresh claim announces its rotation here, and the
	// snapshot takes the rotation's reading instead of waiting for the claim.
	notices := make(chan announced, len(p.slots))
	probing := context.WithValue(ctx, claimant{}, (chan<- announced)(notices))
	for _, a := range p.slots {
		go func() {
			r := probe(a, probing)
			if stop != nil && ctx.Err() != nil {
				return
			}
			// Each probe owns one buffered send, even if the caller has left.
			results <- route{reading: r, Account: a.Account}
		}()
	}
	snapshot := p.clock.time()
	observed := make(map[string]reading, len(p.slots))
	notice := func(n announced) {
		if _, seen := observed[n.account]; !seen {
			observed[n.account] = n.reading
		}
	}
collect:
	for len(observed) < len(p.slots) {
		select {
		case got := <-results:
			observed[got.Account] = got.reading
		case n := <-notices:
			notice(n)
		case <-stop:
			// A completed observation can already be queued when both cases are ready.
			for range len(results) {
				got := <-results
				observed[got.Account] = got.reading
			}
			for range len(notices) {
				notice(<-notices)
			}
			break collect
		}
	}
	return p.routes(observed, snapshot)
}

func (p *pool) routes(observed map[string]reading, snapshot time.Time) []route {
	routes := make([]route, 0, len(p.slots))
	for _, a := range p.slots {
		r := observed[a.Account]
		for _, m := range a.Models {
			row := a.project(m, r, snapshot)
			routes = append(routes, row)
		}
	}
	slices.SortFunc(routes, func(a, b route) int { return cmp.Compare(a.Account, b.Account) })
	original := slices.Clone(routes)
	for i := range routes {
		r := &routes[i]
		a := p.slots[r.Account]
		if !a.Shared || !r.Healthy || a.meter != nil {
			continue
		}
		r.Windows = slices.Clone(r.Windows)
		for _, other := range original {
			if other.retired || other.Provider != a.Provider || p.slots[other.Account].Bucket != a.Bucket {
				continue
			}
			if !other.Healthy || len(r.Windows) != len(other.Windows) {
				r.Healthy = false
				break
			}
			for j, w := range other.Windows {
				own := &r.Windows[j]
				if !sameWindow(*own, w) {
					r.Healthy = false
					break
				}
				own.Remaining = min(own.Remaining, w.Remaining)
				own.ObservedAt = min(own.ObservedAt, w.ObservedAt)
			}
		}
		if !r.Healthy {
			r.Windows = []window{}
		}
	}
	return routes
}

func (a *slot) supported() bool {
	return a.meter != nil || a.Provider == "codex" || a.Provider == "claude"
}

type capability struct {
	Provider string `json:"provider"`
	Account  string `json:"account"`
	Method   string `json:"method"`
	Status   string `json:"status"`
}

func (p *pool) capabilities(ctx context.Context) []capability {
	return p.observeCapabilities(ctx, (*slot).probe)
}

func (p *pool) observeCapabilities(ctx context.Context, probe observeSlot) []capability {
	// Leave time to deliver the other slots within a ten-second request.
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	rows := p.collectInventory(ctx, probe, ctx.Done())
	return p.describe(rows, p.clock.time().UnixMilli())
}

func (p *pool) describe(rows []route, now int64) []capability {
	var caps []capability
	for _, r := range rows {
		if len(caps) > 0 && caps[len(caps)-1].Account == r.Account {
			continue
		}
		c := capability{r.Provider, r.Account, "loopback", "connected"}
		if p.slots[r.Account].meter != nil {
			c.Method = "service"
		}
		switch {
		case r.Inactive:
			c.Method = "unavailable"
			c.Status = "inactive"
		case !p.slots[r.Account].supported():
			c.Method = "unavailable"
			c.Status = "unsupported"
		case r.denied:
			c.Status = "missing_permission"
		case r.retired:
			c.Status = "admin_disconnected"
		case r.empty:
			c.Status = "disconnected"
		case !r.Connected:
			c.Method = "unavailable"
			c.Status = "unavailable"
		case !r.Healthy || now != 0 && !r.fresh(now):
			c.Status = "unknown_quota"
		case r.notRotated:
			// Only in place of connected: a fresh reading on the old credential,
			// which the gateway routes to and Watch counts as connected.
			c.Status = "not_rotated"
		}
		caps = append(caps, c)
	}
	return caps
}

// Every inventory row passes here. The gateway decodes windows as a list and
// refuses the whole inventory over a null, so a row never carries one.
func (a *slot) project(m model, r reading, at time.Time) route {
	row := route{model: m, reading: r, Inactive: a.Inactive, Provider: a.Provider, Account: a.Account, Billing: "quota", MaxStreams: a.MaxStreams}
	if a.meter != nil {
		row.Windows = a.meter.Windows(a.Bucket, at)
		row.QuotaScope = a.Bucket
		row.Billing = "metered"
	}
	if row.Windows == nil {
		row.Windows = []window{}
	}
	return row
}

// Recovery needs the configured ceilings even when no key is available.
// Take one time for the entire inventory so all slots agree across resets.
func (p *pool) accounting() []route {
	at := p.clock.time()
	rows := []route{}
	for _, a := range p.slots {
		if a.meter == nil {
			continue
		}
		for _, m := range a.Models {
			rows = append(rows, a.project(m, reading{}, at))
		}
	}
	slices.SortFunc(rows, func(a, b route) int { return cmp.Compare(a.Account, b.Account) })
	return rows
}
