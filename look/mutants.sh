#!/usr/bin/env bash
# The new test on the code, then on the code broken in four ways; each must fail. The files are put back.
cd ade/web || exit 2
S=src/components/sidebar; T=$S/ConversationSidebar.folded-status.test.tsx
trap 'git checkout -q -- $S/ConversationSidebar.tsx $S/ConversationGroupHeader.tsx' EXIT
bad=0
run() { want=$1; if node node_modules/vitest/vitest.mjs run --maxWorkers=1 "$T" > /tmp/out.txt 2>&1; then got=green; else got=red; fi; grep -E '^ *Tests |FAIL' /tmp/out.txt | sort -u | cut -c1-170; echo "$got, wanted $want"; [ $got = $want ] || bad=1; }
echo "== as it is"; run green
mutate() { git checkout -q -- $S/ConversationSidebar.tsx $S/ConversationGroupHeader.tsx; python3 - "$@" <<'P'
import sys
p,a,b=sys.argv[1:]; s=open(p).read(); assert s.count(a)>=1,a; open(p,'w').write(s.replace(a,b,1))
P
}
echo "== N more says nothing"; mutate $S/ConversationSidebar.tsx "statusOf(item.rest)" "null"; run red
echo "== N more speaks for all"; mutate $S/ConversationSidebar.tsx "statusOf(item.rest)" "statusOf(item.group.roots)"; run red
echo "== also when open"; mutate $S/ConversationSidebar.tsx "folded && !group.archived && !startsFolded(group)" "!group.archived"; run red
echo "== the plain heading says nothing"; mutate $S/ConversationGroupHeader.tsx "      {status ? (
        <HeadingStatus>{status}</HeadingStatus>" "      {null ? (
        <HeadingStatus>{status}</HeadingStatus>"; run red
exit $bad
