"""Takes one guard out at a time; each has to make a test fail."""
import subprocess, sys
K = 'ade/web/src/components/chat/pasted-keys/use-pasted-keys.tsx'; S = 'ade/web/src/lib/pasted-keys/store.ts'
R = 'harness/ui/src/ask/secret/SecretRequestCard.tsx'
ADE = ('ade/web', ['src/lib/pasted-keys', 'src/components/chat/Composer.pasted-keys.test.tsx']); UI = ('harness/ui', ['src/ask/secret.test.tsx'])
CASES = [
 ('sends with an undecided key', K, 'if (pending.length === 0) return false', 'if (pending.length >= 0) return false', ADE),
 ('gives a key to another chat', K, 'if (card.sessionId !== sessionId) return', '', ADE),
 ('ignores paste as text', K, "|| asText) return", ") return", ADE),
 ('catches keys nobody can ask for', K, "if (!enabled || ", "if (", ADE),
 ('keeps a saved key', K, "return forgetKept(sessionId, card.names)", "return", ADE),
 ('keeps a key for good', S, 'export const KEPT_MS = 60 * 60 * 1000', 'export const KEPT_MS = 60 * 60 * 1000\nconst LONGER = 9e9', ADE, 'Date.now() + KEPT_MS', 'Date.now() + LONGER'),
 ('keeps two keys of one name', S, 'if (doubledNames(chat).size > 0) return []', '', ADE),
 ('asks for open fields too', R, 'const hidden = inputs.filter((input) => input.secret)', 'const hidden = inputs', UI),
 ('says it is that key after a change', R, '    setFilledIn([])\n', '', UI),
 ('does not tell the chat it was saved', R, "tellChat(formRef.current, { sessionId, names, state: 'saved' })", '', UI),
]
survived = []
for name, path, a, b, (folder, tests), *more in CASES:
    whole = open(path).read(); s = whole; pairs = [(a, b)] + ([tuple(more)] if more else [])
    for x, y in pairs:
        assert s.count(x) == 1, (name, s.count(x)); s = s.replace(x, y)
    open(path, 'w').write(s)
    r = subprocess.run(['node', 'node_modules/vitest/vitest.mjs', 'run', *tests], cwd=folder, capture_output=True, text=True)
    open(path, 'w').write(whole)
    print(('caught  ' if r.returncode else 'SURVIVED'), name, flush=True)
    if not r.returncode: survived.append(name)
sys.exit(1 if survived else 0)
