#!/bin/bash
# Each line of the fix broken on purpose: some test has to notice.
T="src/lib/limit-gap.test.ts src/hooks/use-limit-waits.test.tsx src/hooks/use-conversations-with-limit-waits.test.ts src/components/chat/ChatPanel.placement.test.tsx"
bad=0
try() { # WANTED WHAT FILE FROM TO
  echo "== $2"
  if [ -n "$3" ]; then
    python3 - "$3" "$4" "$5" <<'PY' || { echo "the break did not apply"; bad=1; return; }
import sys
p, a, b = sys.argv[1:]
s = open(p).read()
assert s.count(a) == 1, s.count(a)
open(p, 'w').write(s.replace(a, b))
PY
  fi
  if pnpm exec vitest run $T > /tmp/o 2>&1; then got=green; else got=red; fi
  sed 's/\x1b\[[0-9;]*m//g' /tmp/o | grep -E '^ +Tests |FAIL' | sort -u | head -8
  echo "$got, wanted $1"; [ $got = "$1" ] || bad=1
  git checkout -q -- src
}
G=src/lib/limit-gap.ts; H=src/hooks/use-limit-waits.ts
try green "as it is"
try red "a record counts while a turn tries again" $H "if (!trying) chats.add(sessionId)" "chats.add(sessionId)"
try red "the list's answer isn't noted" $H "set(next, true)" "set(next)"
try red "a list without a record changes nothing" $H "listed === before.listed &&" ""
try red "the list doesn't end the moment" $G "(said.listed && !elsewhere.has(id))" "false"
try red "the list ends it for one that just stopped, too" $G "said.listed && !elsewhere.has(id)" "said.listed"
try red "a record doesn't count" $G "said.chats.has(id) ||" ""
try red "a chat that goes on and stops again opens nothing" $G "elsewhere.add(id)" ""
try red "a chat stops carrying on as its try starts" $H "for (const { sessionId, state, dueAtMs } of all.values()) {" "for (const { sessionId, state, dueAtMs, trying } of all.values()) { if (trying) continue"
try red "the old list counts after a lost connection" $H "set(waits, false)" ""
exit $bad
