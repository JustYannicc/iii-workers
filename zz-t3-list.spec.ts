import type { Page } from '@playwright/test'
import type { ListRequest } from '../src/pages/Items/types'
import { expect, test } from './harness-stack'
import {
  listOf,
  mira,
  openPullRequests,
  pullRequest,
  readingOf,
  rowOf,
  serve,
} from './items-service'

test.use({
  scenario: 'streamed-text',
  colorScheme: 'dark',
  deviceScaleFactor: 2,
})
const picture = async (page: Page, name: string) => {
  await page.waitForTimeout(700)
  await page.screenshot({ path: `${process.env.TRY_PICS}/${name}.png` })
}
const act = (action: string, asks: boolean, more = {}) => ({
  action,
  function_id: `harbor::${action}`,
  input: { job_id: 71 },
  asks,
  ...more,
})

for (const phone of [true])
test(`pictures on a ${phone ? 'phone' : 'computer'}`, async ({ page, stack }) => {
  const at = (name: string) => picture(page, `${phone ? 'phone' : 'computer'}-${name}`)
  const branch = (head: string) => ({
    head,
    base: 'main',
    head_sha: 'a'.repeat(40),
  })
  const items = [
    pullRequest('1', {
      title: 'Show the tide table for the whole winter',
      branch: branch('tide/winter-table'),
      labels: [{ name: 'feature' }, { name: 'tide' }],
      size: { additions: 210, deletions: 14, files: 9 },
      checks: { total: 5, passed: 3, failed: 1, running: 1 },
    }),
    pullRequest('2', {
      title: 'The harbour lamps go on at dusk, also when the clock is wrong',
      branch: branch('fix/the-lamps-go-on-when-the-clock-is-wrong-or-missing'),
      author: { id: 'bo', name: 'Bo Lind' },
      scope: 'quay/lamps',
    }),
    pullRequest('3', { title: 'Update docs', branch: branch('docs') }),
  ]
  const check = (id: string, name: string, state: string, more = {}) => ({
    id,
    name,
    group: 'CI',
    state,
    url: `https://harbor.example/runs/${id}`,
    ...more,
  })
  const service = await serve(stack, {
    'items::list': (request: ListRequest) => listOf(items, request),
    'items::read': () =>
      readingOf(items[0], {
        talk: [
          {
            id: 'c1',
            at: '2026-12-02T12:00:00Z',
            kind: 'comment',
            who: mira,
            body: { markup: 'markdown', value: 'The table is right now.' },
          },
        ],
        checks: [
          check('71', 'tests (linux, node 22)', 'failed', {
            can: [act('log', false), act('rerun_check', true)],
          }),
          check('72', 'tests (windows)', 'failed', {
            can: [
              act('log', false),
              act('rerun_check', true, {
                blocked: { why: 'Other jobs of this run are not done yet.' },
              }),
            ],
          }),
          check('73', 'types', 'running'),
          check('74', 'lint', 'passed'),
          check('75', 'preview', 'failed', { optional: true, group: null }),
        ],
      }),
    log: () => ({
      steps: [
        {
          job: 'tests (linux, node 22)',
          step: 'Run the tests',
          errors: [
            'AssertionError: expected 3 events, got 2',
            'Process completed with exit code 1.',
          ],
          lines: [
            ...Array.from({ length: 80 }, (_, n) => `✓ tide case ${n + 1}`),
            'FAIL src/tide/replay.test.ts > replays what was missed while the harbour was closed',
            'AssertionError: expected 3 events, got 2',
            '    at src/tide/replay.test.ts:42:18',
            'Process completed with exit code 1.',
          ],
          left_out: 1120,
        },
      ],
    }),
  })
  try {
    await openPullRequests(page, stack)
    if (phone) {
      await page.setViewportSize({ width: 412, height: 915 })
      await page.getByRole('button', { name: 'show panel 2' }).click()
    }
    await expect(rowOf(page, items[0])).toBeVisible()
    await at('1-list')
    const box = page.getByPlaceholder('Search, or paste an address')
    await box.fill('table mira')
    await at('2-search')
    await box.fill('')
    await rowOf(page, items[0]).click()
    const pane = page.locator('[data-item-pane]')
    await pane.getByRole('button', { name: /^Checks: / }).click()
    await at('3-popover')
    await page.keyboard.press('Escape')
    const log = pane.getByRole('button', { name: /^Log of CI . tests .linux/ })
    await log.scrollIntoViewIfNeeded()
    await at('4-checks')
    await log.click()
    await expect(page.getByText('AssertionError: expected 3')).toBeVisible()
    await at('5-log')
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /^Run CI . tests/ })
      .click()
    await at('6-question')
  } finally {
    await service.stop()
  }
})
