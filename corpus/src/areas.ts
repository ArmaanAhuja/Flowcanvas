// Phase 5's Done when (build plan v2): each corpus fork opens as 4 to 12 areas with every entry point in exactly one,
// and, in the two forks held to the targets, the areas agree with hand labels (labels/areas.json): pairs a person puts
// in the same part of the app, and pairs they keep apart. Shapes are structural, so the corpus package doesn't depend
// on the engine.

export const AREA_RANGE = { min: 4, max: 12 } as const;

/** An entry as labelled: `<kind> <name>`, with ` @ <folder>` when its name alone isn't unique. */
export type AreaLabelEntry = string;

export interface AreaLabels {
  readonly notes: readonly string[];
  readonly together: readonly (readonly [AreaLabelEntry, AreaLabelEntry])[];
  readonly apart: readonly (readonly [AreaLabelEntry, AreaLabelEntry])[];
}

/** An area as the engine answers it (`Area`, its entries flattened). */
export interface AnsweredArea {
  readonly id: string;
  readonly name: string;
  readonly entries: readonly {
    readonly id: string;
    readonly kind: string;
    readonly name: string;
    readonly path: string | null;
  }[];
}

const parse = (label: AreaLabelEntry) => {
  const at = label.lastIndexOf(' @ ');
  const body = at === -1 ? label : label.slice(0, at);
  const folder = at === -1 ? null : label.slice(at + 3);
  const space = body.indexOf(' ');
  return { kind: body.slice(0, space), name: body.slice(space + 1), folder };
};

/** The areas holding entries that match a label: one, when the label names one entry point. */
function areasOf(areas: readonly AnsweredArea[], label: AreaLabelEntry): string[] {
  const { kind, name, folder } = parse(label);
  return areas.flatMap((area) =>
    area.entries.some(
      (e) =>
        e.kind === kind &&
        e.name === name &&
        (folder === null || (e.path ?? '').startsWith(folder)),
    )
      ? [area.name]
      : [],
  );
}

/**
 * What keeps a fork's areas from the bar: outside 4–12 areas, an entry point in no area or in two, and (with labels)
 * a label that names no entry point or more than one area, a pair split that belongs together, or one together that
 * belongs apart. Empty when it meets the bar.
 */
export function areaProblems(
  areas: readonly AnsweredArea[],
  entryIds: readonly string[],
  labels?: AreaLabels,
): string[] {
  const problems: string[] = [];
  if (areas.length < AREA_RANGE.min || areas.length > AREA_RANGE.max) {
    problems.push(
      `${String(areas.length)} areas, not ${String(AREA_RANGE.min)}–${String(AREA_RANGE.max)}`,
    );
  }
  const placed = new Map<string, number>();
  for (const area of areas)
    for (const e of area.entries) placed.set(e.id, (placed.get(e.id) ?? 0) + 1);
  const unplaced = entryIds.filter((id) => !placed.has(id));
  if (unplaced.length > 0) {
    problems.push(
      `${String(unplaced.length)} entry points in no area: ${unplaced.slice(0, 5).join(', ')}`,
    );
  }
  const twice = [...placed].filter(([, count]) => count > 1).map(([id]) => id);
  if (twice.length > 0) {
    problems.push(
      `${String(twice.length)} entry points in more than one area: ${twice.slice(0, 5).join(', ')}`,
    );
  }
  const known = new Set(entryIds);
  const extra = [...placed.keys()].filter((id) => !known.has(id));
  if (extra.length > 0)
    problems.push(
      `${String(extra.length)} areas' entries aren't entry points: ${extra.slice(0, 5).join(', ')}`,
    );
  if (labels === undefined) return problems;
  const where = (label: AreaLabelEntry): string | null => {
    const found = areasOf(areas, label);
    if (found.length === 1) return found[0] ?? null;
    problems.push(
      found.length === 0 ? `no entry point ${label}` : `${label} is in ${found.join(' and ')}`,
    );
    return null;
  };
  for (const [a, b] of labels.together) {
    const x = where(a);
    const y = where(b);
    if (x !== null && y !== null && x !== y)
      problems.push(`apart, labelled together: ${a} (${x}), ${b} (${y})`);
  }
  for (const [a, b] of labels.apart) {
    const x = where(a);
    const y = where(b);
    if (x !== null && x === y) problems.push(`together, labelled apart: ${a}, ${b} (both ${x})`);
  }
  return problems;
}
