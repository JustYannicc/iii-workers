import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { test } from '@playwright/test'
import { buildFixture } from './keys-try-fixture-page'

test('the page with the terminal, as files', async () => {
  test.setTimeout(120_000)
  for (const [name, body] of await buildFixture('keys-try')) {
    const file = `${process.env.TRY_OUT}${name === '/' ? '/index.html' : name}`
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, body)
  }
})
