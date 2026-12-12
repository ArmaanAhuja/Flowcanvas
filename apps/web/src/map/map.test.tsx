// The app map in the page (phase 5 of build plan v2): areas as cards from the engine, renamed, merged and moved by
// the user, each change saved to the desktop app (and kept for the session if it can't be).
import type { AreaSummary, AreasResult } from '@flowcanvas/engine/protocol';
import { EMPTY_ARRANGEMENT, type MapArrangement } from '@flowcanvas/graph-model';
import { cleanup, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { MapView, sectionsOf } from './MapView';
import { MAP_TEXT, useAppMap } from './useAppMap';

afterEach(cleanup);

const none = {
  screen: [],
  element: [],
  'api-route': [],
  job: [],
  cron: [],
  event: [],
  'cli-command': [],
};
const zero = { screen: 0, element: 0, 'api-route': 0, job: 0, cron: 0, event: 0, 'cli-command': 0 };
const area = (id: string, name: string, extra: Partial<AreaSummary> = {}): AreaSummary => ({
  id,
  name,
  why: `Found from /${name}`,
  size: 3,
  counts: { ...zero, screen: 2, 'api-route': 1 },
  first: { ...none, screen: [`/${name}`, `/${name}/:id`], 'api-route': [`query ${name}.get`] },
  tables: [],
  tableCount: 0,
  services: [],
  ...extra,
});
const AREAS = [
  area('area:poll', 'polls', { tables: ['Poll'], tableCount: 1 }),
  area('area:setting', 'settings', {
    services: [{ kind: 'payments', library: 'stripe', url: null }],
  }),
  area('area:login', 'login'),
  area('area:scripts', 'Scripts', {
    size: 2,
    counts: { ...zero, 'cli-command': 2 },
    first: { ...none, 'cli-command': ['build', 'dev'] },
  }),
];

function desktop(options: { stored?: MapArrangement; saving?: 'fails'; current?: boolean } = {}) {
  let stored = options.stored ?? EMPTY_ARRANGEMENT;
  const saved: MapArrangement[] = [];
  const fetcher = ((url: string, init?: RequestInit) => {
    if (url.endsWith('/index/areas')) {
      const answer: AreasResult = {
        areas: AREAS,
        message: null,
        version: 'c'.repeat(64),
        takenAt: null,
        current: options.current ?? true,
        complete: true,
      };
      return Promise.resolve(new Response(JSON.stringify(answer)));
    }
    if (url.endsWith('/map') && init?.method === 'PUT') {
      if (options.saving === 'fails') {
        return Promise.resolve(new Response(JSON.stringify({ error: 'no' }), { status: 500 }));
      }
      stored = (JSON.parse(init.body as string) as { arrangement: MapArrangement }).arrangement;
      saved.push(stored);
      return Promise.resolve(new Response(JSON.stringify({ arrangement: stored })));
    }
    if (url.endsWith('/map'))
      return Promise.resolve(new Response(JSON.stringify({ arrangement: stored })));
    return Promise.resolve(new Response('{}', { status: 404 }));
  }) as typeof fetch;
  return { fetcher, saved, stored: () => stored };
}

function Page({ fetcher }: { readonly fetcher: typeof fetch }) {
  const map = useAppMap('p-1', true, fetcher, 1);
  return <MapView map={map} />;
}

const cardNames = () =>
  within(screen.getByRole('list', { name: 'Areas' }))
    .getAllByRole('heading')
    .map((h) => h.textContent);

describe('the app map (phase 5 of build plan v2)', () => {
  it('shows each area as a card: its screens, endpoints, data and outside services, and where it was found', async () => {
    render(<Page fetcher={desktop().fetcher} />);
    await waitFor(() => {
      expect(cardNames()).toEqual(['polls', 'settings', 'login', 'Scripts']);
    });
    const polls = screen.getByRole('region', { name: 'polls' });
    expect(within(polls).getByText('/polls/:id')).toBeTruthy();
    expect(within(polls).getByText('query polls.get')).toBeTruthy();
    expect(within(polls).getByText('Data').textContent).toBe('Data 1');
    expect(within(polls).getByText('Poll')).toBeTruthy();
    expect(within(polls).getByText('Found in the code · Found from /polls')).toBeTruthy();
    const settings = screen.getByRole('region', { name: 'settings' });
    expect(within(settings).getByText('payments · stripe')).toBeTruthy();
    expect(screen.getByText('4 areas')).toBeTruthy();
  });

  it('renames an area, keeps the found name beside it, and saves it', async () => {
    const user = userEvent.setup();
    const fake = desktop();
    render(<Page fetcher={fake.fetcher} />);
    await user.click(await screen.findByRole('button', { name: 'Arrange polls' }));
    await user.click(screen.getByRole('menuitem', { name: 'Rename…' }));
    const field = screen.getByRole('textbox', { name: 'New name for polls' });
    await user.clear(field);
    await user.type(field, 'Scheduling{Enter}');
    expect(cardNames()[0]).toBe('Scheduling');
    expect(screen.getByText('Found as polls')).toBeTruthy();
    await waitFor(() => {
      expect(fake.stored().names).toEqual({ 'area:poll': 'Scheduling' });
    });
  });

  it('opens with the saved arrangement: names, merges and order', async () => {
    const stored: MapArrangement = {
      version: 1,
      names: { 'area:poll': 'Scheduling' },
      merged: { 'area:login': 'area:setting' },
      order: ['area:scripts'],
    };
    render(<Page fetcher={desktop({ stored }).fetcher} />);
    await waitFor(() => {
      expect(cardNames()).toEqual(['Scripts', 'Scheduling', 'settings']);
    });
    const settings = screen.getByRole('region', { name: 'settings' });
    expect(within(settings).getByText('Includes login')).toBeTruthy();
    expect(within(settings).getByText('6 entry points')).toBeTruthy();
  });

  it('merges an area into another from its menu, and sets it apart again', async () => {
    const user = userEvent.setup();
    const fake = desktop();
    render(<Page fetcher={fake.fetcher} />);
    await user.click(await screen.findByRole('button', { name: 'Arrange login' }));
    await user.click(screen.getByRole('menuitem', { name: 'settings' }));
    expect(cardNames()).toEqual(['polls', 'settings', 'Scripts']);
    await waitFor(() => {
      expect(fake.stored().merged).toEqual({ 'area:login': 'area:setting' });
    });
    await user.click(screen.getByRole('button', { name: 'Arrange settings' }));
    await user.click(screen.getByRole('menuitem', { name: 'Set merged areas apart' }));
    expect(cardNames()).toEqual(['polls', 'settings', 'login', 'Scripts']);
  });

  it('moves a card earlier or later from its menu, and the order is saved', async () => {
    const user = userEvent.setup();
    const fake = desktop();
    render(<Page fetcher={fake.fetcher} />);
    await user.click(await screen.findByRole('button', { name: 'Arrange login' }));
    await user.click(screen.getByRole('menuitem', { name: 'Move earlier' }));
    expect(cardNames()).toEqual(['polls', 'login', 'settings', 'Scripts']);
    await waitFor(() => {
      expect(fake.stored().order).toEqual([
        'area:poll',
        'area:login',
        'area:setting',
        'area:scripts',
      ]);
    });
    await user.click(screen.getByRole('button', { name: 'Arrange polls' }));
    expect(screen.queryByRole('menuitem', { name: 'Move earlier' })).toBeNull();
  });

  it('says when the arrangement couldn’t be saved, keeping it for the session', async () => {
    const user = userEvent.setup();
    render(<Page fetcher={desktop({ saving: 'fails' }).fetcher} />);
    await user.click(await screen.findByRole('button', { name: 'Arrange login' }));
    await user.click(screen.getByRole('menuitem', { name: 'Move earlier' }));
    expect((await screen.findByRole('alert')).textContent).toBe(MAP_TEXT.notSaved);
    expect(cardNames()[1]).toBe('login');
  });

  it('says Analysing… while the areas are behind the latest edit', async () => {
    render(<Page fetcher={desktop({ current: false }).fetcher} />);
    expect(await screen.findByText('4 areas · Analysing…')).toBeTruthy();
  });

  it('says the map is still being built before there’s a graph', async () => {
    const fetcher = ((url: string) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            url.endsWith('/map')
              ? { arrangement: EMPTY_ARRANGEMENT }
              : {
                  areas: [],
                  message: 'Building',
                  version: null,
                  takenAt: null,
                  current: false,
                  complete: false,
                },
          ),
        ),
      )) as typeof fetch;
    render(<Page fetcher={fetcher} />);
    expect(await screen.findByText(MAP_TEXT.building)).toBeTruthy();
  });

  it('merges cards’ sections: counts added, names in order, tables and services once each', () => {
    const polls = area('area:poll', 'polls', { tables: ['Poll'], tableCount: 1 });
    const sections = sectionsOf([
      polls,
      { ...polls, id: 'area:x', tables: ['Poll', 'Vote'], tableCount: 3 },
    ]);
    expect(sections.find((s) => s.label === 'Screens')).toMatchObject({ count: 4 });
    expect(sections.find((s) => s.label === 'Data')).toMatchObject({
      count: 3,
      names: ['Poll', 'Vote'],
    });
  });
});

describe('useAppMap', () => {
  it('asks for nothing until the project runs', () => {
    let asked = 0;
    const fetcher = (() => {
      asked += 1;
      return Promise.resolve(new Response('{}'));
    }) as typeof fetch;
    const { result } = renderHook(() => useAppMap('p-1', false, fetcher));
    expect(result.current.status).toBe('idle');
    expect(asked).toBe(0);
  });
});
