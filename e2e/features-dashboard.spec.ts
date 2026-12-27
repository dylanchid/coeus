import { test, expect } from './support/fixtures';
test('dev verification dashboard switches views and streams captures', async ({ page }) => {
  await page.goto('/dev/features');
  await expect(page.getByRole('heading',{ name:'Product verification' })).toBeVisible();
  for (const name of ['Screens','Features & primitives','Beads queue','Workflows']) {
    await page.getByRole('button',{ name,exact:true }).click();
    await expect(page.getByRole('button',{ name,exact:true })).toHaveAttribute('aria-pressed','true');
  }
  const data = await page.request.get('/api/dev/features/data');
  expect(data.ok()).toBeTruthy();
  const snapshot = await page.request.get('/api/dev/features/snapshot?path=../../package.json');
  expect(snapshot.status()).toBe(404);
});
