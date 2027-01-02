// The tests' data files import vitest, which refuses to load outside of a test: here it is a word without a meaning.
import { registerHooks } from 'node:module'
registerHooks({
  resolve: (name, context, next) => (name === 'vitest' ? { url: 'n36:vitest', shortCircuit: true } : next(name, context)),
  load: (url, context, next) => (url === 'n36:vitest' ? { format: 'module', shortCircuit: true, source: 'const none = () => {}; export const onTestFinished = none, test = none, expect = none, vi = {}, it = none, describe = none, afterEach = none, beforeEach = none;' } : next(url, context)),
})
