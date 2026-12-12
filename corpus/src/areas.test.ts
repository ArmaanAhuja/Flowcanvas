import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { areaProblems, type AnsweredArea, type AreaLabels } from './areas.js';

const entry = (kind: string, name: string, path = 'app/x.tsx') => ({
  id: `${path}#${name}`,
  kind,
  name,
  path,
});
const area = (name: string, entries: AnsweredArea['entries']): AnsweredArea => ({
  id: `area:${name}`,
  name,
  entries,
});
const four = (): AnsweredArea[] => [
  area('polls', [entry('screen', '/polls'), entry('api-route', 'query polls.get')]),
  area('settings', [entry('screen', '/settings'), entry('screen', '/settings/billing')]),
  area('login', [entry('screen', '/login')]),
  area('landing', [
    entry('screen', '/', 'apps/landing/page.tsx'),
    entry('screen', '/', 'apps/docs/page.tsx'),
  ]),
];
const idsOf = (areas: readonly AnsweredArea[]) => areas.flatMap((a) => a.entries.map((e) => e.id));

describe('areas against the bar and the hand labels (phase 5 of build plan v2)', () => {
  it('passes 4–12 areas with every entry point in exactly one', () => {
    expect(areaProblems(four(), idsOf(four()))).toEqual([]);
  });

  it('says when there are too few or too many areas', () => {
    const three = four().slice(0, 3);
    expect(areaProblems(three, idsOf(three))).toEqual(['3 areas, not 4–12']);
    const many = Array.from({ length: 13 }, (_, i) =>
      area(`a${String(i)}`, [entry('screen', `/a${String(i)}`)]),
    );
    expect(areaProblems(many, idsOf(many))).toEqual(['13 areas, not 4–12']);
  });

  it('says when an entry point is in no area, or in two', () => {
    const areas = four();
    expect(areaProblems(areas, [...idsOf(areas), 'app/x.tsx#/lost'])).toEqual([
      '1 entry points in no area: app/x.tsx#/lost',
    ]);
    const doubled = [
      ...areas.slice(0, 3),
      area('landing', [...(areas[3]?.entries ?? []), entry('screen', '/login')]),
    ];
    expect(areaProblems(doubled, idsOf(areas))).toEqual([
      '1 entry points in more than one area: app/x.tsx#/login',
    ]);
  });

  it('checks pairs labelled together and apart, by kind and name, with a folder when the name isn’t unique', () => {
    const labels: AreaLabels = {
      notes: [],
      together: [
        ['screen /polls', 'api-route query polls.get'],
        ['screen /settings', 'screen /login'],
      ],
      apart: [
        ['screen /settings', 'screen /settings/billing'],
        ['screen / @ apps/landing/', 'screen /polls'],
        ['screen /nowhere', 'screen /polls'],
        ['screen /', 'screen /polls'],
      ],
    };
    const areas = [
      ...four().slice(0, 3),
      area('landing', [entry('screen', '/', 'apps/landing/page.tsx')]),
      area('docs', [entry('screen', '/', 'apps/docs/page.tsx')]),
    ];
    expect(areaProblems(areas, idsOf(areas), labels)).toEqual([
      'apart, labelled together: screen /settings (settings), screen /login (login)',
      'together, labelled apart: screen /settings, screen /settings/billing (both settings)',
      'no entry point screen /nowhere',
      'screen / is in landing and docs',
    ]);
  });

  it('has labels for the two forks the plan holds to its targets, each pair naming two different entries', () => {
    const file = JSON.parse(
      readFileSync(new URL('../labels/areas.json', import.meta.url), 'utf8'),
    ) as {
      forks: Record<string, AreaLabels>;
    };
    expect(Object.keys(file.forks).sort()).toEqual(['documenso', 'rallly']);
    for (const labels of Object.values(file.forks)) {
      expect(labels.together.length).toBeGreaterThanOrEqual(5);
      expect(labels.apart.length).toBeGreaterThanOrEqual(5);
      for (const [a, b] of [...labels.together, ...labels.apart]) {
        expect(a).not.toBe(b);
        expect(a).toMatch(/^(screen|element|api-route|job|cron|event|cli-command) \S/);
        expect(b).toMatch(/^(screen|element|api-route|job|cron|event|cli-command) \S/);
      }
    }
  });
});
