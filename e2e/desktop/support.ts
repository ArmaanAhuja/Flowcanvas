// What the desktop walkthroughs share: a copy of a corpus fork at its pin, and the real Electron app launched on it,
// with its own data folder (the person's recent projects are never touched).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

const appDir = fileURLToPath(new URL('../../apps/desktop/', import.meta.url));
const electronPath = createRequire(join(appDir, 'package.json'))('electron') as string;
const manifest = JSON.parse(
  readFileSync(new URL('../../corpus/manifest.json', import.meta.url), 'utf8'),
) as { repos: { id: string; commit: string }[] };
// Where `pnpm corpus:fetch` keeps the forks (corpus/src/cache.ts): the same rules.
const cache =
  process.env.FLOWCANVAS_CORPUS_CACHE ??
  join(
    process.env.XDG_CACHE_HOME ?? join(process.env.HOME ?? '', '.cache'),
    'flowcanvas',
    'corpus',
  );

/** A copy of the pinned fork in `base`, so nothing a walkthrough does touches the cached clone. */
export function cloneFork(id: string, base: string): string {
  const repo = manifest.repos.find((r) => r.id === id);
  if (repo === undefined) throw new Error(`No ${id} in corpus/manifest.json`);
  const folder = join(base, id);
  execFileSync('git', [
    'clone',
    '--quiet',
    '--shared',
    join(cache, `${id}@${repo.commit.slice(0, 12)}`),
    folder,
  ]);
  execFileSync('git', ['-C', folder, 'checkout', '--quiet', repo.commit]);
  return folder;
}

/**
 * The app, started as Electron whatever started the test (VS Code sets ELECTRON_RUN_AS_NODE), with its data in
 * `base`. `path` puts folders first on the PATH the app and its processes get (a project's own Node version); `env`
 * is set as the person's shell would have it.
 */
export async function launchApp(
  base: string,
  args: readonly string[],
  options: {
    readonly path?: readonly string[];
    readonly env?: Readonly<Record<string, string>>;
  } = {},
): Promise<{ app: ElectronApplication; page: Page }> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && entry[0] !== 'ELECTRON_RUN_AS_NODE',
    ),
  );
  const PATH = [...(options.path ?? []), env.PATH ?? ''].join(':');
  const app = await electron.launch({
    executablePath: process.env.FLOWCANVAS_DESKTOP_EXECUTABLE ?? electronPath,
    args: process.env.FLOWCANVAS_DESKTOP_EXECUTABLE === undefined ? [appDir, ...args] : [...args],
    env: { ...env, ...options.env, PATH, XDG_CONFIG_HOME: join(base, 'config') },
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  return { app, page };
}

/** How long a fork's first analysis may take: Twenty's is about 2½ minutes on the laptop; CI's machines are slower. */
export const ANALYSE_MS = Number(process.env.FLOWCANVAS_E2E_ANALYSE_MS ?? 20 * 60_000);

/** A GET of the app's own API, from the page (its cookie and origin). */
export const api = <T>(page: Page, path: string): Promise<T> =>
  page.evaluate(async (url) => {
    const response = await fetch(url);
    return (await response.json()) as T;
  }, path);

/** The open project's engine routes. */
export const indexBase = (page: Page) =>
  `/api/projects/${new URL(page.url()).pathname.split('/').at(-1) ?? ''}/workspace/index`;

/** Waits until the engine has indexed the folder and analysed it whole, with nothing behind; how long it took. */
export async function analysed(page: Page, index: string): Promise<number> {
  const started = Date.now();
  await expect
    .poll(
      async () => {
        const status = await api<{ state: string; analysing: boolean }>(page, `${index}/status`);
        return status.state === 'ready' && !status.analysing;
      },
      { timeout: ANALYSE_MS, intervals: [2000] },
    )
    .toBe(true);
  return Date.now() - started;
}
