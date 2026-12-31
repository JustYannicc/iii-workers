package main

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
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
	// Its version is the only sealed record kept between reads. Guarded by
	// the gate, like useless.
	reading reading
	useless useless
	// When the gateway last answered for the record held here.
	confirmed time.Time
	found     atomic.Pointer[finding]
	// This process has once found every slot's record good by itself. Before
	// that, a store at its limit can't take a slot out quietly.
	proven atomic.Bool
	// Ordinary backoff after a refused drain, shortened for live requests.
	claimAfter time.Time
	// Renewals in a row that brought no decision, looks in a row that did not
	// reach the token host, and what the provider's other accounts know of it.
	tries    int
	looks    int
	renewals *renewals
	trouble  atomic.Pointer[trouble]
	// The record version that serves on though its last renewal did not
	// happen: the gateway refused to drain it, or the provider can't have
	// replaced it. Any write gives the record a new version, so this stops matching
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
	flight      flight
	watchTimes  watchTimes
	report      io.Writer
	usageNotice atomic.Bool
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

func (w window) empty() bool { return w.Remaining <= 0 }

// ResetAt uses zero internally for a provider window with no published reset.
// Keep that distinction visible to callers without putting a synthetic time
// on the wire.
func (w window) MarshalJSON() ([]byte, error) {
	type plainWindow window
	type encodedWindow struct {
		plainWindow
		ResetAt *int64 `json:"resetAt"`
	}
	var reset *int64
	if w.ResetAt != 0 {
		reset = &w.ResetAt
	}
	return json.Marshal(encodedWindow{plainWindow: plainWindow(w), ResetAt: reset})
}

type reading struct {
	// Set on what is known of a Claude account between two answers of its page
	// (claude_evidence.go): what was closed when it was put together, and
	// whether the account is out all the same and one request may try.
	shut    string
	trying  bool
	blocked usageBlocks
	version string
	paused  bool
	denied  bool
	empty   bool
	retired bool
	// Why the account has no working sign-in, in one of the fixed words of
	// trouble.go. Empty if it has one, or if this look brought no record.
	why string
	// The credential serves, but its refresh claim was refused a drain.
	notRotated bool
	// When a complete answer said that use beyond the plan is paid. Such an
	// account is out, and asking again at once would not change that.
	paidAt int64
	// When a complete answer kept the account closed: it showed no limit, did
	// not say whether there is a week, or left out one that is known to be empty.
	// Asking again for every request would only get the reads paused.
	closedAt   int64
	Connected  bool     `json:"connected"`
	Healthy    bool     `json:"healthy"`
	ObservedAt int64    `json:"observedAt"`
	Windows    []window `json:"windows"`
	// The provider said in so many words that this plan has no limit shorter
	// than a week. Never inferred from a window that is merely absent.
	NoSession bool `json:"noSession,omitempty"`
	// The provider said that no weekly limit covers all models, and named the
	// ones that cover single models. Every reading has to say so again.
	NoWeek bool `json:"noWeek,omitempty"`
}
type route struct {
	modelRefused bool
	Inactive     bool   `json:"inactive"`
	QuotaScope   string `json:"quotaScope,omitempty"`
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
		a.reading = reading{version: a.keeping(err), empty: vacant(version), retired: retired(version), Windows: []window{}}
		if record, ok := errors.AsType[unusable](err); ok {
			a.reading.why = record.why
		} else if a.reading.empty {
			// A service slot awaits its activation.
			a.reading.why = neverSignedIn
		}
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
	if version == a.reading.version && a.reading.reusable(now) && !a.quota.outrun(a.reading) {
		a.reading.notRotated = held
		return a.reading
	}
	// Only an independent fill can restore fallback. A rotation read
	// starting during this call marks it stale even if it finishes first.
	a.gate.mu.Lock()
	a.gate.fallbackStale = len(a.gate.reads) != 0
	order := a.beginLocked()
	a.gate.mu.Unlock()
	asking := ctx
	if a.quota.evidence() == nil {
		// The look goes on without its caller, for whoever comes next.
		asking = context.WithoutCancel(ctx)
	}
	next := a.observeActive(asking, version, c, held, order)
	if a.outlasts(a.reading, next) {
		a.reading.notRotated = held
		return a.reading
	}
	if next.paused && a.reading.Healthy {
		// The reading that outlasted the last look is over. A capture has not
		// heard of that look yet.
		next.paused = false
	}
	a.reading = next
	// A detached rotation can finish after its caller left. An aborted
	// follow-up is no evidence against the rotation's provider answer.
	if asking.Err() == nil || a.reading.Healthy || !a.reading.Connected {
		a.rememberDuring(a.reading, nil, order)
	}
	return a.reading
}

