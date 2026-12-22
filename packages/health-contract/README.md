# health-contract

Watch and Gateway share the team Health panel's contract without importing each other's runtime.

Use `health-contract/status` in a worker for the internal, read-only `watch::status` call. It accepts `{}` and returns the view or a typed refusal or unavailability error. Watch checks the caller.

Use `health-contract/view` in the page for `StatusView`. The Gateway and the page decode with `ReceivedStatusView` so an unfamiliar level reads as `unknown`. It exposes provider availability levels and account counts. Exact capacity, its unit and incident timestamps must be null. The Gateway rejects unexpected fields before forwarding a view to the page.

Use `health-contract/planning-status-source` for the administrator read of Watch planning advice. The page imports only `health-contract/planning-status` for the view and the same fixed messages the private health file uses. These fields stay out of Health.

Use `health-contract/claude-weeks-source` in a worker for the administrator read of exhausted Claude weeks. The page imports only `health-contract/claude-weeks`. The view groups accounts by remaining model options and lists reset times separately. Health never carries these groups.

Use `health-contract/forecast` in a worker for the internal, read-only `watch::forecast` call. Pass `teamSizes` as ascending, distinct additions beyond current enrolment, at most eight, each from 1 to 1000. For example, `[8, 12]` adds 8 people and then another 12. The page sends `singleAddition: true` with an empty array and with a single addition to request the wider `maxAdded`. Omitting the field or asking for multiple stages keeps the original cumulative limits. A total above the applicable limit returns `ForecastAdditionLimit` with that maximum. Other typed failures have fixed text (`ForecastUnavailable`, `ForecastRefused`, `ForecastBusy`). Watch checks the caller. The figures derived from measured usage (`baseline`, `demand`, `weeklyGap`, `peakGap`, `bindingAt`) are null unless Watch publishes them.

Use `health-contract/forecast-view` in the page for `ForecastView`. Like `view`, it imports only Effect Schema. A `reason` is one of the planner's fixed sentences.
