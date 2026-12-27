import { expect, test } from './harness-stack'
import { check, PICS, type Pull, phonePage, prepare, SHOP } from './zz-kit'

test.use({
  scenario: 'streamed-text',
  viewport: { width: 1440, height: 900 },
  colorScheme: 'light',
  // Without it one click that can't happen eats the whole run.
  actionTimeout: 15_000,
})
// The time a stack takes to start, to live and to end; not the time for steps.
test.setTimeout(240_000)

/**
 * The pull requests of a chat and the choice of what its panel shows, against
 * a made-up `gh`. One test with a stack of its own each: see `STACK_LIVES`.
 */
function panelTest(
  name: string,
  title: string,
  {
    phone = false,
    start = {},
  }: { phone?: boolean; start?: Record<number, Partial<Pull>> },
  steps: (kit: ReturnType<typeof prepare>) => Promise<void>,
) {
  test(title, async ({ page, stack, browser }) => {
    const small = phone ? await phonePage(browser) : null
    const on = small ?? page
    const kit = prepare(name, on, stack, { phone, start })
    try {
      await kit.setUp()
      if (small) {
        await small.setViewportSize({ width: 390, height: 844 })
        await small.waitForTimeout(1_500)
      }
      await steps(kit)
      await kit.finish()
    } catch (error) {
      await on
        .screenshot({ path: `${PICS}/failed-${name}.png` })
        .catch(() => undefined)
      throw error
    } finally {
      kit.stop()
      await small?.context().close()
    }
  })
}

const WAITS = { autoMergeRequest: { mergeMethod: 'SQUASH' } }
/** The longest a row can say of its checks, beside a button. */
const LONG = {
  ...WAITS,
  checks: [
    check('lint', 'fail'),
    check('types', 'fail'),
    ...Array.from({ length: 12 }, (_, i) => check(`test ${i}`, 'pending')),
  ],
}

// 60 s, about 18 of them for the setup. 02, 04 and 05 took 11: done at about 29.
panelTest(
  'rows',
  'the rows, their buttons, and the question (02, 04, 05)',
  {},
  async ({
    step,
    inBoth,
    pane,
    section,
    row,
    act,
    drag,
    question,
    inQuestion,
    cancel,
    focused,
    say,
    wrote,
    read,
    on,
  }) => {
    const head = read(21).headRefOid
    await step('02. One button on each row, for what comes next.', async () => {
      const wanted: [string, number][] = [
        ['Merge', 21],
        ['Resolve', 22],
        ['Ready', 23],
        ['Fix', 24],
        ['Merge', 25],
        ['Merge', 26],
      ]
      for (const [word, number] of wanted)
        await expect(act(word, number), `${word} #${number}`).toBeVisible()
      const all = await section()
        .getByRole('button', { name: /^(Merge|Resolve|Ready|Fix) #/ })
        .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))
      expect(all).toHaveLength(wanted.length)
      await expect(act('Merge', 21)).not.toHaveAttribute(
        'aria-disabled',
        'true',
      )
      for (const [number, why] of [
        [25, 'A review is missing.'],
        [26, 'It builds on #21, which has to go in first.'],
      ] as const) {
        await expect(act('Merge', number)).toHaveAttribute(
          'aria-disabled',
          'true',
        )
        await expect(act('Merge', number)).toHaveAccessibleDescription(why)
      }
      await on.mouse.move(5, 5)
      await inBoth('02-buttons')
      await act('Merge', 25).hover()
      await expect(
        on
          .locator('[data-slot="tooltip-content"]')
          .filter({ hasText: 'A review is missing.' }),
      ).toBeVisible()
      await inBoth('02-blocked-says-why')
      // Playwright itself waits until a greyed button is not grey.
      await act('Merge', 25).click({ force: true })
      await on.waitForTimeout(800)
      await expect(question()).toHaveCount(0)
    })

    await step(
      '05. "Merge" asks, naming the commit and the branch; Cancel and Escape merge nothing.',
      async () => {
        const before = wrote().length
        await act('Merge', 21).click()
        await expect(question()).toBeVisible()
        for (const part of [
          'Merge acme/shop#21?',
          `commit ${head.slice(0, 7)}`,
          'from panel-totals into main',
          'squashed into one commit',
          'Checks: 3 passed.',
        ])
          await expect(question()).toContainText(part)
        // Enter never confirms by accident.
        await expect(inQuestion('Cancel')).toBeFocused()
        await inBoth('05-question')
        await cancel()
        await on.waitForTimeout(400)
        const afterCancel = await focused()
        await act('Merge', 21).click()
        await expect(question()).toBeVisible()
        await on.keyboard.press('Escape')
        await expect(question()).toHaveCount(0)
        await on.waitForTimeout(400)
        const afterEscape = await focused()
        say('focus', { afterCancel, afterEscape })
        expect(wrote()).toHaveLength(before)
        expect(read(21).state).toBe('OPEN')
        expect(afterCancel).toBe('button Merge #21')
        expect(afterEscape).toBe('button Merge #21')
        // Escape was for the question, not for the panel behind it.
        await expect(section()).toBeVisible()
      },
    )

    const staysOnHover = async (name: string) => {
      const edge = await pane().boundingBox()
      if (!edge) throw new Error('no pane')
      say('pane', name, edge)
      for (const [word, number] of [
        ['Merge', 21],
        ['Resolve', 22],
        ['Fix', 24],
      ] as const) {
        const button = act(word, number)
        await row(number).hover({ position: { x: 60, y: 12 } })
        await on.waitForTimeout(300)
        await expect(button).toBeVisible()
        const seen = await button.evaluate((el) => {
          let opacity = 1
          for (let at: Element | null = el; at; at = at.parentElement)
            opacity *= Number(getComputedStyle(at).opacity)
          const box = el.getBoundingClientRect()
          const top = document.elementFromPoint(
            box.x + box.width / 2,
            box.y + box.height / 2,
          )
          return {
            opacity,
            onTop: el.contains(top),
            x: box.x,
            right: box.right,
          }
        })
        const menu = await row(number)
          .getByRole('button', { name: /^Actions for/ })
          .boundingBox()
        say('on hover', name, number, seen, menu)
        expect(seen.opacity).toBeGreaterThan(0.95)
        expect(seen.onTop).toBe(true)
        expect(seen.right).toBeLessThanOrEqual(edge.x + edge.width)
        expect(menu?.x ?? 0).toBeGreaterThanOrEqual(seen.right - 1)
        expect((menu?.x ?? 0) + (menu?.width ?? 0)).toBeLessThanOrEqual(
          edge.x + edge.width,
        )
      }
    }

    await step(
      '04. In a panel of 280 every button is whole and stays while the pointer is on the row.',
      async () => {
        await drag(260)
        const width = (await pane().boundingBox())?.width ?? 0
        say('narrow', width)
        expect(width).toBeLessThan(300)
        await staysOnHover('narrow')
        await on.mouse.move(5, 5)
        await inBoth('04-narrow')
      },
    )
  },
)

