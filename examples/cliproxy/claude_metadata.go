package main

import "encoding/json"

// A product can account for every request while most of the weekly quota
// is still available. Exclude just that share from the exhaustion scan.
func claudeMetadata(name string, value any) bool {
	object, _ := value.(map[string]any)
	switch name {
	case "member_dashboard_available":
		_, ok := value.(bool)
		return ok
	case "spend":
		return object["enabled"] == false
	case "iguana_necktie":
		// The separate cloud credit budget is denominated in dollars.
		_, limit := object["dollar_limit"]
		_, used := object["dollar_usage"]
		return limit && used
	case "meter":
		return true
	case "weekly_scoped_shares":
		// Allocations describe the split, not the balance of a model week.
		_, ok := value.([]any)
		return ok
	case "seven_day_breakdown":
		rows, ok := object["rows"].([]any)
		for _, entry := range rows {
			row, _ := entry.(map[string]any)
			key, _ := row["key"].(string)
			share, number := row["percent"].(float64)
			if key == "" || !number || share < 0 || share > 100 {
				ok = false
				continue
			}
			delete(row, "percent")
		}
		return ok
	}
	return false
}

// Keep checking explicit exhaustion even under familiar metadata keys.
func (u *usageWindows) extraField(name string, raw json.RawMessage) {
	var value any
	if json.Unmarshal(raw, &value) != nil {
		u.notice(unknownField)
		return
	}
	if !claudeMetadata(name, value) {
		u.notice(unknownField)
	}
	u.checkExtra(value, "")
}
