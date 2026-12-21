package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"time"
	_ "time/tzdata"
	"unicode/utf8"

	"github.com/router-for-me/CLIProxyAPI/v8/internal/config"
	"github.com/router-for-me/CLIProxyAPI/v8/internal/runtime/executor"
	"github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/auth"
)

const geminiModel = "gemini-3.6-flash"
const geminiEndpoint = "https://generativelanguage.googleapis.com/v1beta/models/" + geminiModel + ":"
const geminiMaxInputBytes = 1_048_576

var geminiKey = regexp.MustCompile(`^[A-Za-z0-9._-]{20,512}$`)

func init() { meteredFactory = newMetered }

type geminiLimits struct {
	RequestsPerMinute    int `json:"requestsPerMinute"`
	InputTokensPerMinute int `json:"inputTokensPerMinute"`
	RequestsPerDay       int `json:"requestsPerDay"`
	MonthlyMicros        int `json:"monthlyMicros"`
}

func (limits geminiLimits) valid() bool {
	for _, limit := range []int{limits.RequestsPerMinute, limits.InputTokensPerMinute, limits.RequestsPerDay, limits.MonthlyMicros} {
		if limit < 1 || int64(limit) > 1<<53-1 {
			return false
		}
	}
	return true
}

type geminiAPI struct {
	account string
	zone    *time.Location
	slot    geminiLimits
	project geminiLimits
}

func newMetered(provider, account string, raw json.RawMessage) (meteredProvider, error) {
	var settings struct {
		Currency string       `json:"currency"`
		PaidTier bool         `json:"paidTier"`
		Account  geminiLimits `json:"account"`
		Project  geminiLimits `json:"project"`
	}
	if provider != "gemini-api" || !slug.MatchString(account) || !geminiJSON(raw, &settings) ||
		settings.Currency != "USD" || !settings.PaidTier || !settings.Account.valid() || !settings.Project.valid() {
		return nil, unavailable
	}
	zone, err := time.LoadLocation("America/Los_Angeles")
	if err != nil {
		return nil, unavailable
	}
	return &geminiAPI{account, zone, settings.Account, settings.Project}, nil
}

func (*geminiAPI) Supports(model string) bool { return model == geminiModel }

func (*geminiAPI) ValidKey(key string) bool { return geminiKey.MatchString(key) }

func (api *geminiAPI) SameProject(other meteredProvider) bool {
	peer, ok := other.(*geminiAPI)
	return ok && api.project == peer.project
}

func (api *geminiAPI) Probe(ctx context.Context, key string, _ http.RoundTripper, bucket string, shared bool, at time.Time) ([]window, error) {
	if ctx.Err() != nil || !api.ValidKey(key) || !slug.MatchString(bucket) || !shared {
		return nil, unavailable
	}
	return api.Windows(bucket, at), nil
}

func (api *geminiAPI) Windows(_ string, now time.Time) []window {
	minute := now.UTC().Truncate(time.Minute)
	month := time.Date(minute.Year(), minute.Month(), 1, 0, 0, 0, 0, time.UTC)
	year, number, date := now.In(api.zone).Date()
	day := time.Date(year, number, date, 0, 0, 0, 0, api.zone)
	windows := make([]window, 0, 8)
	appendLimits := func(scope string, shared bool, limits geminiLimits) {
		add := func(name, unit, kind, cadence string, limit int, start, reset time.Time) {
			windows = append(windows, window{
				Bucket: scope + ":" + name, Shared: shared, Kind: kind, Unit: unit,
				Limit: limit, Remaining: limit, ObservedAt: now.UnixMilli(),
				Cadence: cadence, TimeZone: start.Location().String(),
				PeriodMs: reset.Sub(start).Milliseconds(), ResetAt: reset.UnixMilli(),
			})
		}
		add("rpm", "requests", "rate", "fixed", limits.RequestsPerMinute, minute, minute.Add(time.Minute))
		add("tpm", "tokens", "rate", "fixed", limits.InputTokensPerMinute, minute, minute.Add(time.Minute))
		add("rpd", "requests", "rate", "calendar_day", limits.RequestsPerDay, day, day.AddDate(0, 0, 1))
		add("usd", "micros", "spend", "calendar_month", limits.MonthlyMicros, month, month.AddDate(0, 1, 0))
	}
	appendLimits("account:"+api.account, false, api.slot)
	appendLimits("project", true, api.project)
	return windows
}

