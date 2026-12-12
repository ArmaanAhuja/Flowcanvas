// The app map's areas (build plan v2, phase 5): a project's entry points in 4 to 12 parts, found from its routes,
// screens, jobs and folders, each named from the code (never an inferred category, owner 16 Nov 2026), every entry
// point in exactly one. Found in four passes:
//   1. Each door (a screen, endpoint, job, cron or event) is keyed by its route's first meaningful part, its tRPC
//      router, or its feature folder; a small package's doors stay together under its name.
//   2. Each element goes to the area whose screens render it (60% or more of them), else to the area whose doors
//      share its folder, else it's keyed by its own folder.
//   3. The smallest part is merged into the one whose code it shares most (then the nearest folder), until at most
//      `MAX_AREAS` remain and none is tiny.
//   4. Scripts (package.json commands) are an area of their own.
// Deterministic: the same graph always gives the same areas, in the same order, with the same ids.
import { elementsByScreen, type EntryPointItem, type EntryPointLists } from './entries.js';
import type { GraphIndex } from './flow.js';
import type { EntryKind, ServiceKind } from './model.js';

/** At most this many areas, Scripts included (the plan's "4–12 areas"). */
export const MAX_AREAS = 12;
/** The feature areas aimed for, Scripts aside: room to spare under 12 for the user's own merges to matter. */
const FEATURE_AREAS = 10;
/** A part under this share of the entry points is merged even when there's room. */
const TINY = 0.02;
/** How far the code an area shares is looked for, in calls. */
const SHARED_DEPTH = 4;
/** An element goes to an area when at least this share of the screens (or doors) that point at it are that area's. */
const MAJORITY = 0.6;
/** Elements keyed by a folder holding more than this share of the entry points are keyed one folder deeper. */
const LARGE_FOLDER = 0.25;
/** A route group folder holding fewer than this share of the doors ties the parts in it together. */
const RARE_GROUP = 0.3;
/** How many of the smallest parts are weighed for each merge. */
const CANDIDATES = 4;
/** A package with fewer than this share of the doors stays one area. */
const SMALL_PACKAGE = 0.15;
const SCRIPTS_KEY = 'scripts';
/** What a part with no folder of its own is called: the project's root, as the flow's groups call it. */
const ROOT_NAME = 'project root';

export interface AreaService {
  readonly kind: ServiceKind;
  readonly library: string;
  readonly url: string | null;
}

export interface Area {
  /** Stable while the code keeps the key it was found by: `area:<key>`. */
  readonly id: string;
  /** From the code: its most common route part, router, folder or package. */
  readonly name: string;
  /** What it was found from, in words: "Found from /polls, /poll, polls and 3 more" (routes start with a slash). */
  readonly why: string;
  /** Every entry point in it, by kind, each in name order. */
  readonly entries: Readonly<Record<EntryKind, readonly AreaEntry[]>>;
  /** The tables its code reads or writes, by name; found in the code. */
  readonly tables: readonly string[];
  /** The outside services its code calls. */
  readonly services: readonly AreaService[];
  /** How many entry points it holds. */
  readonly size: number;
}

export interface AreaEntry {
  readonly id: string;
  readonly name: string;
  readonly path: string | null;
}

const NOISE = new Set([
  'src', 'app', 'apps', 'packages', 'lib', 'libs', 'server', 'client', 'routes', 'pages', 'components',
  'component', 'features', 'modules', 'module', 'api', 'trpc', 'routers', 'router', 'utils', 'common', 'shared',
  'core', 'engine', 'core-modules', 'metadata-modules', 'controllers', 'resolvers', 'services', 'views', 'hooks',
  'frontend', 'backend', 'v1', 'v2', 'rest', 'graphql', 'handlers', 'jobs', 'listeners', 'workers', 'dist', 'index',
  'page', 'route', 'layout', '_app', 'main',
]); // prettier-ignore
const ROOTS = new Set(['apps', 'packages', 'services', 'libs']);

const parts = (path: string) => path.split('/');
const clean = (part: string) =>
  part
    .replace(/\.(tsx?|jsx?|mjs|cjs)$/, '')
    .replace(/[+$]/g, '')
    .split('.')[0] ?? '';
