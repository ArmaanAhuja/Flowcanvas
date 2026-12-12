import { describe, expect, it } from 'vitest';
import {
  AREA_LIMITS,
  ENGINE_LIMITS,
  EngineProblem,
  isEngineResponse,
  parseEngineRequest,
  TYPESCRIPT_OPS,
  type EngineRequest,
  type EngineStatus,
  type SymbolHit,
} from './protocol.js';

const status: EngineStatus = {
  state: 'ready',
  done: 10,
  total: 10,
  files: 12,
  byStatus: { parsed: 10, 'no-grammar': 2, 'too-large': 0, binary: 0, unreadable: 0 },
  symbols: 40,
  withSyntaxErrors: 1,
  partlyRead: 0,
  lastFullMs: 1800,
  message: null,
  analysing: false,
  listed: 1,
};
const hit: SymbolHit = {
  path: 'src/poll.ts',
  name: 'createPoll',
  kind: 'function',
  container: null,
  line: 3,
  column: 17,
  exported: true,
};
const search: EngineRequest = { op: 'search', query: 'poll', limit: 2 };

describe('parseEngineRequest', () => {
  it('accepts the three operations, with a default limit', () => {
    expect(parseEngineRequest({ op: 'hello' })).toEqual({ op: 'hello' });
    expect(parseEngineRequest({ op: 'status', extra: 1 })).toEqual({ op: 'status' });
    expect(parseEngineRequest({ op: 'search', query: 'poll' })).toEqual({
      op: 'search',
      query: 'poll',
      limit: ENGINE_LIMITS.defaultResults,
    });
  });

  it.each([
    [null, 'Unknown operation.'],
    [{ op: 'sync' }, 'Unknown operation.'],
    [{ op: 'search' }, 'Give something to search for.'],
    [{ op: 'search', query: 'x'.repeat(101) }, 'Keep searches under 100 characters.'],
    [{ op: 'search', query: 'x', limit: 0 }, 'Ask for 1 to 100 results.'],
    [{ op: 'search', query: 'x', limit: 101 }, 'Ask for 1 to 100 results.'],
    [{ op: 'search', query: 'x', limit: 1.5 }, 'Ask for 1 to 100 results.'],
  ])('refuses %j', (input, message) => {
    expect(() => parseEngineRequest(input)).toThrow(new EngineProblem('invalid_request', message));
  });
});

describe('isEngineResponse', () => {
  it('accepts well-formed answers', () => {
    expect(isEngineResponse({ op: 'hello' }, { ok: true, result: { protocol: 1 } })).toBe(true);
    expect(isEngineResponse({ op: 'status' }, { ok: true, result: status })).toBe(true);
    expect(isEngineResponse(search, { ok: true, result: { symbols: [hit], ms: 3 } })).toBe(true);
    expect(
      isEngineResponse(search, { ok: false, error: { code: 'failed', message: 'No index.' } }),
    ).toBe(true);
  });

  it.each([
    ['not an object', 'yes'],
    ['an unknown state', { ok: true, result: { ...status, state: 'done' } }],
    ['a negative count', { ok: true, result: { ...status, symbols: -1 } }],
    ['a missing status count', { ok: true, result: { ...status, byStatus: { parsed: 1 } } }],
    [
      'an extra status',
      { ok: true, result: { ...status, byStatus: { ...status.byStatus, x: 1 } } },
    ],
    ['a long message', { ok: true, result: { ...status, message: 'x'.repeat(301) } }],
  ])('refuses a status with %s', (_, value) => {
    expect(isEngineResponse({ op: 'status' }, value)).toBe(false);
  });

  it.each([
    ['more results than asked for', [hit, hit, hit]],
    ['an absolute path', [{ ...hit, path: '/etc/passwd' }]],
    ['an unknown kind', [{ ...hit, kind: 'secret' }]],
    ['line 0', [{ ...hit, line: 0 }]],
    ['an empty name', [{ ...hit, name: '' }]],
    ['a huge name', [{ ...hit, name: 'x'.repeat(ENGINE_LIMITS.text + 1) }]],
    ['a string for exported', [{ ...hit, exported: 'yes' }]],
  ])('refuses search results with %s', (_, symbols) => {
    expect(isEngineResponse(search, { ok: true, result: { symbols, ms: 1 } })).toBe(false);
  });

  it('refuses an unknown error code or a long error message', () => {
    expect(isEngineResponse(search, { ok: false, error: { code: 'boom', message: 'x' } })).toBe(
      false,
    );
    expect(
      isEngineResponse(search, { ok: false, error: { code: 'failed', message: 'x'.repeat(301) } }),
    ).toBe(false);
  });
});

