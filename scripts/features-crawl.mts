import { stageRunProposals } from "../src/lib/verification/proposals.server.ts";
import { chromium, expect, type Page } from '@playwright/test';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { loadRegistry, gitInfo } from '../src/lib/verification/context.server.ts';
import { SqliteVerificationStore } from '../src/lib/verification/verificationStore.server.ts';
import { VIEWPORTS, type Viewport } from '../src/lib/verification/types.ts';
import { probeDocument } from '../src/lib/verification/domProbes.ts';
import { collectTelemetry } from '../e2e/support/verificationTelemetry.ts';
import { seedFirstRunSkipped, seedLocalArchiveItems } from '../e2e/support/fixtures.ts';
import { CrawlFixtures } from './verification/fixtures.mts';

const args = process.argv.slice(2);
for (const arg of args) if (!/^--(?:viewport=(all|desktop|mobile)|only=(workflows|screens))$/.test(arg)) throw Error(`Unknown argument: ${arg}`);
const selected = args.find((arg) => arg.startsWith('--viewport='))?.split('=')[1] ?? 'all';
const only = args.find((arg) => arg.startsWith('--only='))?.split('=')[1];
const viewports: Viewport[] = selected === 'all' ? ['desktop','mobile'] : [selected as Viewport];
const baseURL = process.env.FEATURES_BASE_URL ?? 'http://localhost:3100';
if (!['localhost','127.0.0.1','[::1]'].includes(new URL(baseURL).hostname)) throw Error('Crawler requires a local development server');
const registry = loadRegistry();
const browser = await chromium.launch();
const store = new SqliteVerificationStore();
const fixtures = new CrawlFixtures(browser,baseURL);
const runId = store.startRun({ source: 'crawler', ...gitInfo(), viewports });
const manifest: { targetId: string; viewport: Viewport; width: number; height: number; path: string; runId: string }[] = [];
let failures = 0;
async function capture(page: Page, targetId: string, targetType: 'screen_state'|'workflow_step', viewport: Viewport, path: string, action: () => Promise<void>) {
  const telemetry = collectTelemetry(page); const started = Date.now();
  let status: 'verified'|'degraded'|'broken' = 'verified'; let summary = 'Assertions passed';
  try { await action(); }
  catch (error) { status = 'broken'; summary = error instanceof Error ? error.message : String(error); }
  try {
    const probes = await page.evaluate(probeDocument);
    telemetry.events.push(...probes);
    await mkdir(dirname('.verification/snapshots/'+path), { recursive: true });
    await page.screenshot({ path: '.verification/snapshots/'+path, fullPage: false, caret: 'initial' });
    manifest.push({ targetId, viewport, ...VIEWPORTS[viewport], path, runId });
    // Only discover same-origin links; API and metadata routes are outside the screen inventory.
    for (const href of await page.locator('a[href]').evaluateAll((links) => links.map((a) => (a as HTMLAnchorElement).href))) {
      const url = new URL(href, baseURL);
      if (url.origin !== new URL(baseURL).origin || /^\/(api|auth)\//.test(url.pathname) || /\.(xml|png|svg|ico)$/.test(url.pathname)) continue;
      const mapped = registry.screens.some((screen) => screen.routes.some((route) => new RegExp('^'+route.replace(/[.*+?^${}()|\\]/g,'\\$&').replace(/\[[^\]]+\]/g,'[^/]+')+'/?$').test(url.pathname)));
      if (!mapped) telemetry.events.push({ kind: 'unmapped_route', message: `Unmapped route ${url.pathname}`, route: page.url(), url: url.href });
    }
  } catch (error) { status = 'broken'; summary += `\nCapture failed: ${String(error)}`; }
  finally { telemetry.dispose(); }
  if (telemetry.events.some((e) => e.kind === 'pageerror' || e.kind === 'http_5xx')) status = 'broken';
  else if (status !== 'broken' && telemetry.events.length) status = 'degraded';
  if (status === 'broken') failures++;
  store.recordResult(runId, { targetId, targetType, viewport, status, durationMs: Date.now()-started, assertionSummary: summary, snapshotPath: manifest.some((m) => m.path === path) ? path : undefined });
  for (const event of telemetry.events) store.recordTelemetry(runId, { ...event, targetId, viewport });
  console.log(`${viewport} ${status} ${targetId}`);
}

