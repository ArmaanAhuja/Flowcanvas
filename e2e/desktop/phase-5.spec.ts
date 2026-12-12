// Phase 5 of build plan v2 (the app map), in the real Electron app on copies of the forks at their pins.
// Done when: each corpus web fork opens as 4–12 areas, every entry point in exactly one area. Checked here on Rallly
// and Documenso, against their hand labels too (corpus/labels/areas.json); all six forks in the Docker corpus test.
// Try it: open Rallly and read its map; rename an area and reopen the app.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { accessibilityProblems } from '../accessibility.js';
import { areaProblems, type AnsweredArea, type AreaLabels } from '../../corpus/src/areas.js';
import { ANALYSE_MS, analysed, api, cloneFork, indexBase, launchApp } from './support.js';

const KINDS = ['screen', 'element', 'api-route', 'job', 'cron', 'event', 'cli-command'] as const;
const labels = (
  JSON.parse(readFileSync(new URL('../../corpus/labels/areas.json', import.meta.url), 'utf8')) as {
    forks: Record<string, AreaLabels | undefined>;
  }
).forks;

let base: string;
let app: ElectronApplication | undefined;

test.beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'fc-desktop-map-'));
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(base, { recursive: true, force: true });
});

interface Listed {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly place: { readonly path: string } | null;
}

/** Every page of a kind: the project's, or one area's. */
async function all(page: Page, index: string, kind: string, area?: string): Promise<Listed[]> {
  const found: Listed[] = [];
  for (let after: number | null = 0; after !== null;) {
    const query = `kind=${kind}&after=${String(after)}&limit=200${area === undefined ? '' : `&area=${encodeURIComponent(area)}`}`;
    const answer: { entries: Listed[]; next: number | null } = await api(
      page,
      `${index}/entry-points?${query}`,
    );
    found.push(...answer.entries);
    after = answer.next;
  }
  return found;
}

/** The map's areas through the app's API, each with every entry point in it. */
async function areasOf(page: Page, index: string): Promise<AnsweredArea[]> {
  const answer = await api<{ areas: { id: string; name: string }[]; current: boolean }>(
    page,
    `${index}/areas`,
  );
  expect(answer.current).toBe(true);
  const areas: AnsweredArea[] = [];
  for (const area of answer.areas) {
    const entries = [];
    for (const kind of KINDS) {
      for (const e of await all(page, index, kind, area.id)) {
        entries.push({ id: e.id, kind: e.kind, name: e.name, path: e.place?.path ?? null });
      }
    }
    areas.push({ id: area.id, name: area.name, entries });
  }
  return areas;
}

for (const fork of ['rallly', 'documenso'] as const) {
  test(`phase 5 · Done when: ${fork} opens as 4–12 areas, every entry point in exactly one`, async () => {
    test.setTimeout(ANALYSE_MS + 120_000);
    const folder = cloneFork(fork, base);
    const launched = await launchApp(base, [folder]);
    app = launched.app;
    const { page } = launched;
    await expect(page.getByText(fork, { exact: true })).toBeVisible();
    const index = indexBase(page);
    await analysed(page, index);
    const areas = await areasOf(page, index);
    const ids = (await Promise.all(KINDS.map((kind) => all(page, index, kind))))
      .flat()
      .map((e) => e.id);
    expect(areaProblems(areas, ids, labels[fork])).toEqual([]);
    // The map shows the same areas, one card each.
    const cards = page.getByRole('list', { name: 'Areas' }).getByRole('listitem');
    await expect(cards).toHaveCount(areas.length);
    console.log(
      `desktop: ${fork}'s map: ${areas.map((a) => `${a.name} ${String(a.entries.length)}`).join(', ')}`,
    );
  });
}

test('phase 5 · Try it: open Rallly and read its map; rename an area and reopen the app', async () => {
  test.setTimeout(ANALYSE_MS + 180_000);
  const folder = cloneFork('rallly', base);

  const first = await launchApp(base, [folder]);
  app = first.app;
  let page = first.page;
  await expect(page.getByText('rallly', { exact: true })).toBeVisible();

  await test.step('The project opens on its map: Rallly’s areas as cards', async () => {
    await expect(page.getByRole('tab', { name: 'Map', selected: true })).toBeVisible();
    await analysed(page, indexBase(page));
    const polls = page.getByRole('region', { name: 'polls' });
    await expect(polls).toBeVisible({ timeout: 30_000 });
    await expect(polls.getByText('/:locale/polls', { exact: true })).toBeVisible();
    await expect(polls.getByText(/^Found in the code · Found from /)).toBeVisible();
    await expect(page.getByRole('region', { name: 'Scripts' })).toBeVisible();
    const count = await page.getByRole('list', { name: 'Areas' }).getByRole('listitem').count();
    expect(count).toBeGreaterThanOrEqual(4);
    expect(count).toBeLessThanOrEqual(12);
  });

  await test.step('Rename the polls area', async () => {
    await page.getByRole('button', { name: 'Arrange polls' }).click();
    await page.getByRole('menuitem', { name: 'Rename…' }).click();
    const field = page.getByRole('textbox', { name: 'New name for polls' });
    await field.fill('Scheduling');
    await field.press('Enter');
    const renamed = page.getByRole('region', { name: 'Scheduling' });
    await expect(renamed).toBeVisible();
    await expect(renamed.getByText('Found as polls')).toBeVisible();
    // Saved in the app's data, never in the project.
    await expect
      .poll(
        async () =>
          (
            await api<{ arrangement: { names: Record<string, string> } }>(
              page,
              indexBase(page).replace(/\/index$/, '/map'),
            )
          ).arrangement.names,
      )
      .toEqual({ 'area:poll': 'Scheduling' });
  });

  await test.step('Reopen the app: the area keeps its new name', async () => {
    await first.app.close();
    const second = await launchApp(base, [folder]);
    app = second.app;
    page = second.page;
    const renamed = page.getByRole('region', { name: 'Scheduling' });
    await expect(renamed).toBeVisible({ timeout: 60_000 });
    await expect(renamed.getByText('Found as polls')).toBeVisible();
    await expect(renamed.getByText('/:locale/polls', { exact: true })).toBeVisible();
  });

  await test.step('The map is accessible', async () => {
    expect(await accessibilityProblems(page, { electron: true })).toEqual([]);
  });
});