describe('the semantic questions (phase 5)', () => {
  const at = { path: 'apps/web/src/page.tsx', line: 6, column: 17 };
  const item = { name: 'Page', kind: 'component', container: null, place: at, builtIn: false };

  it('accepts a place in the project for each of the four', () => {
    for (const op of ['definition', 'references', 'callers', 'callees'] as const) {
      expect(parseEngineRequest({ op, ...at })).toEqual({ op, ...at });
    }
  });

  it.each([
    [{ path: '/etc/passwd', line: 1, column: 1 }, 'Give a file in the project, like src/index.ts.'],
    [
      { path: '../outside.ts', line: 1, column: 1 },
      'Give a file in the project, like src/index.ts.',
    ],
    [{ path: 'a//b.ts', line: 1, column: 1 }, 'Give a file in the project, like src/index.ts.'],
    [{ path: 'a.ts', line: 0, column: 1 }, 'Give a line and a column, counting from 1.'],
    [{ path: 'a.ts', line: 1, column: 1.5 }, 'Give a line and a column, counting from 1.'],
  ])('refuses %j', (place, message) => {
    expect(() => parseEngineRequest({ op: 'callers', ...place })).toThrow(
      new EngineProblem('invalid_request', message),
    );
  });

  const callers: EngineRequest = { op: 'callers', ...at };
  const entry = {
    ...item,
    relation: 'renders',
    provenance: 'resolved',
    sites: [{ path: 'apps/web/src/app.tsx', line: 3, column: 5 }],
  };

  it('accepts well-formed answers', () => {
    expect(
      isEngineResponse(callers, {
        ok: true,
        result: { target: item, entries: [entry], complete: true, message: null },
      }),
    ).toBe(true);
    expect(
      isEngineResponse(
        { op: 'definition', ...at },
        { ok: true, result: { definitions: [item], message: null } },
      ),
    ).toBe(true);
    expect(
      isEngineResponse(
        { op: 'references', ...at },
        {
          ok: true,
          result: {
            target: item,
            references: [{ ...at, isDefinition: true }],
            complete: true,
            message: null,
          },
        },
      ),
    ).toBe(true);
  });

  it.each([
    ['an unresolved entry with a place to jump to', { ...entry, provenance: 'unresolved' }],
    ['an unknown relation', { ...entry, relation: 'imports' }],
    ['a site outside the project', { ...entry, sites: [{ path: '/etc/x', line: 1, column: 1 }] }],
    ['a place that climbs out', { ...entry, place: { path: 'a/../../x', line: 1, column: 1 } }],
    ['an unknown kind', { ...entry, kind: 'secret' }],
    ['a non-boolean built-in', { ...entry, builtIn: 'no' }],
  ])('refuses callers with %s', (_, bad) => {
    expect(
      isEngineResponse(callers, {
        ok: true,
        result: { target: item, entries: [bad], complete: true, message: null },
      }),
    ).toBe(false);
  });
});

