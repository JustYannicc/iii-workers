//go:build race

package main

// One of each kind. With race detection a day takes half a minute, and the test
// run has ten.
const worstDays = 2
