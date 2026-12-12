import {
  Button,
  ContextMenu,
  GraphStats,
  MenuItem,
  Rail,
  RailButton,
  ReviewBar,
  SearchTrigger,
  Tabs,
  TopBar,
  type CallPlace,
} from '@flowcanvas/ui';
import { FileText, Maximize2, Minimize2, PanelRight, SquareTerminal, Target } from 'lucide-react';
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { fetchTree } from '../code/api';
import { useWorkspaceEvents } from '../code/events';
import { useCodeFiles } from '../code/useCodeFiles';
import { fetchProjects, isProblem, type Project } from '../projects/api';
import { FlowCanvas, type CanvasEdge, type CanvasNode } from '../canvas/FlowCanvas';
import { FlowInspector } from '../flow/FlowInspector';
import { FlowStatus } from '../flow/FlowStatus';
import { useFlow, type FlowState } from '../flow/useFlow';
import { pageElk } from '../flow/elk';
import { EXAMPLE_BANNER, exampleGraph } from '../canvas/examples';
import { useLabs } from '../labs/LabsProvider';
import { useGraphStats } from '../graph/useGraphStats';
import { ARRIVES_IN } from '@flowcanvas/graph-model';
import { shownState, useWorkspace, type WorkspaceControl } from '../projects/ProjectWorkspace';
import { linkTo } from '../routing/route';
import { WorkspacePopover } from './WorkspacePopover';
import { Shell, useShell } from '../shell/Shell';
import { IndexChip } from '../symbols/IndexChip';
import { indexChip, paletteNote } from '../symbols/texts';
import { askSemantic } from '../symbols/api';
import { useCalls } from '../symbols/useCalls';
import { useProjectIndex, useSymbolSearch } from '../symbols/useProjectIndex';
import { Inspector } from './Inspector';
import { entryById, entryGroups, useEntryPoints } from '../entry-points/useEntryPoints';
import { desktopBridge } from '../desktop/bridge';
import { RunButton } from '../run/RunButton';
import { useRun, type RunControl } from '../run/useRun';
import styles from './ProjectPage.module.css';

// The file tree (React Aria's Tree) only when Files is shown, and CodeMirror only when the Code view opens:
// each in its own chunk, so a project page that never opens them doesn't download them.
const FilesPanel = lazy(async () => ({ default: (await import('../code/FilesPanel')).FilesPanel }));
const EntryPointsLeft = lazy(async () => ({
  default: (await import('../entry-points/EntryPointsLeft')).EntryPointsLeft,
}));
const CodeView = lazy(async () => ({ default: (await import('../code/CodeView')).CodeView }));
// The map (phase 5 of build plan v2): its own chunk, as the other views are.
const MapView = lazy(async () => ({ default: (await import('../map/MapView')).MapView }));
// The sequence view (phase 13): only once Sequence is chosen.
const SequenceCanvas = lazy(async () => ({
  default: (await import('../sequence/SequenceCanvas')).SequenceCanvas,
}));
// Quick-open (Ctrl/⌘+P) and the command palette (⌘K, phase 4): one chunk of their own (SearchDialogs.ts), fetched in
// the background once the workspace runs, so it's there before the first keypress. Loading it on the keypress lost
// the first letters typed (found by the screen test, phase 3 step 8).
const loadSearchDialogs = () => import('../symbols/SearchDialogs');
const QuickOpen = lazy(async () => ({ default: (await loadSearchDialogs()).QuickOpen }));
const CommandPalette = lazy(async () => ({ default: (await loadSearchDialogs()).CommandPalette }));

/** ⌘K on a Mac, Ctrl+K elsewhere; the top bar shows whichever applies. */
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

// The desktop app's Run panel (phase 3) only when the dock shows it.
const RunPanel = lazy(async () => ({ default: (await import('../run/RunPanel')).RunPanel }));
// xterm.js only when the dock opens a terminal.
const WorkspaceTerminal = lazy(async () => ({
  default: (await import('../terminal/WorkspaceTerminal')).WorkspaceTerminal,
}));