async function runScreenState(page: Page, screenId: string, stateId: string, routeTemplate: string, viewport: Viewport): Promise<boolean> {
  const variant = stateId.slice(screenId.length + 1);
  if (variant !== 'first-visit-empty') await seedFirstRunSkipped(page);

  let route = routeTemplate;
  let ownerHandle: string | undefined;
  let peerHandle: string | undefined;
  let publication: { slug: string; id: string; name: string; collectionLocalId: string } | undefined;

  switch (stateId) {
    case 'screen.reader.first-visit-empty': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByRole('dialog', { name: /pick a few worlds/i })).toBeVisible();
      return true;
    }
    case 'screen.reader.populated-grid': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      if (viewport === 'mobile') await page.getByRole('button', { name: 'View & filters' }).click();
      await page.getByRole('button', { name: 'Grid', exact: true }).click();
      await expect(page.locator('.source-col .story-save').first()).toBeVisible({ timeout: 30_000 });
      return true;
    }
    case 'screen.reader.ranked-with-reasons': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      if (viewport === 'mobile') await page.getByRole('button', { name: 'View & filters' }).click();
      await page.getByRole('button', { name: 'Ranked', exact: true }).click();
      await expect(page.locator('.story-feed .story-save').first()).toBeVisible({ timeout: 30_000 });
      return true;
    }
    case 'screen.reader.source-inline-error': {
      let injected = false;
      await page.route('**/api/feeds**', async (intercept) => {
        if (!injected) {
          injected = true;
          const url = new URL(intercept.request().url());
          const ids = (url.searchParams.get('ids') ?? 'nytimes').split(',').filter(Boolean);
          await intercept.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              sources: ids.map((id, index) => ({
                id,
                name: id,
                topic: 'world',
                articles: [],
                ...(index === 0 ? { error: 'Verification feed timeout' } : {}),
              })),
              updatedAt: new Date().toISOString(),
            }),
          });
          return;
        }
        await intercept.continue();
      });
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.locator('.source-error').first()).toContainText('Verification feed timeout', { timeout: 30_000 });
      return true;
    }
    case 'screen.reader.filter-active': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.locator('.source-col .story-save').first()).toBeVisible({ timeout: 30_000 });
      if (viewport === 'mobile') await page.getByRole('button', { name: 'Search', exact: true }).click();
      await page.getByRole('textbox', { name: /Search articles/i }).fill('the');
      await expect(page.locator('.feed-status')).toContainText('shown across');
      return true;
    }
    case 'screen.sources.catalog': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.locator('.source-directory li').first()).toBeVisible();
      return true;
    }
    case 'screen.sources.filter-active': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await page.getByPlaceholder('Source, topic, tag, or region').fill('quanta');
      await expect(page.locator('.source-directory li')).toHaveCount(1);
      return true;
    }
    case 'screen.sources.custom-source-error': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await page.route('**/api/sources/preview', (intercept) =>
        intercept.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Verification feed unavailable' }) }),
      );
      await page.getByPlaceholder('https://example.substack.com').fill('https://invalid.example/feed');
      await page.getByRole('button', { name: 'Preview' }).click();
      await expect(page.locator('.add-source-error[role="alert"]')).toContainText('Verification feed unavailable');
      return true;
    }
    case 'screen.sources.source-added': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      const firstUnadded = page.locator('.source-directory li:not(.is-added)').first();
      await expect(firstUnadded).toBeVisible();
      const name = (await firstUnadded.locator('.source-directory-name').textContent())!.trim();
      const target = page.locator('.source-directory li').filter({ hasText: name }).first();
      await target.getByRole('button', { name: '+ Add' }).click();
      await expect(target.getByRole('button', { name: 'Added ✓' })).toBeVisible();
      return true;
    }
    case 'screen.archive.empty': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByText('Nothing saved yet.', { exact: true })).toBeVisible();
      return true;
    }
    case 'screen.archive.populated': {
      await seedLocalArchiveItems(page, 'verification');
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.locator('.archive-item').first()).toBeVisible();
      return true;
    }
    case 'screen.archive.filter-active': {
      await seedLocalArchiveItems(page, 'verification');
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await page.getByRole('searchbox', { name: 'Search this view' }).fill('not a match');
      await expect(page.getByText('No saved items found.')).toBeVisible();
      return true;
    }
    case 'screen.archive.sync-error': {
      await fixtures.authenticate(page, 'owner');
      await seedLocalArchiveItems(page, 'verification-sync-error');
      await page.route('**/api/archive/sync', (intercept) =>
        intercept.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'Verification sync failure' }) }),
      );
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.locator('.archive-star').first()).toBeVisible({ timeout: 20_000 });
      await page.locator('.archive-star').first().click();
      await page.locator('summary', { hasText: 'Sync, recovery & account' }).click();
      await expect(page.getByRole('button', { name: 'Retry sync now' })).toBeVisible({ timeout: 10_000 });
      return true;
    }
    case 'screen.archive.destinations': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await page.locator('summary', { hasText: 'Sync destinations' }).click();
      await expect(page.locator('.destinations-panel')).toBeVisible();
      await expect(page.locator('.destinations-panel')).toContainText('Obsidian (via GitHub)');
      await expect(page.locator('.destinations-panel')).toContainText('Notion');
      return true;
    }
    case 'screen.discover.signed-out': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByRole('link', { name: 'Everyone' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
      return true;
    }
    case 'screen.discover.populated': {
      publication = await fixtures.publishedCollection();
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByRole('link', { name: publication.name })).toBeVisible();
      return true;
    }
    case 'screen.collections.empty': {
      await fixtures.ensureNoPublishedCollection();
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByText('No one has published a collection yet.')).toBeVisible();
      return true;
    }
    case 'screen.collections.populated': {
      publication = await fixtures.publishedCollection();
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByRole('link', { name: publication.name })).toBeVisible();
      return true;
    }
    case 'screen.collection.signed-out': {
      publication = await fixtures.publishedCollection();
      route = route.replace('[slug]', publication.slug);
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.locator('.public-collection-kicker')).toHaveText('[PUBLISHED COLLECTION]');
      return true;
    }
    case 'screen.collection.signed-in-owner': {
      const owner = await fixtures.authenticate(page, 'owner');
      publication = await fixtures.publishedCollection();
      route = route.replace('[slug]', publication.slug);
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.locator('.public-collection-kicker')).toHaveText('[PUBLISHED COLLECTION]');
      await expect(page.getByRole('button', { name: `Account menu, @${owner.handle}` })).toBeVisible({ timeout: 20_000 });
      return true;
    }
    case 'screen.profile.signed-out': {
      const owner = await fixtures.identity('owner');
      ownerHandle = owner.handle!;
      route = route.replace('[handle]', ownerHandle);
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByText(`@${ownerHandle}`).first()).toBeVisible();
      return true;
    }
    case 'screen.profile.signed-in-owner': {
      const owner = await fixtures.authenticate(page, 'owner');
      ownerHandle = owner.handle!;
      route = route.replace('[handle]', ownerHandle);
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByRole('link', { name: /Edit profile/i }).first()).toBeVisible({ timeout: 20_000 });
      return true;
    }
    case 'screen.followers.empty': {
      const emptyUser = await fixtures.identity('empty');
      route = route.replace('[handle]', emptyUser.handle!);
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByRole('heading', { name: '0 followers' })).toBeVisible();
      return true;
    }
    case 'screen.followers.populated': {
      const owner = await fixtures.identity('owner');
      peerHandle = await fixtures.follow('followers');
      route = route.replace('[handle]', owner.handle!);
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByText(`@${peerHandle}`)).toBeVisible();
      return true;
    }
    case 'screen.following.empty': {
      const emptyUser = await fixtures.identity('empty');
      route = route.replace('[handle]', emptyUser.handle!);
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByRole('heading', { name: 'Following 0' })).toBeVisible();
      return true;
    }
    case 'screen.following.populated': {
      const owner = await fixtures.identity('owner');
      peerHandle = await fixtures.follow('following');
      route = route.replace('[handle]', owner.handle!);
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByText(`@${peerHandle}`)).toBeVisible();
      return true;
    }
    case 'screen.reply.signed-out': {
      const owner = await fixtures.identity('owner');
      const replyId = await fixtures.thread();
      route = route.replace('[handle]', owner.handle!).replace('[replyId]', replyId);
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByText('Verification thread root')).toBeVisible();
      return true;
    }
    case 'screen.reply.populated': {
      const owner = await fixtures.identity('owner');
      const replyId = await fixtures.thread();
      await fixtures.populateThread();
      route = route.replace('[handle]', owner.handle!).replace('[replyId]', replyId);
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByText('Verification thread reply')).toBeVisible();
      return true;
    }
    case 'screen.signin.signed-out': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByRole('heading', { name: 'Sign in to Coeus' })).toBeVisible();
      return true;
    }
    case 'screen.signin.error': {
      const response = await page.goto(`${route}?error=${encodeURIComponent('Verification sign-in error')}`);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.locator('.signin-error[role="alert"]').first()).toContainText('Verification sign-in error');
      return true;
    }
    case 'screen.welcome.fresh-account': {
      await fixtures.authenticate(page, 'fresh');
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByRole('heading', { name: 'Choose your handle' })).toBeVisible({ timeout: 20_000 });
      return true;
    }
    case 'screen.welcome.validation-error': {
      await fixtures.authenticate(page, 'fresh');
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByRole('heading', { name: 'Choose your handle' })).toBeVisible({ timeout: 20_000 });
      await page.getByRole('textbox', { name: 'Handle' }).fill('a');
      await page.getByRole('button', { name: /Continue/i }).click();
      await expect(page.locator('#welcome-handle-error')).toBeVisible();
      return true;
    }
    case 'screen.about.default':
    case 'screen.source-preview-opt-out.default': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.locator('main').first()).toBeVisible();
      return true;
    }
    case 'screen.social.redirect': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page).toHaveURL(/\/discover$/);
      await expect(page.locator('main').first()).toBeVisible();
      return true;
    }
    case 'screen.product.redirect': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page).toHaveURL(/\/about$/);
      await expect(page.locator('main').first()).toBeVisible();
      return true;
    }
    case 'screen.shell.signed-out': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
      return true;
    }
    case 'screen.shell.signed-in-owner': {
      const owner = await fixtures.authenticate(page, 'owner');
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.getByRole('button', { name: `Account menu, @${owner.handle}` })).toBeVisible({ timeout: 20_000 });
      return true;
    }
    case 'screen.settings.appearance':
    case 'screen.settings.sources':
    case 'screen.settings.ranking': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await page.getByRole('button', { name: 'Settings menu' }).click();
      await page.getByRole('menuitem', { name: 'Settings' }).click();
      const tabs = page.locator('#settings-popover nav.settings-tabs');
      if (variant === 'appearance') {
        await tabs.getByRole('button', { name: 'Appearance', exact: true }).click();
        await expect(tabs.getByRole('button', { name: 'Appearance', exact: true })).toHaveAttribute('aria-pressed', 'true');
      } else if (variant === 'sources') {
        await tabs.getByRole('button', { name: 'Sources', exact: true }).click();
        await expect(tabs.getByRole('button', { name: 'Sources', exact: true })).toHaveAttribute('aria-pressed', 'true');
      } else {
        await tabs.getByRole('button', { name: 'Advanced', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'Ranking' })).toBeVisible();
      }
      return true;
    }
    case 'screen.command-palette.open': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.locator('header.site-header')).toBeVisible();
      await page.locator('main').first().click();
      await page.keyboard.press('/');
      await expect(page.getByRole('listbox', { name: 'Commands and settings' })).toBeVisible();
      return true;
    }
    case 'screen.command-palette.query-active': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.locator('header.site-header')).toBeVisible();
      await page.locator('main').first().click();
      await page.keyboard.press('/');
      await expect(page.getByRole('listbox', { name: 'Commands and settings' })).toBeVisible();
      await page.locator('.header-search-input').fill('/rank');
      await expect(page.getByRole('option').first()).toBeVisible();
      return true;
    }
    case 'screen.share-sheet.open':
    case 'screen.share-sheet.saved':
    case 'screen.share-sheet.validation-error': {
      const response = await page.goto(route);
      expect(response?.status()).toBeLessThan(400);
      await expect(page.locator('.story-save').first()).toBeVisible({ timeout: 30_000 });
      await page.getByRole('button', { name: 'share ↗' }).first().click();
      const dialog = page.getByRole('dialog', { name: 'Choose where this piece goes.' });
      await expect(dialog).toBeVisible();
      if (variant === 'saved') {
        await dialog.getByRole('button', { name: 'Save here' }).click();
        await expect(dialog).toHaveCount(0);
        await expect(page.locator('.share-toast')).toContainText('Saved to Inbox');
      } else if (variant === 'validation-error') {
        await dialog.getByRole('radio', { name: /Public collection/ }).click();
        await expect(dialog.locator('.share-empty-collection')).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Save here' })).toBeDisabled();
      }
      return true;
    }
    default:
      return false;
  }
}

