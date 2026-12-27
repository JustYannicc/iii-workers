# From ade/web, on the branch's new head. Says what every frame of the burst shows, then runs the one test on three versions of the code.
H=$(cd "$(dirname "$0")" && pwd)
cp "$H/zz-trace.spec.ts" e2e/stress/
sed "s/'transcript-window.spec.ts'\]/'transcript-window.spec.ts', 'zz-trace.spec.ts']/" e2e/stress/playwright.config.ts > e2e/stress/zz.config.ts
grep -q zz-trace e2e/stress/zz.config.ts || exit 1
p() { pnpm exec playwright test -c e2e/stress/zz.config.ts --timeout 45000 --output /tmp/tr "$@" 2>&1; }
F=src/components/chat/MessageList.tsx; cp $F /tmp/list.tsx; bad=0
echo "== the branch: each frame"; p zz-trace
echo "== the branch: has to pass"; p transcript-window -g "without motion either|no frame of the glide" --repeat-each=8 || bad=1
(cd ../.. && git apply -R "$H/last-commit.patch") || exit 1
echo "== without the last commit: each frame"; p zz-trace -g true
echo "== without the last commit: has to fail"; p transcript-window -g "without motion either" --repeat-each=3 && bad=1
cp /tmp/list.tsx $F; python3 "$H/candidate.py" || exit 1
echo "== candidate, says only"; p zz-trace; p transcript-window -g "without motion either|no frame of the glide" --repeat-each=8
cp /tmp/list.tsx $F; exit $bad
