// Both attempts and their queue waits share the original transport timer.
export const maxTeamRequestMs = 3_600_000;

// Allow four 15-second write phases. A stalled write faults its owner.
// Neither the watchdog nor the transport timer guarantees a database commit.
export const settlementBudgetMs = 60_000;

// At most 512 ready rows through the target quarter and five due quarters.
// Eight batches of 64, then four more seals. Allow 20 seconds per pass,
// including scheduling and sleep. Backlogs or clock faults can exceed this.
export const flushAndSealBudgetMs = 240_000;