try {
  for (const viewport of viewports) {
    if (only !== 'workflows') for (const screen of registry.screens.filter((s) => ['live','in_progress'].includes(s.lifecycle))) {
      for (const state of screen.states) {
        if (!['live','in_progress'].includes(state.lifecycle)) continue;
        const variant = state.id.slice(screen.id.length+1);
        const context = await browser.newContext({ baseURL, viewport: VIEWPORTS[viewport] });
        const page = await context.newPage();
        let handled = true;
        try {
          await capture(page, state.id, 'screen_state', viewport, `screens/${screen.id}/${variant}-${viewport}.png`, async () => {
            handled = await runScreenState(page, screen.id, state.id, screen.routes[0], viewport);
            if (!handled) throw Error(`Missing setup recipe for ${state.id}`);
          });
        } finally {
          await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => undefined);
          await context.close();
        }
      }
    }
    if (only !== 'screens') {
      const workflowActions: Record<string, (page: Page, viewport: Viewport) => (() => Promise<void>)[]> = {
        'workflow.first-visit-to-archive': (page, viewport) => {
          let savedUrl = '';
          return [
            async () => { await page.goto('/'); await expect(page.getByRole('dialog', { name: /pick a few worlds/i })).toBeVisible(); },
            async () => {
              await page.getByRole('button', { name: 'Skip, just read' }).click();
              await page.goto('/sources'); await expect(page.locator('main').first()).toBeVisible();
              await page.goto('/archive'); await expect(page.getByText('Nothing saved yet.', { exact: true })).toBeVisible();
              await page.goto('/sources');
            },
            async () => {
              await page.goto('/');
              if (viewport === 'mobile') await page.getByRole('button', { name: 'View & filters' }).click();
              await page.getByRole('button', { name: 'Top', exact: true }).click();
              await expect(page.getByRole('button', { name: 'Top', exact: true })).toHaveAttribute('aria-pressed', 'true');
              await expect(page.locator('.story-feed li').first()).toBeVisible({ timeout: 30000 });
              savedUrl = (await page.locator('.story-feed li').first().locator('.story-title a').getAttribute('href')) ?? '';
            },
            async () => { const save = page.getByRole('button', { name: '+ save to archive', exact: true }).first(); await save.click(); await expect(page.getByRole('button', { name: 'saved to archive', exact: true }).first()).toBeVisible(); },
            async () => { expect(savedUrl).not.toBe(''); await page.goto('/archive'); await expect(page.locator(`.archive-item a[href=${JSON.stringify(savedUrl)}]`).first()).toBeVisible(); await expect(page.getByText('Nothing saved yet.', { exact: true })).toHaveCount(0); },
          ];
        },
        'workflow.source-setup-and-opml': (page) => [
          async () => { await seedFirstRunSkipped(page); await page.goto('/sources'); await expect(page.locator('.source-directory li').first()).toBeVisible(); },
          async () => { await page.getByPlaceholder('Source, topic, tag, or region').fill('quanta'); await expect(page.locator('.source-directory li')).toHaveCount(1); },
          async () => {
            await page.getByPlaceholder('Source, topic, tag, or region').fill('');
            const firstUnadded = page.locator('.source-directory li:not(.is-added)').first();
            await expect(firstUnadded).toBeVisible();
            const name = (await firstUnadded.locator('.source-directory-name').textContent())!.trim();
            const target = page.locator('.source-directory li').filter({ hasText: name }).first();
            await target.getByRole('button', { name: '+ Add' }).click();
            await expect(target.getByRole('button', { name: 'Added ✓' })).toBeVisible();
          },
          async () => {
            await page.goto('/');
            await page.getByRole('button', { name: 'Settings menu' }).click();
            await page.getByRole('menuitem', { name: 'Settings' }).click();
            const tabs = page.locator('#settings-popover nav.settings-tabs');
            await tabs.getByRole('button', { name: 'Sources', exact: true }).click();
            await expect(tabs.getByRole('button', { name: 'Sources', exact: true })).toHaveAttribute('aria-pressed', 'true');
          },
        ],
        'workflow.archive-organize-export-recover': (page) => [
          async () => { await seedFirstRunSkipped(page); await seedLocalArchiveItems(page, 'workflow-archive', 2); await page.goto('/archive'); await expect(page.locator('.archive-item').first()).toBeVisible(); },
          async () => { await page.getByRole('searchbox', { name: 'Search this view' }).fill('workflow-archive'); await expect(page.locator('.archive-item').first()).toBeVisible(); },
          async () => {
            await page.getByRole('searchbox', { name: 'Search this view' }).fill('');
            await page.locator('summary', { hasText: 'Sync destinations' }).click();
            await expect(page.locator('.destinations-panel')).toBeVisible();
          },
        ],
        'workflow.collection-publish-and-follow': (page, viewport) => {
          let publication: { slug: string; id: string; name: string; collectionLocalId: string } | undefined;
          return [
            async () => {
              await seedFirstRunSkipped(page);
              publication = await fixtures.publishedCollection();
              await page.goto('/c');
              await expect(page.getByRole('link', { name: publication.name })).toBeVisible();
            },
            async () => {
              await page.goto(`/c/${publication!.slug}`);
              await expect(page.locator('.public-collection-kicker')).toHaveText('[PUBLISHED COLLECTION]');
              await page.getByRole('button', { name: 'Follow collection' }).first().click();
            },
            async () => {
              await page.goto('/');
              if (viewport === 'mobile') await page.getByRole('button', { name: 'View & filters' }).click();
              await page.getByRole('button', { name: 'Grid', exact: true }).click();
              await expect(page.locator('.source-col .story-save').first()).toBeVisible({ timeout: 30_000 });
            },
          ];
        },
        'workflow.optional-account-signin': (page) => [
          async () => { await seedFirstRunSkipped(page); await page.goto('/signin'); await expect(page.getByRole('heading', { name: /Sign in/i })).toBeVisible(); },
          async () => { await fixtures.authenticate(page, 'fresh'); await page.goto('/welcome'); await expect(page.getByRole('textbox', { name: /Handle/i })).toBeVisible(); },
          async () => { const owner = await fixtures.authenticate(page, 'owner'); await page.goto('/'); await expect(page.getByRole('button', { name: `Account menu, @${owner.handle}` })).toBeVisible({ timeout: 20_000 }); },
          async () => { await page.goto('/archive'); await expect(page.getByRole('heading', { name: 'Everything worth returning to.' })).toBeVisible(); },
        ],
      };

      for (const workflow of registry.workflows.filter((w) => w.steps.length > 0)) {
        const buildActions = workflowActions[workflow.id];
        if (!buildActions) continue;
        const context = await browser.newContext({ baseURL, viewport: VIEWPORTS[viewport] });
        const page = await context.newPage();
        try {
          const actions = buildActions(page, viewport);
          for (const [index, step] of workflow.steps.entries()) {
            await capture(page, step.id, 'workflow_step', viewport, `workflows/${workflow.id.replace(/^workflow\./, '')}/${step.id}-${viewport}.png`, actions[index]);
          }
        } finally { await context.close(); }
      }
    }
  }
} finally {
  try {
    const cleanup = await browser.newContext({ baseURL });
    try { const response = await cleanup.request.delete('/api/test/session?purge=1'); if (!response.ok()) throw Error(`Test account cleanup returned ${response.status()}: ${await response.text()}`); }
    finally { await cleanup.close(); }
    await mkdir('.verification/snapshots', { recursive: true });
    let previous: typeof manifest = [];
    try { previous = JSON.parse(await readFile('.verification/snapshots/manifest.json','utf8')).captures ?? []; } catch { /* First crawl. */ }
    const merged = new Map(previous.map((capture) => [capture.path,capture]));
    for (const capture of manifest) merged.set(capture.path,capture);
    await writeFile('.verification/snapshots/manifest.json', JSON.stringify({ version: 1, runId, captures: [...merged.values()].sort((a,b) => a.path.localeCompare(b.path)) }, null, 2)+'\n');
    stageRunProposals(store, registry, runId);
    store.finishRun(runId);
  } finally { await fixtures.cleanup(); await browser.close(); store.close(); }
}
if (failures) process.exitCode = 1;
