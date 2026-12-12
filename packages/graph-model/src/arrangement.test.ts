import { describe, expect, it } from 'vitest';
import {
  ARRANGEMENT_LIMITS,
  EMPTY_ARRANGEMENT,
  arrangeAreas,
  mergeArea,
  orderAreas,
  parseArrangement,
  pruneArrangement,
  renameArea,
  unmergeArea,
} from './arrangement.js';

const areas = [
  { id: 'area:poll', name: 'polls' },
  { id: 'area:setting', name: 'settings' },
  { id: 'area:login', name: 'login' },
  { id: 'area:scripts', name: 'Scripts' },
];
const view = (arranged: ReturnType<typeof arrangeAreas>) =>
  arranged.map((card) => [card.name, ...card.parts.map((p) => p.id)].join(' '));

describe('the user’s arrangement of the map (phase 5 of build plan v2)', () => {
  it('shows the areas as found when nothing is arranged', () => {
    const arranged = arrangeAreas(areas, EMPTY_ARRANGEMENT);
    expect(view(arranged)).toEqual([
      'polls area:poll',
      'settings area:setting',
      'login area:login',
      'Scripts area:scripts',
    ]);
    expect(arranged.every((card) => !card.renamed && card.foundName === card.name)).toBe(true);
  });

  it('renames a card, keeping the name found in the code beside it; a blank or the found name clears it', () => {
    let arrangement = renameArea(EMPTY_ARRANGEMENT, 'area:poll', '  Scheduling  ', 'polls');
    expect(arrangement.names).toEqual({ 'area:poll': 'Scheduling' });
    expect(arrangeAreas(areas, arrangement)[0]).toMatchObject({
      name: 'Scheduling',
      foundName: 'polls',
      renamed: true,
    });
    expect(renameArea(arrangement, 'area:poll', ' ', 'polls').names).toEqual({});
    arrangement = renameArea(arrangement, 'area:poll', 'polls', 'polls');
    expect(arrangement.names).toEqual({});
    expect(
      renameArea(EMPTY_ARRANGEMENT, 'area:poll', 'x'.repeat(100), 'polls').names['area:poll'],
    ).toHaveLength(ARRANGEMENT_LIMITS.name);
  });

  it('merges a card into another, its parts listed after the card’s own, and sets them apart again', () => {
    const arrangement = mergeArea(
      orderAreas(EMPTY_ARRANGEMENT, ['area:login', 'area:poll']),
      'area:login',
      'area:setting',
    );
    expect(arrangement.order).toEqual(['area:poll']);
    expect(view(arrangeAreas(areas, arrangement))).toEqual([
      'polls area:poll',
      'settings area:setting area:login',
      'Scripts area:scripts',
    ]);
    expect(view(arrangeAreas(areas, unmergeArea(arrangement, 'area:setting')))).toEqual([
      'polls area:poll',
      'settings area:setting',
      'login area:login',
      'Scripts area:scripts',
    ]);
    expect(mergeArea(arrangement, 'area:poll', 'area:poll')).toBe(arrangement);
  });

  it('follows a chain of merges, and ignores one into an area that’s gone or back into itself', () => {
    const chain = mergeArea(
      mergeArea(EMPTY_ARRANGEMENT, 'area:login', 'area:setting'),
      'area:setting',
      'area:poll',
    );
    expect(view(arrangeAreas(areas, chain))[0]).toBe('polls area:poll area:setting area:login');
    const gone = mergeArea(EMPTY_ARRANGEMENT, 'area:login', 'area:billing');
    expect(view(arrangeAreas(areas, gone))).toContain('login area:login');
    const loop = {
      ...EMPTY_ARRANGEMENT,
      merged: { 'area:poll': 'area:login', 'area:login': 'area:poll' },
    };
    const cards = arrangeAreas(areas, loop);
    expect(
      cards
        .flatMap((c) => c.parts)
        .map((p) => p.id)
        .sort(),
    ).toEqual(areas.map((a) => a.id).sort());
  });

  it('orders the cards as arranged, the rest after them as found', () => {
    const arranged = arrangeAreas(
      areas,
      orderAreas(EMPTY_ARRANGEMENT, ['area:scripts', 'area:login', 'area:gone']),
    );
    expect(arranged.map((c) => c.id)).toEqual([
      'area:scripts',
      'area:login',
      'area:poll',
      'area:setting',
    ]);
  });

  it('keeps only the current areas’ ids when saved', () => {
    const arrangement = {
      version: 1 as const,
      names: { 'area:poll': 'Scheduling', 'area:old': 'Old' },
      merged: { 'area:login': 'area:old', 'area:setting': 'area:poll' },
      order: ['area:old', 'area:poll'],
    };
    expect(
      pruneArrangement(
        arrangement,
        areas.map((a) => a.id),
      ),
    ).toEqual({
      version: 1,
      names: { 'area:poll': 'Scheduling' },
      merged: { 'area:setting': 'area:poll' },
      order: ['area:poll'],
    });
  });

  it('reads only a well-formed arrangement', () => {
    const good = {
      version: 1,
      names: { 'area:poll': 'Scheduling' },
      merged: { 'area:login': 'area:setting' },
      order: ['area:poll'],
    };
    expect(parseArrangement(good)).toEqual(good);
    expect(parseArrangement(JSON.parse(JSON.stringify(EMPTY_ARRANGEMENT)))).toEqual(
      EMPTY_ARRANGEMENT,
    );
    for (const bad of [
      null,
      'x',
      { ...good, version: 2 },
      { ...good, names: { 'area:poll': '' } },
      { ...good, names: { 'area:poll': 'x'.repeat(61) } },
      { ...good, names: ['x'] },
      { ...good, merged: { 'area:login': 3 } },
      { ...good, order: 'area:poll' },
      { ...good, order: Array.from({ length: 201 }, (_, i) => `area:${String(i)}`) },
    ]) {
      expect(parseArrangement(bad), JSON.stringify(bad).slice(0, 80)).toBeNull();
    }
  });
});