describe('the graph (phase 6)', () => {
  const graph: EngineRequest = { op: 'graph' };
  const snapshot = {
    version: 'a'.repeat(64),
    takenAt: '2026-11-12T10:00:00.000Z',
    complete: true,
    note: null,
    files: 1168,
    builtInCalls: 3930,
    stats: {
      nodes: 3327,
      edges: 16394,
      byNodeKind: {
        'entry-point': 0,
        'code-unit': 3327,
        decision: 0,
        'data-access': 0,
        'async-handoff': 0,
        'external-boundary': 0,
      },
      byCodeUnit: { function: 1603, method: 189, component: 1081, class: 38, module: 416 },
      byEdgeKind: { call: 16394, branch: 0, data: 0, handoff: 0, boundary: 0 },
      byProvenance: { observed: 0, resolved: 7514, convention: 0, suggested: 0, unknown: 8880 },
    },
    buildMs: 4100,
    saveMs: 20,
    loadMs: 10,
  };
  const ok = (result: unknown) => isEngineResponse(graph, { ok: true, result });

  it('is an operation of its own', () => {
    expect(parseEngineRequest({ op: 'graph' })).toEqual({ op: 'graph' });
  });

  it('accepts its states, with or without a snapshot', () => {
    expect(ok({ state: 'ready', message: null, snapshot })).toBe(true);
    expect(ok({ state: 'waiting', message: null, snapshot: null })).toBe(true);
    expect(ok({ state: 'failed', message: 'Too large.', snapshot })).toBe(true);
  });

  it('refuses anything else: a bad version, a kind missing or extra, a count that isn’t one', () => {
    const stats = snapshot.stats;
    for (const bad of [
      { state: 'done', message: null, snapshot: null },
      { state: 'ready', message: 'x'.repeat(301), snapshot: null },
      { state: 'ready', message: null, snapshot: { ...snapshot, version: '../etc/passwd' } },
      { state: 'ready', message: null, snapshot: { ...snapshot, takenAt: 'yesterday' } },
      { state: 'ready', message: null, snapshot: { ...snapshot, loadMs: -1 } },
      {
        state: 'ready',
        message: null,
        snapshot: { ...snapshot, stats: { ...stats, byNodeKind: { 'code-unit': 1 } } },
      },
      {
        state: 'ready',
        message: null,
        snapshot: {
          ...snapshot,
          stats: { ...stats, byProvenance: { ...stats.byProvenance, guessed: 1 } },
        },
      },
      { state: 'ready', message: null, snapshot: { ...snapshot, stats: { ...stats, extra: 1 } } },
    ]) {
      expect(ok(bad), JSON.stringify(bad).slice(0, 80)).toBe(false);
    }
  });
});

