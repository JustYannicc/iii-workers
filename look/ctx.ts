// The panel's chats, kept on this page.
export * from '../src/lib/conversations-context'
import { useSyncExternalStore } from 'react'
export const store = { value: {} as Record<string, unknown>, heard: new Set<() => void>() }
export const change = (next: Record<string, unknown>) => { store.value = { ...store.value, ...next }; for (const f of store.heard) f() }
const use = () => useSyncExternalStore((f) => { store.heard.add(f); return () => store.heard.delete(f) }, () => store.value)
export const useConversationsCtx = use as never as () => never
export const useConversationsCtxOptional = use as never as () => never
