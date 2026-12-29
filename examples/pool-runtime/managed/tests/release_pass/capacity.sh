umask 077
failed=0
check_suite() {
  local label=$1
  shift
  if "$@" > "$RUNNER_TEMP/$label.log" 2>&1; then
    echo "Capacity checks passed $label"
  else
    echo "::error::Capacity checks failed $label"
    grep -Eo '(Test[A-Za-z0-9_]+|[a-z-]+\.test\.ts:[0-9]+|[a-z_]+_test\.go:[0-9]+|AssertionError|TypeError|ERR_[A-Z_]+)' "$RUNNER_TEMP/$label.log" | sort -u | head -40 || true
    failed=1
  fi
}
check_suite proxy go -C examples/cliproxy test -mod=readonly -count=1 .
check_suite selection pnpm --dir packages/pool-routing test tests/select.test.ts
check_suite gateway pnpm --dir workers/gateway test tests/{claude-idle,claude-preflight,claude-wire,model-list,odd-reading,routing,routing-claude,team-conversations,team-gauges,team-managed-sign-in,team-weekly-only,ui-gauge-retry,ui-team-forecast,vault-limit,vault-read-count,vault-store-table,page-dom/gauges}.test.ts
check_suite watch pnpm --dir workers/watch test tests/{claude-plan,claude-replay,claude-weeks,collector,gauge-refresh,gauge-speed,history,odd-minutes,page-claude,page-windows,planning-prices,refused-work,unbroken-runs,unbroken-runs-generated,weekly-minimum,weekly-only}.test.ts
check_suite access pnpm --dir workers/access test tests/{admin-sign-in,directory-groups,directory-leavers,startup}.test.ts
check_suite store pnpm --dir workers/onepassword test
exit "$failed"
