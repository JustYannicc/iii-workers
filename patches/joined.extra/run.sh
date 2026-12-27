# "Tab walks on past the edge" takes 5 to 8 s and once hit 60 s: 30 times each, joined version against the version before, on one machine. Red when one fails.
# base.patch: from the joined version back to 7cdad9137a (ade/web only).
H=$(cd "$(dirname "$0")" && pwd); cp $H/lists.config.ts $H/lists.vite.config.ts e2e/stress/
bad=0; for r in 1; do for v in joined before; do
  [ $v = before ] && { (cd ../.. && git apply --index $H/base.patch) || exit 1; cp $H/lists.config.ts $H/lists.vite.config.ts e2e/stress/; }
  echo "=== $v, round $r"
  pnpm exec playwright test -c e2e/stress/lists.config.ts --project=webkit --timeout 60000 --repeat-each=30 --output /tmp/w -g "Tab walks on past" > /tmp/t.txt 2>&1 || bad=1
  grep -aE "✘|✓|^ +[0-9]+ (passed|failed)|^ +(Test timeout|Error|TypeError|Expected|Received|- )" /tmp/t.txt | cut -c1-200
  [ $v = before ] && { (cd ../.. && git apply --index -R $H/base.patch) || exit 1; }
done; done
exit $bad
