#!/bin/bash
# Each part of the repair broken on purpose: some test has to notice.
T="src/lib/attachments/stored-name.test.ts src/lib/attachments/store.test.ts src/lib/attachments/draft-attachments.test.ts src/hooks/use-conversations.new-draft.test.tsx"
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
  sed 's/\x1b\[[0-9;]*m//g' /tmp/o | grep -E '^ +Tests |FAIL' | sort -u | head -6
  echo "$got, wanted $1"; [ $got = "$1" ] || bad=1
  git checkout -q -- src
}
U=src/hooks/use-unsent-chats.ts; S=src/lib/attachments/store.ts; N=src/lib/attachments/stored-name.ts; D=src/lib/attachments/draft-attachments.ts
try green "as it is"
try red "a numbered name isn't known" $U "  match(allStored, numbered)
" ""
try red "nor the same name" $U "  match(allStored, same)
" ""
try red "a chip with a copy of its own loses it to another" $U "  match(chips, isSureCopy)
" ""
try red "one copy is claimed though two chips could" $U "match(allStored, numbered)" "match(untold, numbered)"
try red "the same with the plain name" $U "match(allStored, same)" "match(untold, same)"
try red "numbered copies don't count" $U "same(chip, a) || numbered(chip, a)" "same(chip, a)"
try red "the stored name isn't taken over here" $U "attachmentId: copy.attachmentId, name: copy.name" "attachmentId: copy.attachmentId"
try red "nor after an upload" src/hooks/use-conversations.ts "name: uploaded.name," ""
try red "nor for a message that is sent" $S "attachmentId: stored.attachmentId, name: stored.name" "attachmentId: stored.attachmentId"
try red "nor in the open composer" $D "patch.name = known.name" ""
try red "names are compared as they are spelled" $N "name.trim().normalize('NFC')" "name.trim()"
try red "a number counts anywhere" $N "(?=(\\.tar)?(\\.[^.\\s/\\\\]{1,12})?\$)" ""
exit $bad
