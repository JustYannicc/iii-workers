import type { ExtensionIii } from '@iii-dev/console-ui'
import { useCallback, useState } from 'react'
import { type ProjectChoice, projectChoice } from './project-scope'

interface Scope {
  choice: ProjectChoice | null
  blocked: string | null
  retryId?: string
}

export function useProjectScope(iii: ExtensionIii) {
  const [scope, setScope] = useState<Scope>({ choice: null, blocked: null })
  const begin = useCallback((requested = '') => {
    const loading = { choice: null, blocked: requested ? 'Checking the project…' : null }
    setScope(loading)
    // A slow answer for an earlier add must not replace the choice in a new draft.
    function apply(next: Scope) {
      setScope((current) => current === loading ? next : current)
    }
    void projectChoice(iii, requested).then(
      (choice) => apply({ choice, blocked: null }),
      () => {
        if (requested) apply({ choice: null, blocked: 'Project unavailable', retryId: requested })
      },
    )
  }, [iii])
  const choose = (value: string) => {
    if (scope.choice) setScope({ choice: { ...scope.choice, value }, blocked: null })
  }
  const retry = scope.retryId ? () => begin(scope.retryId) : null
  return { ...scope, begin, choose, retry }
}