/**
 * What each region says until its content exists: honest empty states, never placeholders (owner, 7 Nov), and
 * whatever arrives later says so with its build-plan phase (owner, 12 Nov 2026).
 */
export const EMPTY = {
  left: 'Start the workspace to list the project’s entry points: its pages, routes, event handlers and commands.',
  canvas:
    'Choose a function to see its flow: right-click its name in the Code view and choose Show flow, or find it with Search.',
  right: 'Select a node in a flow to see what its code reveals.',
  review: 'Agent sessions arrive with the agent panel (phase 19).',
  reviewDetail:
    'Reviewing an agent session’s changes, with their tests and what’s still unverified, arrives with the review panel (phase 32).',
  terminalClosed: 'Open the workspace to use a terminal here.',
  terminalUnavailable:
    'Workspaces run on your own computer until a cloud provider is connected (phase 1d), so there’s no terminal here.',
} as const;

/** The view switch: the app map (phase 5 of build plan v2), Graph, Sequence (phase 13), and Code (phase 3). */
const VIEWS = [
  { id: 'map', label: 'Map' },
  { id: 'graph', label: 'Graph' },
  { id: 'sequence', label: 'Sequence' },
  { id: 'code', label: 'Code' },
];

export type ProjectView = 'map' | 'graph' | 'sequence' | 'code';
type LeftTool = 'entry-points' | 'files';

const viewKey = (projectId: string) => `flowcanvas-view-${projectId}`;

function rememberedView(projectId: string): ProjectView {
  try {
    const v = window.localStorage.getItem(viewKey(projectId));
    // A project opens on its map until another view is chosen (phase 5 of build plan v2).
    return v === 'code' || v === 'sequence' || v === 'graph' ? v : 'map';
  } catch {
    return 'map';
  }
}

type Loaded =
  | { readonly kind: 'loading' }
  | { readonly kind: 'problem'; readonly message: string }
  | { readonly kind: 'missing' }
  | { readonly kind: 'ready'; readonly project: Project; readonly workspacesAvailable: boolean };

/** A project's page, `/p/<id>` (phase 2): the app shell around the project. */
export function ProjectPage({
  projectId,
  fetcher = fetch,
}: {
  readonly projectId: string;
  readonly fetcher?: typeof fetch;
}) {
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });

  useEffect(() => {
    let current = true;
    void fetchProjects(fetcher).then((list) => {
      if (!current) return;
      if (isProblem(list)) {
        setLoaded({ kind: 'problem', message: list.message });
        return;
      }
      const project = list.projects.find((p) => p.id === projectId);
      setLoaded(
        project === undefined
          ? { kind: 'missing' }
          : { kind: 'ready', project, workspacesAvailable: list.workspacesAvailable },
      );
    });
    return () => {
      current = false;
    };
  }, [fetcher, projectId]);

  if (loaded.kind !== 'ready') {
    return (
      <main className={styles.message}>
        <p role={loaded.kind === 'loading' ? 'status' : 'alert'}>
          {loaded.kind === 'loading'
            ? 'Opening the project…'
            : loaded.kind === 'missing'
              ? 'There’s no such project, or it isn’t yours.'
              : loaded.message}
        </p>
        {loaded.kind !== 'loading' && (
          <a className={styles.link} {...linkTo('/')}>
            Go to your projects
          </a>
        )}
      </main>
    );
  }

  return (
    <ReadyProject
      project={loaded.project}
      workspacesAvailable={loaded.workspacesAvailable}
      fetcher={fetcher}
    />
  );
}

/** The loaded project in the shell. One workspace record for the whole page: the chip, its popover and the
 * dock all follow it, with its polling (so an idle sleep shows here too). */
