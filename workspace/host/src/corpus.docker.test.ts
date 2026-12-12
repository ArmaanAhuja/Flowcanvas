// The phase 4 corpus test (build plan: "both forks index in under 30 s; symbol search under 100 ms"): each of
// the six corpus forks (corpus/manifest.json) opened at its pin in a real workspace, through the egress proxy,
// and indexed by the engine there. Rallly and Documenso must be ready within 30 s of the first request and
// search within 100 ms (the engine's p95); all six are reported. The hand-labelled symbols
// (corpus/labels/symbols.json, each read from the source) must be found at their exact place and kind.
// Phase 5's Done when, in the same workspaces: callers and callees of the 20 hand-labelled functions
// (corpus/labels/calls.json, 10 in each of the plan's two forks) must match the labels exactly.
// Phase 6's Done when: the flow graph built in each workspace; the plan's four forks (Rallly, Documenso, LibreChat,
// Twenty) ready and complete, snapshots saved and loaded in under 1 s each, and every labelled function found in the
// stored graph with exactly its labelled callers and callees (labels/calls.json and labels/graph.json). Phase 7: each
// labelled function's flow opens through the engine, from its name and from inside it, at its own node; and
// the Done when itself: 10 Documenso flows (labels/flows.json, written by reading the code) drawn exactly as labelled.
// Needs Docker 28+ and the internet. Run with `pnpm test:docker`. Everything it creates is removed.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SnapshotStore } from '@flowcanvas/engine';
import { buildImage } from '@flowcanvas/workspace-image';
import {
  GRAPH_FILE,
  type CallsResult,
  type EngineStatus,
  type EntryPointsResult,
  type GraphStatus,
  type SearchResult,
} from '@flowcanvas/engine/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findObjects, remove } from './clean.js';
import { dockerCli } from './docker-cli.js';
import { WorkspaceHost } from './workspaces.js';
import { checkGraph, compareCalls, type CallsLabel } from '../../../corpus/src/calls.js';
import {
  chainProblems,
  compareConnections,
  connectionBarProblems,
  CONNECTION_KINDS,
  type ConnectionResult,
  type ForkConnections,
} from '../../../corpus/src/connections.js';
import {
  barProblems,
  compareEntryPoints,
  recall,
  type ForkLabels,
} from '../../../corpus/src/entry-points.js';
import { compareFlow, type FlowLabel } from '../../../corpus/src/flows.js';
import { areaProblems, type AnsweredArea, type AreaLabels } from '../../../corpus/src/areas.js';
import { selectRepos } from '../../../corpus/src/select.js';

interface Repo {
  readonly id: string;
  readonly name: string;
  readonly fork: string;
  readonly commit: string;
}
interface Label {
  readonly name: string;
  readonly kind: string;
  readonly container: string | null;
  readonly path: string;
  readonly line: number;
  readonly column: number;
}

