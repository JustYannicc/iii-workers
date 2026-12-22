package main

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestClaudeMetadata(t *testing.T) {
	base := strings.TrimSuffix(quotaBody("claude", 12), "}")
	week := fmt.Sprintf(`{"utilization":23,"resets_at":%q}`, time.Now().Add(time.Hour).Format(time.RFC3339))
	for _, tc := range []struct {
		name, fields string
		flags        usageFlags
		blocked      bool
	}{
		{"one product", `"seven_day_breakdown":{"rows":[{"key":"claude_code","percent":100,"percent_of_limit":12,"percent_of_limit_in_window":12}]}`, usageChecked, false},
		{"known products", `"seven_day_oauth_apps":` + week + `,"seven_day_cowork":` + week, usageChecked, false},
		{"disabled spend", `"extra_usage":{"is_enabled":false},"spend":{"enabled":false,"limits":[]},"member_dashboard_available":true`, usageChecked, false},
		{"cloud credits", `"iguana_necktie":{"dollar_limit":4,"dollar_usage":4,"metered_usage_enabled":false}`, usageChecked, false},
		{"allocation", `"weekly_scoped_shares":[{"scope":{"model":{"display_name":"Fable"}},"allowance_percent_of_weekly":100}],"meter":"standard"`, usageChecked, false},
		{"null", `"seven_day_omelette":null,"seven_day_overage_included":null,"seven_day_cowork":null,"seven_day_oauth_apps":null,"other":null`, usageChecked, false},
		{"unknown week", `"seven_day_omelette":{"utilization":100}`, usageChecked | unknownField | unknownExhausted, true},
		{"unknown meter", `"meter":{"remaining":0}`, usageChecked | unknownField | unknownExhausted, true},
		{"explicit refusal", `"seven_day_breakdown":{"rows":[{"key":"claude_code","percent":100,"allowed":false}]}`, usageChecked | unknownField | unknownExhausted, true},
		{"another limit", `"seven_day_breakdown":{"rows":[{"key":"claude_code","percent":100}]},"future":{"percent":100}`, usageChecked | unknownField | unknownExhausted, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := slot{account: account{Provider: "claude"}}
			windows, blocks := a.windows([]byte(base+","+tc.fields+"}"), time.Now().UnixMilli())
			if blocks.flags != tc.flags || blocks.all != tc.blocked || (len(windows) == 0) != tc.blocked {
				t.Fatalf("flags=%d blocked=%t windows=%d", blocks.flags, blocks.all, len(windows))
			}
		})
	}
}
