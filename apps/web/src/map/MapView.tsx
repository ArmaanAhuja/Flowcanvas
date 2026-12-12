// The app map (build plan v2, phase 5): the project's areas as cards, each listing its screens, API endpoints, data,
// jobs and outside services. The user arranges them (drag a card, or move it from its menu), renames and merges them;
// the arrangement is remembered for the project.
import type { AreaSummary } from '@flowcanvas/engine/protocol';
import type { ArrangedArea } from '@flowcanvas/graph-model';
import {
  AreaCard,
  Button,
  Input,
  Menu,
  MenuButton,
  MenuItem,
  MenuSection,
  MenuTrigger,
  type AreaCardSection,
} from '@flowcanvas/ui';
import { useState, type ReactNode } from 'react';
import { useAppMap, type AppMap } from './useAppMap';
import styles from './MapView.module.css';

/** What a card lists, in the plan's order: screens, API endpoints, data, jobs and outside services. */
export function sectionsOf(parts: readonly AreaSummary[]): AreaCardSection[] {
  const NAMES = 5;
  const sum = (count: (a: AreaSummary) => number) => parts.reduce((n, a) => n + count(a), 0);
  const names = (list: (a: AreaSummary) => readonly string[]) =>
    parts.flatMap(list).slice(0, NAMES);
  return [
    { label: 'Screens', count: sum((a) => a.counts.screen), names: names((a) => a.first.screen) },
    {
      label: 'API endpoints',
      count: sum((a) => a.counts['api-route']),
      names: names((a) => a.first['api-route']),
    },
    {
      label: 'Data',
      count:
        new Set(parts.flatMap((a) => a.tables)).size + sum((a) => a.tableCount - a.tables.length),
      names: [...new Set(parts.flatMap((a) => a.tables))].slice(0, NAMES),
    },
    {
      label: 'Jobs',
      count: sum((a) => a.counts.job + a.counts.cron + a.counts.event),
      names: names((a) => [...a.first.job, ...a.first.cron, ...a.first.event]),
    },
    {
      label: 'Outside services',
      count: new Set(parts.flatMap((a) => a.services.map((s) => `${s.kind} · ${s.library}`))).size,
      names: [
        ...new Set(parts.flatMap((a) => a.services.map((s) => `${s.kind} · ${s.library}`))),
      ].slice(0, NAMES),
    },
    {
      label: 'Scripts',
      count: sum((a) => a.counts['cli-command']),
      names: names((a) => a.first['cli-command']),
    },
    // Elements are many: their count, and the screens list them.
    { label: 'Elements', count: sum((a) => a.counts.element), names: [] },
  ];
}

/** The map for an open project: asks for its areas and arrangement while it's shown. */
export function MapView({
  projectId,
  running,
  fetcher,
  listed,
  status,
}: {
  readonly projectId: string;
  readonly running: boolean;
  readonly fetcher: typeof fetch;
  /** The engine's count of listings: the areas are asked for again when it changes. */
  readonly listed?: number | undefined;
  /** The index chip: where the map's version stands. */
  readonly status?: ReactNode;
}) {
  return <MapCards map={useAppMap(projectId, running, fetcher, listed)} status={status} />;
}

