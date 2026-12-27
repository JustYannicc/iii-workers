# Two list tests in Safari's engine that hit the 60 s limit once: joined version against the version without fold and calm box, by turns on one machine.
# base.patch: from the joined version back to 7cdad9137a (ade/web only).
H=$(cd "$(dirname "$0")" && pwd); cp $H/lists.config.ts $H/lists.vite.config.ts e2e/stress/
for r in 1 2; do for v in joined before; do
  [ $v = before ] && { (cd ../.. && git apply --index $H/base.patch) || exit 1; cp $H/lists.config.ts $H/lists.vite.config.ts e2e/stress/; }
  echo "=== $v, round $r"
  pnpm exec playwright test -c e2e/stress/lists.config.ts --project=webkit --timeout 240000 --repeat-each=2 --output /tmp/w -g "does not fold under a paused|Tab walks on past" > /tmp/t.txt 2>&1
  grep -aE "✘|✓|^ +[0-9]+ (passed|failed)|^ +(Error|TypeError|Expected|Received)[: ]" /tmp/t.txt | cut -c1-200
  [ $v = before ] && { (cd ../.. && git apply --index -R $H/base.patch) || exit 1; }
done; done
exit 0
