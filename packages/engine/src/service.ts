// The engine as a service in the workspace (phase 4 step 3, ADR 0025): a full index when it starts, then
// re-indexing as the watcher reports changes, and answers to status and search. Its files and watcher are
// passed in, so tests run it without a container.
import {
  ENTRY_KINDS,
  FLOW_MAX_NODES,
  elementsByScreen,
  buildFlow,
  findAreas,
  graphStats,
  indexGraph,
  listEntryPoints,
  placeKey,
  type Area,
  type EntryKind,
  type EntryPointItem,
  type EntryPointLists,
  type Flow,
  type Graph,
  type GraphIndex,
} from '@flowcanvas/graph-model';
import type { WatchEvent } from '@flowcanvas/workspace-agent/protocol';
import type { Indexer } from './indexer.js';
import type {
  AreaSummary,
  AreasResult,
  CodePosition,
  EngineRequest,
  EngineResults,
  EngineState,
  EngineStatus,
  EntryPointsResult,
  GraphSnapshotInfo,
  GraphState,
  GraphStatus,
  FlowResult,
  NodeDetails,
  SearchResult,
  SemanticOp,
} from './protocol.js';
import {
  AREA_LIMITS,
  ENGINE_LIMITS,
  ENGINE_PROTOCOL,
  PARTLY,
  plainEntry,
  SEMANTIC_LIMITS,
  type CallEntry,
  type CallsResult,
} from './protocol.js';
import { emptyAnswer, GRAPH_FAILED } from './semantics/client.js';
import type { UnitFacts } from './semantics/details.js';
import type { ListedEntries } from './semantics/graph.js';
import type { GraphWire } from './semantics/worker.js';
import type { SnapshotStore } from './snapshots.js';
import type { IndexStore } from './store.js';

export interface EngineServiceOptions {
  readonly store: IndexStore;
  readonly indexer: Indexer;
  /** The project's whole file list (the agent's: git's files, never secret ones). */
  readonly listFiles: () => Promise<readonly string[]>;
  /** Starts the project's watcher (the agent's); its events re-index changed files. */
  readonly watch: (emit: (event: WatchEvent) => void) => Promise<{ close(): void }>;
  /** Changes are gathered this long before they're re-indexed, so a save that writes many files is one pass. */
  readonly refreshDelayMs?: number;
  /** TypeScript's answers (phase 5, ADR 0026): the semantic worker's client. Kept current with the same events. */
  readonly semantics?: Semantics;
  /** Where the flow graph's versions are kept (phase 6, ADR 0027); with `semantics`, the graph is built. */
  readonly snapshots?: SnapshotStore;
  /** After changes are indexed, the graph waits this long for more before it's brought up to date. */
  readonly graphDelayMs?: number;
  /**
   * Each file's units and details, stored by the pass (phase 7, `FactsStore`): flows from inside a function and the
   * inspector answer from it, for a file still the text they came from (the store checks).
   */
  readonly facts?: FactsReader;
}

/** What the engine reads from the facts the pass stored. */
export interface FactsReader {
  unitAt(path: string, line: number, column: number): UnitFacts | undefined;
  units(path: string): readonly UnitFacts[] | undefined;
  callerFiles(place: {
    readonly path: string;
    readonly line: number;
    readonly column: number;
  }): readonly string[];
  details(id: string): NodeDetails | undefined;
  forget(): void;
}

/** What the engine needs from the semantic worker's client (semantics/client.ts). */
export interface Semantics {
  ask<Op extends SemanticOp>(op: Op, position: CodePosition): Promise<EngineResults[Op]>;
  changed(paths: readonly string[], files?: readonly string[]): void;
  /** A graph pass (ADR 0027); `entries` hears its entry points ahead of the graph (phase 4 of build plan v2). */
  graph(
    entries?: (listed: ListedEntries) => void,
  ): Promise<GraphWire | { readonly failed: string }>;
  /** The graph id of the code unit at a place (phase 7): null when it isn't in a TypeScript or JavaScript file. */
  unit(position: CodePosition): Promise<string | null | { readonly failed: string }>;
  close(): Promise<void>;
}

