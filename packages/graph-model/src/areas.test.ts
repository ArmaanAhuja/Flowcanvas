import { describe, expect, it } from 'vitest';
import { MAX_AREAS, findAreas, type Area } from './areas.js';
import { listEntryPoints } from './entries.js';
import { indexGraph } from './flow.js';
import type { EntryKind, Graph, GraphEdge, GraphNode } from './model.js';

const unit = (id: string, extra: Partial<GraphNode> = {}): GraphNode => ({
  id,
  kind: 'code-unit',
  name: id.split('#')[1] ?? id,
  place: { path: id.split('#')[0] ?? '', line: 1, column: 1 },
  unit: 'function',
  change: 'unchanged',
  ...extra,
});
const door = (
  path: string,
  name: string,
  kind: EntryKind = 'screen',
  framework = 'next',
  within: string | null = null,
): GraphNode => ({
  id: `${path}#(entry ${name})`,
  kind: 'entry-point',
  name,
  place: { path, line: 1, column: 1 },
  unit: null,
  change: 'unchanged',
  entry: { kind, framework, complete: true, why: null, within },
});
const element = (unitId: string, name: string): GraphNode =>
  door(unitId.split('#')[0] ?? '', name, 'element', 'react', unitId);
const edge = (from: string, to: string, relation: GraphEdge['relation'] = 'calls'): GraphEdge => ({
  from,
  to,
  target: null,
  kind: 'call',
  relation,
  label: null,
  provenance: 'resolved',
  lines: [2],
});

/** A small app: polls (screens, a tRPC router, elements), settings with billing in it, a landing package, scripts. */
function app(): Graph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const screen = (path: string, route: string, component: string) => {
    const d = door(path, route);
    nodes.push(d, unit(`${path}#${component}`, { unit: 'component' }));
    edges.push(edge(d.id, `${path}#${component}`));
    return `${path}#${component}`;
  };
  const W = 'apps/web/src';
  const pollPage = screen(`${W}/app/polls/page.tsx`, '/polls', 'PollsPage');
  screen(`${W}/app/poll/[id]/page.tsx`, '/poll/:id', 'PollPage');
  screen(`${W}/app/settings/page.tsx`, '/settings', 'SettingsPage');
  const billingPage = screen(
    `${W}/app/settings/billing/page.tsx`,
    '/settings/billing',
    'BillingPage',
  );
  for (const name of ['list', 'get', 'make', 'close']) {
    const d = door(`${W}/trpc/routers/polls.ts`, `query polls.${name}`, 'api-route', 'trpc');
    const handler = `${W}/trpc/routers/polls.ts#${name}`;
    nodes.push(d, unit(handler));
    edges.push(edge(d.id, handler), edge(handler, `${W}/db/poll.ts#savePoll`));
  }
  nodes.push(unit(`${W}/db/poll.ts#savePoll`), {
    ...unit(`${W}/db/poll.ts#savePoll?prisma.poll.create`),
    kind: 'data-access',
    unit: null,
    data: { library: 'prisma', table: 'Poll', operation: 'write', complete: true, why: null },
  });
  edges.push(edge(`${W}/db/poll.ts#savePoll`, `${W}/db/poll.ts#savePoll?prisma.poll.create`));
  // Billing: two server actions in a features folder, calling Stripe.
  for (const name of ['upgradeAction', 'cancelAction']) {
    const d = door(
      `${W}/features/billing/actions.ts`,
      `server action ${name}`,
      'api-route',
      'next',
    );
    nodes.push(d);
    edges.push(edge(d.id, `${W}/features/billing/stripe.ts#charge`));
  }
  nodes.push(unit(`${W}/features/billing/stripe.ts#charge`), {
    ...unit(`${W}/features/billing/stripe.ts#charge?stripe`),
    kind: 'external-boundary',
    unit: null,
    service: { kind: 'payments', library: 'stripe', url: null, complete: true, why: null },
  });
  edges.push(
    edge(`${W}/features/billing/stripe.ts#charge`, `${W}/features/billing/stripe.ts#charge?stripe`),
    edge(billingPage, `${W}/features/billing/stripe.ts#charge`),
  );
  // Elements: a poll card rendered by the polls page; a button in a shared folder nobody renders.
  const card = `${W}/features/poll/card.tsx#PollCard`;
  nodes.push(
    unit(card, { unit: 'component' }),
    element(card, '<button> Vote'),
    element(card, '<a> Open'),
  );
  edges.push(edge(pollPage, card, 'renders'));
  const shared = `packages/ui/src/button.tsx#Button`;
  nodes.push(unit(shared, { unit: 'component' }), element(shared, '<button>'));
  // A landing package: a few screens of its own.
  for (const route of ['/', '/pricing', '/blog']) {
    nodes.push(door(`apps/landing/src/app${route === '/' ? '' : route}/page.tsx`, route));
  }
  // Scripts.
  nodes.push(door('package.json', 'dev', 'cli-command', 'package-json'));
  nodes.push(door('apps/web/package.json', '@app/web: build', 'cli-command', 'package-json'));
  return { nodes, edges };
}

