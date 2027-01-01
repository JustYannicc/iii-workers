/// <reference lib="dom" />
import { expect, test } from '@playwright/test'
import { fixturePage } from './zz-fixture-page'
for (const theme of ['light', 'dark'] as const)
  test(theme, async ({ page }) => {
    await page.route('**/*', await fixturePage('zz-row.fixture.tsx', theme))
    await page.goto('http://ade.test/')
    await expect(page.locator('#engine')).toBeVisible()
    const look = async () => { await page.waitForTimeout(500); return page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#root [id]')].map((e) => [e.id, getComputedStyle(e).color]))) }
    const plain = await look()
    expect(plain['chosen-match']).toBe(plain['other-match'])
    await page.addStyleTag({ content: ':root{--selected-ink:rgb(255, 0, 0);--row-ink:rgb(0, 0, 255)}' })
    const styled = await look()
    console.log('COLOURS', theme, JSON.stringify({ plain, styled }))
    expect(styled['chosen-match']).toBe('rgb(255, 0, 0)')
    expect(styled['other-match']).toBe(plain['other-match'])
    expect(styled.engine).toBe('rgb(0, 0, 255)')
    expect(styled['engine-chosen']).toBe('rgb(255, 0, 0)')
  })