function ReadyProject({
  project,
  workspacesAvailable,
  fetcher,
}: {
  readonly project: Project;
  readonly workspacesAvailable: boolean;
  readonly fetcher: typeof fetch;
}) {
  const control = useWorkspace(project.id, project.workspace, fetcher);
  const running = workspacesAvailable && shownState(control) === 'running';
  // Running the project (build plan v2, phase 3): in the desktop app only, where it runs on the person's computer.
  const desktop = useMemo(() => desktopBridge() !== undefined, []);
  const run = useRun(project.id, desktop && running, fetcher);
  const [dockTab, setDockTab] = useState<DockTab>('run');
  const [view, setViewState] = useState<ProjectView>(() => rememberedView(project.id));
  const [leftTool, setLeftTool] = useState<LeftTool>(view === 'code' ? 'files' : 'entry-points');
  const code = useCodeFiles(project.id, fetcher, running);
  const unsaved = useMemo(
    () => new Set(code.files.filter((file) => file.unsaved).map((file) => file.path)),
    [code.files],
  );
  // Changes in the workspace: open files follow them (useCodeFiles), and the file tree is listed again when a file
  // appears or goes. The tree's paths are known here from its last listing.
  const [treeRefresh, setTreeRefresh] = useState(0);
  const listed = useRef<ReadonlySet<string>>(new Set());
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Each change seen (a burst counted once): the index's status is followed until it's analysed (phase 4 of build
  // plan v2).
  const [changes, setChanges] = useState(0);
  const changeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useWorkspaceEvents(project.id, running, (event) => {
    code.onDiskEvent(event);
    changeTimer.current ??= setTimeout(() => {
      changeTimer.current = undefined;
      setChanges((n) => n + 1);
    }, 100);
    if (event.type === 'overflow' || event.deleted || !listed.current.has(event.path)) {
      // A burst (a checkout, an install) lists once.
      if (refreshTimer.current !== undefined) clearTimeout(refreshTimer.current);
      refreshTimer.current = setTimeout(() => {
        setTreeRefresh((n) => n + 1);
      }, 300);
    }
  });

  useEffect(() => {
    if (running) void loadSearchDialogs();
  }, [running]);

  // The project index (phase 4): its progress while it indexes, and symbol search for the palette.
  const index = useProjectIndex(project.id, running, fetcher, changes);
  const [palette, setPalette] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [paletteFiles, setPaletteFiles] = useState<readonly string[]>([]);
  const search = useSymbolSearch(project.id, paletteQuery, palette && running, fetcher);
  const openPalette = useCallback(() => {
    setPaletteFiles(running ? [...listed.current] : []);
    setPalette(true);
    // The freshest list: the tree may not have been shown yet.
    if (running) {
      void fetchTree(project.id, fetcher).then((result) => {
        if ('files' in result) setPaletteFiles(result.files);
      });
    }
  }, [running, project.id, fetcher]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'k'
      ) {
        event.preventDefault();
        openPalette();
      }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, [openPalette]);

  // Quick-open, Ctrl/⌘+P: the browser's print is not what anyone wants here.
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickFiles, setQuickFiles] = useState<readonly string[]>([]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'p'
      ) {
        event.preventDefault();
        if (!running) return;
        setQuickFiles([...listed.current]);
        setQuickOpen(true);
        // The freshest list: the tree may not have been shown yet.
        void fetchTree(project.id, fetcher).then((result) => {
          if ('files' in result) setQuickFiles(result.files);
        });
      }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, [running, project.id, fetcher]);

  // TypeScript's answers (phase 5): the right-click menu, F12 and Shift+F12 in the Code view, and the Calls tab.
  // Labs → Graph stats (phase 6): the flow graph's counts in the Details tab, asked for only while it's on.
  const graphStatsOn = useLabs().isOn('graph-stats');
  const graph = useGraphStats(project.id, running, graphStatsOn, fetcher);
  const calls = useCalls(project.id, fetcher);
  // Flows (phase 7): opened from the right-click menu, ⌘K and the Calls tab; one on the canvas at a time.
  const flows = useFlow(project.id, fetcher, pageElk);
  const [selected, setSelected] = useState<CanvasNode | null>(null);
  const [selections, setSelections] = useState(0);
  const [menu, setMenu] = useState<{
    readonly at: CallPlace;
    readonly pointer: { readonly x: number; readonly y: number };
  } | null>(null);
  const openPlace = (place: CallPlace) => {
    if (view !== 'code') setView('code');
    code.open(place.path, { line: place.line, column: place.column });
  };
  const goToDefinition = (at: CallPlace) => {
    void askSemantic(project.id, 'definition', at, fetcher).then((answer) => {
      // The first definition in the project; a built-in one (TypeScript's library) has no place to open.
      const place =
        'definitions' in answer
          ? answer.definitions.find((d) => d.place !== null)?.place
          : undefined;
      if (place !== undefined && place !== null) openPlace(place);
      else if ('definitions' in answer && answer.definitions.length > 0)
        calls.notice('It’s defined in TypeScript’s standard library, not in the project.');
      else calls.notice(answer.message ?? 'TypeScript found no definition for this.');
    });
  };
  // Entry points (phase 8): the left panel lists them; each opens the flow from what handles it.
  const entries = useEntryPoints(project.id, running, fetcher, index.status?.listed);
  const [entryFilter, setEntryFilter] = useState('');
  const [entryShown, setEntryShown] = useState<string | null>(null);
  const [entryNotice, setEntryNotice] = useState<string | null>(null);
  const entryFilterRef = useRef<HTMLInputElement>(null);
  // ⌘K's Entry points (phase 8; Figma 16): screens with their component, routes and commands with their place.
  const paletteEntries = useMemo(
    () =>
      [...entries.lists.screen, ...entries.lists['api-route'], ...entries.lists['cli-command']].map(
        (item) => ({
          id: item.id,
          kind: item.kind as 'screen' | 'api-route' | 'cli-command',
          name: item.name,
          detail:
            item.kind === 'screen' && item.handler?.id != null
              ? item.handler.name
              : item.place === null
                ? null
                : `${item.place.path}:${String(item.place.line)}`,
        }),
      ),
    [entries.lists],
  );
  // `/` focuses the filter (Figma 06's hint), unless something else takes typing.
  useEffect(() => {
    if (leftTool !== 'entry-points') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      // What has focus, not the event's target: a dialog's field (⌘K) can be reached through another element, and
      // the editor's lives in a shadow root.
      let focused = document.activeElement;
      while (focused?.shadowRoot?.activeElement != null) focused = focused.shadowRoot.activeElement;
      if (
        event.defaultPrevented ||
        (focused instanceof HTMLElement &&
          (focused.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(focused.tagName))) ||
        focused?.closest('[role="dialog"]') != null
      )
        return;
      event.preventDefault();
      entryFilterRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [leftTool]);
  const showEntryFlow = (id: string) => {
    const item = entryById(entries).get(id);
    if (item === undefined) return;
    const handler = item.handler;
    if (handler?.id != null && handler.place !== null) {
      setEntryNotice(null);
      setEntryShown(id);
      showFlow({
        path: handler.place.path,
        line: handler.place.line,
        column: handler.place.column,
      });
    } else {
      // Said in the left panel: shown, so the reason is seen wherever it was asked from.
      setLeftTool('entry-points');
      setEntryNotice(
        handler === null
          ? `${item.name} has no handler in the project’s code to start a flow from.`
          : `${item.name} is handled by ${handler.name}, which isn’t the project’s code: there’s no flow to show.`,
      );
    }
  };
  const showFlow = (at: CallPlace) => {
    if (view !== 'graph') setView('graph');
    setSelected(null);
    void flows.open(at);
  };
  const select = (node: CanvasNode | null) => {
    // Nothing selected, and nothing was: no change (React Flow reports an empty selection as it starts).
    if (node === null && selected === null) return;
    setSelected(node);
    if (node !== null) setSelections((n) => n + 1);
    // A function's details; a decision and the open ends are read from the flow itself.
    void flows.select(node?.type === 'flow' && node.data.place != null ? node.data.place : null);
  };
  const semantic = (op: 'definition' | 'references' | 'callers' | 'callees', at: CallPlace) => {
    if (op === 'definition') goToDefinition(at);
    else void calls.ask(op, at);
  };

  const setView = (next: ProjectView) => {
    // Leaving the Code view settles its files: autosaved, or journalled with autosave off. Only leaving it:
    // arriving must not save anything (restored changes would be written the moment they appear).
    if (view === 'code' && next !== 'code') code.flush();
    setViewState(next);
    // As on Figma 11: the Code view's left panel is the file tree, the Graph view's the entry points.
    setLeftTool(next === 'code' ? 'files' : 'entry-points');
    try {
      window.localStorage.setItem(viewKey(project.id), next);
    } catch {
      // Not remembering the view is fine.
    }
  };
  return (
    <Shell
      topBar={
        <ProjectTopBar
          project={project}
          view={view}
          onView={setView}
          onSearch={openPalette}
          {...(workspacesAvailable && !desktop ? { workspace: control } : {})}
          {...(desktop
            ? {
                runButton: (
                  <DesktopRunButton
                    run={run}
                    onShowRun={() => {
                      setDockTab('run');
                    }}
                  />
                ),
              }
            : {})}
          fetcher={fetcher}
        />
      }
      rail={<ProjectRail leftTool={leftTool} onLeftTool={setLeftTool} />}
      left={
        leftTool === 'files' ? (
          <Suspense fallback={<p className={styles.empty}>Loading the files…</p>}>
            <FilesPanel
              projectId={project.id}
              projectName={project.name}
              running={running}
              selected={code.active?.path}
              unsaved={unsaved}
              onOpen={(path) => {
                if (view !== 'code') setView('code');
                code.open(path);
              }}
              refresh={treeRefresh}
              onList={(files) => {
                listed.current = new Set(files);
              }}
              fetcher={fetcher}
            />
          </Suspense>
        ) : (
          <div className={styles.entries}>
            <IndexChip status={index.status} className={styles.panelChip} />
            <Suspense fallback={<p className={styles.empty}>Finding entry points…</p>}>
              <EntryPointsLeft
                groups={entryGroups(entries, entryFilter)}
                filter={entryFilter}
                onFilterChange={setEntryFilter}
                selected={entryShown}
                onShowFlow={(row) => {
                  showEntryFlow(row.id);
                }}
                onExpand={(row) => {
                  void entries.openScreen(row.id);
                }}
                message={
                  !running
                    ? EMPTY.left
                    : (entryNotice ??
                      entries.message ??
                      (entries.status === 'loading' ? 'Finding entry points…' : null))
                }
                filterRef={entryFilterRef}
                listed={entries.status === 'ready'}
              />
            </Suspense>
          </div>
        )
      }
      canvas={
        <>
          {quickOpen && (
            <Suspense fallback={null}>
              <QuickOpen
                isOpen
                onOpenChange={setQuickOpen}
                files={quickFiles}
                onOpen={(path) => {
                  if (view !== 'code') setView('code');
                  code.open(path);
                }}
              />
            </Suspense>
          )}
          {palette && (
            <Suspense fallback={null}>
              <CommandPalette
                isOpen
                onOpenChange={setPalette}
                query={paletteQuery}
                onQueryChange={setPaletteQuery}
                symbols={search.symbols}
                symbolsNote={paletteNote(running, index.status, search.problem)}
                files={paletteFiles}
                onOpenFile={(path) => {
                  if (view !== 'code') setView('code');
                  code.open(path);
                }}
                onOpenSymbol={(symbol) => {
                  if (view !== 'code') setView('code');
                  code.open(symbol.path, { line: symbol.line, column: symbol.column });
                }}
                onShowFlow={(symbol) => {
                  showFlow({ path: symbol.path, line: symbol.line, column: symbol.column });
                }}
                entryPoints={paletteEntries}
                onShowEntry={(entry) => {
                  showEntryFlow(entry.id);
                }}
              />
            </Suspense>
          )}
          {view === 'code' ? (
            <Suspense fallback={<p className={styles.empty}>Loading the editor…</p>}>
              <CodeView
                files={code}
                running={running}
                indexNote={indexChip(index.status)?.detail}
                onSemanticKey={(op, path, at) => {
                  semantic(op, { path, ...at });
                }}
                onContextMenu={(path, at, pointer) => {
                  setMenu({ at: { path, ...at }, pointer });
                }}
              />
            </Suspense>
          ) : view === 'map' ? (
            <Suspense fallback={<p className={styles.empty}>Loading the map…</p>}>
              <MapView
                projectId={project.id}
                running={running}
                fetcher={fetcher}
                listed={index.status?.listed}
                status={<IndexChip status={index.status} />}
              />
            </Suspense>
          ) : view === 'sequence' ? (
            <Suspense fallback={<p className={styles.empty}>Loading the sequence…</p>}>
              <SequenceCanvas
                index={<IndexChip status={index.status} />}
                flow={flows.flow}
                selected={selected}
                onSelectNode={select}
              />
            </Suspense>
          ) : (
            <ProjectCanvas
              index={<IndexChip status={index.status} />}
              flow={flows.flow}
              filterWeak={flows.filterWeak}
              onToggleFilterWeak={flows.toggleFilterWeak}
              onToggleGroup={(id) => {
                void flows.toggleGroup(id);
              }}
              onSelectNode={select}
              onOpenNode={(node) => {
                const place =
                  node.type === 'stub' || node.type === 'lane' || node.type === 'group'
                    ? null
                    : node.data.place;
                if (place != null) openPlace(place);
              }}
            />
          )}
          {menu !== null && (
            <ContextMenu
              isOpen
              onOpenChange={(open) => {
                if (!open) setMenu(null);
              }}
              at={menu.pointer}
              aria-label="Code"
              onAction={(key) => {
                if (
                  key === 'definition' ||
                  key === 'references' ||
                  key === 'callers' ||
                  key === 'callees'
                ) {
                  semantic(key, menu.at);
                } else if (key === 'flow') {
                  showFlow(menu.at);
                }
              }}
            >
              <MenuItem id="definition" shortcut="F12">
                Go to definition
              </MenuItem>
              <MenuItem id="references" shortcut="Shift+F12">
                Find references
              </MenuItem>
              <MenuItem id="callers">Callers</MenuItem>
              <MenuItem id="callees">Callees</MenuItem>
              <MenuItem id="flow">Show flow</MenuItem>
            </ContextMenu>
          )}
        </>
      }
      right={
        <Inspector
          calls={calls.state}
          selected={selections}
          onShowFlow={showFlow}
          details={
            flows.flow.kind === 'ready' && flows.flow.result.flow !== null && selected !== null ? (
              <FlowInspector
                flow={flows.flow.result.flow}
                selected={selected}
                details={flows.details}
                onOpen={openPlace}
              />
            ) : graphStatsOn ? (
              <GraphStats
                state={graph.state}
                message={graph.message}
                snapshot={graph.snapshot}
                arrivesIn={ARRIVES_IN}
              />
            ) : (
              <p className={styles.empty}>{EMPTY.right}</p>
            )
          }
          onViewChange={calls.setView}
          onOpen={openPlace}
        />
      }
      dock={
        desktop ? (
          <DesktopDock project={project} run={run} tab={dockTab} onTab={setDockTab} />
        ) : (
          <Dock
            project={project}
            {...(workspacesAvailable ? { running: shownState(control) === 'running' } : {})}
          />
        )
      }
      review={<ProjectReviewBar />}
      reviewDetail={<p className={styles.empty}>{EMPTY.reviewDetail}</p>}
    />
  );
}