describe('flows (phase 7)', () => {
  const at = { path: 'src/poll.ts', line: 3, column: 17 };
  const request: EngineRequest = { op: 'flow', ...at };
  const node = (id: string, kind = 'code-unit') => ({
    id,
    kind,
    name: id.split('#')[1],
    place: { path: 'src/poll.ts', line: 3, column: 17 },
    unit: kind === 'code-unit' ? 'function' : null,
    change: 'unchanged',
  });
  const flow = {
    root: 'src/poll.ts#create',
    nodes: [
      node('src/poll.ts#create'),
      node('src/poll.ts#create?1', 'decision'),
      node('src/db.ts#save'),
    ],
    edges: [
      {
        from: 'src/poll.ts#create',
        to: 'src/poll.ts#create?1',
        kind: 'branch',
        relation: null,
        label: null,
        provenance: 'resolved',
        lines: [4],
        sites: 1,
      },
      {
        from: 'src/poll.ts#create?1',
        to: 'src/db.ts#save',
        kind: 'branch',
        relation: 'calls',
        label: 'yes',
        provenance: 'resolved',
        lines: [5],
        sites: 1,
      },
    ],
    unknown: [
      {
        from: 'src/poll.ts#create',
        total: 3,
        calls: [
          { target: 'prisma.poll.create', relation: 'calls', label: null, lines: [6], sites: 1 },
        ],
      },
    ],
    cut: [{ from: 'src/db.ts#save', nodes: 2 }],
    hidden: 2,
    byProvenance: { observed: 0, resolved: 1, convention: 0, suggested: 0, unknown: 3 },
  };
  const result = {
    flow,
    message: null,
    version: 'b'.repeat(64),
    takenAt: '2026-11-12T10:00:00.000Z',
    current: true,
    complete: true,
  };
  const ok = (value: unknown) => isEngineResponse(request, { ok: true, result: value });

  it('starts from a place, checked like the other questions', () => {
    expect(parseEngineRequest({ op: 'flow', ...at })).toEqual(request);
    expect(() => parseEngineRequest({ op: 'flow', path: '../x.ts', line: 1, column: 1 })).toThrow(
      new EngineProblem('invalid_request', 'Give a file in the project, like src/index.ts.'),
    );
  });

  it('may wait on TypeScript, so it has the questions’ longer timeouts', () => {
    expect([...TYPESCRIPT_OPS].sort()).toEqual(
      ['callees', 'callers', 'definition', 'details', 'flow', 'references'].sort(),
    );
  });

  it('accepts a flow, or none with a reason', () => {
    expect(ok(result)).toBe(true);
    expect(ok({ ...result, flow: null, message: 'Not yet.', current: false })).toBe(true);
    expect(ok({ ...result, flow: null, version: null, takenAt: null, complete: false })).toBe(true);
  });

  it('accepts data, service and hand-off nodes with their details, and edges to them (phases 10 and 11)', () => {
    const data = {
      ...node('(data prisma polls write)', 'data-access'),
      name: 'polls',
      place: null,
      data: { library: 'prisma', table: 'polls', operation: 'write', complete: true, why: null },
    };
    const toData = {
      from: 'src/db.ts#save',
      to: data.id,
      kind: 'data',
      relation: null,
      label: null,
      provenance: 'convention',
      lines: [9],
      sites: 1,
    };
    expect(
      ok({
        ...result,
        flow: { ...flow, nodes: [...flow.nodes, data], edges: [...flow.edges, toData] },
      }),
    ).toBe(true);
    for (const bad of [
      { ...data, data: { ...data.data, operation: 'delete-everything' } },
      { ...data, data: { ...data.data, complete: false } },
      { ...data, data: undefined },
      { ...node('src/x.ts#f'), data: data.data },
      { ...data, kind: 'async-handoff' },
    ]) {
      expect(ok({ ...result, flow: { ...flow, nodes: [...flow.nodes, bad] } })).toBe(false);
    }
  });

  it('refuses a flow that isn’t whole, bounded and well-formed', () => {
    const [first, second] = flow.edges;
    const group = flow.unknown[0];
    const many = Array.from({ length: 61 }, (_, i) => node(`a.ts#f${String(i)}`));
    for (const bad of [
      { ...flow, root: 'src/other.ts#x' },
      { ...flow, nodes: [] },
      { ...flow, nodes: many, root: 'a.ts#f0', edges: [], unknown: [], cut: [] },
      { ...flow, nodes: [...flow.nodes, node('src/poll.ts#create')] },
      {
        ...flow,
        nodes: [{ ...node('a.ts#x'), place: { path: '/etc/passwd', line: 1, column: 1 } }],
      },
      { ...flow, nodes: [{ ...node('a.ts#x'), kind: 'guess' }] },
      { ...flow, edges: [{ ...first, to: 'src/elsewhere.ts#x' }] },
      { ...flow, edges: [{ ...second, provenance: 'guessed' }] },
      { ...flow, edges: [{ ...second, kind: 'teleport' }] },
      {
        ...flow,
        edges: [{ ...second, lines: Array.from({ length: 11 }, (_, i) => i + 1), sites: 11 }],
      },
      { ...flow, edges: [{ ...second, lines: [1, 2], sites: 1 }] },
      { ...flow, unknown: [{ ...group, from: 'src/elsewhere.ts#x' }] },
      { ...flow, unknown: [{ ...group, total: 0 }] },
      { ...flow, unknown: [{ ...group, calls: [{ ...group?.calls[0], target: '' }] }] },
      { ...flow, cut: [{ from: 'src/db.ts#save', nodes: 0 }] },
      { ...flow, hidden: -1 },
      { ...flow, byProvenance: { resolved: 1 } },
    ]) {
      expect(ok({ ...result, flow: bad }), JSON.stringify(bad).slice(0, 120)).toBe(false);
    }
    for (const bad of [
      { ...result, version: 'not-a-version' },
      { ...result, takenAt: 'yesterday' },
      { ...result, current: 'yes' },
      { ...result, message: 'x'.repeat(301) },
    ]) {
      expect(ok(bad)).toBe(false);
    }
  });
});

