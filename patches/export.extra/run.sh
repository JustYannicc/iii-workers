#!/bin/bash
# Runs in ade/web. The export's tests must pass; then each fix is taken out for a moment, and its own test has to fail.
# Exit 0 only if all of that is so.
export III_ENGINE_URL=ws://127.0.0.1:9 III_CONSOLE_URL=http://127.0.0.1:9 NO_COLOR=1
P=/tmp/pictures; mkdir -p $P; B=$(mktemp -d); F=; bad=0
restore() { [ -n "$F" ] && cp "$B/kept" "$F"; F=; }; trap 'restore; rm -rf "$B"' EXIT
say() { echo "$*" | tee -a $P/proof.txt; }
unit() { pnpm exec vitest run "$@"; }

if unit src/lib/export src/lib/clipboard src/components/sidebar/ExportMenu src/components/sidebar/ConversationRow >$P/whole.txt 2>&1
then say "ok      all fixes in: the tests pass"; else say "WRONG   the tests fail with all fixes in"; bad=1; fi

n=0
try() { # what, file, old text, new text, test file, what the output must say failed
  n=$((n + 1)); F=$2; cp "$F" "$B/kept"
  if ! python3 -I - "$2" "$3" "$4" <<'PY'
import sys
path, old, new = sys.argv[1:]
text = open(path).read()
if text.count(old) != 1: sys.exit(1)
open(path, 'w').write(text.replace(old, new))
PY
  then say "WRONG   $1: its text is not in $2 (once)"; bad=1; restore; return; fi
  unit "$5" >$P/$n.txt 2>&1; code=$?
  if [ $code -ne 0 ] && grep -aE "FAIL|Unhandled" $P/$n.txt | grep -qaF -- "$6"
  then say "ok      without $1: fails"; else say "WRONG   without $1: exit $code, not the expected failure ($n.txt)"; bad=1; fi
  restore
}
X=src/lib/export-chat.ts XT=src/lib/export-chat.test.ts
S=src/lib/export-session.ts ST=src/lib/export-session.test.ts
A=src/lib/export-session-full.ts AT=src/lib/export-session-full.test.ts
M=src/components/sidebar/ExportMenu.test.tsx
try "A1 reading a chat that counts as loaded" $S "if (conversation.draft) return" "if (conversation.draft || conversation.hydrated) return" $ST "fails rather than leaving a hole"
try "A2 waiting for the workers' pages" $X "    await whenUiAssetsSettled(WORKER_PAGES_TIMEOUT_MS)" "" $XT "also when its page loads late"
try "A2 the redaction" $X "    return redactMessages" "    return (messages) => messages" $XT "also when its page loads late"
try "A3 the observers' redaction" $X "message.role === 'user' && message.notification" "false && message.role === 'user' && message.notification" $XT "what its observers report"
try "A4 the state outside of the menu" $X "    () => running.has(keyOf(id, what))," "    () => false," $M "goes on when the menu closes"
try "A4 one run at a time" $X "  if (running.has(key)) return" "" $XT "runs once, however often"
try "A4, A5 the notice" src/components/sidebar/ExportMenu.tsx "toast={useExportNotice()}" "toast={null}" $M "goes on when the menu closes"
try "A6 the redaction of sub-agents" $A "subagentSectionToMarkdown(sub, messages, redact)" "subagentSectionToMarkdown(sub, messages)" $AT "keeps out of a sub-agent"
try "A6 saying that a sub-agent is missing" $A "      whole = false" "" $AT "keeps other sections when one transcript fails"
try "A7 the pictures' names" $S "if (message.pictures?.length)" "if (false && message.pictures?.length)" $ST "names the pictures of a reply"
try "A8 the text for the next try" $X "refused = { id, updatedAt, text: await text }" "" $XT "ready for the next try"
try "A8 hearing the late failure" src/lib/clipboard.ts "  blob.catch(() => {})" "" src/lib/clipboard-when-ready.test.ts "Unhandled"
try "the row's draft rule" src/components/sidebar/ConversationRow.tsx "conversation.draft ? null :" "false ? null :" src/components/sidebar/ConversationRow.test.tsx "offers Export on a chat, not on a draft"
exit $bad
