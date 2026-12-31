#!/bin/bash
# new-checks.sh joined|main BASE: in ade/web. The tests with the repair, and what has to be red without it.
part=$1 base=$2 bad=""; R=${RUNNER_TEMP:-/tmp}; D=src/components/chat; V=$D/ChatView.tsx; A=$D/ChatView.agent-options.test.tsx; N=$D/ChatView.stopped-first-turn.test.tsx
run() { pnpm exec vitest run "$@" --reporter=verbose 2>&1 | sed 's/\x1b\[[0-9;]*m//g' > "$R/plain.txt"; grep -E '×|✓|Tests |Error:' "$R/plain.txt" | head -60; }
red() { grep -qE "× .*$1" "$R/plain.txt" || bad="$bad [$1 should be red]"; }
green() { if grep -qE '×|FAIL' "$R/plain.txt" || ! grep -qE 'Tests +[0-9]+ passed' "$R/plain.txt"; then bad="$bad [$1 should be green]"; fi; }
echo "== with the repair; the older test file is unchanged"; run $N $A; green "with the repair"
cp $V "$R/new.tsx"
echo "== a Stop that gives no words back has to be red"
python3 - "$V" <<'P'
import sys
p = sys.argv[1]; s = open(p).read(); a = "=== stopsBefore) return false\n"; assert s.count(a) == 1
i = s.index(a) + len(a); b = "restoreDraft(payload)\n"; assert s[i:].lstrip().startswith(b); j = s.index(b, i); open(p, "w").write(s[:j] + s[j + len(b):])
P
run $A -t stop_while; red stop_while_a_send_is_prepared
git fetch -q --depth 1 https://github.com/iii-hq/workers.git $base || git fetch -q --depth 1 https://github.com/JustYannicc/workers.git $base
git show FETCH_HEAD:ade/web/$V > $V
if [ $part = main ]; then echo "== without the repair"; run $N; red "goes on without the agent"
else
  echo "== the version before, the older test with a harness that answers (for the record)"
  python3 - "$A" "$D/zz-answered.test.tsx" <<'P'
import sys
s = open(sys.argv[1]).read(); a = "const ctx = vi.hoisted(() => ({ value: null as unknown }))\n"; assert s.count(a) == 1
open(sys.argv[2], "w").write(s.replace(a, a + "vi.mock('@/lib/iii-client', async (original) => ({\n  ...(await original<object>()),\n  getIiiClient: async () => ({ call: async () => null }),\n}))\n"))
P
  run $D/zz-answered.test.tsx
fi
cp "$R/new.tsx" $V; rm -f $D/zz-answered.test.tsx
[ -z "$bad" ] || { echo "::error::$bad"; exit 1; }