// A failed claim can stop a rotation from displaying a side read.
// Publish active quota independently while its credential is still current.
// Scheduled observations call observe and can only veto.
func (a *slot) observeActive(ctx context.Context, version string, c credential, held bool, order observationOrder) reading {
	r := a.observe(ctx, version, c, held, order.active)
	if a.quota != nil && !r.paused {
		a.quota.publish(order.active, r)
	}
	return r
}

// observe never writes admission state. A probe may call it while a
// refresh holds the gate (pending.go). Provider pauses cover every usage GET.
func (a *slot) observe(ctx context.Context, version string, c credential, held bool, order uint64) reading {
	if e := a.quota.evidence(); e != nil {
		return a.observeClaude(ctx, e, version, c, held, order)
	}
	e := a.quota.codex()
	last, paused, ended := a.beginLook(version)
	if paused {
		last.notRotated = held
		last, _ = e.stand(last, momentOf(time.Now()), false)
		return last
	}
	identity := ""
	if !a.Shared {
		identity = c.Subject
	}
	asked := momentOf(time.Now())
	generation := e.asks(identity, asked)
	r, said := a.askUsage(ctx, version, c, held, order)
	if said.status != 0 && said.status != http.StatusOK || said.retryAfter != "" {
		a.deferObservation(said.retryAfter, said.status)
	}
	if ended(ctx, r, said) {
		e.looked(r, said, generation, asked.run, time.Now(), a.nextLook())
	}
	r, _ = e.stand(r, momentOf(time.Now()), false)
	return r
}

// How the provider answered a question about usage. No status means that no
// answer came, and unread that it was not one to go by.
type usageAnswer struct {
	status     int
	retryAfter string
	unread     bool
	// ChatGPT's page gave an old answer, but one that closes the account.
	ends bool
	// What Claude's page says about use beyond the plan.
	extra extraWord
	// What ChatGPT's page says beside the limits.
	page codexPage
}

func (a *slot) askUsage(ctx context.Context, version string, c credential, held bool, order uint64) (reading, usageAnswer) {
	r := reading{version: version, Connected: true, notRotated: held, Windows: []window{}}
	said := usageAnswer{unread: true}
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
		return r, said
	}
	defer res.Body.Close()
	said.status, said.retryAfter = res.StatusCode, res.Header.Get("Retry-After")
	r.denied = res.StatusCode == 403
	if res.StatusCode == 401 || res.StatusCode == 403 {
		r.Connected = false
		r.why = refusedSignIn
		if r.denied {
			r.why = deniedSignIn
		}
	}
	if res.StatusCode != 200 {
		return r, said
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return r, said
	}
	now := time.Now().UnixMilli()
	old := res.Header.Get("Age") != "" && res.Header.Get("Age") != "0"
	if date := res.Header.Get("Date"); date != "" {
		at, err := http.ParseTime(date)
		old = old || err != nil || now-at.UnixMilli() > 15000 || at.UnixMilli() > now+5000
	}
	if a.Provider == "claude" {
		said.extra = pageExtraWord(data)
		// If the page still shows a period that is over, it lags.
		old = old || endedJustNow(data, now)
	}
	// Then it says nothing yet, but that extra usage is on counts all the same.
	if old && said.extra != extraPossible {
		if a.Provider == "codex" {
			u := usageWindows{slot: a, now: now}
			u.listed, _ = listing(a.Provider, data)
			if page := readCodexPage(data); page.credits == extraPossible {
				said.page = page
			}
			said.ends = !u.codex(data) || u.blocked.all || slices.ContainsFunc(u.result, window.empty)
		}
		return r, said
	}
	said.unread = false
	if a.Provider == "codex" {
		said.page = readCodexPage(data)
	}
	windows, blocked := a.windowsSince(data, now, order)
	r.blocked = blocked
	if blocked.flags&paidUsage != 0 {
		r.paidAt = now
		a.usageSucceeded()
	}
	if blocked.all {
		r.ObservedAt = now
	} else if len(windows) > 0 {
		r.Windows = windows
		r.ObservedAt = now
		r.NoSession = blocked.noSession
		r.NoWeek = blocked.noWeek
		r.Healthy = true
		a.usageSucceeded()
	}
	if blocked.flags&(noLimits|weekUnclear) != 0 || blocked.all && blocked.noWeek {
		r.closedAt = now
	}
	return r, said
}

// What the answer named, if use beyond the plan is paid. A form nobody knows
// keeps the account out as well, but that is a fault for somebody to look at.
func (r reading) paid() usageFlags {
	if !r.Connected {
		return 0
	}
	return r.blocked.flags & (extraEnabled | creditsAvailable)
}

