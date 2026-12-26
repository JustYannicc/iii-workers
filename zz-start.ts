import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { expect, type HarnessStack } from './harness-stack'

const textOf = (error: unknown) => String((error as { message?: string }).message ?? JSON.stringify(error))

/** Waits for the page's connection and a model for a new chat. Without one nothing can be sent: it stops with what it takes to see why. */
export async function startReady(page: Page, stack: HarnessStack, say: (...words: unknown[]) => void, picture: () => Promise<unknown>) {
  const { model, run_root } = stack.ready
  const ask = async (id: string, payload: Record<string, unknown>) => JSON.stringify(await stack.invoke(id, payload).catch((error: unknown) => ({ error: textOf(error) })))
  try {
    await expect(page.getByRole('button', { name: /^Engine: .*, Connected/ })).toBeVisible({ timeout: 30_000 })
    for (const wait of [0, 2_000]) {
      await page.waitForTimeout(wait)
      await expect(page.getByText('No models')).toHaveCount(0, { timeout: 20_000 })
      await expect(page.getByText('Loading…', { exact: true })).toHaveCount(0, { timeout: 20_000 })
    }
    const models = await ask('harness::harnesses::models', { harness: 'iii' })
    say('models', models.slice(0, 600))
    expect(models).toContain(model.id)
  } catch (error) {
    // All of it now: after the throw the stack is taken down, and then nothing answers any more.
    await picture().catch(() => undefined)
    say('START engine button', await page.getByRole('button', { name: /^Engine: / }).first().getAttribute('aria-label', { timeout: 2_000 }).catch(textOf))
    say('START console answers', await fetch(stack.consoleUrl).then((r) => r.status, textOf))
    try {
      say('START console process', execFileSync('pgrep', ['-fa', process.env.CONSOLE_BIN as string], { encoding: 'utf8' }).slice(0, 600))
    } catch {
      say('START console process: none')
    }
    say('START models', (await ask('harness::harnesses::models', { harness: 'iii' })).slice(0, 900))
    say('START providers with a function', (await ask('engine::functions::list', { prefix: 'provider::', include_internal: true })).match(/provider::[^"]+/g))
    const logs = path.join(run_root, 'logs')
    try {
      for (const name of readdirSync(logs).filter((n) => /console|ade/.test(n))) say(`START ${name}`, readFileSync(path.join(logs, name), 'utf8').slice(-2_500))
    } catch (missing) {
      say('START logs', textOf(missing))
    }
    throw new Error(`the console is not ready: ${textOf(error).slice(0, 400)}`)
  }
}
