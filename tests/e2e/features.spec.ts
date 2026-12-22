import { test, expect } from '@playwright/test';
import { guard } from './helpers';

test('search finds tools instantly and Enter opens the first', async ({ page }) => {
  await guard(page);
  await page.goto('');
  await page.keyboard.press('/');
  await page.keyboard.type('noise figure');
  await expect(page.locator('#search-results a').first()).toContainText('Receiver chain');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/t\/cascade/);
});

test('inputs are encoded in a shareable URL and restored', async ({ page }) => {
  await guard(page);
  await page.goto('#/t/link');
  await expect(page.locator('.metric').first()).toBeVisible();
  await page.fill('#f-dist', '42');
  await expect(page).toHaveURL(/i=/);
  const url = page.url();
  await page.goto('about:blank');
  await page.goto(url);
  await expect(page.locator('#f-dist')).toHaveValue('42');
});

test('a hostile shared link falls back to safe defaults', async ({ page }) => {
  const g = await guard(page);
  const evil = Buffer.from(JSON.stringify({ freq: '<img src=x onerror=alert(1)>', dist: 1e308, __proto__: { polluted: 1 } })).toString('base64url');
  await page.goto(`#/t/link?i=${evil}`);
  await expect(page.locator('.notice')).toContainText('ignored');
  await expect(page.locator('img[src=x]')).toHaveCount(0);
  await expect(page.locator('.metric').first()).toBeVisible();
  await page.goto('#/t/link?i=' + 'A'.repeat(9000));
  await expect(page.locator('.notice')).toContainText('too long');
  expect(g.errors).toEqual([]);
});

test('workflow: terrain hands its diffraction loss to the link budget, then to BER', async ({ page }) => {
  await guard(page);
  await page.goto('#/workflows');
  await page.getByRole('link', { name: 'Start this workflow' }).nth(1).click();
  await expect(page).toHaveURL(/#\/t\/terrain\?w=over-the-hill/);
  await expect(page.locator('.metric').first()).toBeVisible();
  await page.locator('a.next.in-flow').first().click();
  await expect(page).toHaveURL(/#\/t\/link/);
  await expect(page.locator('.workflow-bar .current')).toContainText('Link budget');
  const extra = await page.inputValue('#f-extra');
  expect(Number(extra)).toBeGreaterThan(0);
  await expect(page.locator('.metric').first()).toBeVisible();
  await page.locator('a.next.in-flow').first().click();
  await expect(page).toHaveURL(/#\/t\/ber/);
});

test('exports JSON and CSV', async ({ page }) => {
  await guard(page);
  await page.goto('#/t/filter');
  await expect(page.locator('.metric').first()).toBeVisible();
  const [json] = await Promise.all([page.waitForEvent('download'), page.click('#export-json')]);
  expect(json.suggestedFilename()).toBe('filter.json');
  const [csv] = await Promise.all([page.waitForEvent('download'), page.click('#export-csv')]);
  expect(csv.suggestedFilename()).toBe('filter.csv');
  const [png] = await Promise.all([page.waitForEvent('download'), page.locator('.chart .chip').first().click()]);
  expect(png.suggestedFilename()).toMatch(/\.png$/);
});

test('presets load and invalid input shows a clear message', async ({ page }) => {
  await guard(page);
  await page.goto('#/t/microstrip');
  await expect(page.locator('.metric').first()).toBeVisible();
  await page.selectOption('#preset', { index: 2 });
  await expect(page.locator('.metric').first()).toBeVisible();
  const field = page.locator('.tool-form input[type=number]').first();
  await field.fill('-99999');
  await expect(page.locator('.form-errors li').first()).toContainText('between');
});

test('the Yagi page reaches the (mocked) server and shows the leaderboard', async ({ page }) => {
  await guard(page);
  await page.goto('#/t/yagi');
  await expect(page.locator('.metric').first()).toBeVisible({ timeout: 45_000 });
  await page.locator('.board-wrap summary').click();
  await expect(page.locator('.board li').first()).toContainText('Textbook start');
  await expect(page.locator('.api-pill')).toHaveText('API ready');
});
