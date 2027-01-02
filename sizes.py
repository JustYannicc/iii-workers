"""What the console's first page loads: the files index.html names and everything they import at once."""
import os, re, subprocess, sys
APP = 'ade/web/src/App.tsx'
LAZY = {
    'Workers': "const Workers = lazy(() =>\n  import('@/pages/Workers').then(({ Workers }) => ({ default: Workers })),\n)\n",
    'Configuration': "const Configuration = lazy(() =>\n  import('@/pages/Configuration').then(({ Configuration }) => ({\n    default: Configuration,\n  })),\n)\n",
}
GROUP = """  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: (id, ctx) => {
                const seen = new Set([id])
                for (const one of seen) {
                  const info = ctx.getModuleInfo(one)
                  if (info?.isEntry) return 'first'
                  for (const by of info?.importers ?? []) seen.add(by)
                }
                return null
              },
            },
          ],
        },
      },
    },
  },
  plugins: [react(),"""
def sh(cmd): subprocess.run(cmd, shell=True, check=True)
def at_once(name):
    s = open(APP).read(); assert s.count(LAZY[name]) == 1
    s = s.replace(LAZY[name], '')
    a = "import { ExtPage } from '@/pages/Ext'\n"; assert s.count(a) == 1
    open(APP, 'w').write(s.replace(a, f"import {{ {name} }} from '@/pages/{name}'\n" + a))
def variant(words):
    for w in words:
        if w == 'group':
            p = 'ade/web/vite.config.ts'; s = open(p).read(); a = '  plugins: [react(),'; assert s.count(a) == 1
            open(p, 'w').write(s.replace(a, GROUP))
        elif w == '3887':
            sh("curl -fsSL --retry 6 --retry-all-errors -o /tmp/3887.diff https://github.com/iii-hq/workers/pull/3887.diff && git apply --3way --exclude='*CHANGELOG.md' --exclude='*.spec.ts' /tmp/3887.diff || git apply --reject --exclude='*CHANGELOG.md' --exclude='*.spec.ts' /tmp/3887.diff || true")
        elif w: at_once(w)
def measure(label):
    d = 'ade/web/dist'; h = open(d + '/index.html').read()
    seen, todo = set(), [x.split('/')[-1] for x in re.findall(r'/assets/[\w.-]+\.(?:js|css)', h)]
    while todo:
        n = todo.pop()
        if n in seen: continue
        seen.add(n)
        if n.endswith('.js'):
            todo += re.findall(r'(?:from|import)\s*["\']\./([\w.-]+\.js)["\']', open(f'{d}/assets/{n}').read())
    size = {n: os.path.getsize(f'{d}/assets/{n}') for n in seen}
    print(f'RESULT {label}: {len(seen)} files, {sum(size.values()) // 1000} kB', flush=True)
    for n, b in sorted(size.items(), key=lambda x: -x[1]): print(f'  {b // 1000} {n}', flush=True)
for line in sys.argv[1:]:
    label, repo, commit, words = line.split('|')
    sh(f'git reset -q --hard && git fetch -q --depth 1 https://github.com/{repo}.git {commit} && git checkout -q FETCH_HEAD && pnpm install --frozen-lockfile --ignore-scripts > /dev/null')
    variant(words.split())
    sh('git status --short | head; cd ade/web && rm -rf dist && pnpm exec vite build > /tmp/build.log 2>&1 || { tail -30 /tmp/build.log; exit 1; }')
    measure(label)
