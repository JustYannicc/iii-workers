"""make.py joined|pr   writes .github/workflows/proof.yml: the try with real browsers and the random rounds, side by side"""
import re,sys
J=sys.argv[1]=='joined'
NEW,OLD=(sys.argv[2],'c0c6c45770927919b744cf06b489f7f08c8d226d') if J else ('68d028f918235e50898f7add66db153fefa19a55','3901196871c5cc1473a007826919a7096fb33bf1')
p='.github/workflows/proof.yml'; s=open(p).read()
s=re.sub(r"^name: .*$",'name: "A sent text and a second browser: %s"'%("Sunday's version, step D" if J else "#2740 with the repair"),s,count=1,flags=re.M)
rows=[("the new box writes, the classic one looks, and back","rich-classic",NEW,"rich","classic","yes"),("the new box on both sides","rich-rich",NEW,"rich","rich","yes"),("WITHOUT the repair, only to compare: its faults don't turn this red","before",OLD,"rich","classic","no")] if J else [("two browsers","pr",NEW,"classic","classic","yes"),("WITHOUT the repair, only to compare: its faults don't turn this red","before",OLD,"classic","classic","no")]
a=s.index("          - { what:"); b=s.index("    runs-on: ubuntu-24.04")
s=s[:a]+"".join('          - { what: "%s", key: %s, commit: %s, a: %s, b: %s, judged: "%s" }\n'%r for r in rows)+s[b:]
s=re.sub(r"\n  rounds:\n.*\Z","\n",s,flags=re.S).rstrip("\n")+"\n"
P='5000' if J else '300000'
R=[("slow answers, up to 3 s, part %d"%n,"SLOW=3000 FROM=%d"%(70000+n*1000),NEW,"yes") for n in (1,2,3)]
R+=[("breaks, answers up to 3 s, part %d"%n,"BREAKS=1 SLOW=3000 FROM=%d"%(75000+n*1000),NEW,"yes") for n in (1,2,3)]
R+=[("round 72062 alone: has to be clean now","RUNS=1 SLOW=3000 FROM=72062",NEW,"yes"),("a session worker that goes away","AWAY=1 SLOW=1500 FROM=80000",NEW,"yes" if J else "no"),("one browser alone, as this morning","TWO=0 SLOW=3000 FROM=0",NEW,"yes"),("WITHOUT the repair: the test has to see it, so faults are right here","SLOW=3000 FROM=71000",OLD,"must-fail")]
s+='''  rounds:
    strategy:
      fail-fast: false
      matrix:
        include:
'''+"".join('          - { what: "%s", set: "%s", commit: %s, judged: "%s" }\n'%r for r in R)+'''    name: "random rounds: ${{ matrix.what }}"
    runs-on: ubuntu-24.04
    timeout-minutes: 40
    steps:
      - name: Get the commit and the test
        run: |
          git init -q . && git fetch -q --depth 1 https://github.com/JustYannicc/workers.git ${{ matrix.commit }} && git checkout -qf FETCH_HEAD && git log --oneline -1
          git fetch -q --depth 1 "https://github.com/$GITHUB_REPOSITORY.git" "$GITHUB_SHA" && git show "$GITHUB_SHA:draft-fuzz.test.tsx" > ade/web/src/hooks/draft-fuzz.test.tsx
          npm install -g pnpm@11.13.1 && pnpm install --frozen-lockfile --ignore-scripts | tail -2
      - name: 600 rounds with a draft, 600 with a file
        working-directory: ade/web
        run: |
          c=0; env OTHERS=1 RUNS=600 PATIENCE='''+P+''' TOLD="$RUNNER_TEMP/told.txt" ${{ matrix.set }} pnpm exec vitest run src/hooks/draft-fuzz.test.tsx --silent=false > "$RUNNER_TEMP/log.txt" 2>&1 || c=$?
          cat "$RUNNER_TEMP/told.txt"; tail -12 "$RUNNER_TEMP/log.txt"
          # Round 72062 goes wrong without the repair as well: the other browser saves its copy back. Every other one counts.
          case "${{ matrix.judged }}" in yes) exit $c ;; but-72062) [ "$c" = 0 ] || { grep -oE "[0-9]+ of 600 went wrong" "$RUNNER_TEMP/told.txt" | awk '{n+=$1} END{exit n!=1}' && grep -q '^72062: ' "$RUNNER_TEMP/told.txt"; } ;; must-fail) [ "$c" != 0 ] && grep -q "went wrong" "$RUNNER_TEMP/told.txt" ;; esac
      - uses: actions/upload-artifact@b7c566a772e6b6bfb58ed0dc250532a479d7789f # v6
        if: failure()
        with: { name: "log-${{ strategy.job-index }}", path: "${{ runner.temp }}/log.txt", retention-days: 3 }
'''
open(p,'w').write(s)
