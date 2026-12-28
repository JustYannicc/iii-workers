import type { Page } from '@playwright/test'
import type { ListRequest } from '../src/pages/Items/types'
import { expect, test } from './harness-stack'
import { HEAD, listOf, openPullRequests, pullRequest, readingOf, rowOf, serve } from './items-service'

test.use({ scenario: 'streamed-text', colorScheme: 'dark', deviceScaleFactor: 2 })
test.setTimeout(240_000)

const PICS = process.env.TRY_PICS as string
const CREDITS = 'Remove agent credits when merging'
const METHOD = 'Default merge method'
const COMPUTER = { width: 1440, height: 900 }
const PHONE = { width: 390, height: 844 }

const picture = async (page: Page, name: string) => {
  // Until every fade has ended.
  await page.waitForTimeout(700)
  await page.screenshot({ path: `${PICS}/${name}.png` })
}

test('the repository settings, for real', async ({ page, stack }) => {
  const settings = async () =>
    ((await stack.invoke('harness::chat-settings::get', {})) as { repositories: object }).repositories
  for (const [name, color, repositories] of [
    ['ferry', 'blue', { merge_method: 'rebase' }],
    ['tide-tables', 'green', undefined],
    ['lantern-ui', 'amber', { remove_agent_credits: false }],
  ] as const)
    await stack.invoke('harness::projects::create', {
      name,
      color,
      folders: [`/home/ada/${name}`],
      ...(repositories ? { repositories } : {}),
    })
  expect(await settings()).toEqual({ remove_agent_credits: true, merge_method: null })

  const open = async () => {
    await page.goto(new URL('#/configuration', stack.consoleUrl).href)
    await page.reload()
    const heading = page.getByRole('heading', { name: 'Repositories', exact: true })
    const general = page.getByRole('button', { name: 'General', exact: true }).first()
    await expect(heading.or(general).first()).toBeVisible({ timeout: 30_000 })
    if (!(await heading.isVisible())) await general.click()
    await expect(page.getByText(CREDITS).first()).toBeVisible()
    await heading.evaluate((node) => node.scrollIntoView({ block: 'start' }))
  }
  await page.setViewportSize(COMPUTER)
  await open()
  await picture(page, '1-computer')
  await page.setViewportSize(PHONE)
  await open()
  await picture(page, '5-phone')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.setViewportSize(COMPUTER)
  await open()

  // Chosen, kept by the harness, and still there after a reload.
  await page.getByRole('combobox', { name: METHOD }).click()
  await page.getByRole('option', { name: 'Squash and merge' }).click()
  await expect.poll(settings).toEqual({ remove_agent_credits: true, merge_method: 'squash' })
  await page.getByRole('switch', { name: CREDITS }).click()
  await expect.poll(settings).toEqual({ remove_agent_credits: false, merge_method: 'squash' })
  await open()
  await expect(page.getByRole('combobox', { name: METHOD })).toContainText('Squash and merge')
  await expect(page.getByRole('switch', { name: CREDITS })).not.toBeChecked()
  await picture(page, '2-computer-changed')
  await page.getByRole('button', { name: 'Back to removing them' }).click()
  await expect.poll(settings).toEqual({ remove_agent_credits: true, merge_method: 'squash' })
  // The arrow is gone, the focus isn't.
  await expect(page.getByRole('switch', { name: CREDITS })).toBeFocused()

  await page.getByRole('button', { name: `${METHOD}: 1 project differs` }).click()
  await picture(page, '3-projects-that-differ')
  await page.getByRole('menuitem', { name: /ferry/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit project' })
  await expect(dialog.getByText('Agent credits when merging', { exact: true })).toBeVisible()
  await dialog.getByText(METHOD, { exact: true }).scrollIntoViewIfNeeded()
  await picture(page, '4-project')
})

test('a merge without the credit, squashed as it is set', async ({ page, stack }) => {
  await stack.invoke('harness::chat-settings::set', { patch: { repositories: { merge_method: 'squash' } } })
  await page.setViewportSize(COMPUTER)
  const merged: object[] = []
  const service = await serve(stack, {
    'items::list': (request: ListRequest) => listOf([pullRequest('1', { title: 'A wider quay' })], request),
    'items::read': () =>
      readingOf(pullRequest('1', { title: 'A wider quay' }), {
        can: [
          {
            action: 'merge',
            function_id: 'harbor::merge',
            input: { number: 1, head_sha: HEAD },
            asks: true,
            message: true,
            choices: ['merge', 'squash', 'rebase'].map((id) => ({ id, name: id })),
          },
        ],
      }),
    'items::merge-message': ({ method }: { method: string }) => ({
      head_sha: HEAD,
      messages: [
        {
          field: 'body',
          name: `${method === 'squash' ? 'Squash' : 'Merge'} message`,
          value: 'Boats of 40 metres fit now.\n\nCo-authored-by: Bo Lind <bo@harbor.example>\nCo-authored-by: Claude <noreply@anthropic.com>',
        },
      ],
    }),
    merge: (input: object) => {
      merged.push(input)
      return {}
    },
  })
  try {
    await openPullRequests(page, stack)
    await rowOf(page, pullRequest('1')).click()
    await page.getByRole('button', { name: 'Squash message, without agent credits' }).click()
    const message = page.getByRole('region', { name: 'Squash message' })
    await expect(message).toContainText('Bo Lind')
    await expect(message).not.toContainText('Claude')
    await picture(page, '6-merge-message')
    await page.getByRole('button', { name: /^Squash and merge/ }).first().click()
    await page.waitForTimeout(900)
    await page.getByRole('button', { name: /Squash aaaaaaa into main/ }).first().click()
    await expect.poll(() => merged).toEqual([
      {
        number: 1,
        head_sha: HEAD,
        method: 'squash',
        body: 'Boats of 40 metres fit now.\n\nCo-authored-by: Bo Lind <bo@harbor.example>',
      },
    ])
  } finally {
    await service.stop()
  }
})