export interface EngineService {
  /** The answer to a checked request: the result for its `op` (EngineResults). */
  handle(request: EngineRequest): Promise<EngineResults[keyof EngineResults]>;
  /** Waits for the current pass and any pending changes to be indexed (for tests and shutdown). */
  settled(): Promise<void>;
  /** Waits until no graph pass is running or waiting to start (for tests and shutdown). */
  graphSettled(): Promise<void>;
  close(): void;
}

/** Shown when a pass fails. Never the error itself: it could name paths or hold file content. */
export const INDEXING_FAILED = 'Indexing stopped. Reopen the project to try again.';
/** Shown when changes can't be followed; the index is still searchable. */
export const NOT_FOLLOWING =
  'Changes to files aren’t being followed. Reopen the project to update the index.';

// Changes this close together are one step: a save's or an agent step's writes land within milliseconds.
const REFRESH_DELAY_MS = 100;

/** Where no semantic worker was given (tests of the index alone). */
export const NO_SEMANTICS = 'TypeScript’s answers aren’t available here.';
/** Where there's no semantic worker or no snapshot store. */
export const NO_GRAPH = 'The graph isn’t available here.';

// Then the graph waits this long for more: with the refresh's wait, a step's files arrive within it (re-analysed per
// step, never per keystroke), and it's a fifteenth of the 3 s a saved edit has to show in (phase 4 of build plan v2).
const GRAPH_DELAY_MS = 100;

/** Words for flows (phase 7), safe to show. */
export const FLOW_MESSAGES = {
  noGraph: 'The graph is still being built. Flows open once it’s ready.',
  notCode: 'Flows start from functions in TypeScript or JavaScript files.',
  notYet: 'This isn’t in the graph yet. It will be once the graph has caught up with your changes.',
  noCalls: 'There’s no function here, and this file’s top level makes no calls.',
  smaller: (nodes: number) =>
    `Shown with up to ${String(nodes)} nodes: the whole flow is too large to send at once.`,
} as const;

export const ENTRY_POINT_MESSAGES = {
  noGraph: 'Entry points are found with the graph, which is still being built.',
  noArea: 'No such area in the latest version: reload the map.',
} as const;

/** One of each kind of entry point. */
function byKind<T>(make: (kind: EntryKind) => T): Record<EntryKind, T> {
  const out = {} as Record<EntryKind, T>;
  for (const kind of ENTRY_KINDS) out[kind] = make(kind);
  return out;
}

/** A name as the protocol passes it on: cut, never dropped, when it's longer than it allows. */
const clip = (text: string) =>
  text.length <= ENGINE_LIMITS.text ? text : `${text.slice(0, ENGINE_LIMITS.text - 1)}…`;

/** A flow's answer has to fit in one message line (ENGINE_LIMITS.lineBytes), with room for the rest. */
const FLOW_BYTES = ENGINE_LIMITS.lineBytes * 0.75;

/** The flow from `root`, made smaller until it fits in a message: halving the node cap, and saying so. */
export function fittingFlow(
  index: GraphIndex,
  root: string,
): { readonly flow: Flow; readonly message: string | null } | undefined {
  for (let most = FLOW_MAX_NODES; most >= 1; most = Math.floor(most / 2)) {
    const flow = buildFlow(index, root, most);
    if (flow === undefined) return undefined;
    if (Buffer.byteLength(JSON.stringify(flow)) <= FLOW_BYTES) {
      return { flow, message: most === FLOW_MAX_NODES ? null : FLOW_MESSAGES.smaller(most) };
    }
  }
  return undefined;
}

