# The jump when the finger lifts, and the lists in Safari's engine. Red when the text jumps.
H=$(cd "$(dirname "$0")" && pwd); export WEB=$PWD; bad=0; n=$(node -p "require(require.resolve('@tanstack/virtual-core/package.json',{paths:[require.resolve('@tanstack/react-virtual')]})).version" 2>/dev/null); echo "virtual-core $n"
for w in "webkit" "webkit noios" "chromium"; do echo "=== the pull, $w"; (cd $H/look && node look.mjs both $w) > /tmp/look.txt 2>&1; echo "exit $?"; cat /tmp/look.txt | cut -c1-260; [ "$(grep -c 'ok .*CONTROL' /tmp/look.txt)" -ge 1 ] || bad=1; grep -q 'FAIL.*CONTROL' /tmp/look.txt && bad=1; mkdir -p "/tmp/pictures/${w// /-}"; cp -r $H/look/out/. "/tmp/pictures/${w// /-}/" 2>/dev/null; done
cp $H/lists.config.ts $H/lists.vite.config.ts e2e/stress/
t() { echo "=== $1"; shift; pnpm exec playwright test -c e2e/stress/lists.config.ts --timeout 60000 --output /tmp/w "$@" > /tmp/t.txt 2>&1; grep -aE "✘|^ +[0-9]+ (passed|failed)" /tmp/t.txt | cut -c1-170; grep -aE "^ +(Error|TypeError|Expected|Received)[: ]" /tmp/t.txt | sort | uniq -c | sort -rn | head -8 | cut -c1-200; }
t "new library, the lists in Safari's engine" --project=webkit
S="src/components/chat/MessageList.tsx src/components/chat/transcript-window.ts package.json ../../packages/traces-ui/package.json ../../pnpm-lock.yaml"
for f in $S; do git show HEAD:$(realpath --relative-to=../.. $f) > /tmp/x && cp /tmp/x $f; done; (cd ../.. && pnpm install --frozen-lockfile --ignore-scripts > /tmp/i.txt 2>&1) || tail -5 /tmp/i.txt
t "old library, the same" --project=webkit
t "old library, the finger tests in Chromium: have to fail" --project=chromium -g "a finger on the transcript"
echo "=== the pull is $([ $bad = 0 ] && echo still || echo JUMPING)"; exit $bad
