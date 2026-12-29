import { components as all } from '../src/lib/console-api'
const mode = location.search
const Broken = () => { throw new Error('no engine') }
export const components: any = mode.includes('old') ? { ...all, SharedTerminal: undefined } : mode.includes('broken') ? { ...all, SharedTerminal: Broken } : all
const c = all as any
export const Breadcrumb = c.Breadcrumb, Button = c.Button, EmptyState = c.EmptyState, IconButton = c.IconButton, StatusBar = c.StatusBar, StatusDot = c.StatusDot, StatusPanel = c.StatusPanel, Toolbar = c.Toolbar
