import sys
N=sys.argv[1]
F='src/components/chat/ChatView.tsx src/components/chat/writing-key.ts src/components/chat/composer/tiptap/keys.ts src/components/chat/composer/tiptap/draft.ts src/components/chat/composer/tiptap/paste.ts src/components/chat/composer/tiptap/chip-selection.ts src/components/chat/composer/tiptap/DraftEditor.tsx src/components/chat/composer/tiptap/use-draft-state.ts src/components/chat/composer/tiptap/DraftEditor.test.tsx src/components/chat/composer/tiptap/RichComposer.test.tsx src/lib/attachments/draft-attachments.test.ts e2e/dictated-lines.spec.ts e2e/dictated-lines.fixture.tsx src/components/chat/composer/tiptap/RichComposer.tsx src/components/chat/Composer.drop-chat.test.tsx src/lib/composer-editor/skill-space.ts src/lib/composer-editor/opened-draft.ts src/lib/slash-commands.ts'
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
+job('types','the rich text composer with the newest main: types and style',f'''          cd work/ade/web; set +e
          npx tsc --noEmit -p tsconfig.app.json; y=$?; z=0; pnpm exec biome check --diagnostic-level=error {F}; b=$?; npx eslint --quiet $(for f in {F}; do case $f in *test*|e2e/*) ;; *) echo $f;; esac; done); e=$?
          echo "types $y $z biome $b eslint $e"; [ $((y + z + b + e)) = 0 ]''')
+job('rest','the rich text composer with the newest main: hooks, lib and the chat list','          cd work/ade/web && npx vitest run src/hooks src/lib src/components/sidebar')
+job('tests','the rich text composer with the newest main: the tests','          cd work/ade/web && npx vitest run src/components/chat')
+job('browser','the rich text composer with the newest main: a real browser','          cd work/ade/web && npx playwright install --with-deps chromium > /dev/null && npx playwright test e2e/dictated-lines.spec.ts --workers=1'))
