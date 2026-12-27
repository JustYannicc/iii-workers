#!/usr/bin/env bash
# The folded headings, measured in a browser on made-up chats; then with the styles from before, which must fail.
cd ade/web || exit 2
pnpm exec playwright install --with-deps chromium > /tmp/pw.log 2>&1 || { tail /tmp/pw.log; exit 1; }
cp -r /tmp/look/look-list look-list
SHOTS=/tmp/pics bash look-list/run.sh headings.mjs || exit 1
echo "== with the styles from before: must fail"
C=src/components/sidebar/conversation-tree.css
python3 - $C <<'P'
import re,sys
s=open(sys.argv[1]).read(); a=s.index("/* A heading's plus and ⋯ keep no room"); b=s.index('/* "N more", "Show less" and')
open(sys.argv[1],'w').write(s[:a]+s[b:])
P
if SHOTS=/tmp/before bash look-list/run.sh headings.mjs; then echo "NOT NOTICED"; exit 1; fi; echo noticed
