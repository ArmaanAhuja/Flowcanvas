// The user's arrangement of the app map (build plan v2, phase 5): their names for areas, the areas they merged, and
// the cards' order, remembered per project in the app's own data folder (never in the project). Kept by area id, so
// it holds across versions while the code keeps what each area was found by; an id the code no longer has is
// ignored, never guessed at.

export const ARRANGEMENT_LIMITS = { name: 60, ids: 200, id: 300 } as const;

export interface MapArrangement {
  readonly version: 1;
  /** The user's name for an area, by its id. */
  readonly names: Readonly<Record<string, string>>;
  /** An area merged into another: its id, and the id it's merged into. */
  readonly merged: Readonly<Record<string, string>>;
  /** The cards' order, by area id; areas not in it follow in the order they were found. */
  readonly order: readonly string[];
}

export const EMPTY_ARRANGEMENT: MapArrangement = { version: 1, names: {}, merged: {}, order: [] };

export interface ArrangedArea<T> {
  /** The area the others were merged into: its id is the card's. */
  readonly id: string;
  /** The user's name, else the one found in the code. */
  readonly name: string;
  /** The name found in the code: shown beside a user's name, so the code's own word is never lost. */
  readonly foundName: string;
  readonly renamed: boolean;
  /** Itself first, then the areas merged into it, in the order they were found. */
  readonly parts: readonly T[];
}

const isId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= ARRANGEMENT_LIMITS.id;

/** A stored or sent arrangement, checked: anything malformed is refused (null), never half-read. */
export function parseArrangement(value: unknown): MapArrangement | null {
  if (typeof value !== 'object' || value === null) return null;
  const { version, names, merged, order } = value as Record<string, unknown>;
  if (version !== 1) return null;
  const isMap = (map: unknown, each: (v: unknown) => boolean) =>
    typeof map === 'object' &&
    map !== null &&
    !Array.isArray(map) &&
    Object.keys(map).length <= ARRANGEMENT_LIMITS.ids &&
    Object.entries(map).every(([k, v]) => isId(k) && each(v));
  const isName = (v: unknown) =>
    typeof v === 'string' && v.trim().length > 0 && v.length <= ARRANGEMENT_LIMITS.name;
  if (!isMap(names, isName) || !isMap(merged, isId)) return null;
  if (!Array.isArray(order) || order.length > ARRANGEMENT_LIMITS.ids || !order.every(isId)) {
    return null;
  }
  return {
    version: 1,
    names: { ...(names as Record<string, string>) },
    merged: { ...(merged as Record<string, string>) },
    order: [...order],
  };
}

/**
 * The areas as the user arranged them: merged ones folded into the area they chose (following a chain of merges,
 * and ignoring one into an area that's gone or back into itself), named as they named them, in their order.
 */
export function arrangeAreas<T extends { readonly id: string; readonly name: string }>(
  areas: readonly T[],
  arrangement: MapArrangement,
): ArrangedArea<T>[] {
  const known = new Map(areas.map((area) => [area.id, area]));
  const home = (id: string): string => {
    const seen = new Set([id]);
    let at = id;
    for (let next = arrangement.merged[at]; next !== undefined; next = arrangement.merged[at]) {
      if (!known.has(next)) break;
      // Merged in a circle: each stands alone, as found.
      if (seen.has(next)) return id;
      seen.add(next);
      at = next;
    }
    return at;
  };
  const cards = new Map<string, T[]>();
  for (const area of areas) {
    const to = home(area.id);
    cards.set(to, [...(cards.get(to) ?? []), area]);
  }
  // Each card's own area first: the one the others were merged into.
  const arranged = [...cards].map(([id, parts]): ArrangedArea<T> => {
    const own = known.get(id);
    const ordered =
      own === undefined || !parts.includes(own) ? parts : [own, ...parts.filter((p) => p !== own)];
    const foundName = own?.name ?? id;
    const named = arrangement.names[id]?.trim();
    return {
      id,
      name: named === undefined || named === '' ? foundName : named,
      foundName,
      renamed: named !== undefined && named !== '' && named !== foundName,
      parts: ordered,
    };
  });
  const place = new Map(arrangement.order.map((id, i) => [id, i]));
  const found = new Map(areas.map((area, i) => [area.id, i]));
  return arranged
    .map((card, i) => ({ card, i }))
    .sort((a, b) => {
      const x = place.get(a.card.id);
      const y = place.get(b.card.id);
      if (x !== undefined && y !== undefined) return x - y;
      if (x !== undefined) return -1;
      if (y !== undefined) return 1;
      return (found.get(a.card.id) ?? a.i) - (found.get(b.card.id) ?? b.i);
    })
    .map(({ card }) => card);
}

/** The arrangement with a card renamed; its found name (or a blank one) clears the user's name. */
export function renameArea(
  arrangement: MapArrangement,
  id: string,
  name: string,
  foundName: string,
): MapArrangement {
  const trimmed = name.trim().slice(0, ARRANGEMENT_LIMITS.name);
  const names = Object.fromEntries(Object.entries(arrangement.names).filter(([key]) => key !== id));
  if (trimmed !== '' && trimmed !== foundName) names[id] = trimmed;
  return { ...arrangement, names };
}

/** The arrangement with one card merged into another; the merged card leaves the order. */
export function mergeArea(arrangement: MapArrangement, id: string, into: string): MapArrangement {
  if (id === into) return arrangement;
  return {
    ...arrangement,
    merged: { ...arrangement.merged, [id]: into },
    order: arrangement.order.filter((each) => each !== id),
  };
}

/** The arrangement with the areas merged into a card set apart again (undoing the user's merges). */
export function unmergeArea(arrangement: MapArrangement, id: string): MapArrangement {
  const merged = Object.fromEntries(
    Object.entries(arrangement.merged).filter(([, to]) => to !== id),
  );
  return { ...arrangement, merged };
}

/** The arrangement with the cards in this order (their ids). */
export function orderAreas(arrangement: MapArrangement, ids: readonly string[]): MapArrangement {
  return { ...arrangement, order: ids.slice(0, ARRANGEMENT_LIMITS.ids) };
}

/** The arrangement keeping only these areas' ids: what's saved, so names for areas long gone don't pile up. */
export function pruneArrangement(
  arrangement: MapArrangement,
  ids: readonly string[],
): MapArrangement {
  const known = new Set(ids);
  const keep = <V>(map: Readonly<Record<string, V>>) =>
    Object.fromEntries(Object.entries(map).filter(([id]) => known.has(id)));
  return {
    version: 1,
    names: keep(arrangement.names),
    merged: Object.fromEntries(
      Object.entries(arrangement.merged).filter(([id, to]) => known.has(id) && known.has(to)),
    ),
    order: arrangement.order.filter((id) => known.has(id)),
  };
}
