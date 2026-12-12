// The app map through the desktop app (phase 5 of build plan v2): the areas from the engine (/index/areas), and the
// user's arrangement of them, kept in the app's data folder (/map). The desktop app checks both before they get here.
import type { AreasResult } from '@flowcanvas/engine/protocol';
import { EMPTY_ARRANGEMENT, parseArrangement, type MapArrangement } from '@flowcanvas/graph-model';
import { UNREACHABLE, problemFrom, type ApiProblem } from '../projects/api';

const base = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/workspace`;

export async function fetchAreas(
  projectId: string,
  fetcher: typeof fetch,
): Promise<AreasResult | ApiProblem> {
  try {
    const response = await fetcher(`${base(projectId)}/index/areas`, {
      headers: { accept: 'application/json' },
    });
    if (!response.ok) return await problemFrom(response);
    return (await response.json()) as AreasResult;
  } catch {
    return UNREACHABLE;
  }
}

/** The saved arrangement; none saved (or one that can't be read) is the map as found. */
export async function fetchArrangement(
  projectId: string,
  fetcher: typeof fetch,
): Promise<MapArrangement | ApiProblem> {
  try {
    const response = await fetcher(`${base(projectId)}/map`, {
      headers: { accept: 'application/json' },
    });
    if (response.status === 404) return EMPTY_ARRANGEMENT;
    if (!response.ok) return await problemFrom(response);
    const body = (await response.json()) as { arrangement?: unknown };
    return parseArrangement(body.arrangement) ?? EMPTY_ARRANGEMENT;
  } catch {
    return UNREACHABLE;
  }
}

export async function saveArrangement(
  projectId: string,
  arrangement: MapArrangement,
  fetcher: typeof fetch,
): Promise<ApiProblem | null> {
  try {
    const response = await fetcher(`${base(projectId)}/map`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ arrangement }),
    });
    return response.ok ? null : await problemFrom(response);
  } catch {
    return UNREACHABLE;
  }
}