const areasOf = (graph: Graph) => {
  const index = indexGraph(graph);
  return findAreas(index, listEntryPoints(index));
};
const ids = (area: Area) => Object.values(area.entries).flatMap((list) => list.map((e) => e.id));
const find = (areas: readonly Area[], name: string) => {
  const area = areas.find((a) => a.name === name);
  if (area === undefined)
    throw new Error(`no area ${name}: ${areas.map((a) => a.name).join(', ')}`);
  return area;
};
const areaOf = (areas: readonly Area[], id: string) => areas.find((a) => ids(a).includes(id))?.name;

describe('the app map’s areas (phase 5 of build plan v2)', () => {
  it('puts every entry point in exactly one area', () => {
    const graph = app();
    const areas = areasOf(graph);
    const entries = graph.nodes.filter((n) => n.kind === 'entry-point').map((n) => n.id);
    const placed = areas.flatMap(ids);
    expect([...placed].sort()).toEqual([...entries].sort());
    expect(new Set(placed).size).toBe(placed.length);
    for (const area of areas) expect(area.size).toBe(ids(area).length);
  });

  it('finds areas from routes and routers, one area for /polls and /poll, named from the code', () => {
    const areas = areasOf(app());
    const polls = find(areas, 'polls');
    expect(polls.id).toBe('area:poll');
    expect(polls.entries.screen.map((e) => e.name)).toEqual(['/poll/:id', '/polls']);
    expect(polls.entries['api-route'].map((e) => e.name)).toEqual([
      'query polls.close',
      'query polls.get',
      'query polls.list',
      'query polls.make',
    ]);
    expect(polls.why).toMatch(/^Found from /);
  });

  it('puts an element in the area of the screens that render it', () => {
    const areas = areasOf(app());
    expect(areaOf(areas, 'apps/web/src/features/poll/card.tsx#(entry <button> Vote)')).toBe(
      'polls',
    );
  });

  it('merges a small part into the area whose routes name it', () => {
    // Twelve features of ten screens each leave no room: billing's two actions must join an area, and the one whose
    // routes name billing (/settings/billing) is where they go.
    const nodes: GraphNode[] = [];
    for (const feature of Array.from({ length: 11 }, (_, i) => `feature-${String(i)}`).concat(
      'settings',
    )) {
      for (let j = 0; j < 10; j++)
        nodes.push(door(`src/app/${feature}/p${String(j)}/page.tsx`, `/${feature}/p${String(j)}`));
    }
    nodes.push(door('src/app/settings/billing/page.tsx', '/settings/billing'));
    for (const name of ['upgradeAction', 'cancelAction']) {
      nodes.push(door('src/features/billing/actions.ts', `server action ${name}`, 'api-route'));
    }
    const areas = areasOf({ nodes, edges: [] });
    expect(areas.some((a) => a.name === 'billing')).toBe(false);
    expect(find(areas, 'settings').entries['api-route'].map((e) => e.name)).toEqual([
      'server action cancelAction',
      'server action upgradeAction',
    ]);
  });

  it('keeps a small package whole, and scripts in an area of their own', () => {
    const base = app();
    const graph = { nodes: [...base.nodes], edges: base.edges };
    for (const feature of ['polls', 'settings', 'spaces', 'members']) {
      for (let j = 0; j < 5; j++)
        graph.nodes.push(
          door(`apps/web/src/app/${feature}/${String(j)}/page.tsx`, `/${feature}/${String(j)}`),
        );
    }
    const areas = areasOf(graph);
    expect(find(areas, 'landing').entries.screen.map((e) => e.name)).toEqual([
      '/',
      '/blog',
      '/pricing',
    ]);
    const scripts = areas.at(-1);
    expect(scripts?.id).toBe('area:scripts');
    expect(scripts?.name).toBe('Scripts');
    expect(scripts?.entries['cli-command'].map((e) => e.name)).toEqual(['@app/web: build', 'dev']);
  });

  it('keeps a screen’s loader with the screen, and screens in one route group folder together', () => {
    const nodes: GraphNode[] = [];
    for (const feature of Array.from({ length: 12 }, (_, i) => `feature-${String(i)}`)) {
      for (let j = 0; j < 10; j++)
        nodes.push(
          door(
            `app/routes/_app+/${feature}.${String(j)}.tsx`,
            `/${feature}/${String(j)}`,
            'screen',
            'remix',
          ),
        );
    }
    for (const route of ['signin', 'signup', 'forgot-password']) {
      const path = `app/routes/_unauthenticated+/${route}.tsx`;
      nodes.push(
        door(path, `/${route}`, 'screen', 'remix'),
        door(path, `loader /${route}`, 'api-route', 'remix'),
      );
    }
    const areas = areasOf({ nodes, edges: [] });
    const signin = areaOf(areas, 'app/routes/_unauthenticated+/signin.tsx#(entry /signin)');
    for (const route of ['signin', 'signup', 'forgot-password']) {
      const path = `app/routes/_unauthenticated+/${route}.tsx`;
      expect(areaOf(areas, `${path}#(entry /${route})`)).toBe(signin);
      expect(areaOf(areas, `${path}#(entry loader /${route})`)).toBe(signin);
    }
  });

  it('lists the tables and outside services each area’s code reaches', () => {
    const areas = areasOf(app());
    expect(find(areas, 'polls').tables).toEqual(['Poll']);
    expect(find(areas, 'polls').services).toEqual([]);
    expect(find(areas, 'settings').services).toEqual([
      { kind: 'payments', library: 'stripe', url: null },
    ]);
  });

  it('gives the same areas whatever order the graph lists its nodes in', () => {
    const graph = app();
    const reversed = { nodes: [...graph.nodes].reverse(), edges: [...graph.edges].reverse() };
    expect(areasOf(reversed)).toEqual(areasOf(graph));
  });

  it('keeps to at most 12 areas however many routes there are', () => {
    const nodes: GraphNode[] = [];
    for (let i = 0; i < 40; i++) {
      for (let j = 0; j < 3; j++)
        nodes.push(
          door(
            `src/app/f${String(i)}/p${String(j)}/page.tsx`,
            `/feature${String(i)}/p${String(j)}`,
          ),
        );
    }
    nodes.push(door('package.json', 'dev', 'cli-command', 'package-json'));
    const areas = areasOf({ nodes, edges: [] });
    expect(areas.length).toBeLessThanOrEqual(MAX_AREAS);
    expect(areas.length).toBeGreaterThanOrEqual(4);
    expect(areas.reduce((n, a) => n + a.size, 0)).toBe(nodes.length);
  });

  it('finds areas from folders when a project has elements but no routes', () => {
    const nodes: GraphNode[] = [];
    const folders = {
      'components/editor': 24,
      'components/menu': 22,
      'components/dialogs': 20,
      toolbar: 18,
      panels: 16,
    };
    for (const [folder, count] of Object.entries(folders)) {
      for (let i = 0; i < count; i++) {
        const u = `src/${folder}/C${String(i)}.tsx#C${String(i)}`;
        nodes.push(unit(u, { unit: 'component' }), element(u, `<button> ${String(i)}`));
      }
    }
    const areas = areasOf({ nodes, edges: [] });
    // `components` names nothing, so its subfolders are the areas.
    expect(areas.map((a) => [a.name, a.size])).toEqual([
      ['editor', 24],
      ['menu', 22],
      ['dialogs', 20],
      ['toolbar', 18],
      ['panels', 16],
    ]);
  });

  it('has no areas for a project with no entry points', () => {
    expect(areasOf({ nodes: [unit('src/a.ts#a')], edges: [] })).toEqual([]);
  });
});
