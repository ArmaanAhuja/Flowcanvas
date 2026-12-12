// The app map's state (phase 5 of build plan v2): the areas of the latest version, asked for again whenever the
// engine lists entry points again (its status's `listed`), and the user's arrangement, loaded once and saved after
// each change. A change shows at once; if it can't be saved, the map says so and keeps it for this session.
import type { AreaSummary } from '@flowcanvas/engine/protocol';
import {
  EMPTY_ARRANGEMENT,
  arrangeAreas,
  mergeArea,
  orderAreas,
  pruneArrangement,
  renameArea,
  unmergeArea,
  type ArrangedArea,
  type MapArrangement,
} from '@flowcanvas/graph-model';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchArrangement, fetchAreas, saveArrangement } from './api';

export const MAP_POLL = {
  /** While the graph is being built, or its latest version analysed. */
  buildingMs: 3000,
  /** After the API couldn't answer. */
  retryMs: 5000,
} as const;

export const MAP_TEXT = {
  building: 'The map is found with the graph, which is still being built.',
  notSaved: 'Couldn’t save the map’s arrangement: it’s kept until you close the project.',
} as const;

export interface AppMapState {
  readonly status: 'idle' | 'loading' | 'ready';
  /** The graph still being built, or the API's problem. */
  readonly message: string | null;
  /** As the user arranged them. */
  readonly cards: readonly ArrangedArea<AreaSummary>[];
  /** The version's areas are behind the latest edit. */
  readonly analysing: boolean;
  /** Saving the arrangement failed. */
  readonly saveProblem: string | null;
}

export interface AppMap extends AppMapState {
  readonly rename: (id: string, name: string) => void;
  readonly merge: (id: string, into: string) => void;
  readonly setApart: (id: string) => void;
  /** Moves a card to another's place (drag and drop), or one place earlier or later. */
  readonly move: (id: string, to: number) => void;
}

export function useAppMap(
  projectId: string,
  running: boolean,
  fetcher: typeof fetch,
  /** The engine's count of listings: the areas are asked for again when it changes. */
  listed?: number,
): AppMap {
  const [areas, setAreas] = useState<readonly AreaSummary[]>([]);
  const [status, setStatus] = useState<AppMapState['status']>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [analysing, setAnalysing] = useState(false);
  const [arrangement, setArrangement] = useState<MapArrangement>(EMPTY_ARRANGEMENT);
  const [saveProblem, setSaveProblem] = useState<string | null>(null);
  const loadedArrangement = useRef(false);

  useEffect(() => {
    if (!running) {
      setAreas([]);
      setStatus('idle');
      setMessage(null);
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      setStatus((s) => (s === 'ready' ? 'ready' : 'loading'));
      const [answer, stored] = await Promise.all([
        fetchAreas(projectId, fetcher),
        loadedArrangement.current ? null : fetchArrangement(projectId, fetcher),
      ]);
      if (stopped) return;
      if (stored !== null && 'version' in stored) {
        loadedArrangement.current = true;
        setArrangement(stored);
      }
      if (!('areas' in answer)) {
        setMessage(answer.message);
        timer = setTimeout(() => void load(), MAP_POLL.retryMs);
        return;
      }
      if (answer.message !== null || answer.areas.length === 0) {
        setMessage(answer.message === null ? null : MAP_TEXT.building);
        timer = setTimeout(() => void load(), MAP_POLL.buildingMs);
        if (answer.areas.length === 0) return;
      } else setMessage(null);
      setAreas(answer.areas);
      setAnalysing(!answer.current);
      setStatus('ready');
      // Behind the latest edit: asked again until the version is current (the engine's `listed` may not change).
      if (!answer.current) timer = setTimeout(() => void load(), MAP_POLL.buildingMs);
    };
    void load();
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [projectId, running, fetcher, listed]);

  const cards = useMemo(() => arrangeAreas(areas, arrangement), [areas, arrangement]);

  // Shown at once, then saved with only the current areas' ids (names for areas long gone don't pile up).
  const change = (next: (current: MapArrangement) => MapArrangement) => {
    const changed = next(arrangement);
    setArrangement(changed);
    const saved = pruneArrangement(
      changed,
      areas.map((area) => area.id),
    );
    void saveArrangement(projectId, saved, fetcher).then((problem) => {
      setSaveProblem(problem === null ? null : MAP_TEXT.notSaved);
    });
  };

  return {
    status,
    message,
    cards,
    analysing,
    saveProblem,
    rename: (id, name) => {
      const card = cards.find((c) => c.id === id);
      if (card !== undefined) change((a) => renameArea(a, id, name, card.foundName));
    },
    merge: (id, into) => {
      change((a) => mergeArea(a, id, into));
    },
    setApart: (id) => {
      change((a) => unmergeArea(a, id));
    },
    move: (id, to) => {
      const ids = cards.map((c) => c.id).filter((each) => each !== id);
      const at = Math.max(0, Math.min(to, ids.length));
      change((a) => orderAreas(a, [...ids.slice(0, at), id, ...ids.slice(at)]));
    },
  };
}
