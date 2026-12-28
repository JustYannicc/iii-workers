package main

// Tests about what the page answers, and about readings that overlap, ask it
// for every reading. usualPace gives a slot the pace of a real pool.
var realPace = claudePace

func init() { claudePace.always = true }

func usualPace(a *slot) { a.quota.group.claude.page.pace = realPace }
