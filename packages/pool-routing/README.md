# pool-routing

Use `select` for a single authorized provider and canonical model. Pass one route per eligible account, one observation per binding window and estimates in positive integer units. For example, a request may consume one request and 800 tokens. A metered route must also have a spend limit in millionths of the billing currency.

A bucket identifies one window within a provider. Account-specific windows must have distinct bucket IDs across accounts, including across inventory changes. Validate the full inventory with `consistentBuckets` before filtering by model. Keys drawing from the same window must use the same bucket, units, reset and reading. An observation is dated when measured, including when served from a cache. A reading taken after settlement must include that charge. When that guarantee is unavailable, keep the older timestamp or mark the route unhealthy. Missing limits, estimates or fresh measurements close the route.

A snapshot counts streams and cooldowns once per provider and account. An open turn holds its estimated amount against every applicable bucket, including across a reset. A settled charge counts until a newer reading reconciles it. The snapshot contains no session or caller fields. Selection alone grants no reservation. Dispatch must read and reserve in the same transaction.

Healthy pins win. Subscription and metered traffic require distinct targets. Mixing both in one selection refuses the turn, including on a warm pin. Rank quota by the slowest window in estimated turns per minute to reset, with a one-minute floor. Break ties by fewer streams. Metered accounts use the same stream tie-break without scoring resets.

Metered windows hold static ceilings on a dedicated account or project. Use a stable opaque quota scope and bucket IDs, including the unit in the bucket identity. Report identical shared windows for every account on the project. A refreshed observation cannot release local debits. Use the actual current period length, cadence, time zone and next reset, including short and long calendar days. External use of the same credit or rate allowance is outside this accounting.