const corpus = (file: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../corpus/${file}`, import.meta.url), 'utf8'));
// CI runs the projects in parallel shards (CORPUS_ONLY / CORPUS_EXCEPT); on a laptop, all of them.
const repos = selectRepos((corpus('manifest.json') as { repos: Repo[] }).repos, {
  only: process.env.CORPUS_ONLY,
  except: process.env.CORPUS_EXCEPT,
});
const labels = corpus('labels/symbols.json') as Record<string, Label[] | undefined>;
const callLabels = corpus('labels/calls.json') as Record<string, CallsLabel[] | undefined>;
const graphLabels = corpus('labels/graph.json') as Record<string, CallsLabel[] | undefined>;
/** Phase 8's Done when: each fork's hand-labelled entry points (labels/entry-points.json). */
const entryLabels = corpus('labels/entry-points.json') as Record<string, ForkLabels | undefined>;
const areaLabels = (
  corpus('labels/areas.json') as { forks: Record<string, AreaLabels | undefined> }
).forks;
/** Phases 9 to 11's bar (owner, 15 Nov 2026): each fork's hand-labelled connections (labels/connections.json). */
const connectionLabels = corpus('labels/connections.json') as Record<
  string,
  ForkConnections | undefined
>;
/** Phase 7's Done when: 10 Documenso flows, labelled by reading the code (labels/flows.json). */
const flowLabels = corpus('labels/flows.json') as Record<string, FlowLabel[] | undefined>;
/** Phase 6's four forks (owner, 12 Nov 2026): held to the Done when; Excalidraw and Medusa are reported. */
const GRAPH_HELD = new Set(['rallly', 'documenso', 'librechat', 'twenty']);
/** The Done when: a snapshot saved and loaded in under 1 s each. */
const SNAPSHOT_MS = 1000;
/**
 * A flow or a node's details, asked through a real workspace once its graph is built: from the facts the pass stored,
 * never waiting on TypeScript (owner, 13 Nov 2026: everything snappy). Held to under a second, round trip.
 */
const ANSWER_MS = 1000;
/** A whole-project graph on CI's two CPUs: minutes for the largest; a pass that never ends is still a failure. */
const GRAPH_GIVE_UP_MS = 420_000;
/**
 * Each fork's graph build on CI, held to its recorded time plus half (owner, 15 Nov 2026: "every fork's graph time held
 * to a recorded figure"): a regression fails here rather than only slowing the pass. Recorded on run 43712385746
 * (`aece166`, phases 9 to 11, connectors in the pass): Rallly 28.7 s, Documenso 46.3 s, Excalidraw 26.1 s, LibreChat
 * 120.6 s, Twenty 198.9 s, Medusa 96.6 s.
 */
const GRAPH_BUILD_MS: Readonly<Record<string, number>> = {
  rallly: 43_000,
  documenso: 70_000,
  excalidraw: 39_000,
  librechat: 181_000,
  twenty: 298_000,
  medusa: 180_000,
};

/** The build plan's two forks: held to the targets. The other four are measured and reported. */
const HELD = new Set(['rallly', 'documenso']);
const READY_MS = 30_000;
const SEARCH_P95_MS = 100;
/** Larger forks may take longer; they're reported, not held, but a pass that never ends is still a failure. */
const GIVE_UP_MS = 180_000;

const prefix = `fc-test-${randomBytes(4).toString('hex')}`;
const host = new WorkspaceHost({
  docker: dockerCli,
  prefix,
  image: () => buildImage(),
  log: () => undefined,
});
const report: Record<string, unknown>[] = [];

async function removeWorkspace(ref: string): Promise<void> {
  await host.stop(ref).catch(() => undefined);
  for (const object of (await findObjects(dockerCli)).filter(
    (o) => o.prefix === prefix && o.name.startsWith(ref) && o.kind !== 'image',
  )) {
    await remove(dockerCli, object).catch(() => undefined);
  }
}

const p95 = (values: number[]) =>
  [...values].sort((a, b) => a - b)[
    Math.min(values.length - 1, Math.floor(values.length * 0.95))
  ] ?? 0;

beforeAll(async () => {
  await buildImage();
}, 300_000);

afterAll(async () => {
  console.log(`\nCorpus report (phases 4 and 5)\n${JSON.stringify(report, null, 2)}`);
  for (const object of (await findObjects(dockerCli)).filter((o) => o.prefix === prefix)) {
    await remove(dockerCli, object).catch(() => undefined);
  }
}, 120_000);

describe('the corpus in real workspaces (phases 4, 5 and 6)', { timeout: 900_000 }, () => {
  for (const repo of repos) {
    const held = HELD.has(repo.id);
    it(`${repo.name}: ${held ? 'ready in under 30 s, searched in under 100 ms, callers and callees as labelled' : 'indexed and reported'}`, async () => {
      const workspaceId = randomUUID();
      const ref = host.refFor(workspaceId);
      try {
        const created = await host.create({
          workspaceId,
          repoUrl: `https://github.com/${repo.fork}`,
          commit: repo.commit,
        });
        expect(created.cloned).toBe(true);

        const status = async (): Promise<EngineStatus> => {
          const answer = await host.index(ref, { op: 'status' });
          if (!answer.ok || !('byStatus' in answer.result)) throw new Error('no status');
          return answer.result;
        };
        const search = async (query: string, limit = 50): Promise<SearchResult> => {
          const answer = await host.index(ref, { op: 'search', query, limit });
          if (!answer.ok || !('ms' in answer.result)) throw new Error('no search');
          return answer.result;
        };

        // From the first request: copying the engine in, starting it, listing, parsing and storing.
        const started = Date.now();
        let current = await status();
        while (current.state !== 'ready') {
          expect(current.state, current.message ?? '').not.toBe('failed');
          expect(Date.now() - started).toBeLessThan(GIVE_UP_MS);
          await new Promise((resolve) => setTimeout(resolve, 250));
          current = await status();
        }
        const readyMs = Date.now() - started;

        // The hand-labelled symbols: each found by its name at its exact place, with its kind.
        const expected = labels[repo.id] ?? [];
        const missing: string[] = [];
        for (const label of expected) {
          const { symbols } = await search(label.name, 100);
          const found = symbols.find(
            (s) =>
              s.path === label.path &&
              s.line === label.line &&
              s.name === label.name &&
              s.kind === label.kind &&
              s.column === label.column &&
              s.container === label.container,
          );
          if (found === undefined) {
            missing.push(`${label.kind} ${label.name} at ${label.path}:${String(label.line)}`);
          }
        }

        // Search speed: every prefix of every labelled name (2 letters up), plus a few common words.
        const queries = [
          ...expected.flatMap((label) =>
            Array.from({ length: Math.max(0, label.name.length - 1) }, (_, i) =>
              label.name.slice(0, i + 2),
            ),
          ),
          ...['use', 'get', 'create', 'props', 'handler', 'button', 'schema', 'id', 'e', 'type'],
        ];
        const engineMs: number[] = [];
        const roundTripMs: number[] = [];
        for (let round = 0; round < 2; round += 1) {
          for (const query of queries) {
            const asked = performance.now();
            const result = await search(query);
            roundTripMs.push(performance.now() - asked);
            engineMs.push(result.ms);
          }
        }

        // Phase 5: TypeScript's callers and callees of the labelled functions, exactly as labelled.
        const calls = async (op: 'callers' | 'callees', label: CallsLabel) => {
          const asked = performance.now();
          const answer = await host.index(ref, {
            op,
            path: label.path,
            line: label.line,
            column: label.column,
          });
          if (!answer.ok || !('entries' in answer.result) || 'counts' in answer.result)
            throw new Error(`no ${op}`);
          return { result: answer.result, ms: performance.now() - asked };
        };
        // Each labelled function's callers and callees, compared exactly with its labels.
        // `membersMs`: a member's callers, which are TypeScript's even once the graph is built (ADR 0029 addendum).
        const checkCalls = async (differing: string[], ms: number[], membersMs: number[] = ms) => {
          for (const label of callLabels[repo.id] ?? []) {
            const callers: { result: CallsResult; ms: number } = await calls('callers', label);
            const callees = await calls('callees', label);
            (callers.result.target?.container == null ? ms : membersMs).push(callers.ms);
            ms.push(callees.ms);
            const found = compareCalls(label, callers.result.entries, callees.result.entries);
            const problems = [
              callers.result.target?.name === label.name
                ? []
                : [`target ${String(callers.result.target?.name)}`],
              callers.result.complete && callees.result.complete ? [] : ['incomplete answer'],
              found.callers.missing.map((line) => `missing caller: ${line}`),
              found.callers.extra.map((line) => `extra caller: ${line}`),
              found.callees.missing.map((line) => `missing callee: ${line}`),
              found.callees.extra.map((line) => `extra callee: ${line}`),
            ].flat();
            if (problems.length > 0) differing.push(`${label.name}: ${problems.join('; ')}`);
          }
        };
        // Phase 5: asked as soon as the index is ready, so TypeScript answers (the graph is still being built).
        const callsDiffering: string[] = [];
        const callsMs: number[] = [];
        await checkCalls(callsDiffering, callsMs);
        const labelledCalls = callLabels[repo.id]?.length ?? 0;

        // Phase 6: the flow graph, built in the workspace after the index.
        const graphStarted = Date.now();
        let graph: GraphStatus | undefined;
        for (;;) {
          const answer = await host.index(ref, { op: 'graph' });
          if (!answer.ok || !('snapshot' in answer.result)) throw new Error('no graph');
          graph = answer.result;
          if (graph.state === 'ready' || graph.state === 'failed') break;
          expect(Date.now() - graphStarted).toBeLessThan(GRAPH_GIVE_UP_MS);
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        const graphMs = Date.now() - graphStarted;
        // The stored version, copied out (with its write-ahead log) and loaded: loading decodes it and checks it
        // against the schema, then the labelled functions are found in it.
        const graphDiffering: string[] = [];
        let connectionResult: ConnectionResult | null = null;
        // The Done whens' chains (phase 9: a form's submit into its API's handler, in all 4 forks; 10: writes and the
        // email; 11: enqueue → queue → worker → result): each step reached from the one before, in the stored graph.
        let chainsBroken: string[] | null = null;
        const roots: { readonly label: CallsLabel; readonly id: string }[] = [];
        const sampled = [...(callLabels[repo.id] ?? []), ...(graphLabels[repo.id] ?? [])];
        if (graph.state === 'ready' && graph.snapshot !== null && sampled.length > 0) {
          const copy = mkdtempSync(join(tmpdir(), 'fc-graph-'));
          try {
            for (const suffix of ['', '-wal', '-shm']) {
              await dockerCli([
                'cp',
                `${ref}:${GRAPH_FILE}${suffix}`,
                join(copy, `graph.db${suffix}`),
              ]).catch(() => undefined);
            }
            const store = new SnapshotStore(join(copy, 'graph.db'));
            const loaded = store.load(graph.snapshot.version);
            store.close();
            if (loaded === undefined) throw new Error('the reported version isn’t stored');
            const forConnections = connectionLabels[repo.id];
            if (forConnections !== undefined) {
              connectionResult = compareConnections(forConnections, loaded.graph);
              chainsBroken = chainProblems(forConnections, loaded.graph);
            }
            for (const label of sampled) {
              const found = checkGraph(loaded.graph, label);
              if (found.node !== null) roots.push({ label, id: found.node });
              const problems = [
                found.node === null ? ['no node at its place'] : [],
                found.callers.missing.map((line) => `missing caller: ${line}`),
                found.callers.extra.map((line) => `extra caller: ${line}`),
                found.callees.missing.map((line) => `missing callee: ${line}`),
                found.callees.extra.map((line) => `extra callee: ${line}`),
              ].flat();
              if (problems.length > 0) graphDiffering.push(`${label.name}: ${problems.join('; ')}`);
            }
          } finally {
            rmSync(copy, { recursive: true, force: true });
          }
        }

        // Phase 7: each labelled function's flow through the engine, from its name (found in the graph itself) and
        // from a line inside it where it makes a call (TypeScript names the function): both start at its node. Its
        // details, from its name, are about the same node.
        const flowsDiffering: string[] = [];
        const flowMs: number[] = [];
        const detailsMs: number[] = [];
        for (const { label, id } of roots) {
          const inside = label.callees.flatMap((c) => c.lines).find((line) => line !== label.line);
          const places = [
            { line: label.line, column: label.column },
            ...(inside === undefined ? [] : [{ line: inside, column: 1 }]),
          ];
          for (const place of places) {
            const asked = performance.now();
            const answer = await host.index(ref, { op: 'flow', path: label.path, ...place });
            flowMs.push(performance.now() - asked);
            const said = !answer.ok
              ? answer.error.message
              : 'flow' in answer.result
                ? (answer.result.flow?.root ?? answer.result.message)
                : 'not a flow';
            if (said !== id)
              flowsDiffering.push(`${label.name} from line ${String(place.line)}: ${String(said)}`);
          }
          // The inspector's details, from its name: about the same node.
          const asked = performance.now();
          const details = await host.index(ref, {
            op: 'details',
            path: label.path,
            line: label.line,
            column: label.column,
          });
          const named = !details.ok
            ? details.error.message
            : 'details' in details.result
              ? (details.result.details?.id ?? details.result.message)
              : 'not details';
          detailsMs.push(performance.now() - asked);
          if (named !== id) flowsDiffering.push(`${label.name} details: ${String(named)}`);
        }

        // Phase 7's Done when: each hand-labelled flow, exactly: every node at its file and line, every edge with its
        // outcome, every unknown call and cut.
        const labelledFlows = graph.state === 'ready' ? (flowLabels[repo.id] ?? []) : [];
        const labelledDiffering: string[] = [];
        for (const label of labelledFlows) {
          const answer = await host.index(ref, {
            op: 'flow',
            path: label.path,
            line: label.line,
            column: label.column,
          });
          const flow = answer.ok && 'flow' in answer.result ? answer.result.flow : null;
          if (flow === null) {
            labelledDiffering.push(
              `${label.name}: no flow (${JSON.stringify(answer).slice(0, 200)})`,
            );
            continue;
          }
          const { missing: lacking, extra } = compareFlow(label, flow);
          if (lacking.length > 0 || extra.length > 0) {
            labelledDiffering.push(
              `${label.name}:\n  labelled, not drawn: ${lacking.join('\n    ')}\n  drawn, not labelled: ${extra.join('\n    ')}`,
            );
          }
        }

        // Phase 7 (ADR 0029): asked again now the graph is built, so from what the pass stored: the same labels,
        // without waiting on TypeScript.
        const storedDiffering: string[] = [];
        const storedMs: number[] = [];
        const membersCallersMs: number[] = [];
        if (graph.state === 'ready') await checkCalls(storedDiffering, storedMs, membersCallersMs);

        // Phase 8: every entry point the engine lists, a kind and a page at a time, against the labels; with phase 11's
        // jobs, cron and events (what takes handed-off work).
        const forkEntryLabels = entryLabels[repo.id];
        const entryPoints: EntryPointsResult['entries'][number][] = [];
        let entryPointsMs = 0;
        // Every fork's entry points (phase 5 of build plan v2 checks each is in one area); labelled ones too.
        if (graph.state === 'ready') {
          for (const kind of [
            'screen',
            'element',
            'api-route',
            'job',
            'cron',
            'event',
            'cli-command',
          ] as const) {
            for (let after: number | null = 0; after !== null;) {
              const started = performance.now();
              const answer = await host.index(ref, { op: 'entryPoints', kind, after, limit: 200 });
              entryPointsMs = Math.max(entryPointsMs, performance.now() - started);
              if (!answer.ok || !('counts' in answer.result)) throw new Error('no entry points');
              entryPoints.push(...answer.result.entries);
              after = answer.result.next;
            }
          }
        }
        const entryResult =
          forkEntryLabels === undefined ? null : compareEntryPoints(forkEntryLabels, entryPoints);

        // Phase 5 of build plan v2: the app map's areas, each one's entry points a page at a time; 4 to 12 of them,
        // every entry point in exactly one, and (in Rallly and Documenso) as the hand labels say.
        const answeredAreas: AnsweredArea[] = [];
        let areasMs = 0;
        if (graph.state === 'ready') {
          const started = performance.now();
          const answer = await host.index(ref, { op: 'areas' });
          areasMs = performance.now() - started;
          if (!answer.ok || !('areas' in answer.result)) throw new Error('no areas');
          for (const area of answer.result.areas) {
            const entries: AnsweredArea['entries'][number][] = [];
            for (const kind of [
              'screen',
              'element',
              'api-route',
              'job',
              'cron',
              'event',
              'cli-command',
            ] as const) {
              if (area.counts[kind] === 0) continue;
              for (let after: number | null = 0; after !== null;) {
                const page = await host.index(ref, {
                  op: 'entryPoints',
                  kind,
                  after,
                  limit: 200,
                  area: area.id,
                });
                if (!page.ok || !('counts' in page.result)) throw new Error('no area entries');
                for (const e of page.result.entries) {
                  entries.push({
                    id: e.id,
                    kind: e.kind,
                    name: e.name,
                    path: e.place?.path ?? null,
                  });
                }
                after = page.result.next;
              }
            }
            answeredAreas.push({ id: area.id, name: area.name, entries });
          }
        }
        const areasFound =
          graph.state === 'ready'
            ? areaProblems(
                answeredAreas,
                entryPoints.map((e) => e.id),
                areaLabels[repo.id],
              )
            : null;

        // Phase 8's Done when, the other half: each labelled entry point handled by the project's code opens its
        // flow, rooted at what handles it. Those handled by code that isn't the project's (a prop, a library's
        // function) have no flow, and say so on the page.
        const entryFlowsMissing: string[] = [];
        let entryFlowsOpened = 0;
        let entryFlowMaxMs = 0;
        if (forkEntryLabels !== undefined && graph.state === 'ready') {
          const labelled = new Set(
            forkEntryLabels.entries.map((l) => `${l.kind}|${l.name}|${l.file}:${String(l.line)}`),
          );
          for (const e of entryPoints) {
            const handler = e.handler;
            if (e.place === null || handler?.id == null || handler.place === null) continue;
            if (!labelled.has(`${e.kind}|${e.name}|${e.place.path}:${String(e.place.line)}`))
              continue;
            const started = performance.now();
            const answer = await host.index(ref, { op: 'flow', ...handler.place });
            entryFlowMaxMs = Math.max(entryFlowMaxMs, performance.now() - started);
            const flow = answer.ok && 'flow' in answer.result ? answer.result.flow : null;
            if (flow?.root === handler.id) entryFlowsOpened += 1;
            else
              entryFlowsMissing.push(
                `${e.name}: ${flow === null ? 'no flow' : `rooted at ${flow.root}`}`,
              );
          }
        }

        const row = {
          repo: repo.id,
          files: current.files,
          parsed: current.byStatus.parsed,
          notParsed: current.files - current.byStatus.parsed,
          symbols: current.symbols,
          withSyntaxErrors: current.withSyntaxErrors,
          partlyRead: current.partlyRead,
          readyMs,
          enginePassMs: current.lastFullMs,
          searches: engineMs.length,
          searchEngineP95Ms: p95(engineMs),
          searchRoundTripP95Ms: Math.round(p95(roundTripMs)),
          labels: `${String(expected.length - missing.length)} of ${String(expected.length)}`,
          ...(labelledCalls > 0
            ? {
                calls: `${String(labelledCalls - callsDiffering.length)} of ${String(labelledCalls)}`,
                firstCallsMs: Math.round(callsMs[0] ?? 0),
                callsMaxMs: Math.round(Math.max(...callsMs)),
              }
            : {}),
          graph: graph.state,
          graphMs,
          graphComplete: graph.snapshot?.complete ?? null,
          graphNodes: graph.snapshot?.stats.nodes ?? null,
          graphEdges: graph.snapshot?.stats.edges ?? null,
          graphBuildMs: graph.snapshot?.buildMs ?? null,
          graphBuildLimitMs: GRAPH_BUILD_MS[repo.id] ?? null,
          snapshotSaveMs: graph.snapshot?.saveMs ?? null,
          snapshotLoadMs: graph.snapshot?.loadMs ?? null,
          ...(sampled.length > 0
            ? {
                graphLabels: `${String(sampled.length - graphDiffering.length)} of ${String(sampled.length)}`,
              }
            : {}),
          ...(flowMs.length > 0
            ? {
                flows: `${String(flowMs.length - flowsDiffering.length)} of ${String(flowMs.length)}`,
                flowMaxMs: Math.round(Math.max(...flowMs)),
                detailsMaxMs: Math.round(Math.max(...detailsMs)),
              }
            : {}),
          ...(labelledFlows.length > 0
            ? {
                labelledFlows: `${String(labelledFlows.length - labelledDiffering.length)} of ${String(labelledFlows.length)}`,
              }
            : {}),
          ...(entryResult !== null
            ? {
                entryPoints: entryPoints.length,
                entryConvention: `${String(entryResult.groups.convention.found)} of ${String(entryResult.groups.convention.labelled)}`,
                entryCode: `${String(entryResult.groups.code.found)} of ${String(entryResult.groups.code.labelled)} (${(recall(entryResult.groups.code) * 100).toFixed(1)}%)`,
                entryNotFullyDetected:
                  entryResult.groups.code.incomplete.length +
                  entryResult.groups.convention.incomplete.length,
                entryFalseFinds: entryResult.falseFinds.length,
                entryPageMaxMs: Math.round(entryPointsMs),
                entryFlows: `${String(entryFlowsOpened)} of ${String(entryFlowsOpened + entryFlowsMissing.length)}`,
                entryFlowMaxMs: Math.round(entryFlowMaxMs),
              }
            : {}),
          ...(areasFound !== null
            ? {
                areas: answeredAreas.map((a) => `${a.name} ${String(a.entries.length)}`).join(', '),
                areasMs: Math.round(areasMs),
              }
            : {}),
          ...(storedMs.length > 0
            ? {
                storedCalls: `${String(labelledCalls - storedDiffering.length)} of ${String(labelledCalls)}`,
                storedCallsMaxMs: Math.round(Math.max(...storedMs)),
                membersCallersMaxMs:
                  membersCallersMs.length > 0 ? Math.round(Math.max(...membersCallersMs)) : null,
              }
            : {}),
          ...(connectionResult !== null
            ? {
                connections: Object.values(connectionResult.kinds).reduce(
                  (s, k) => s + k.labelled,
                  0,
                ),
                connectionsFound: Object.values(connectionResult.kinds).reduce(
                  (s, k) => s + k.found,
                  0,
                ),
                connectionsFalseFinds: connectionResult.falseFinds.length,
                connectionChains: `${String((connectionLabels[repo.id]?.chains?.length ?? 0) - (chainsBroken?.length ?? 0))} of ${String(connectionLabels[repo.id]?.chains?.length ?? 0)}`,
              }
            : {}),
        };
        report.push(row);
        console.log(JSON.stringify(row));

        expect(missing).toEqual([]);
        expect(callsDiffering).toEqual([]);
        expect(storedDiffering).toEqual([]);
        if (storedMs.length > 0) expect(Math.max(...storedMs)).toBeLessThan(ANSWER_MS);
        // Phase 5 of build plan v2's Done when, on every fork with a graph.
        if (areasFound !== null) {
          expect(areasFound, `${repo.id}'s areas`).toEqual([]);
          expect(areasMs).toBeLessThan(ANSWER_MS);
        }
        // Every fork's graph time, held to its recorded figure (GRAPH_BUILD_MS).
        const buildLimit = GRAPH_BUILD_MS[repo.id];
        if (buildLimit !== undefined && graph.snapshot !== null) {
          expect(graph.snapshot.buildMs, `${repo.id}'s graph build`).toBeLessThan(buildLimit);
        }
        if (GRAPH_HELD.has(repo.id)) {
          expect(graph.state, graph.message ?? '').toBe('ready');
          expect(graph.snapshot?.complete).toBe(true);
          expect(graph.snapshot?.saveMs).toBeLessThan(SNAPSHOT_MS);
          expect(graph.snapshot?.loadMs).toBeLessThan(SNAPSHOT_MS);
          expect(graphDiffering).toEqual([]);
          expect(flowsDiffering).toEqual([]);
          expect(labelledDiffering).toEqual([]);
          if (repo.id === 'documenso') expect(labelledFlows).toHaveLength(10);
          // Phase 8's bar (owner, 14 Nov 2026), with every not-fully-detected entry point's reason printed.
          if (entryResult !== null) {
            for (const line of [
              ...entryResult.groups.convention.incomplete,
              ...entryResult.groups.code.incomplete,
            ]) {
              console.log(`${repo.id}: not fully detected: ${line}`);
            }
            expect(barProblems(entryResult)).toEqual([]);
            expect(entryFlowsMissing).toEqual([]);
            expect(entryFlowMaxMs).toBeLessThan(ANSWER_MS);
            expect(entryPointsMs).toBeLessThan(ANSWER_MS);
          }
          // Phases 9 to 11's bar (owner, 15 Nov 2026: 100% precision, >= 95% recall, all misses explained).
          if (connectionResult !== null) {
            for (const kind of CONNECTION_KINDS) {
              for (const missed of connectionResult.kinds[kind].missed) {
                console.log(`${repo.id}: missed ${kind}: ${missed}`);
              }
            }
            expect(connectionBarProblems(connectionResult)).toEqual([]);
            expect(chainsBroken).toEqual([]);
          }
          expect(Math.max(...flowMs, ...detailsMs)).toBeLessThan(ANSWER_MS);
        }
        expect(current.byStatus.parsed).toBeGreaterThan(0);
        if (held) {
          expect(readyMs).toBeLessThan(READY_MS);
          expect(p95(engineMs)).toBeLessThan(SEARCH_P95_MS);
        }
      } finally {
        await removeWorkspace(ref);
      }
    });
  }
});