// 60 s, about 18 of them for the setup. 12 took 4 and 12b 3, 12c is estimated
// at 5: done at about 32.
panelTest(
  'waits',
  '"merge when ready" is in sight on the row (12, 12b, 12c)',
  { start: { 24: LONG, 27: WAITS } },
  async ({
    step,
    inBoth,
    open,
    pane,
    row,
    act,
    menu,
    menuOf,
    whenReady,
    asked,
    armed,
    readIt,
    armedIsWhole,
    drag,
    question,
    say,
    call,
    calls,
    wrote,
    read,
    session_id,
    on,
  }) => {
    const waiting = read(25).headRefOid
    await step(
      '12. The second click hands that commit to GitHub, and one click turns it off again.',
      async () => {
        const before = wrote().length
        await menuOf(25)
        await whenReady().click()
        await expect(armed()).toBeVisible()
        await readIt()
        await armed().click()
        await expect(menu()).toHaveCount(0)
        await expect(question()).toHaveCount(0)
        await expect(row(25)).toContainText('merge when ready', {
          timeout: 20_000,
        })
        await expect(act('Merge', 25)).toHaveCount(0)
        await armedIsWhole('usual width', 25)
        await inBoth('12-waits')
        await menuOf(25)
        await expect(whenReady()).toHaveAttribute('aria-checked', 'true')
        await whenReady().click()
        await expect(row(25)).not.toContainText('merge when ready', {
          timeout: 20_000,
        })
        say('when ready', wrote().slice(before))
        expect(wrote().slice(before)).toEqual([
          `pr merge 25 -R acme/shop --auto --squash --match-head-commit ${waiting}`,
          'pr merge 25 -R acme/shop --disable-auto',
        ])
        expect(read(25).autoMergeRequest).toBeNull()
        expect(read(25).state).toBe('OPEN')
      },
    )

    await step(
      '12b. One that is only named in the chat is read when its menu opens, and merges like the others.',
      async () => {
        const looks = () =>
          calls().filter((line) => line.startsWith('pr view 28 '))
        const start = wrote().length
        say(
          'named',
          await call('session::append', {
            session_id,
            message: {
              role: 'user',
              content: [{ type: 'text', text: `And ${SHOP}/pull/28 later.` }],
              timestamp: Date.now(),
            },
          }),
        )
        await expect(async () => {
          await open()
          await expect(row(28)).toBeVisible({ timeout: 2_000 })
        }).toPass({ timeout: 20_000 })
        expect(looks()).toEqual([])
        await menuOf(28)
        await expect(whenReady()).not.toHaveAttribute('aria-disabled', 'true', {
          timeout: 20_000,
        })
        expect(looks()).toHaveLength(1)
        const head = read(28).headRefOid
        const item = menu().getByRole('menuitemcheckbox', {
          name: asked('turn-on-auto-merge', 28),
          exact: true,
        })
        await whenReady().click()
        await expect(item).toBeVisible()
        await on.screenshot({ path: `${PICS}/12b-named.png` })
        await readIt()
        await item.click()
        await armedIsWhole('usual width', 28)
        expect(wrote().slice(start)).toEqual([
          `pr merge 28 -R acme/shop --auto --squash --match-head-commit ${head}`,
        ])
      },
    )

    await step(
      '12c. The words are whole beside a button, without one, and in a panel of 280.',
      async () => {
        // #24 has "Fix" beside it and a long word about its checks, #27 has no
        // button, #28 is only named in the chat.
        await expect(act('Fix', 24)).toBeVisible()
        await expect(row(24)).toContainText('2 failing · 12 running')
        for (const number of [24, 27, 28])
          await armedIsWhole('usual width', number)
        await inBoth('12c-usual')
        await drag(260)
        const width = (await pane().boundingBox())?.width ?? 0
        say('narrow', width)
        expect(width).toBeLessThan(300)
        const cut: number[] = []
        for (const number of [24, 27, 28])
          await armedIsWhole('narrow', number).catch((error: Error) => {
            say('cut off', number, error.message.slice(0, 300))
            cut.push(number)
          })
        await inBoth('12c-narrow')
        expect(cut).toEqual([])
      },
    )
  },
)

