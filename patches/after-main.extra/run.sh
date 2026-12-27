# The jump when the finger lifts, and the lists in Safari's engine. Red when the text jumps.
H=$(cd "$(dirname "$0")" && pwd); export WEB=$PWD; bad=0; n=$(node -p "require(require.resolve('@tanstack/virtual-core/package.json',{paths:[require.resolve('@tanstack/react-virtual')]})).version" 2>/dev/null); echo "virtual-core $n"
for w in "webkit" "webkit noios" "chromium"; do echo "=== the pull, $w"; (cd $H/look && node look.mjs both $w) > /tmp/look.txt 2>&1; echo "exit $?"; cat /tmp/look.txt | cut -c1-260; [ "$(grep -c 'ok .*CONTROL' /tmp/look.txt)" -ge 1 ] || bad=1; grep -q 'FAIL.*CONTROL' /tmp/look.txt && bad=1; mkdir -p "/tmp/pictures/${w// /-}"; cp -r $H/look/out/. "/tmp/pictures/${w// /-}/" 2>/dev/null; done
joined=$([ -d src/components/chat/composer/tiptap ] && echo 1)
for w in "tail webkit" "tail chromium" "back-to-end chromium"; do echo "=== $w ($([ $joined ] && echo has to pass || echo says only, the phone rule is not in iii))"; (cd $H/look && node look.mjs $w) > /tmp/look.txt 2>&1; e=$?; echo "exit $e"; cut -c1-200 /tmp/look.txt | tail -40; [ $joined ] && [ $e != 0 ] && bad=1; done
cp $H/lists.config.ts $H/lists.vite.config.ts e2e/stress/
t() { echo "=== $1"; shift; pnpm exec playwright test -c e2e/stress/lists.config.ts --timeout 60000 --output /tmp/w "$@" > /tmp/t.txt 2>&1; grep -aE "✘|^ +[0-9]+ (passed|failed)" /tmp/t.txt | cut -c1-170; grep -aE "^ +(Error|TypeError|Expected|Received)[: ]" /tmp/t.txt | sort | uniq -c | sort -rn | head -8 | cut -c1-200; }
t "new library, the lists in Safari's engine" --project=webkit
r() { echo "=== $1"; pnpm exec playwright test -c e2e/stress/lists.config.ts --timeout 60000 --output /tmp/w --project=webkit --repeat-each=6 -g "the wheel never jumps|a dragged scrollbar|scrollbar drag" > /tmp/t.txt 2>&1; grep -aE "^ +(✘|✓)" /tmp/t.txt | sed -E 's/ \([0-9.]+m?s\)//; s/^ +(✘|✓) +[0-9]+/\1/' | sort | uniq -c | cut -c1-150; grep -aE "^ +(Received|Error)[: ]" /tmp/t.txt | sort | uniq -c | sort -rn | head -14 | cut -c1-120; }
r "new library, wheel and scrollbar in Safari's engine, 6 times"
S="src/components/chat/MessageList.tsx src/components/chat/transcript-window.ts package.json ../../packages/traces-ui/package.json ../../pnpm-lock.yaml"
for f in $S; do git show HEAD:$(realpath --relative-to=../.. $f) > /tmp/x && cp /tmp/x $f; done; (cd ../.. && pnpm install --frozen-lockfile --ignore-scripts > /tmp/i.txt 2>&1) || tail -5 /tmp/i.txt
t "old library, the same" --project=webkit
r "old library, wheel and scrollbar in Safari's engine, 6 times"
t "old library, the finger tests in Chromium: have to fail" --project=chromium -g "a finger on the transcript"
echo "=== the pull is $([ $bad = 0 ] && echo still || echo JUMPING)"; exit $bad
