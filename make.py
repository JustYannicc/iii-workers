import sys
N=sys.argv[1]
get=f'''      - name: Get the commit
        run: git init -q . && git fetch -q --depth 1 https://github.com/JustYannicc/workers.git {N} && git checkout -q FETCH_HEAD
      - run: npm install -g pnpm@11.13.1 && pnpm install --frozen-lockfile --ignore-scripts
'''
B='CI=x'
y=f'''name: Own windows on our console
on:
  push:
    branches: ["proof/windows-ours"]
permissions:
  contents: read
  actions: read
jobs:
  web:
    runs-on: ubuntu-24.04
    timeout-minutes: 40
    strategy:
      fail-fast: false
      matrix: {{ part: ["1/6", "2/6", "3/6", "4/6", "5/6", "6/6"] }}
    steps:
{get}      - name: All the console's tests
        working-directory: ade/web
        run: node scripts/generate-vendor-shims.mjs && pnpm exec vitest run --shard=${{{{ matrix.part }}}}
  checks:
    runs-on: ubuntu-24.04
    timeout-minutes: 30
    steps:
{get}      - name: Types, format and design rules
        working-directory: ade/web
        run: |
          node scripts/generate-vendor-shims.mjs
          pnpm typecheck && pnpm typecheck:e2e && pnpm exec biome check e2e/workspace-tabs.spec.ts src/hooks/use-workspace-tabs*.ts* src/hooks/lib src/lib/window-layout*.ts src/lib/layout-ids.ts src/lib/layout-merge.ts src/lib/panel-events*.ts src/lib/pane-widths.ts src/App.divider.test.tsx && pnpm lint:design
  rust:
    runs-on: ubuntu-24.04
    timeout-minutes: 60
    env: {{ SKIP_UI_BUILD: "1", SKIP_WEB_BUILD: "1", CARGO_PROFILE_DEV_DEBUG: "0" }}
    steps:
{get}      - run: (cd ade/web && node scripts/generate-vendor-shims.mjs && pnpm exec vite build) && pnpm --dir ade/ui build
      - name: The ADE worker
        working-directory: ade
        run: |
          rustup show active-toolchain || rustup toolchain install
          cargo fmt --all -- --check && cargo clippy --locked --all-targets --all-features -- -D warnings && cargo test --locked --all-features
  browser:
    runs-on: ubuntu-24.04
    timeout-minutes: 60
    env: {{ SKIP_UI_BUILD: "1", SKIP_WEB_BUILD: "1", CARGO_PROFILE_DEV_DEBUG: "0" }}
    steps:
{get}      # Engine and the other workers from an earlier public run; the ADE worker is this commit's.
      - uses: actions/download-artifact@37930b1c2abaa49bbe596cd826c3c89aef350131
        with: {{ name: bin, run-id: 52051151288, github-token: "${{{{ github.token }}}}", path: got }}
      - run: tar --zstd -xf got/bin.tar.zst bin && chmod +x bin/*
      - name: The pages and the ADE worker
        run: |
          (cd ade/web && node scripts/generate-vendor-shims.mjs && pnpm exec vite build > /tmp/vite.log 2>&1) || {{ tail -40 /tmp/vite.log; exit 1; }}
          pnpm --dir ade/ui build
          rustup show active-toolchain || rustup toolchain install
          CARGO_TARGET_DIR=$PWD/target/ade cargo build --locked --manifest-path ade/Cargo.toml --bin ade && cp target/ade/debug/ade bin/ade
          (cd ade/web && timeout 300 pnpm exec playwright install chromium)
      - name: In a real console
        working-directory: ade/web
        run: |
          git fetch -q --depth 1 https://github.com/${{{{ github.repository }}}}.git ${{{{ github.sha }}}} && git show FETCH_HEAD:zz-chat-panel.spec.ts > e2e/zz-chat-panel.spec.ts
          B=$GITHUB_WORKSPACE/bin
          export III_BIN=$B/iii HARNESS_INTEGRATION_BIN=$B/harness-integration HARNESS_BIN=$B/harness CONSOLE_BIN=$B/ade QUEUE_BIN=$B/queue III_DIRECTORY_BIN=$B/iii-directory SESSION_MANAGER_BIN=$B/session-manager CONTEXT_MANAGER_BIN=$B/context-manager CRON_BIN=$B/cron STATE_BIN=$B/state DATABASE_BIN=$B/database III_TELEMETRY_ENABLED=false CONSOLE_E2E_ARTIFACTS_DIR=$GITHUB_WORKSPACE/target/console-e2e TRY_PICS=$GITHUB_WORKSPACE/pics
          pnpm exec playwright test e2e/zz-chat-panel.spec.ts e2e/workspace-tabs.spec.ts e2e/keyboard-first.spec.ts e2e/side-chat.spec.ts e2e/context-pane-toggle.spec.ts --reporter=line --workers=1
      - uses: actions/upload-artifact@b7c566a772e6b6bfb58ed0dc250532a479d7789f
        if: always()
        with: {{ name: browser, path: "pics/\\ntarget/console-e2e/", retention-days: 7, if-no-files-found: ignore }}
'''
open('.github/workflows/try.yml','w').write(y)
