# The line of a turn that ends, many times: with this step, and with the fold it stands on.
F=src/components/chat/turn-folds.ts; bad=0
t() { pnpm exec playwright test -c e2e/stress/playwright.config.ts transcript-window -g "moves nobody" --repeat-each=15 --timeout 60000 --output /tmp/c 2>&1 | grep -aE "✘|Received|^ +[0-9]+ (passed|failed)" | cut -c1-170; return ${PIPESTATUS[0]}; }
echo "== with this step"; t || bad=1
git show HEAD:ade/web/$F > $F; git diff --cached --stat; echo "== the fold alone"; t || bad=1
exit $bad