export function startEngineService(options: EngineServiceOptions): EngineService {
  const { store, indexer } = options;
  const refreshDelayMs = options.refreshDelayMs ?? REFRESH_DELAY_MS;
  let state: EngineState = 'starting';
  let progress = { done: 0, total: 0 };
  let lastFullMs: number | null = null;
  let message: string | null = null;
  let closed = false;
  let watcher: { close(): void } | undefined;
  const pending = new Map<string, boolean>();
  // The project's files as last listed: a change to one of them needs no new list.
  let known: ReadonlySet<string> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let work: Promise<unknown> = Promise.resolve();

  // The flow graph (phase 6, ADR 0027): built after the first index, then brought up to date once edits settle.
  // One pass at a time; a request during one runs once more after it.
  const { semantics, snapshots } = options;
  const graphDelayMs = options.graphDelayMs ?? GRAPH_DELAY_MS;
  let graphState: GraphState =
    semantics !== undefined && snapshots !== undefined ? 'waiting' : 'failed';
  let graphMessage: string | null = graphState === 'failed' ? NO_GRAPH : null;
  let graphInfo: GraphSnapshotInfo | null = null;
  // The latest version, decoded and indexed (about 60 MB for Twenty): flows are built from it in milliseconds.
  let graphIndex: GraphIndex | undefined;
  // Its entry points, listed once per version (phase 8): a page of them is a slice.
  let entryLists: EntryPointLists | undefined;
  let screenElements: ReadonlyMap<string, readonly EntryPointItem[]> | undefined;
  // Which edit each is from (phase 4 of build plan v2): `edits` counts the changes seen, and a pass is from the count
  // when it began. Anything from before the latest edit is never said to be current. A version kept from before a
  // restart is from no edit of this session (-1): files may have changed while the app was closed.
  let edits = 0;
  let graphAt = -1;
  let entriesAt = -1;
  // Goes up each time the entry points are listed again: the page asks for them when it changes.
  let listed = 0;
  const showEntries = (
    lists: EntryPointLists | undefined,
    screens: ReadonlyMap<string, readonly EntryPointItem[]> | undefined,
    at: number,
  ) => {
    entryLists = lists;
    screenElements = screens;
    entriesAt = at;
    listed += 1;
  };
  // The kept version's own entry points, which its areas are found from (the listed ones may be ahead of it).
  let keptLists: EntryPointLists | undefined;
  const keep = (graph: Graph, at: number) => {
    graphIndex = indexGraph(graph);
    graphAt = at;
    const lists = listEntryPoints(graphIndex);
    keptLists = lists;
    // The map's areas worked out as soon as nothing else waits, so the map opens at once (owner, 13 Nov 2026).
    const kept = graphIndex;
    setTimeout(() => {
      if (!closed && graphIndex === kept) areasNow();
    }, 0).unref();
    showEntries(lists, elementsByScreen(graphIndex, lists.screen, lists.element), at);
  };
  let graphTimer: NodeJS.Timeout | undefined;
  let graphRunning: Promise<void> | undefined;
  let graphAgain = false;
  // A change seen since the last pass began: the graph may lack callers in it (stored callers wait for the pass).
  let unsettled = false;

  // The last version from before a restart is shown until the first pass replaces it.
  if (snapshots !== undefined) {
    try {
      const latest = snapshots.latest();
      const loaded = latest === undefined ? undefined : snapshots.load(latest.version);
      if (latest !== undefined && loaded !== undefined) {
        keep(loaded.graph, -1);
        graphInfo = {
          ...latest,
          stats: graphStats(loaded.graph),
          buildMs: 0,
          saveMs: 0,
          loadMs: Math.round(loaded.ms),
        };
      }
    } catch {
      // An unreadable version is replaced by the next pass.
    }
  }

  const runGraph = () => {
    graphTimer = undefined;
    if (semantics === undefined || snapshots === undefined || closed) return;
    if (graphRunning !== undefined) {
      graphAgain = true;
      return;
    }
    graphState = 'building';
    const startedUnsettled = unsettled;
    unsettled = false;
    const at = edits;
    graphRunning = (async () => {
      const started = performance.now();
      // The entry points first, seconds before the version is checked, stored and loaded (phase 4 of build plan v2).
      const result = await semantics.graph((early) => {
        if (!closed) showEntries(early.lists, early.screens, at);
      });
      const buildMs = Math.round(performance.now() - started);
      if ('failed' in result) {
        graphState = 'failed';
        graphMessage = result.failed;
        throw new Error('pass failed');
      }
      const saved = snapshots.save(result.encoded, {
        complete: result.complete,
        note: result.note,
        files: result.files,
        builtInCalls: result.builtInCalls,
      });
      // Loaded straight back: every version proves it reads, and how fast (the Done when's "under 1 s").
      const loaded = snapshots.load(saved.meta.version);
      if (loaded === undefined) throw new Error('not stored');
      keep(loaded.graph, at);
      graphInfo = {
        ...saved.meta,
        stats: graphStats(loaded.graph),
        buildMs,
        saveMs: Math.round(saved.ms),
        loadMs: Math.round(loaded.ms),
      };
      graphState = 'ready';
      graphMessage = null;
      options.facts?.forget();
    })()
      .catch(() => {
        unsettled ||= startedUnsettled;
        // Entry points listed ahead of a version that never came: back to the kept version's.
        if (entriesAt !== graphAt) {
          const lists = graphIndex === undefined ? undefined : listEntryPoints(graphIndex);
          showEntries(
            lists,
            graphIndex === undefined || lists === undefined
              ? undefined
              : elementsByScreen(graphIndex, lists.screen, lists.element),
            graphAt,
          );
        }
        if (graphState !== 'failed' || graphMessage === null) graphMessage = GRAPH_FAILED.failed;
        graphState = 'failed';
        options.facts?.forget();
      })
      .finally(() => {
        graphRunning = undefined;
        if (graphAgain && !closed) {
          graphAgain = false;
          runGraph();
        }
      });
  };

  const requestGraph = (delayMs: number) => {
    if (semantics === undefined || snapshots === undefined || closed) return;
    if (graphTimer !== undefined) clearTimeout(graphTimer);
    graphTimer = setTimeout(runGraph, delayMs);
  };

  // Every pass and refresh goes through `work`, so `settled` can wait for all of it. The indexer queues
  // them itself as well.
  const enqueue = (job: () => Promise<unknown>) => {
    work = work.then(job, job).catch(() => undefined);
    return work;
  };

  const fullPass = () =>
    enqueue(async () => {
      try {
        const files = await options.listFiles();
        if (closed) return;
        known = new Set(files);
        state = 'indexing';
        const run = await indexer.sync(files, (p) => {
          progress = p;
        });
        lastFullMs = run.ms;
        state = 'ready';
        requestGraph(0);
      } catch {
        state = 'failed';
        message = INDEXING_FAILED;
      }
    });

  const flush = () => {
    timer = undefined;
    const changes = [...pending].map(([path, deleted]) => ({ path, deleted }));
    pending.clear();
    if (changes.length === 0 || closed) return;
    // Files it already knows, none gone (a save, an agent's edits): the worker hears at once, while they're indexed,
    // and the list isn't read again (phase 4 of build plan v2: listing Twenty's 38,000 files, then re-indexing, came
    // before every pass).
    const edits = known !== undefined && changes.every((c) => !c.deleted && known?.has(c.path));
    if (edits && options.semantics !== undefined) {
      options.semantics.changed(changes.map((c) => c.path));
      requestGraph(graphDelayMs);
    }
    void enqueue(async () => {
      try {
        await indexer.refresh(changes);
        // The semantic worker re-checks the same files; with the fresh list, it notices new and deleted ones.
        if (options.semantics !== undefined && !edits) {
          const files = await options.listFiles();
          known = new Set(files);
          options.semantics.changed(
            changes.map((c) => c.path),
            files,
          );
          requestGraph(graphDelayMs);
        }
      } catch {
        // The full index is still there; the next change or a reopen tries again.
        message = NOT_FOLLOWING;
      }
    });
  };

  const onEvent = (event: WatchEvent) => {
    if (closed) return;
    switch (event.type) {
      case 'changed':
        edits += 1;
        unsettled = true;
        pending.set(event.path, event.deleted);
        timer ??= setTimeout(flush, refreshDelayMs);
        return;
      case 'overflow':
        // Too many changes at once (a checkout, an install): look at everything again.
        edits += 1;
        unsettled = true;
        pending.clear();
        void fullPass();
        if (options.semantics !== undefined) {
          const semantics = options.semantics;
          void options.listFiles().then(
            (files) => {
              semantics.changed([], files);
            },
            () => undefined,
          );
        }
        return;
      case 'error':
        message = NOT_FOLLOWING;
        return;
      default:
        return;
    }
  };

  // The watcher first, then the full pass: a change before the watcher was up is read by the pass, and one
  // after it is reported and re-indexed. The other order leaves a gap in which an edit is missed for good
  // (found by the Docker test, 11 Nov 2026).
  void enqueue(async () => {
    try {
      const started = await options.watch(onEvent);
      if (closed) started.close();
      else watcher = started;
    } catch {
      message = NOT_FOLLOWING;
    }
  });
  void fullPass();

  // Something is behind the latest edit: a change waiting to be indexed, or a pass waiting, running or yet to run.
  const analysing = () =>
    graphTimer !== undefined ||
    graphRunning !== undefined ||
    (graphState !== 'failed' && graphAt !== edits);

  const status = (): EngineStatus => ({
    state,
    done: progress.done,
    total: progress.total,
    ...store.counts(),
    lastFullMs,
    message,
    analysing: analysing(),
    listed,
  });

  const flow = async (position: CodePosition): Promise<FlowResult> => {
    // Read when answering, not when asked: a new version may arrive while TypeScript works out the function.
    const none = (message: string): FlowResult => ({ flow: null, message, ...aboutGraph() });
    if (graphIndex === undefined || semantics === undefined) {
      return none(
        graphState === 'failed' ? (graphMessage ?? FLOW_MESSAGES.noGraph) : FLOW_MESSAGES.noGraph,
      );
    }
    // A function's name (from search or the Calls tab) is found in the graph itself; anywhere else, the facts the
    // pass stored say which function the place is in, if the file is still the text they came from (owner, 13 Nov
    // 2026); failing both, TypeScript does, now.
    let root =
      graphIndex.byPlace.get(placeKey(position.path, position.line, position.column)) ??
      options.facts?.unitAt(position.path, position.line, position.column)?.id;
    if (root === undefined) {
      const unit = await semantics.unit(position);
      if (unit === null) return none(FLOW_MESSAGES.notCode);
      if (typeof unit !== 'string') return none(unit.failed);
      root = unit;
    }
    // The latest index, read after the await (once set, it's only ever replaced).
    const built = fittingFlow(graphIndex, root);
    if (built === undefined) {
      return none(
        graphState === 'ready' && root.endsWith('#(top level)')
          ? FLOW_MESSAGES.noCalls
          : FLOW_MESSAGES.notYet,
      );
    }
    return { ...built, ...aboutGraph() };
  };

  /**
   * The Calls tab's answer from what the pass stored (phase 7, ADR 0029), or undefined when it can't be sure and
   * TypeScript must answer: only on a function's name (where the Calls tab asks), with the graph up to date with
   * every change, and every file involved still the text its facts came from.
   */
  const storedCalls = (op: 'callers' | 'callees', at: CodePosition): CallsResult | undefined => {
    const facts = options.facts;
    if (facts === undefined || graphIndex === undefined || graphState !== 'ready' || unsettled) {
      return undefined;
    }
    const unit = facts.unitAt(at.path, at.line, at.column);
    const calls = unit?.calls;
    const place = calls?.item.place;
    if (unit === undefined || calls === undefined || place === null || place === undefined) {
      return undefined;
    }
    const onName =
      unit.details.unit !== 'module' &&
      place.path === at.path &&
      place.line === at.line &&
      at.column >= place.column &&
      at.column < place.column + calls.item.name.length;
    if (!onName) return undefined;
    if (op === 'callees') {
      return {
        target: calls.item,
        entries: calls.callees.map(plainEntry),
        complete: calls.complete,
        message: calls.complete ? null : PARTLY.limit,
      };
    }
    // A member (a method, a property holding a function) is reached through types and interfaces too, which
    // TypeScript's incoming calls follow by implementation: its callers are TypeScript's to answer (measured on
    // Rallly: callers of `getAuthorizationUrl` through its interface were missing from the stored calls).
    if (calls.item.container !== null) return undefined;
    // Callers: the stored calls of every unit calling this place, as TypeScript's incoming calls are its callers'
    // outgoing ones. A caller's file changed since (its hash) means TypeScript answers.
    const entries: CallEntry[] = [];
    for (const path of facts.callerFiles(place)) {
      const units = facts.units(path);
      if (units === undefined) return undefined;
      for (const caller of units) {
        for (const callee of caller.calls?.callees ?? []) {
          if (
            caller.calls !== undefined &&
            callee.hierarchy &&
            callee.place?.path === place.path &&
            callee.place.line === place.line &&
            callee.place.column === place.column
          ) {
            entries.push({
              ...caller.calls.item,
              relation: callee.relation,
              provenance: 'resolved',
              sites: callee.incoming ?? callee.sites,
            });
          }
        }
      }
    }
    const complete = entries.length <= SEMANTIC_LIMITS.entries;
    return {
      target: calls.item,
      entries: entries.slice(0, SEMANTIC_LIMITS.entries),
      complete,
      message: complete ? null : PARTLY.limit,
    };
  };

  const aboutGraph = () => ({
    version: graphInfo?.version ?? null,
    takenAt: graphInfo?.takenAt ?? null,
    current: graphState === 'ready' && graphAt === edits,
    complete: graphInfo?.complete ?? false,
  });

  const entryPoints = (
    kind: EntryPointsResult['kind'],
    after: number,
    limit: number,
    screen?: string,
    area?: string,
  ): EntryPointsResult => {
    if (area !== undefined) {
      const mine = areasNow()?.entries.get(area);
      const all = mine?.[kind] ?? [];
      const entries = all.slice(after, after + limit);
      const end = after + entries.length;
      return {
        counts: byKind((each) => mine?.[each].length ?? 0),
        kind,
        entries,
        next: end < all.length ? end : null,
        message: mine !== undefined ? null : ENTRY_POINT_MESSAGES.noArea,
        ...aboutGraph(),
      };
    }
    const lists = entryLists;
    const all = screen === undefined ? (lists?.[kind] ?? []) : (screenElements?.get(screen) ?? []);
    const entries = all.slice(after, after + limit);
    const end = after + entries.length;
    return {
      counts: Object.fromEntries(
        ENTRY_KINDS.map((each) => [each, lists?.[each].length ?? 0]),
      ) as EntryPointsResult['counts'],
      kind,
      entries,
      next: end < all.length ? end : null,
      message:
        lists !== undefined
          ? null
          : graphState === 'failed'
            ? (graphMessage ?? ENTRY_POINT_MESSAGES.noGraph)
            : ENTRY_POINT_MESSAGES.noGraph,
      ...aboutGraph(),
      // Listed ahead of the version (phase 4 of build plan v2): current from the latest edit's pass.
      current: lists !== undefined && entriesAt === edits,
    };
  };

  // The app map's areas (phase 5 of build plan v2): found once per version, when first asked for (under a second
  // for Twenty), with each area's entry points by kind for its pages.
  let areaCache:
    | {
        readonly index: GraphIndex;
        readonly areas: readonly Area[];
        readonly entries: ReadonlyMap<
          string,
          Readonly<Record<EntryKind, readonly EntryPointItem[]>>
        >;
      }
    | undefined;
  const areasNow = () => {
    if (graphIndex === undefined || keptLists === undefined) return undefined;
    if (areaCache?.index === graphIndex) return areaCache;
    const lists = keptLists;
    const areas = findAreas(graphIndex, lists);
    const items = new Map<string, EntryPointItem>();
    for (const kind of ENTRY_KINDS) for (const item of lists[kind]) items.set(item.id, item);
    const entries = new Map(
      areas.map((area) => [
        area.id,
        byKind((kind) => area.entries[kind].flatMap((e) => items.get(e.id) ?? [])),
      ]),
    );
    areaCache = { index: graphIndex, areas, entries };
    return areaCache;
  };
  const summary = (area: Area): AreaSummary => ({
    id: area.id,
    name: clip(area.name),
    why: clip(area.why),
    size: area.size,
    counts: byKind((kind) => area.entries[kind].length),
    first: byKind((kind) =>
      area.entries[kind].slice(0, AREA_LIMITS.names).map((e) => clip(e.name)),
    ),
    tables: area.tables.slice(0, AREA_LIMITS.tables).map(clip),
    tableCount: area.tables.length,
    services: area.services
      .slice(0, AREA_LIMITS.services)
      .map((s) => ({ ...s, library: clip(s.library), url: s.url === null ? null : clip(s.url) })),
  });
  const areas = (): AreasResult => {
    const found = areasNow();
    return {
      areas: found?.areas.map(summary) ?? [],
      message:
        found !== undefined
          ? null
          : graphState === 'failed'
            ? (graphMessage ?? ENTRY_POINT_MESSAGES.noGraph)
            : ENTRY_POINT_MESSAGES.noGraph,
      ...aboutGraph(),
    };
  };

  const search = (query: string, limit: number): SearchResult => {
    const started = performance.now();
    const symbols = store.search(query, limit);
    return { symbols, ms: Math.round(performance.now() - started) };
  };

  return {
    handle: (request) => {
      switch (request.op) {
        case 'hello':
          return Promise.resolve({ protocol: ENGINE_PROTOCOL });
        case 'status':
          return Promise.resolve(status());
        case 'graph':
          return Promise.resolve({
            state: graphState,
            message: graphMessage,
            snapshot: graphInfo,
          } satisfies GraphStatus);
        case 'search':
          return Promise.resolve(search(request.query, request.limit));
        case 'definition':
        case 'references':
        case 'callers':
        case 'callees': {
          const { path, line, column } = request;
          if (request.op === 'callers' || request.op === 'callees') {
            const stored = storedCalls(request.op, { path, line, column });
            if (stored !== undefined) return Promise.resolve(stored);
          }
          return options.semantics === undefined
            ? Promise.resolve(emptyAnswer(request.op, NO_SEMANTICS) as EngineResults[SemanticOp])
            : options.semantics.ask(request.op, { path, line, column });
        }
        case 'details': {
          // From the stored facts if the file is still the text they came from; else TypeScript, now.
          const { path, line, column } = request;
          const unit = options.facts?.unitAt(path, line, column);
          const stored = unit === undefined ? undefined : options.facts?.details(unit.id);
          // An entry point's handler is named after its entry point in the graph (the pass names it last).
          const named = unit === undefined ? undefined : graphIndex?.nodes.get(unit.id)?.name;
          if (stored !== undefined) {
            return Promise.resolve({
              details: named === undefined ? stored : { ...stored, name: named },
              message: null,
            });
          }
          return options.semantics === undefined
            ? Promise.resolve(emptyAnswer('details', NO_SEMANTICS) as EngineResults['details'])
            : options.semantics.ask('details', { path, line, column });
        }
        case 'flow': {
          const { path, line, column } = request;
          return flow({ path, line, column });
        }
        case 'entryPoints':
          return Promise.resolve(
            entryPoints(request.kind, request.after, request.limit, request.screen, request.area),
          );
        case 'areas':
          return Promise.resolve(areas());
      }
    },
    settled: async () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        flush();
      }
      // A job may queue another (an overflow during a pass): wait until nothing new arrives.
      for (let seen: Promise<unknown> | undefined; seen !== work;) {
        seen = work;
        await seen;
      }
    },
    graphSettled: async () => {
      while (graphTimer !== undefined || graphRunning !== undefined) {
        if (graphTimer !== undefined) {
          clearTimeout(graphTimer);
          runGraph();
        }
        await graphRunning;
      }
    },
    close: () => {
      closed = true;
      if (timer !== undefined) clearTimeout(timer);
      if (graphTimer !== undefined) clearTimeout(graphTimer);
      watcher?.close();
      void options.semantics?.close();
    },
  };
}
