import { defineConfig } from '@playwright/test'
import stress from './playwright.config'
export default defineConfig({ ...stress, testMatch: ['zz-shortcuts.spec.ts'], webServer: undefined, timeout: 120_000 })
