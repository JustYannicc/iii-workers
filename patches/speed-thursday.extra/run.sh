# The traces with the old and the new list library, by turns on one machine: ms per streamed tick for 500, 2000 and 5000 spans.
F="package.json ../../packages/traces-ui/package.json ../../pnpm-lock.yaml"; mkdir -p /tmp/new /tmp/old; i=0
for f in $F; do i=$((i+1)); cp $f /tmp/new/$i; git show HEAD:$(realpath --relative-to=../.. $f) > /tmp/old/$i; done
use() {
  i=0; for f in $F; do i=$((i+1)); cp /tmp/$1/$i $f; done
  (cd ../.. && pnpm install --frozen-lockfile --ignore-scripts > /tmp/i.txt 2>&1) || { tail -5 /tmp/i.txt; exit 1; }
  rm -rf node_modules/.vite; echo "$1: $(node -p "require('fs').realpathSync('node_modules/@tanstack/react-virtual')" | grep -oE 'react-virtual@[0-9.]+' | head -1)"
}
for r in 1 2 3; do for v in old new; do
  use $v; pnpm exec playwright test -c e2e/stress/playwright.config.ts traces-stress --timeout 200000 --output /tmp/t 2>&1 | grep -aE "^│ +[0-9]+ +│" | sed "s/^/$r $v /"
done; done | tee /tmp/pictures/perf.txt
python3 - <<'PY'
import re, collections
d = collections.defaultdict(list)
for line in open('/tmp/pictures/perf.txt'):
    m = re.match(r'\d (old|new) │(.*)│', line)
    if m:
        c = [x.strip() for x in m[2].split('│')]
        d[(int(c[1]), m[1])].append(float(c[5]))
for k in sorted(d):
    print(k, d[k], 'median', sorted(d[k])[len(d[k]) // 2])
PY