function ProjectTopBar({
  project,
  view,
  onView,
  onSearch,
  workspace,
  runButton,
  fetcher,
}: {
  readonly project: Project;
  readonly view: ProjectView;
  readonly onView: (view: ProjectView) => void;
  /** Opens the command palette (phase 4). */
  readonly onSearch: () => void;
  /** Absent where workspaces can't run (staging): no chip at all. */
  readonly workspace?: WorkspaceControl;
  /** The desktop app's Run (phase 3). */
  readonly runButton?: ReactNode;
  readonly fetcher: typeof fetch;
}) {
  const shell = useShell();
  return (
    <TopBar
      start={
        <>
          <a className={styles.home} {...linkTo('/')}>
            Flowcanvas
          </a>
          <span className={styles.project}>{project.name}</span>
        </>
      }
      middle={
        <Tabs
          aria-label="View"
          variant="segmented"
          items={VIEWS}
          value={view}
          onValueChange={(id) => {
            if (id === 'map' || id === 'graph' || id === 'sequence' || id === 'code') onView(id);
          }}
        />
      }
      end={
        <>
          {runButton}
          <SearchTrigger
            onPress={onSearch}
            shortcutLabel={isMac() ? '⌘K' : 'Ctrl K'}
            keyShortcuts={isMac() ? 'Meta+K' : 'Control+K'}
          />
          {workspace !== undefined && <WorkspacePopover control={workspace} fetcher={fetcher} />}
          <RailButton
            label="Right panel"
            icon={<PanelRight size={18} />}
            active={shell.isOpen('right')}
            onClick={() => {
              shell.toggle('right');
            }}
          />
          <RailButton
            label={shell.fullScreen ? 'Leave full screen' : 'Full-screen canvas'}
            icon={shell.fullScreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
            active={shell.fullScreen}
            onClick={shell.toggleFullScreen}
          />
        </>
      }
    />
  );
}

/** Only the tools that work now; the rest of Figma 06's rail arrives with their phases. Entry points and Files
 * share the left panel: a tool's button shows it there, or closes the panel if it's already showing. */
function ProjectRail({
  leftTool,
  onLeftTool,
}: {
  readonly leftTool: LeftTool;
  readonly onLeftTool: (tool: LeftTool) => void;
}) {
  const shell = useShell();
  const leftButton = (tool: LeftTool) => () => {
    if (leftTool === tool) {
      shell.toggle('left');
    } else {
      onLeftTool(tool);
      shell.setOpen('left', true);
    }
  };
  return (
    <Rail>
      <RailButton
        label="Entry points"
        icon={<Target size={18} />}
        active={leftTool === 'entry-points' && shell.isOpen('left')}
        onClick={leftButton('entry-points')}
      />
      <RailButton
        label="Files"
        icon={<FileText size={18} />}
        active={leftTool === 'files' && shell.isOpen('left')}
        onClick={leftButton('files')}
      />
      <RailButton
        label="Terminal"
        icon={<SquareTerminal size={18} />}
        active={shell.isOpen('dock')}
        onClick={() => {
          shell.toggle('dock');
        }}
      />
    </Rail>
  );
}

function ProjectReviewBar() {
  const shell = useShell();
  return (
    <ReviewBar
      summary={EMPTY.review}
      actions={
        <Button
          kind="ghost"
          size="sm"
          aria-expanded={shell.reviewOpen}
          onClick={shell.toggleReview}
        >
          {shell.reviewOpen ? 'Hide review' : 'Show review'}
        </Button>
      }
    />
  );
}

type DockTab = 'run' | 'terminal';
const DOCK_TABS = [
  { id: 'run', label: 'Run' },
  { id: 'terminal', label: 'Terminal' },
] as const;

/** Run, inside the shell: it opens the dock on the Run tab, where the variables to fill in and the output are. */
function DesktopRunButton({
  run,
  onShowRun,
}: {
  readonly run: RunControl;
  readonly onShowRun: () => void;
}) {
  const shell = useShell();
  return (
    <RunButton
      run={run}
      onNeedsPanel={() => {
        onShowRun();
        shell.setOpen('dock', true);
      }}
    />
  );
}

/** The desktop app's dock (phase 3): the project's processes, and a terminal in its folder. */
function DesktopDock({
  project,
  run,
  tab,
  onTab,
}: {
  readonly project: Project;
  readonly run: RunControl;
  readonly tab: DockTab;
  readonly onTab: (tab: DockTab) => void;
}) {
  return (
    <Tabs
      aria-label="Dock"
      className={styles.dock ?? ''}
      items={DOCK_TABS}
      value={tab}
      onValueChange={(id) => {
        if (id === 'run' || id === 'terminal') onTab(id);
      }}
      renderPanel={(id) =>
        id === 'run' ? (
          <Suspense fallback={<p className={styles.empty}>Loading…</p>}>
            <RunPanel
              run={run}
              onRun={(options) => {
                run.runMain(options);
              }}
            />
          </Suspense>
        ) : (
          <Suspense fallback={<p className={styles.empty}>Loading the terminal…</p>}>
            <WorkspaceTerminal projectId={project.id} projectName={project.name} />
          </Suspense>
        )
      }
    />
  );
}

function Dock({ project, running }: { readonly project: Project; readonly running?: boolean }) {
  if (running === undefined) return <p className={styles.empty}>{EMPTY.terminalUnavailable}</p>;
  if (!running) return <p className={styles.empty}>{EMPTY.terminalClosed}</p>;
  return (
    <Suspense fallback={<p className={styles.empty}>Loading the terminal…</p>}>
      <WorkspaceTerminal projectId={project.id} projectName={project.name} />
    </Suspense>
  );
}

/**
 * The flow opened (phase 7), laid out by ELK; before one is opened, the Labs stress test's labelled examples, or how
 * to open one.
 */
function ProjectCanvas({
  index,
  flow,
  filterWeak,
  onToggleFilterWeak,
  onToggleGroup,
  onSelectNode,
  onOpenNode,
}: {
  readonly index: ReactNode;
  readonly flow: FlowState;
  readonly filterWeak: boolean;
  readonly onToggleFilterWeak: () => void;
  readonly onToggleGroup: (id: string) => void;
  readonly onSelectNode: (node: CanvasNode | null) => void;
  readonly onOpenNode: (node: CanvasNode) => void;
}) {
  const stressTest = useLabs().isOn('canvas-stress-test');
  const examples = useMemo(() => (stressTest ? exampleGraph() : undefined), [stressTest]);
  const laid = flow.kind === 'ready' ? flow.laid : null;
  const nodes = useMemo<readonly CanvasNode[]>(
    () => (laid === null ? (examples?.nodes ?? []) : laid.nodes),
    [laid, examples],
  );
  // The completeness pill pressed: weak edges stand out, the rest recede (drawn so, not laid out again).
  const edges = useMemo<readonly CanvasEdge[]>(
    () =>
      laid === null
        ? (examples?.edges ?? [])
        : filterWeak
          ? laid.edges.map((edge) => ({
              ...edge,
              data: { ...edge.data, highlighted: edge.data.weak },
            }))
          : laid.edges,
    [laid, examples, filterWeak],
  );
  const said =
    flow.kind === 'loading'
      ? 'Building the flow…'
      : flow.kind === 'problem'
        ? flow.message
        : flow.kind === 'ready' && flow.result.flow === null
          ? (flow.result.message ?? 'There’s no flow to show from there.')
          : EMPTY.canvas;
  return (
    <FlowCanvas
      nodes={nodes}
      edges={edges}
      empty={
        <p className={styles.empty} role="status">
          {said}
        </p>
      }
      status={
        <>
          {index}
          {flow.kind === 'ready' && (
            <FlowStatus
              result={flow.result}
              filterWeak={filterWeak}
              onToggleFilterWeak={onToggleFilterWeak}
            />
          )}
        </>
      }
      onSelectNode={onSelectNode}
      onOpenNode={onOpenNode}
      onToggleGroup={onToggleGroup}
      {...(laid !== null && flow.kind === 'ready' && flow.result.flow !== null
        ? { focus: flow.result.flow.root }
        : {})}
      {...(examples === undefined || laid !== null ? {} : { banner: EXAMPLE_BANNER })}
    />
  );
}