// 60 s, about 18 of them for the setup. 14 and 15 took 7, 11c is estimated at 5:
// done at about 30.
panelTest(
  'list',
  'dismissed ones, the sections, and a merge now (14, 15, 11c)',
  {},
  async ({
    step,
    inBoth,
    pane,
    section,
    row,
    reread,
    act,
    menu,
    menuOf,
    whenReady,
    asked,
    armed,
    sections,
    tick,
    say,
    wrote,
    change,
    on,
  }) => {
    await step('14. A dismissed one is counted, and comes back.', async () => {
      await menuOf(21)
      await on.getByRole('menuitem', { name: 'Dismiss', exact: true }).click()
      const shown = section().getByRole('button', {
        name: 'Show dismissed · 1',
      })
      await expect(shown).toBeVisible({ timeout: 20_000 })
      await expect(row(21)).toHaveCount(0)
      await expect(shown).toHaveAttribute('aria-expanded', 'false')
      await shown.click()
      const back = section().getByRole('button', {
        name: 'Show acme/shop#21 again',
        exact: true,
      })
      await expect(back).toBeVisible()
      await expect(back).toContainText('Show totals in the till')
      await inBoth('14-dismissed')
      await back.click()
      await expect(row(21)).toBeVisible({ timeout: 20_000 })
      await expect(section().getByText(/Show dismissed/)).toHaveCount(0)
    })

    await step(
      '15. A right-click opens the list of sections; one row can go, the context window can come.',
      async () => {
        const project = pane().getByRole('region', {
          name: 'Project',
          exact: true,
        })
        await project
          .getByRole('button', { name: 'Project' })
          .first()
          .click({ button: 'right' })
        await expect(sections()).toBeVisible()
        await expect(
          sections().getByText('Servers', { exact: true }),
        ).toHaveCount(0)
        // Each row of Project has a tick, and there is none for what isn't here.
        const listed = (await sections().locator('label').allInnerTexts()).map(
          (text) => text.replace(/\s+/g, ' ').trim(),
        )
        say('listed', listed)
        for (const name of [
          'Folder',
          'Branch',
          'Changed files',
          'Create pull request',
        ])
          expect(listed.some((text) => text.startsWith(name))).toBe(true)
        expect(listed.filter((text) => /^(Scripts|Commit)/.test(text))).toEqual(
          [],
        )
        await inBoth('15-sections')
        await tick(/^Branch/).click()
        await tick(/^Context window/).click()
        const limits = tick(/^Limits/)
        const hasLimits = (await limits.count()) > 0
        if (hasLimits) await limits.click()
        await on.waitForTimeout(1_500)
        if (hasLimits) await limits.scrollIntoViewIfNeeded()
        await on.screenshot({ path: `${PICS}/15-chosen.png` })
        await on.keyboard.press('Escape')
        await expect(sections()).toHaveCount(0)
        await expect(
          project.getByRole('button', { name: 'Branch panel-totals' }),
        ).toHaveCount(0)
        const context = pane().getByRole('region', {
          name: 'Context window',
          exact: true,
        })
        await expect(context).toBeVisible({ timeout: 20_000 })
        await expect(context).toContainText('% used')
        say('context', await context.innerText())
        // Nobody has an account here: ticked, and still no empty card.
        await expect(
          pane().getByRole('region', { name: 'Limits', exact: true }),
        ).toHaveCount(0)
        await context.scrollIntoViewIfNeeded()
        await inBoth('15-context-window')
        await pane()
          .getByRole('button', { name: 'Sections', exact: true })
          .click()
        await sections()
          .getByRole('button', { name: 'Reset to default' })
          .click()
        await on.keyboard.press('Escape')
        await expect(context).toHaveCount(0)
        await expect(
          project.getByRole('button', { name: 'Branch panel-totals' }),
        ).toBeVisible()
      },
    )

    await step(
      '11c. With nothing missing the item is grey and points at Merge.',
      async () => {
        try {
          change(25, { mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED' })
          await reread()
          await expect(act('Merge', 25)).not.toHaveAttribute(
            'aria-disabled',
            'true',
          )
          const before = wrote().length
          await menuOf(25)
          await expect(whenReady()).toHaveAttribute('aria-disabled', 'true')
          await expect(whenReady()).toHaveAccessibleDescription(
            'ready: use Merge',
          )
          await on.screenshot({ path: `${PICS}/11c-ready.png` })
          await whenReady().click({ force: true })
          await on.waitForTimeout(500)
          await expect(armed()).toHaveCount(0)
          expect(wrote()).toHaveLength(before)
          await on.keyboard.press('Escape')
          // Checks that are not required still run: the row has no Merge, so
          // the item asks about a merge now itself.
          await menuOf(27)
          await expect(whenReady()).not.toHaveAttribute('aria-disabled', 'true')
          await whenReady().click()
          await expect(
            menu().getByRole('menuitemcheckbox', {
              name: asked('merge', 27),
              exact: true,
            }),
          ).toBeVisible()
          await expect(
            menu().getByRole('menuitemcheckbox', { name: asked('merge', 27) }),
          ).toContainText(
            'Merges at once. If main has a merge queue, it goes in there instead.',
          )
          await on.screenshot({ path: `${PICS}/11c-merges-now.png` })
          expect(wrote()).toHaveLength(before)
          await on.keyboard.press('Escape')
        } finally {
          change(25, {
            mergeStateStatus: 'BLOCKED',
            reviewDecision: 'REVIEW_REQUIRED',
          })
          await on.keyboard.press('Escape')
          await reread()
        }
      },
    )
  },
)

// 60 s, about 20 of them for the setup. Estimated at 6: done at about 26.
// #23 is ready from the start here.
panelTest(
  'phone',
  'on a phone (16, 16a)',
  {
    phone: true,
    start: {
      23: { isDraft: false, mergeStateStatus: 'CLEAN' },
      24: LONG,
      27: WAITS,
    },
  },
  async ({ step, inBoth, row, act, armedIsWhole, say }) => {
    await step(
      '16. On a phone every button is in sight and wide enough for its row.',
      async () => {
        for (const [word, number] of [
          ['Resolve', 22],
          ['Merge', 23],
          ['Fix', 24],
          ['Merge', 25],
        ] as const) {
          const box = await act(word, number).boundingBox()
          const menu = await row(number)
            .getByRole('button', { name: /^Actions for/ })
            .boundingBox()
          say('phone', number, box, menu)
          expect(box).not.toBeNull()
          expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390)
          expect((menu?.x ?? 0) + (menu?.width ?? 0)).toBeLessThanOrEqual(390)
        }
        await inBoth('16-phone')
      },
    )
    await step('16a. "merge when ready" is whole there too.', async () => {
      for (const number of [24, 27]) await armedIsWhole('phone', number)
    })
  },
)
