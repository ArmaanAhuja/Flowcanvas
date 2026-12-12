import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '../projects/api';
import { LabsProvider } from '../labs/LabsProvider';
import { EMPTY, ProjectPage } from './ProjectPage';

// The whole project page renders here (React Flow, the editor, the dialogs): about 1 s a test alone, past 5 s when
// every package's tests share the laptop's cores in `pnpm test` (found in phase 7, once flows added ELK's tests to
// the run). The work is what's tested, so the limit is set for it.
vi.setConfig({ testTimeout: 15_000 });

afterEach(() => {
  cleanup();
  // Each test opens the project afresh, on the view a new project opens on.
  localStorage.clear();
});

const rallly: Project = {
  id: 'p-1',
  name: 'Rallly',
  repoUrl: 'https://github.com/lukevella/rallly',
  repoCommit: null,
  createdAt: '2026-11-07T09:00:00.000Z',
  workspace: {
    id: 'w-1',
    state: 'running',
    stateChangedAt: '2026-11-07T09:00:00.000Z',
    failure: null,
  },
};

/** The page as the app shows it: inside Labs (its canvas reads the stress-test switch). */
const renderPage = (page: ReactElement) => render(<LabsProvider>{page}</LabsProvider>);

const api = (body: unknown, status = 200) =>
  vi.fn<typeof fetch>(() => Promise.resolve(Response.json(body, { status })));

describe('ProjectPage', () => {
  it('says it is opening the project, then shows the shell with every region', async () => {
    renderPage(
      <ProjectPage
        projectId="p-1"
        fetcher={api({ projects: [rallly], workspacesAvailable: true })}
      />,
    );
    expect(screen.getByRole('status').textContent).toBe('Opening the project…');
    expect(await screen.findByText('Rallly')).toBeTruthy();
    expect(screen.getByRole('banner')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Tools' })).toBeTruthy();
    expect(screen.getByRole('complementary', { name: 'Left panel' })).toBeTruthy();
    expect(screen.getByRole('main', { name: 'Canvas' })).toBeTruthy();
    expect(screen.getByRole('complementary', { name: 'Right panel' })).toBeTruthy();
    expect(screen.getByRole('contentinfo', { name: 'Review' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Workspace: Running' }).textContent).toBe(
      'Running · 2 cores',
    );
  });

  it('shows honest empty states, never made-up content', async () => {
    renderPage(
      <ProjectPage
        projectId="p-1"
        fetcher={api({ projects: [rallly], workspacesAvailable: true })}
      />,
    );
    await screen.findByText('Rallly');
    // A project opens on its map (phase 5 of build plan v2): no made-up areas, only what the engine answers.
    const map = await screen.findByRole('region', { name: 'App map' });
    expect(map.querySelectorAll('li')).toHaveLength(0);
    for (const text of [EMPTY.right, EMPTY.review]) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    await userEvent.click(screen.getByRole('tab', { name: 'Graph' }));
    expect(screen.getByText(EMPTY.canvas)).toBeTruthy();
    // The workspace runs: the entry points are being asked for (this fake never lists any).
    expect(await screen.findByText('Finding entry points…')).toBeTruthy();
  });

  it('opens the review bar’s detail, and offers only the views that exist', async () => {
    renderPage(
      <ProjectPage
        projectId="p-1"
        fetcher={api({ projects: [rallly], workspacesAvailable: true })}
      />,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Show review' }));
    expect(screen.getByText(EMPTY.reviewDetail)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hide review' }).getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(screen.getByRole('tab', { name: 'Map' }).getAttribute('aria-selected')).toBe('true');
    // The map since phase 5 of build plan v2; Graph and Code since phase 3; Sequence in phase 13.
    expect(screen.getByRole<HTMLButtonElement>('tab', { name: 'Graph' }).disabled).toBe(false);
    expect(screen.getByRole<HTMLButtonElement>('tab', { name: 'Sequence' }).disabled).toBe(false);
    expect(screen.getByRole<HTMLButtonElement>('tab', { name: 'Code' }).disabled).toBe(false);
  });

  it('puts only working tools on the rail', async () => {
    renderPage(
      <ProjectPage
        projectId="p-1"
        fetcher={api({ projects: [rallly], workspacesAvailable: true })}
      />,
    );
    const rail = await screen.findByRole('navigation', { name: 'Tools' });
    expect([...rail.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Entry points',
      'Files',
      'Terminal',
    ]);
  });

  it('shows no workspace status where workspaces can’t run (staging)', async () => {
    renderPage(
      <ProjectPage
        projectId="p-1"
        fetcher={api({ projects: [rallly], workspacesAvailable: false })}
      />,
    );
    await screen.findByText('Rallly');
    expect(screen.queryByText(/Running/)).toBeNull();
  });

  it('says so for a project that isn’t there or isn’t yours, with a way back', async () => {
    renderPage(
      <ProjectPage
        projectId="p-9"
        fetcher={api({ projects: [rallly], workspacesAvailable: true })}
      />,
    );
    expect((await screen.findByRole('alert')).textContent).toBe(
      'There’s no such project, or it isn’t yours.',
    );
    expect(screen.getByRole('link', { name: 'Go to your projects' }).getAttribute('href')).toBe(
      '/',
    );
  });

  it('shows the API’s reason when signed out', async () => {
    renderPage(<ProjectPage projectId="p-1" fetcher={api({ error: 'Sign in first.' }, 401)} />);
    expect((await screen.findByRole('alert')).textContent).toBe('Sign in first.');
  });
});
