import sys
MAIN='804d403ef44304a73e4edc5e3790481fbcccd362'; OWN=sys.argv[1]
y='''name: Each console window has its own layout
on:
  push:
    branches: ["proof/own-windows-2"]
permissions:
  contents: read
  actions: read
env:
  OWN: %(own)s
  MAIN: %(main)s
jobs:
  measure:
    name: "${{ matrix.name }}"
    runs-on: ubuntu-24.04
    timeout-minutes: 45
    strategy:
      fail-fast: false
      matrix:
        include:
          - { name: one-window, windows: 1, background: "0", traces: "1", profile: "0" }
          - { name: one-window-divider, windows: 1, background: "0", traces: "1", profile: "0", label: divider, commit: d0664ea3d7ba2e44f2ae431bb6cd8755e0144bda }
          - { name: one-window-profile, windows: 1, background: "0", traces: "1", profile: "1" }
          - { name: six-side-by-side, windows: 6, background: "0", traces: "1", profile: "0" }
          - { name: six-side-by-side-chat-only, windows: 6, background: "0", traces: "0", profile: "0" }
          - { name: thirty-behind, windows: 30, background: "1", traces: "1", profile: "0" }
          - { name: thirty-behind-chat-only, windows: 30, background: "1", traces: "0", profile: "0" }
    env:
      NEW: "${{ matrix.commit || '%(own)s' }}"
      NAME: "${{ matrix.label || 'own' }}"
    steps:
      - name: Get both commits and the script
        run: |
          git init -q . && git fetch -q --depth 1 https://github.com/JustYannicc/workers.git $NEW && git checkout -q FETCH_HEAD
          git fetch -q --depth 1 https://github.com/JustYannicc/workers.git $MAIN && git worktree add -q main-tree FETCH_HEAD
          git fetch -q --depth 1 https://github.com/${{ github.repository }}.git ${{ github.sha }} && git show FETCH_HEAD:zz-windows.spec.ts > /tmp/zz-windows.spec.ts
      # Engine and workers from an earlier public run; the pages are built here from the commits above.
      - uses: actions/download-artifact@37930b1c2abaa49bbe596cd826c3c89aef350131
        with: { name: bin, run-id: 52051151288, github-token: "${{ github.token }}", path: got }
      - run: tar --zstd -xf got/bin.tar.zst bin && chmod +x bin/* && ls bin
      - run: npm install -g pnpm@11.13.1 && pnpm install --frozen-lockfile --ignore-scripts && (cd main-tree && pnpm install --frozen-lockfile --ignore-scripts)
      - name: The browser and both consoles' pages
        run: |
          MIN=$([ "${{ matrix.profile }}" = 1 ] && echo "--minify false" || true)
          build() { (cd "$1/ade/web" && node scripts/generate-vendor-shims.mjs && pnpm exec vite build $MIN > "/tmp/vite-$2.log" 2>&1 && mv dist "/tmp/dist-$2" || { tail -40 "/tmp/vite-$2.log"; exit 1; }); }
          build . $NAME & a=$!; build main-tree main & b=$!
          cd ade/web
          starts() { node -e "require('@playwright/test').chromium.launch().then((b) => b.close()).catch((e) => { console.error(String(e.message).slice(0, 1500)); process.exit(1) })"; }
          for n in 1 2 3; do timeout 240 pnpm exec playwright install chromium && break; echo again; done
          starts || { timeout 600 pnpm exec playwright install-deps chromium; starts; }
          wait $a && wait $b
      - name: Measure, both on this machine in turns
        timeout-minutes: 30
        working-directory: ade/web
        env: { WINDOWS: "${{ matrix.windows }}", BACKGROUND: "${{ matrix.background }}", TRACES: "${{ matrix.traces }}", PROFILE: "${{ matrix.profile }}" }
        run: |
          B=$GITHUB_WORKSPACE/bin
          export III_BIN=$B/iii HARNESS_INTEGRATION_BIN=$B/harness-integration HARNESS_BIN=$B/harness CONSOLE_BIN=$B/ade QUEUE_BIN=$B/queue III_DIRECTORY_BIN=$B/iii-directory SESSION_MANAGER_BIN=$B/session-manager CONTEXT_MANAGER_BIN=$B/context-manager CRON_BIN=$B/cron STATE_BIN=$B/state DATABASE_BIN=$B/database III_TELEMETRY_ENABLED=false
          export CONSOLE_E2E_ARTIFACTS_DIR=$GITHUB_WORKSPACE/target/console-e2e
          cp /tmp/zz-windows.spec.ts e2e/; nproc; red=0; n=0
          for which in main $NAME $NAME main; do
            n=$((n+1)); rm -rf dist; cp -r "/tmp/dist-$which" dist
            LABEL=$which TRY_PICS="$GITHUB_WORKSPACE/pics/$n-$which" xvfb-run -a pnpm exec playwright test e2e/zz-windows.spec.ts --reporter=line --workers=1 || red=1
          done
          exit $red
      - uses: actions/upload-artifact@b7c566a772e6b6bfb58ed0dc250532a479d7789f
        if: always()
        with: { name: "measured-${{ matrix.name }}", path: pics/, retention-days: 7, if-no-files-found: ignore }
  browser:
    runs-on: ubuntu-24.04
    timeout-minutes: 40
    steps:
      - name: Get the commit
        run: git init -q . && git fetch -q --depth 1 https://github.com/JustYannicc/workers.git $OWN && git checkout -q FETCH_HEAD
      - uses: actions/download-artifact@37930b1c2abaa49bbe596cd826c3c89aef350131
        with: { name: bin, run-id: 52051151288, github-token: "${{ github.token }}", path: got }
      - run: tar --zstd -xf got/bin.tar.zst bin && chmod +x bin/*
      - run: npm install -g pnpm@11.13.1 && pnpm install --frozen-lockfile --ignore-scripts
      - name: Tabs, keys and chats in a real console
        working-directory: ade/web
        run: |
          node scripts/generate-vendor-shims.mjs && pnpm exec vite build > /tmp/vite.log 2>&1 || { tail -40 /tmp/vite.log; exit 1; }
          timeout 240 pnpm exec playwright install chromium
          B=$GITHUB_WORKSPACE/bin
          export III_BIN=$B/iii HARNESS_INTEGRATION_BIN=$B/harness-integration HARNESS_BIN=$B/harness CONSOLE_BIN=$B/ade QUEUE_BIN=$B/queue III_DIRECTORY_BIN=$B/iii-directory SESSION_MANAGER_BIN=$B/session-manager CONTEXT_MANAGER_BIN=$B/context-manager CRON_BIN=$B/cron STATE_BIN=$B/state DATABASE_BIN=$B/database III_TELEMETRY_ENABLED=false CONSOLE_E2E_ARTIFACTS_DIR=$GITHUB_WORKSPACE/target/console-e2e
          pnpm exec playwright test e2e/workspace-tabs.spec.ts e2e/keyboard-first.spec.ts e2e/side-chat.spec.ts e2e/context-pane-toggle.spec.ts e2e/durable-hydration.spec.ts --reporter=line --workers=1
      - uses: actions/upload-artifact@b7c566a772e6b6bfb58ed0dc250532a479d7789f
        if: failure()
        with: { name: browser, path: target/console-e2e/, retention-days: 7, if-no-files-found: ignore }
  web:
    runs-on: ubuntu-24.04
    timeout-minutes: 30
    strategy:
      fail-fast: false
      matrix: { part: ["1/3", "2/3", "3/3"] }
    steps:
      - name: Get the commit
        run: git init -q . && git fetch -q --depth 1 https://github.com/JustYannicc/workers.git $OWN && git checkout -q FETCH_HEAD
      - run: npm install -g pnpm@11.13.1 && pnpm install --frozen-lockfile --ignore-scripts
      - working-directory: ade/web
        run: node scripts/generate-vendor-shims.mjs && pnpm exec vitest run --shard=${{ matrix.part }}
  checks:
    runs-on: ubuntu-24.04
    timeout-minutes: 30
    steps:
      - name: Get the commit
        run: git init -q . && git fetch -q --depth 1 https://github.com/JustYannicc/workers.git $OWN && git checkout -q FETCH_HEAD
      - run: npm install -g pnpm@11.13.1 && pnpm install --frozen-lockfile --ignore-scripts
      - name: Types, format and design rules
        working-directory: ade/web
        run: |
          node scripts/generate-vendor-shims.mjs
          pnpm typecheck && pnpm typecheck:e2e && pnpm exec biome check e2e/workspace-tabs.spec.ts src/hooks/use-workspace-tabs*.ts* src/hooks/lib src/lib/window-layout*.ts src/lib/layout-ids.ts src/lib/layout-merge.ts && pnpm lint:design
'''.replace('%(own)s',OWN).replace('%(main)s',MAIN)
open('.github/workflows/try.yml','w').write(y)