func (api *geminiAPI) Executor(key, account string) (auth.ProviderExecutor, *auth.Auth) {
	if account != api.account || !api.ValidKey(key) {
		return nil, nil
	}
	settings := &config.Config{}
	settings.DisableImageGeneration = config.DisableImageGenerationAll
	settings.Payload.Filter = []config.PayloadFilterRule{{
		Models: []config.PayloadModelRule{{Name: geminiModel, Protocol: "gemini"}},
		Params: []string{"safetySettings"},
	}}
	return executor.NewGeminiExecutor(settings), &auth.Auth{ID: account, Provider: "gemini", Status: auth.StatusActive}
}

type geminiContent struct {
	Role  string `json:"role"`
	Parts []struct {
		Text             string          `json:"text"`
		Thought          bool            `json:"thought"`
		ThoughtSignature string          `json:"thoughtSignature"`
		FunctionCall     json.RawMessage `json:"functionCall"`
		FunctionResponse json.RawMessage `json:"functionResponse"`
	} `json:"parts"`
}

func geminiJSON(raw []byte, target any) bool {
	if !utf8.Valid(raw) || strict(raw, target) != nil {
		return false
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	return uniqueFields(decoder, 0)
}

func uniqueFields(decoder *json.Decoder, depth int) bool {
	token, err := decoder.Token()
	if err != nil || depth > 96 {
		return false
	}
	delimiter, nested := token.(json.Delim)
	if !nested {
		return true
	}
	seen := make(map[string]bool)
	for decoder.More() {
		if delimiter == '{' {
			field, err := decoder.Token()
			name, ok := field.(string)
			folded := strings.ToLower(name)
			if err != nil || !ok || seen[folded] {
				return false
			}
			seen[folded] = true
			if depth < 2 {
				for _, canonical := range []string{"model", "generationConfig", "tools", "candidateCount", "maxOutputTokens"} {
					if name != canonical && strings.EqualFold(name, canonical) {
						return false
					}
				}
			}
		}
		if !uniqueFields(decoder, depth+1) {
			return false
		}
	}
	_, err = decoder.Token()
	return err == nil
}

func (api *geminiAPI) Validate(req *http.Request, key, model string, body []byte) bool {
	if len(body) > geminiMaxInputBytes || !api.Supports(model) || !api.ValidKey(key) || req.Method != http.MethodPost || req.URL == nil ||
		req.URL.Scheme != "https" || req.URL.Host != "generativelanguage.googleapis.com" || req.URL.User != nil ||
		req.Host != "" && req.Host != req.URL.Host || req.URL.Opaque != "" || req.RequestURI != "" ||
		req.URL.String() != geminiEndpoint+"generateContent" && req.URL.String() != geminiEndpoint+"streamGenerateContent?alt=sse" {
		return false
	}
	var payload struct {
		Model             string          `json:"model"`
		Contents          []geminiContent `json:"contents"`
		SystemInstruction geminiContent   `json:"systemInstruction"`
		ToolConfig        json.RawMessage `json:"toolConfig"`
		Tools             []struct {
			Functions []json.RawMessage `json:"functionDeclarations"`
		} `json:"tools"`
		Generation struct {
			Candidates      json.RawMessage `json:"candidateCount"`
			MaxOutputTokens int             `json:"maxOutputTokens"`
			Temperature     float64         `json:"temperature"`
			TopP            float64         `json:"topP"`
			TopK            int             `json:"topK"`
			StopSequences   []string        `json:"stopSequences"`
			Thinking        json.RawMessage `json:"thinkingConfig"`
			ResponseSchema  json.RawMessage `json:"responseSchema"`
			ResponseMIME    string          `json:"responseMimeType"`
		} `json:"generationConfig"`
	}
	if !geminiJSON(body, &payload) || payload.Model != model || len(payload.Contents) == 0 ||
		payload.Generation.Candidates != nil && string(payload.Generation.Candidates) != "1" ||
		payload.Generation.MaxOutputTokens < 0 || payload.Generation.MaxOutputTokens > 65536 {
		return false
	}
	req.Header = http.Header{"Content-Type": {"application/json"}, "X-Goog-Api-Key": {key}}
	return true
}