const quotaAgeMs = 60000

// Exhaustion is a valid observation. Only admission requires spare capacity.
func (r reading) fresh(now int64) bool {
	if !r.Healthy || !r.Connected || len(r.Windows) == 0 || now-r.ObservedAt > quotaAgeMs || now < r.ObservedAt {
		return false
	}
	for _, w := range r.Windows {
		if w.ResetAt != 0 && w.ResetAt <= now || w.Remaining < 0 {
			return false
		}
	}
	return true
}

// Whether a probe answers with this reading instead of asking the provider.
func (r reading) reusable(now int64) bool {
	left := max(r.paidAt, r.closedAt)
	return now-r.ObservedAt < reuseMs && r.fresh(now) || left != 0 && left <= now && now-left < reuseMs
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
	if !local || !slices.ContainsFunc(r.Windows, func(w window) bool { return w.ResetAt != 0 && w.ResetAt <= at.UnixMilli() }) {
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
		r.modelRefused = r.Healthy && r.blocked.denies(r.Model)
		if !a.Shared && r.modelRefused {
			r.Healthy = false
		}
		if !a.Shared || !r.Healthy || a.meter != nil {
			continue
		}
		r.Windows = slices.Clone(r.Windows)
		knownResets := make(map[string]int64, len(r.Windows))
		if !includeKnownResets(knownResets, r.Windows) {
			r.Healthy = false
			r.Windows = []window{}
			continue
		}
		mergedAt := r.ObservedAt
		hasUndated := slices.ContainsFunc(r.Windows, func(w window) bool { return w.ResetAt == 0 })
		mixedReset := false
		var paid usageFlags
		for _, other := range original {
			if other.retired || other.Provider != a.Provider || p.slots[other.Account].Bucket != a.Bucket {
				continue
			}
			if other.blocked.denies(r.Model) {
				r.modelRefused = true
			}
			// It closes this key too. Never into the other reading's own list.
			r.blocked.held = slices.Concat(r.blocked.held, other.blocked.held)
			// Its answer holds for the whole subscription, whichever key asked first.
			if flags := other.paid(); flags != 0 {
				paid |= flags
				continue
			}
			if !other.Healthy || len(r.Windows) != len(other.Windows) {
				r.Healthy = false
				break
			}
			if !includeKnownResets(knownResets, other.Windows) {
				r.Healthy = false
				break
			}
			mergedAt = min(mergedAt, other.ObservedAt)
			for j, w := range other.Windows {
				own := &r.Windows[j]
				if !sameWindow(*own, w) {
					r.Healthy = false
					break
				}
				if (own.ResetAt == 0) != (w.ResetAt == 0) {
					mixedReset = true
				}
				own.Remaining = min(own.Remaining, w.Remaining)
				own.ObservedAt = min(own.ObservedAt, w.ObservedAt)
				own.ResetAt = conservativeReset(own.ResetAt, w.ResetAt)
			}
		}
		if r.Healthy && paid != 0 {
			r.Healthy = false
			r.blocked.flags |= paid
		}
		if r.NoSession || r.NoWeek || hasUndated || mixedReset {
			r.ObservedAt = mergedAt
		}
		if !r.Healthy {
			r.Windows = []window{}
		} else if r.modelRefused {
			r.Healthy = false
		}
		if len(r.Windows) == 0 {
			r.NoSession, r.NoWeek = false, false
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
		// Scope affects model eligibility, not account connectivity.
		if r.modelRefused && len(r.Windows) > 0 {
			r.Healthy = true
		}
		if r.trying {
			// Only once that worked it counts as good.
			r.Healthy, r.Connected, r.denied = false, r.why == "", r.why == deniedSignIn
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
		case r.paid() != 0:
			// Read and left out on purpose. If nobody has said so, it is unknown.
			c.Status = "paid_usage"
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

// Every inventory row passes here before it reaches the gateway.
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
	if row.NoSession && a.sessionExhausted(at.UnixMilli()) {
		if a.sessionAssumed(at.UnixMilli()) {
			row.blocked.flags = row.blocked.flags&^usageChecked | invalidUsage
		} else {
			row.blocked.held = append(slices.Clone(row.blocked.held), a.heldSession())
		}
		row.Healthy = false
		row.Windows = []window{}
	}
	if len(row.Windows) == 0 || a.meter != nil || slices.ContainsFunc(row.Windows, func(w window) bool { return w.PeriodMs < weekMs }) {
		row.NoSession = false
	}
	if len(row.Windows) == 0 || a.meter != nil {
		row.NoWeek = false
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
