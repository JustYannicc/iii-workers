import type { Page } from '@playwright/test'
import type { ListRequest } from '../src/pages/Items/types'
import { expect, test } from './harness-stack'
import {
  HEAD,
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
  viewport: { width: 1600, height: 900 },
})
const picture = async (page: Page, name: string) => {
  await page.mouse.move(2, 2)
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

test('pictures for the descriptions', async ({ page, stack }) => {
  const branch = (head: string) => ({ head, base: 'main', head_sha: HEAD })
  const bo = { id: 'bo', name: 'Bo Lind' }
  const items = [
    pullRequest('41', {
      title: 'Show the tide table for the whole winter',
      branch: branch('tide/winter-table'),
      labels: [{ name: 'feature' }],
      size: { additions: 210, deletions: 14, files: 3 },
      checks: { total: 5, passed: 3, failed: 1, running: 1 },
    }),
    pullRequest('39', {
      title: 'Update the harbour guide',
      branch: branch('docs/guide'),
      checks: { total: 5, passed: 5, failed: 0, running: 0 },
      review: { state: 'approved' },
    }),
    pullRequest('38', {
      title: 'The lamps go on at dusk, also when the clock is wrong',
      branch: branch('fix/lamps-at-dusk'),
      author: bo,
      review: { state: 'waiting', wants_me: true },
    }),
  ]
  const check = (id: string, name: string, state: string, more = {}) => ({
    id,
    name,
    group: 'CI',
    state,
    url: `https://harbor.example/runs/${id}`,
    ...more,
  })
  const lines = [
    'const days = 120',
    'export function tideTable(start: Date) {',
    '  const rows = []',
    '  for (let day = 0; day < days; day++) rows.push(tideOn(start, day))',
    '  return rows',
    '}',
  ]
  const service = await serve(stack, {
    'items::list': (request: ListRequest) => listOf(items, request),
    'items::read': () =>
      readingOf(items[0], {
        can: [
          act('comment', false),
          act('review', false, {
            needs: [
              { field: 'body', name: 'Summary', required: false },
              {
                field: 'comments',
                name: 'Comments',
                required: false,
                of: 'line_comments',
              },
            ],
          }),
        ],
        talk: [
          {
            id: 'c1',
            at: '2026-12-02T12:00:00Z',
            kind: 'comment',
            who: mira,
            body: { markup: 'markdown', value: 'The table is right now, see #39.' },
          },
        ],
        checks: [
          check('71', 'tests (linux)', 'failed', {
            can: [act('log', false), act('rerun_check', true)],
          }),
          check('73', 'types', 'running'),
          check('74', 'lint', 'passed'),
        ],
      }),
    'items::files': () => ({
      head_sha: HEAD,
      files: [
        {
          path: 'src/tide/table.ts',
          status: 'modified',
          additions: 4,
          deletions: 1,
          patch: `@@ -1,3 +1,6 @@\n-const days = 30\n+${lines.join('\n+')}\n`,
        },
      ],
      total: 1,
      threads: [
        {
          id: 't1',
          at: '2026-12-02T12:00:00Z',
          kind: 'thread',
          who: bo,
          body: { markup: 'markdown', value: 'Does it stop at the end of the year?' },
          on: { path: 'src/tide/table.ts', new_line: 4, head_sha: HEAD },
          resolved: false,
        },
      ],
      problems: [],
      read_at: new Date().toISOString(),
      refresh_after_ms: 60 * 60_000,
    }),
    log: () => ({
      steps: [
        {
          job: 'tests (linux)',
          step: 'Run the tests',
          errors: ['AssertionError: expected 3 events, got 2'],
          lines: [
            ...Array.from({ length: 40 }, (_, n) => `✓ tide case ${n + 1}`),
            'FAIL src/tide/replay.test.ts > replays what was missed',
            'AssertionError: expected 3 events, got 2',
            '    at src/tide/replay.test.ts:42:18',
          ],
          left_out: 1120,
        },
      ],
    }),
  })
  try {
    await openPullRequests(page, stack)
    await expect(rowOf(page, items[0])).toBeVisible()
    await picture(page, '1-list')
    await rowOf(page, items[0]).click()
    const pane = page.locator('[data-item-pane]')
    await expect(pane).toContainText('tests (linux)')
    await picture(page, '2-item')
    await pane.getByRole('button', { name: /^Log of CI/ }).first().click()
    await expect(page.getByText('AssertionError: expected 3')).toBeVisible()
    await picture(page, '3-log')
    await page.keyboard.press('Escape')
    await pane.getByRole('tab', { name: /^Code/ }).click()
    await expect(pane).toContainText('Does it stop')
    await picture(page, '4-code')
  } finally {
    await service.stop()
  }
})
