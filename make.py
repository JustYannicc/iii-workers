import sys,subprocess
N=sys.argv[1]; R='/home/yannic/.t3/scratch/n5/typed'
F=subprocess.run(['git','-C',R,'diff','--name-only','--diff-filter=d','22c31fd8e7',N,'--','ade/web/src'],capture_output=True,text=True).stdout.split()
F=' '.join(f[len('ade/web/'):] for f in F if f.endswith(('.ts','.tsx')))
def job(id,name,run): return f'''  {id}:
    name: "{name}"
    runs-on: ubuntu-24.04
    timeout-minutes: 40
    env:
      COMMIT: {N}
    steps:
      - name: Get the commit
        run: git init -q work && cd work && git fetch -q --depth 2 https://github.com/JustYannicc/workers.git "$COMMIT" && git checkout -q FETCH_HEAD && git log --oneline -1
      - uses: actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444
        with: {{ node-version: 22, package-manager-cache: false }}
      - name: Packages
        run: npm install -g pnpm@11.13.1 && cd work && pnpm install --frozen-lockfile --ignore-scripts > /dev/null
      - name: Run
        run: |
{run}
'''
open('.github/workflows/proof.yml','w').write('name: Proof of public commits\non:\n  push:\n    branches: ["proof/**"]\npermissions:\n  contents: read\njobs:\n'+job('types','what is typed, pasted and dropped goes in as it is: types and style',f'''          cd work/ade/web; set +e
          npx tsc --noEmit -p tsconfig.app.json; y=$?; pnpm exec biome check --diagnostic-level=error {F}; b=$?; npx eslint --quiet $(echo {F} | tr ' ' '\\n' | grep -v test); e=$?
          echo "types $y biome $b eslint $e"; [ $((y + b + e)) = 0 ]''')+job('tests','what is typed, pasted and dropped goes in as it is: the tests','          cd work/ade/web && npx vitest run src/components/chat src/components/sidebar src/lib src/hooks'))
