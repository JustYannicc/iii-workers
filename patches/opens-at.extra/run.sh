# "Open at your last message" in the list's own browser suite, Chromium only, and a picture. READ THE LOG.
PLAYWRIGHT_JSON= pnpm exec playwright test -c e2e/stress/lists.config.ts --project=chromium transcript-place transcript-reading --output /tmp/w > /tmp/t.txt 2>&1; e=$?; grep -aE "✓|✘|Error:|passed|failed|Expected|Received" /tmp/t.txt | grep -v ECONNREFUSED | tail -90; exit $e
