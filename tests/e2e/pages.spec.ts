import { test, expect } from '@playwright/test';
import { guard, checkLayout, checkCsp } from './helpers';

const TOOL_IDS = ['wire', 'yagi', 'array', 'tline', 'lmatch', 'stub', 'microstrip', 'filter', 'cascade', 'spur', 'link', 'terrain', 'multipath', 'skywave', 'ber', 'bpsamp'];

for (const [name, path] of [['hub', ''], ['tools', '#/tools'], ['workflows', '#/workflows'], ['methods', '#/methods'], ['api', '#/api'], ['404', '#/nowhere']] as const) {
  test(`page ${name}: layout, CSP, no errors, no foreign requests`, async ({ page }) => {
    const g = await guard(page);
    await page.goto(path);
    await expect(page.locator('main h1').first()).toBeVisible();
    if (name === 'hub') await expect(page.locator('#hero-readout')).toContainText('dBi', { timeout: 20_000 });
    await page.waitForTimeout(400);
    await checkCsp(page);
    await checkLayout(page);
    expect(g.errors).toEqual([]);
    expect(g.foreign).toEqual([]);
  });
}

for (const id of TOOL_IDS) {
  test(`tool ${id}: computes and lays out cleanly`, async ({ page }) => {
    const g = await guard(page);
    await page.goto(`#/t/${id}`);
    await expect(page.locator('.metrics .metric').first()).toBeVisible({ timeout: 45_000 });
    await expect(page.locator('.chart').first()).toBeVisible();
    await page.waitForTimeout(600);
    await checkLayout(page);
    await checkCsp(page);
    expect(g.errors).toEqual([]);
    expect(g.foreign).toEqual([]);
  });
}
