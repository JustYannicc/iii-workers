import sys
N=sys.argv[1]
F='src/components/chat/lexical/PillArrowNavPlugin.tsx src/components/chat/lexical/PillArrowNavPlugin.test.ts src/components/chat/writing-key.ts src/components/chat/composer/tiptap/keys.ts src/components/chat/composer/tiptap/DraftEditor.test.tsx e2e/composer-taps.spec.ts'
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
open('.github/workflows/proof.yml','w').write('name: Proof of public commits\non:\n  push:\n    branches: ["proof/**"]\npermissions:\n  contents: read\njobs:\n'
+job('types','what is typed goes behind a chip: types and style',f'''          cd work/ade/web; set +e
          npx tsc --noEmit -p tsconfig.app.json; y=$?; npx tsc --noEmit -p tsconfig.e2e.json; z=$?; pnpm exec biome check --diagnostic-level=error {F}; b=$?; npx eslint --quiet src/components/chat/lexical/PillArrowNavPlugin.tsx src/components/chat/writing-key.ts src/components/chat/composer/tiptap/keys.ts; e=$?
          echo "types $y $z biome $b eslint $e"; [ $((y + z + b + e)) = 0 ]''')
+job('tests','what is typed goes behind a chip: the tests of both boxes','          cd work/ade/web && npx vitest run src/components/chat/lexical src/components/chat/composer src/components/chat/LexicalShell.test.tsx src/components/chat/Composer')
+job('browser','what is typed goes behind a chip: a tap in Chromium','          cd work/ade/web && npx playwright install --with-deps chromium > /dev/null && npx playwright test e2e/composer-taps.spec.ts --workers=1'))