/** A part that names something: not a framework folder, a parameter, a route group or a number. */
const meaningful = (part: string) =>
  part.length > 1 &&
  !NOISE.has(part.toLowerCase()) &&
  !/^[[(:{_*]/.test(part) &&
  !/^\d+$/.test(part);
/** How many leading parts are the package: `apps/web` is two, a top-level folder one. */
const rootDepth = (p: readonly string[]) => (ROOTS.has(p[0] ?? '') && p.length > 2 ? 2 : 1);
const packageOf = (path: string) => {
  const p = parts(path);
  if (p.length === 1) return '';
  return rootDepth(p) === 2 ? (p[1] ?? '') : (p[0] ?? '');
};
/**
 * The meaningful folders inside the package, outermost first; with `file`, the file's own name last. Empty when none
 * names anything.
 */
function folderChain(path: string, file: boolean): string[] {
  const p = parts(path);
  const rest = p.slice(rootDepth(p));
  const chain = rest.slice(0, -1).map(clean).filter(meaningful);
  const stem = clean(rest.at(-1) ?? '');
  if (file && meaningful(stem)) chain.push(stem);
  return chain;
}
/** The first meaningful folder inside the package (with `file`, else the file's own name), else the package. */
const folderKey = (path: string, file: boolean) => folderChain(path, file)[0] ?? packageOf(path);
/** `polls` and `poll`, `categories` and `category` are one key. */
const singular = (key: string) =>
  key
    .toLowerCase()
    .replace(/ies$/, 'y')
    .replace(/([^s])s$/, '$1');
const routeKey = (name: string) => {
  const path = name.replace(/^[A-Z]+ /, '');
  return path.startsWith('/') ? (path.split('/').find(meaningful) ?? null) : null;
};
const byKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function doorKey(entry: EntryPointItem): { key: string; name: string; how: Seed['how'] } {
  if (entry.framework === 'trpc') {
    const router = entry.name.replace(/^(query|mutation|subscription) /, '').split('.')[0] ?? '';
    if (meaningful(router)) return { key: singular(router), name: router, how: 'router' };
  }
  if (entry.kind === 'screen' || entry.kind === 'api-route') {
    const route = routeKey(entry.name);
    if (route !== null) return { key: singular(route), name: route, how: 'route' };
  }
  const folder = folderKey(entry.place?.path ?? '', false) || ROOT_NAME;
  return { key: singular(folder), name: folder, how: 'folder' };
}

interface Seed {
  readonly how: 'route' | 'router' | 'folder' | 'package';
  readonly name: string;
}

interface Part {
  readonly key: string;
  readonly members: EntryPointItem[];
  /** Where its code starts: its doors, and its elements' units. */
  readonly starts: Set<string>;
  /** Each seed name it was found by, with how many entry points it brought. */
  readonly names: Map<string, { seed: Seed; count: number }>;
  reach: Set<string>;
}

function majority(tally: ReadonlyMap<string, number>): string | null {
  let total = 0;
  let best: [string, number] | null = null;
  for (const [key, count] of tally) {
    total += count;
    if (best === null || count > best[1] || (count === best[1] && key < best[0]))
      best = [key, count];
  }
  return best !== null && best[1] / total >= MAJORITY ? best[0] : null;
}

/** The project's areas, largest first, Scripts last. Pure: from the graph's index and its entry points. */
export function findAreas(index: GraphIndex, lists: EntryPointLists): readonly Area[] {
  const doors = (['screen', 'api-route', 'job', 'cron', 'event'] as const).flatMap(
    (kind) => lists[kind],
  );
  const doorIds = new Set(doors.map((door) => door.id));
  const isDoor = (id: string) => doorIds.has(id);
  const parts_ = new Map<string, Part>();
  const add = (key: string, seed: Seed, entry: EntryPointItem, start: string) => {
    let part = parts_.get(key);
    if (part === undefined) {
      part = { key, members: [], starts: new Set(), names: new Map(), reach: new Set() };
      parts_.set(key, part);
    }
    part.members.push(entry);
    part.starts.add(start);
    const named = part.names.get(seed.name);
    if (named === undefined) part.names.set(seed.name, { seed, count: 1 });
    else named.count += 1;
  };

  // 1. Doors.
  const perPackage = new Map<string, number>();
  for (const door of doors) {
    const pkg = packageOf(door.place?.path ?? '');
    perPackage.set(pkg, (perPackage.get(pkg) ?? 0) + 1);
  }
  // A screen's loader or action, in the screen's own file, is the screen's (not where one file lists many screens).
  const screensIn = new Map<string, EntryPointItem[]>();
  for (const screen of lists.screen) {
    const path = screen.place?.path;
    if (path !== undefined) screensIn.set(path, [...(screensIn.get(path) ?? []), screen]);
  }
  for (const listed of doors) {
    const inFile = screensIn.get(listed.place?.path ?? '');
    const door = listed.kind !== 'screen' && inFile?.length === 1 ? (inFile[0] ?? listed) : listed;
    const pkg = packageOf(door.place?.path ?? '');
    if (
      perPackage.size > 1 &&
      pkg !== '' &&
      (perPackage.get(pkg) ?? 0) < doors.length * SMALL_PACKAGE
    ) {
      add(`package:${pkg}`, { how: 'package', name: pkg }, listed, listed.id);
    } else {
      const { key, name, how } = doorKey(door);
      add(key, { how, name }, listed, listed.id);
    }
  }

  // 2. Elements.
  const partOfDoor = new Map<string, string>();
  for (const part of parts_.values())
    for (const door of part.members) partOfDoor.set(door.id, part.key);
  const screensOf = new Map<string, Map<string, number>>();
  for (const [screen, elements] of elementsByScreen(index, lists.screen, lists.element)) {
    const key = partOfDoor.get(screen);
    if (key === undefined) continue;
    for (const element of new Set(elements.map((e) => e.id))) {
      const tally = screensOf.get(element) ?? new Map<string, number>();
      tally.set(key, (tally.get(key) ?? 0) + 1);
      screensOf.set(element, tally);
    }
  }
  const doorFolders = doors.map((door) => ({
    dir: parts(door.place?.path ?? '').slice(0, -1),
    key: partOfDoor.get(door.id) ?? '',
  }));
  /** The part whose doors share the deepest folder with this file, when that folder names something. */
  const byFolder = (path: string): string | null => {
    const dir = parts(path).slice(0, -1);
    const root = rootDepth(parts(path));
    let deepest = root;
    const tally = new Map<string, number>();
    for (const door of doorFolders) {
      let i = 0;
      while (i < door.dir.length && i < dir.length && door.dir[i] === dir[i]) i++;
      if (i > deepest) {
        deepest = i;
        tally.clear();
      }
      if (i === deepest && i > root) tally.set(door.key, (tally.get(door.key) ?? 0) + 1);
    }
    return dir.slice(root, deepest).some(meaningful) ? majority(tally) : null;
  };
  const total = doors.length + lists.element.length;
  const leftover: EntryPointItem[] = [];
  for (const element of lists.element) {
    const unit = element.within ?? element.id;
    const path = element.place?.path ?? '';
    const tally = screensOf.get(element.id);
    const key = (tally === undefined ? null : majority(tally)) ?? byFolder(path);
    const part = key === null ? undefined : parts_.get(key);
    if (part !== undefined) {
      part.members.push(element);
      part.starts.add(unit);
    } else leftover.push(element);
  }
  // The rest by their own folders: one that would hold too much is split by its subfolders.
  const chainOf = (element: EntryPointItem) => {
    const path = element.place?.path ?? '';
    const chain = folderChain(path, true).map(singular);
    return chain.length > 0 ? chain : [packageOf(path) || ROOT_NAME];
  };
  const prefix = (chain: readonly string[], depth: number) => chain.slice(0, depth + 1).join('/');
  /** Folders split by their subfolders: each a key's prefix. */
  const split = new Set<string>();
  const depthIn = (chain: readonly string[]) => {
    let depth = 0;
    while (depth < chain.length - 1 && split.has(prefix(chain, depth))) depth++;
    return depth;
  };
  for (let pass = 0; pass < 4; pass++) {
    const counts = new Map<string, { count: number; deeper: boolean }>();
    for (const element of leftover) {
      const chain = chainOf(element);
      const depth = depthIn(chain);
      const at = counts.get(prefix(chain, depth)) ?? { count: 0, deeper: false };
      counts.set(prefix(chain, depth), {
        count: at.count + 1,
        deeper: at.deeper || depth < chain.length - 1,
      });
    }
    const large = [...counts].filter(([, c]) => c.count > total * LARGE_FOLDER && c.deeper);
    for (const [key] of large) split.add(key);
    if (large.length === 0) break;
  }
  for (const element of leftover) {
    const chain = chainOf(element);
    const depth = depthIn(chain);
    const original = folderChain(element.place?.path ?? '', true);
    const name = original[depth] ?? chain[depth] ?? ROOT_NAME;
    const start = element.within ?? element.id;
    // A folder named like a door's route or router (`orders/`, `/orders`) is that part.
    const named = parts_.get(chain[depth] ?? '');
    if (named !== undefined && !named.key.startsWith('folder:')) {
      named.members.push(element);
      named.starts.add(start);
    } else add(`folder:${prefix(chain, depth)}`, { how: 'folder', name }, element, start);
  }

  // 3. Merging, by the code shared (calls, not through another door) and then by folder.
  const callsFrom = (id: string) =>
    (index.out.get(id) ?? []).flatMap((edge) =>
      edge.to !== null && edge.kind !== 'branch' && !isDoor(edge.to) ? [edge.to] : [],
    );
  const reachOf = (starts: Iterable<string>, depth: number) => {
    const seen = new Set<string>();
    let frontier = [...starts];
    for (let d = 0; d < depth && frontier.length > 0; d++) {
      const next: string[] = [];
      for (const id of frontier) {
        for (const to of callsFrom(id)) {
          if (seen.has(to)) continue;
          seen.add(to);
          next.push(to);
        }
      }
      frontier = next;
    }
    return seen;
  };
  for (const part of parts_.values()) part.reach = reachOf(part.starts, SHARED_DEPTH);
  const folderOf = (part: Part) => {
    const tally = new Map<string, number>();
    for (const member of part.members) {
      const dir = parts(member.place?.path ?? '')
        .slice(0, -1)
        .join('/');
      tally.set(dir, (tally.get(dir) ?? 0) + 1);
    }
    const top = [...tally].sort((a, b) => b[1] - a[1] || byKey(a[0], b[0]))[0]?.[0] ?? '';
    return parts(top);
  };
  const nearness = (a: readonly string[], b: readonly string[]) => {
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return i / Math.max(a.length, b.length, 1);
  };
  // How many parts reach each unit, kept up to date as parts merge: code most parts reach (a hub) is shared by all
  // and says nothing about which belong together.
  const reachedBy = new Map<string, number>();
  for (const part of parts_.values()) {
    for (const id of part.reach) reachedBy.set(id, (reachedBy.get(id) ?? 0) + 1);
  }
  /** The meaningful parts of a part's routes, each singular. */
  const segmentsOf = new Map<string, Set<string>>();
  const segments = (part: Part) => {
    const known = segmentsOf.get(part.key);
    if (known !== undefined) return known;
    const found = new Set<string>();
    for (const member of part.members) {
      if (member.kind !== 'screen' && member.kind !== 'api-route') continue;
      const path = member.name.replace(/^[A-Z]+ /, '');
      if (!path.startsWith('/')) continue;
      for (const segment of path.split('/')) if (meaningful(segment)) found.add(singular(segment));
    }
    segmentsOf.set(part.key, found);
    return found;
  };
  // Route group folders: a project's own grouping of its routes. One holding most of the doors says little.
  const routeGroups = (path: string) => {
    const p = parts(path).slice(0, -1);
    return p.flatMap((part, i) =>
      /^\(.+\)$|^_[^_].*\+$/.test(part) ? [p.slice(0, i + 1).join('/')] : [],
    );
  };
  const doorsInGroup = new Map<string, number>();
  for (const d of doors) {
    for (const group of routeGroups(d.place?.path ?? '')) {
      doorsInGroup.set(group, (doorsInGroup.get(group) ?? 0) + 1);
    }
  }
  const groupsOfPart = new Map<string, Set<string>>();
  const groupsOf = (part: Part) => {
    const known = groupsOfPart.get(part.key);
    if (known !== undefined) return known;
    const found = new Set<string>();
    for (const member of part.members) {
      if (member.kind === 'element') continue;
      for (const group of routeGroups(member.place?.path ?? '')) {
        if ((doorsInGroup.get(group) ?? 0) < doors.length * RARE_GROUP) found.add(group);
      }
    }
    groupsOfPart.set(part.key, found);
    return found;
  };
  const folders = new Map<string, readonly string[]>();
  for (const part of parts_.values()) folders.set(part.key, folderOf(part));
  for (;;) {
    const list = [...parts_.values()].sort(
      (a, b) => a.members.length - b.members.length || byKey(a.key, b.key),
    );
    const smallest = list[0];
    if (smallest === undefined || list.length <= 1) break;
    if (list.length <= FEATURE_AREAS && smallest.members.length >= total * TINY) break;
    // Of the few smallest (the tiny ones first), the one that most clearly belongs with another is merged into it:
    // a small part with code of its own is kept apart longest.
    const tiny = list.filter((part) => part.members.length < total * TINY);
    const candidates = (tiny.length > 0 ? tiny : list).slice(0, CANDIDATES);
    const hub = Math.max(3, parts_.size * 0.3);
    let merge: { from: Part; into: Part; score: number } | null = null;
    for (const from of candidates) {
      const own = [...from.reach].filter((id) => (reachedBy.get(id) ?? 0) <= hub);
      for (const other of list) {
        if (other === from) continue;
        const shared =
          own.length === 0 ? 0 : own.filter((id) => other.reach.has(id)).length / own.length;
        // A part named in another's routes (billing in /settings/billing) belongs there most of all; one in the
        // same route group folder (`(auth)`, `_unauthenticated+`) as another, chosen by the project, next.
        const named = [...from.names.keys()].some((name) => segments(other).has(singular(name)));
        const grouped = [...groupsOf(from)].some((group) => groupsOf(other).has(group));
        const score =
          (named ? 1 : 0) +
          (grouped ? 0.5 : 0) +
          shared +
          0.5 * nearness(folders.get(from.key) ?? [], folders.get(other.key) ?? []);
        if (merge === null || score > merge.score) merge = { from, into: other, score };
      }
    }
    if (merge === null) break;
    const { from: smallest_, into: best } = merge;
    best.members.push(...smallest_.members);
    for (const start of smallest_.starts) best.starts.add(start);
    for (const id of smallest_.reach) {
      if (best.reach.has(id)) reachedBy.set(id, (reachedBy.get(id) ?? 1) - 1);
      else best.reach.add(id);
    }
    for (const [name, named] of smallest_.names) {
      const there = best.names.get(name);
      if (there === undefined) best.names.set(name, { ...named });
      else there.count += named.count;
    }
    parts_.delete(smallest_.key);
    folders.set(best.key, folderOf(best));
    segmentsOf.delete(best.key);
    groupsOfPart.delete(best.key);
  }

  // What each area's code touches: the tables and outside services reached from it, not through another door.
  const areas = [...parts_.values()]
    .sort((a, b) => b.members.length - a.members.length || byKey(a.key, b.key))
    .map((part) => describe(part, index, (starts) => reachOf(starts, Infinity)));
  const scripts = lists['cli-command'];
  if (scripts.length > 0) {
    areas.push({
      id: `area:${SCRIPTS_KEY}`,
      name: 'Scripts',
      why: 'The commands in package.json files',
      entries: entriesByKind(scripts),
      tables: [],
      services: [],
      size: scripts.length,
    });
  }
  return areas;
}

function entriesByKind(members: readonly EntryPointItem[]): Record<EntryKind, AreaEntry[]> {
  const out: Record<EntryKind, AreaEntry[]> = {
    screen: [],
    element: [],
    'api-route': [],
    job: [],
    cron: [],
    event: [],
    'cli-command': [],
  };
  for (const m of members)
    out[m.kind].push({ id: m.id, name: m.name, path: m.place?.path ?? null });
  for (const list of Object.values(out)) {
    list.sort(
      (a, b) => byKey(a.name, b.name) || byKey(a.path ?? '', b.path ?? '') || byKey(a.id, b.id),
    );
  }
  return out;
}

function describe(
  part: Part,
  index: GraphIndex,
  reachAll: (starts: Iterable<string>) => Set<string>,
): Area {
  const named = [...part.names.values()].sort(
    (a, b) => b.count - a.count || byKey(a.seed.name, b.seed.name),
  );
  const top = named[0]?.seed ?? { how: 'folder', name: part.key };
  const shown = named
    .slice(0, 3)
    .map((n) => (n.seed.how === 'route' ? `/${n.seed.name}` : n.seed.name));
  const more = named.length - shown.length;
  const why = `Found from ${shown.join(', ')}${more > 0 ? ` and ${String(more)} more` : ''}`;
  const tables = new Set<string>();
  const services = new Map<string, AreaService>();
  for (const id of reachAll(part.starts)) {
    const node = index.nodes.get(id);
    if (node?.data?.table != null) tables.add(node.data.table);
    if (node?.service !== undefined) {
      const { kind, library, url } = node.service;
      services.set(`${kind}|${library}|${url ?? ''}`, { kind, library, url });
    }
  }
  return {
    id: `area:${part.key}`,
    name: top.name,
    why,
    entries: entriesByKind(part.members),
    tables: [...tables].sort(byKey),
    services: [...services.entries()].sort((a, b) => byKey(a[0], b[0])).map(([, s]) => s),
    size: part.members.length,
  };
}