/** The cards, as the user arranged them. */
export function MapCards({ map, status }: { readonly map: AppMap; readonly status?: ReactNode }) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const { cards } = map;
  return (
    <section className={styles.map} aria-label="App map">
      <div className={styles.header}>
        <h2 className={styles.title}>App map</h2>
        <span className={styles.note}>
          {cards.length > 0 && `${String(cards.length)} ${cards.length === 1 ? 'area' : 'areas'}`}
          {map.analysing && ' · Analysing…'}
        </span>
        {status}
      </div>
      {map.saveProblem !== null && (
        <p className={styles.problem} role="alert">
          {map.saveProblem}
        </p>
      )}
      {cards.length === 0 ? (
        <p className={styles.empty}>
          {map.message ??
            (map.status === 'idle' ? 'Open the project to see its map.' : 'Finding the areas…')}
        </p>
      ) : (
        <ol className={styles.cards} aria-label="Areas">
          {cards.map((card, i) => (
            <li
              key={card.id}
              className={styles.item}
              data-dragging={dragging === card.id ? 'true' : undefined}
              draggable={renaming !== card.id}
              onDragStart={(event) => {
                event.dataTransfer.setData('text/plain', card.id);
                event.dataTransfer.effectAllowed = 'move';
                setDragging(card.id);
              }}
              onDragEnd={() => {
                setDragging(null);
              }}
              onDragOver={(event) => {
                if (dragging !== null && dragging !== card.id) event.preventDefault();
              }}
              onDrop={(event) => {
                event.preventDefault();
                const id = event.dataTransfer.getData('text/plain');
                if (id !== '' && id !== card.id) map.move(id, i);
                setDragging(null);
              }}
            >
              <AreaCard
                name={card.name}
                foundName={card.renamed ? card.foundName : null}
                size={card.parts.reduce((n, p) => n + p.size, 0)}
                why={card.parts[0]?.why ?? ''}
                sections={sectionsOf(card.parts)}
                includes={card.parts.slice(1).map((p) => p.name)}
                actions={
                  renaming === card.id ? (
                    <RenameForm
                      card={card}
                      onDone={(name) => {
                        if (name !== null) map.rename(card.id, name);
                        setRenaming(null);
                      }}
                    />
                  ) : (
                    <CardMenu
                      card={card}
                      index={i}
                      cards={cards}
                      onRename={() => {
                        setRenaming(card.id);
                      }}
                      map={map}
                    />
                  )
                }
              />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function RenameForm({
  card,
  onDone,
}: {
  readonly card: ArrangedArea<AreaSummary>;
  readonly onDone: (name: string | null) => void;
}) {
  const [name, setName] = useState(card.name);
  return (
    <form
      className={styles.rename}
      onSubmit={(event) => {
        event.preventDefault();
        onDone(name);
      }}
    >
      <Input
        aria-label={`New name for ${card.name}`}
        value={name}
        maxLength={60}
        autoFocus
        onChange={(event) => {
          setName(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onDone(null);
        }}
      />
      <Button type="submit" kind="primary">
        Save
      </Button>
      <Button
        onClick={() => {
          onDone(null);
        }}
      >
        Cancel
      </Button>
    </form>
  );
}

function CardMenu({
  card,
  index,
  cards,
  onRename,
  map,
}: {
  readonly card: ArrangedArea<AreaSummary>;
  readonly index: number;
  readonly cards: readonly ArrangedArea<AreaSummary>[];
  readonly onRename: () => void;
  readonly map: AppMap;
}) {
  const others = cards.filter((other) => other.id !== card.id);
  return (
    <MenuTrigger>
      <MenuButton aria-label={`Arrange ${card.name}`}>Arrange</MenuButton>
      <Menu
        aria-label={`Arrange ${card.name}`}
        placement="bottom end"
        onAction={(key) => {
          const action = String(key);
          if (action === 'rename') onRename();
          else if (action === 'earlier') map.move(card.id, index - 1);
          else if (action === 'later') map.move(card.id, index + 1);
          else if (action === 'apart') map.setApart(card.id);
          else if (action.startsWith('merge:')) map.merge(card.id, action.slice('merge:'.length));
        }}
      >
        <MenuItem id="rename">Rename…</MenuItem>
        {index > 0 ? <MenuItem id="earlier">Move earlier</MenuItem> : null}
        {index < cards.length - 1 ? <MenuItem id="later">Move later</MenuItem> : null}
        {card.parts.length > 1 ? <MenuItem id="apart">Set merged areas apart</MenuItem> : null}
        {others.length > 0 ? (
          <MenuSection title="Merge into">
            {others.map((other) => (
              <MenuItem key={other.id} id={`merge:${other.id}`}>
                {other.name}
              </MenuItem>
            ))}
          </MenuSection>
        ) : null}
      </Menu>
    </MenuTrigger>
  );
}