describe('details (phase 7)', () => {
  const at = { path: 'src/poll.ts', line: 3, column: 17 };
  const request: EngineRequest = { op: 'details', ...at };
  const list = <T>(items: T[]) => ({ items, total: items.length });
  const details = {
    id: 'src/poll.ts#create',
    name: 'create',
    unit: 'function',
    place: at,
    signature: '(input: PollInput): Promise<Poll>',
    params: list([{ name: 'input', type: 'PollInput', optional: false }]),
    returns: 'Promise<Poll>',
    async: true,
    exported: true,
    decisions: list([{ kind: 'if', condition: '!input.title', outcomes: ['yes'], line: 4 }]),
    throws: list([{ text: "new Error('No title')", line: 5 }]),
    awaits: list([{ text: 'prisma.poll.create', line: 7 }]),
    unresolved: { items: [{ text: 'prisma.poll.create', lines: [7] }], total: 3 },
    writes: list([]),
  };
  const ok = (value: unknown) => isEngineResponse(request, { ok: true, result: value });

  it('is asked about a place, like the other questions', () => {
    expect(parseEngineRequest({ op: 'details', ...at })).toEqual(request);
  });

  it('accepts details, or none with a reason', () => {
    expect(ok({ details, message: null })).toBe(true);
    expect(ok({ details: { ...details, signature: null, returns: null }, message: null })).toBe(
      true,
    );
    expect(ok({ details: null, message: 'Not code.' })).toBe(true);
  });

  it('refuses details that aren’t bounded and well-formed', () => {
    for (const bad of [
      { ...details, unit: 'decision' },
      { ...details, place: { ...at, path: '../x.ts' } },
      { ...details, signature: 'x'.repeat(301) },
      { ...details, params: { items: details.params.items, total: 0 } },
      { ...details, decisions: list([{ kind: 'loop', condition: 'x', outcomes: [], line: 1 }]) },
      { ...details, decisions: list([{ kind: 'if', condition: '', outcomes: ['yes'], line: 1 }]) },
      { ...details, throws: list([{ text: 'x', line: 0 }]) },
      { ...details, awaits: list(Array.from({ length: 51 }, () => ({ text: 'x', line: 1 }))) },
      { ...details, unresolved: list([{ text: 'x', lines: [] }]) },
      { ...details, writes: undefined },
      { ...details, async: 'yes' },
    ]) {
      expect(ok({ details: bad, message: null }), JSON.stringify(bad).slice(0, 100)).toBe(false);
    }
  });
});

describe('the app map’s areas (phase 5 of build plan v2)', () => {
  const kinds = {
    screen: 0,
    element: 0,
    'api-route': 0,
    job: 0,
    cron: 0,
    event: 0,
    'cli-command': 0,
  };
  const names = {
    screen: [],
    element: [],
    'api-route': [],
    job: [],
    cron: [],
    event: [],
    'cli-command': [],
  };
  const area = {
    id: 'area:poll',
    name: 'polls',
    why: 'Found from /polls, polls',
    size: 3,
    counts: { ...kinds, screen: 2, 'api-route': 1 },
    first: { ...names, screen: ['/polls', '/polls/:id'], 'api-route': ['query polls.get'] },
    tables: ['Poll'],
    tableCount: 1,
    services: [{ kind: 'email', library: 'nodemailer', url: null }],
  };
  const result = {
    areas: [area],
    message: null,
    version: 'c'.repeat(64),
    takenAt: '2026-12-12T10:00:00.000Z',
    current: true,
    complete: true,
  };
  const ok = (value: unknown) => isEngineResponse({ op: 'areas' }, { ok: true, result: value });

  it('asks for the areas, and for one area’s entry points a page at a time', () => {
    expect(parseEngineRequest({ op: 'areas' })).toEqual({ op: 'areas' });
    expect(
      parseEngineRequest({
        op: 'entryPoints',
        kind: 'screen',
        after: 0,
        limit: 5,
        area: 'area:poll',
      }),
    ).toEqual({ op: 'entryPoints', kind: 'screen', after: 0, limit: 5, area: 'area:poll' });
    for (const bad of [
      { op: 'entryPoints', kind: 'screen', after: 0, limit: 5, area: '' },
      {
        op: 'entryPoints',
        kind: 'element',
        after: 0,
        limit: 5,
        area: 'area:poll',
        screen: 'a#(entry /)',
      },
    ]) {
      expect(() => parseEngineRequest(bad)).toThrow(EngineProblem);
    }
    expect(TYPESCRIPT_OPS).not.toContain('areas');
  });

  it('accepts areas within their limits, and nothing else', () => {
    expect(ok(result)).toBe(true);
    expect(
      ok({ ...result, areas: [], message: 'Still being built.', version: null, takenAt: null }),
    ).toBe(true);
    for (const bad of [
      { ...result, areas: Array.from({ length: AREA_LIMITS.areas + 1 }, () => area) },
      { ...result, areas: [{ ...area, id: 'poll' }] },
      { ...result, areas: [{ ...area, name: '' }] },
      { ...result, areas: [{ ...area, counts: { screen: 2 } }] },
      {
        ...result,
        areas: [{ ...area, first: { ...names, screen: ['a', 'b', 'c', 'd', 'e', 'f'] } }],
      },
      { ...result, areas: [{ ...area, tableCount: 0 }] },
      { ...result, areas: [{ ...area, services: [{ kind: 'fax', library: 'x', url: null }] }] },
      { ...result, current: 'yes' },
    ]) {
      expect(ok(bad), JSON.stringify(bad).slice(0, 120)).toBe(false);
    }
    expect(AREA_LIMITS.areas).toBe(12);
  });
});

