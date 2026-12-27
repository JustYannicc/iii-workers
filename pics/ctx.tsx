import { createContext, useContext } from 'react'
export const Ctx = createContext<any>(null)
export const useConversationsCtxOptional = () => useContext(Ctx)
export const useConversationsCtx = () => useContext(Ctx)
export const ConversationsProvider = ({ children }: any) => children
