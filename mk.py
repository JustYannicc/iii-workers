import subprocess,os
W=os.path.expanduser('~/.t3/scratch/n26/wt/')
c=lambda w: subprocess.check_output(['git','-C',W+w,'rev-parse','HEAD'],text=True).strip()
rows=''.join('          - {name: %s, commit: %s}\n'%(w,c(w)) for w in ['single','questions','antigravity','kiro','pi','rows','fx','registry'])
get='''      - name: Get the commit
        run: |
          git init -q . && git fetch -q --depth 1 https://github.com/JustYannicc/workers.git "$COMMIT" && git checkout -q FETCH_HEAD
          git log --oneline -1
'''
yml=f'''name: Proof of public commits on today's main
on:
  push:
    branches: ["proof/**"]
permissions:
  contents: read
env:
  SKIP_UI_BUILD: "1"
  III_TELEMETRY_ENABLED: "false"
  CARGO_PROFILE_DEV_DEBUG: "0"
  CARGO_PROFILE_TEST_DEBUG: "0"
jobs:
  acp:
    name: acp-client ${{{{ matrix.of.name }}}}
    strategy:
      fail-fast: false
      max-parallel: 8
      matrix:
        of:
{rows}    runs-on: ubuntu-24.04
    timeout-minutes: 60
    env:
      COMMIT: ${{{{ matrix.of.commit }}}}
    steps:
{get}      - name: Build the worker's pages
        run: |
          npm install -g pnpm@11.13.1 && pnpm install --frozen-lockfile --ignore-scripts
          for p in acp-client/ui acp-client/native-ui acp-client/web; do [ ! -d $p ] || pnpm --dir "$p" build; done
      - name: Format
        working-directory: acp-client
        run: rustup show active-toolchain || rustup toolchain install; cargo fmt --all -- --check
      - name: Tests
        if: always()
        working-directory: acp-client
        run: cargo test --locked --all-features --no-fail-fast
      - name: Clippy
        if: always()
        working-directory: acp-client
        run: cargo clippy --locked --all-targets --all-features -- -D warnings
  harness:
    name: harness quiet
    runs-on: ubuntu-24.04
    timeout-minutes: 90
    env:
      COMMIT: {c('quiet')}
    steps:
{get}      - name: Build the worker's pages
        run: |
          npm install -g pnpm@11.13.1 && pnpm install --frozen-lockfile --ignore-scripts
          pnpm --dir harness/ui build
      - name: Get the engine some tests start
        run: |
          mkdir -p "$RUNNER_TEMP/engine" && cd "$RUNNER_TEMP/engine"
          at=https://github.com/iii-hq/iii/releases/download/iii/v0.28.0/iii-x86_64-unknown-linux-gnu
          curl -fsSL --retry 3 -o engine.tar.gz $at.tar.gz && curl -fsSL --retry 3 -o sum $at.sha256
          echo "$(cut -d' ' -f1 sum)  engine.tar.gz" | sha256sum -c -
          tar xzf engine.tar.gz && bin=$(find "$PWD" -name iii -type f | head -1) && chmod +x "$bin" && "$bin" --version
          echo "III_ENGINE_BIN=$bin" >> "$GITHUB_ENV"; dirname "$bin" >> "$GITHUB_PATH"
      - name: Format
        working-directory: harness
        run: rustup show active-toolchain || rustup toolchain install; cargo fmt --all -- --check
      - name: Tests
        if: always()
        working-directory: harness
        run: cargo test --locked --all-features --no-fail-fast
      - name: Clippy
        if: always()
        working-directory: harness
        run: cargo clippy --locked --all-targets --all-features -- -D warnings
  pages:
    name: pages ${{{{ matrix.of.name }}}}
    strategy:
      fail-fast: false
      matrix:
        of:
          - {{name: quiet, commit: {c('quiet')}, tests: "src/components/chat src/components/sidebar src/hooks src/lib src/pages/Configuration", style: "src/components/chat/ChatView.tsx src/hooks/use-conversations.ts src/lib/chat-capabilities.ts"}}
          - {{name: replies, commit: {c('replies')}, tests: "src/components/chat src/lib/turn-summary", style: "src/components/chat/MessageList.tsx src/components/chat/MessageList.interaction.test.tsx src/components/chat/ChatView.tsx"}}
          - {{name: opencode-and-pi, commit: {c('pi')}, tests: "src/lib/backend src/components/chat", style: "src/lib/backend/acp-options.ts src/components/chat/agent-options"}}
          - {{name: rows, commit: {c('rows')}, tests: "src/lib/logos", style: "src/lib/logos src/components/chat/Logos.stories.tsx"}}
    runs-on: ubuntu-24.04
    timeout-minutes: 60
    env:
      COMMIT: ${{{{ matrix.of.commit }}}}
    steps:
{get}      - name: Install
        run: npm install -g pnpm@11.13.1 && pnpm install --frozen-lockfile --ignore-scripts
      - name: Tests
        working-directory: ade/web
        run: node_modules/.bin/vitest run ${{{{ matrix.of.tests }}}}
      - name: Types
        if: always()
        working-directory: ade/web
        run: node_modules/.bin/tsc -b --noEmit && node_modules/.bin/tsc -p tsconfig.e2e.json
      - name: Style
        if: always()
        working-directory: ade/web
        run: node_modules/.bin/biome check ${{{{ matrix.of.style }}}}
'''
open('.github/workflows/proof.yml','w').write(yml)
