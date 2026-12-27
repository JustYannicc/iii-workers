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
mkdir -p e2e/zz; cp $H/look.html zz-look.html; cp $H/look.tsx src/zz-look.tsx; cp $H/long.spec.ts e2e/zz/
sed "s/testMatch: \[[^]]*\]/testMatch: ['long.spec.ts']/" e2e/stress/playwright.config.ts > e2e/zz/config.ts
echo "=== the fold, a long chat"; pnpm exec playwright test -c e2e/zz/config.ts --timeout 120000 --output /tmp/o 2>&1 | tee /tmp/l.txt | grep -aE "✘|answers|passed|failed|stood"; grep -qE "^ +3 passed" /tmp/l.txt || bad=1
echo "=== the pull is $([ $bad = 0 ] && echo still || echo JUMPING)"; exit $bad
