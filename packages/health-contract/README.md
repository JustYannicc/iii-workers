# health-contract

Watch and Gateway share the team Health panel's contract without importing each other's runtime.

Use `health-contract/status` in a worker for the internal, read-only `watch::status` call. It accepts `{}` and returns the view or a typed refusal or unavailability error. Watch checks the caller.

Use `health-contract/view` in the page for `StatusView`. This entry imports only Effect Schema. It exposes provider availability levels and account counts. Exact capacity, its unit and incident timestamps must be null. The Gateway rejects unexpected fields before forwarding a view to the page.