describe('entry points (phase 8)', () => {
  const request: EngineRequest = { op: 'entryPoints', kind: 'screen', after: 0, limit: 2 };
  const entry = {
    id: 'app/page.tsx#(entry /polls)',
    kind: 'screen',
    framework: 'next',
    name: '/polls',
    place: { path: 'app/page.tsx', line: 3, column: 25 },
    complete: true,
    why: null,
    within: null,
    handler: {
      id: 'app/page.tsx#Polls',
      name: 'Polls',
      place: { path: 'app/page.tsx', line: 3, column: 25 },
    },
  };
  const result = {
    counts: { screen: 3, element: 0, 'api-route': 0, job: 0, cron: 0, event: 0, 'cli-command': 0 },
    kind: 'screen',
    entries: [
      entry,
      {
        ...entry,
        id: 'b#(entry /x)',
        complete: false,
        why: 'Part of its path isn’t known.',
        handler: null,
      },
    ],
    next: 2,
    message: null,
    version: 'c'.repeat(64),
    takenAt: '2026-11-14T10:00:00.000Z',
    current: true,
    complete: true,
  };
  const ok = (value: unknown, asked: EngineRequest = request) =>
    isEngineResponse(asked, { ok: true, result: value });

  it('asks for a page of one kind, at most 200', () => {
    expect(parseEngineRequest({ ...request })).toEqual(request);
    expect(ENGINE_LIMITS.entries).toBe(200);
    for (const bad of [
      { op: 'entryPoints', kind: 'queue', after: 0, limit: 1 },
      { op: 'entryPoints', kind: 'screen', after: -1, limit: 1 },
      { op: 'entryPoints', kind: 'screen', after: 0, limit: 0 },
      { op: 'entryPoints', kind: 'screen', after: 0, limit: 201 },
    ]) {
      expect(() => parseEngineRequest(bad)).toThrow(EngineProblem);
    }
    // A screen's elements: kind element only.
    expect(
      parseEngineRequest({
        op: 'entryPoints',
        kind: 'element',
        after: 0,
        limit: 5,
        screen: 'a#(entry /)',
      }),
    ).toEqual({ op: 'entryPoints', kind: 'element', after: 0, limit: 5, screen: 'a#(entry /)' });
    expect(() =>
      parseEngineRequest({
        op: 'entryPoints',
        kind: 'screen',
        after: 0,
        limit: 5,
        screen: 'a#(entry /)',
      }),
    ).toThrow(EngineProblem);
    // Answered from the version in memory: not one of the questions that wait on TypeScript.
    expect(TYPESCRIPT_OPS).not.toContain('entryPoints');
  });

  it('accepts a page, a handler that isn’t the project’s code, or none', () => {
    expect(ok(result)).toBe(true);
    expect(
      ok({
        ...result,
        entries: [{ ...entry, handler: { id: null, name: 'onClick', place: null } }],
      }),
    ).toBe(true);
    expect(ok({ ...result, entries: [], next: null, version: null, takenAt: null })).toBe(true);
  });

  it('refuses a page that isn’t what was asked, bounded and well-formed', () => {
    for (const bad of [
      { ...result, entries: [entry, entry, entry] },
      { ...result, kind: 'element' },
      { ...result, entries: [{ ...entry, kind: 'element' }] },
      { ...result, entries: [{ ...entry, elements: -1 }] },
      { ...result, entries: [{ ...entry, complete: false }] },
      { ...result, entries: [{ ...entry, place: { path: '/etc/passwd', line: 1, column: 1 } }] },
      { ...result, entries: [{ ...entry, name: 'x'.repeat(ENGINE_LIMITS.text + 1) }] },
      { ...result, next: 0 },
      { ...result, counts: { screen: 3 } },
    ]) {
      expect(ok(bad)).toBe(false);
    }
  });
});
