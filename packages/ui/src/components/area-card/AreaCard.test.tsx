import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AreaCard } from './AreaCard';

afterEach(cleanup);

const sections = [
  { label: 'Screens', count: 7, names: ['/polls', '/poll/:id'] },
  { label: 'API endpoints', count: 2, names: ['query polls.get', 'mutation polls.make'] },
  { label: 'Jobs', count: 0, names: [] },
  { label: 'Elements', count: 40, names: [] },
];

describe('AreaCard', () => {
  it('names the area, says how many entry points and where it was found, in words', () => {
    render(<AreaCard name="polls" size={49} why="Found from /polls, polls" sections={sections} />);
    const card = screen.getByRole('region', { name: 'polls' });
    expect(within(card).getByRole('heading', { name: 'polls' })).toBeTruthy();
    expect(within(card).getByText('49 entry points')).toBeTruthy();
    expect(within(card).getByText('Found in the code · Found from /polls, polls')).toBeTruthy();
    expect(within(card).queryByText(/Found as/)).toBeNull();
  });

  it('lists each kind with its first names and how many more, leaving out empty kinds', () => {
    render(<AreaCard name="polls" size={49} why="x" sections={sections} />);
    expect(screen.getByText('Screens').textContent).toBe('Screens 7');
    expect(screen.getByText('/poll/:id')).toBeTruthy();
    expect(screen.getByText('and 5 more')).toBeTruthy();
    expect(screen.queryByText(/^Jobs/)).toBeNull();
    expect(screen.getByText('Elements').textContent).toBe('Elements 40');
    expect(screen.getByText('and 40 more')).toBeTruthy();
  });

  it('keeps the name found in the code beside the user’s, and says what was merged in', () => {
    render(
      <AreaCard
        name="Scheduling"
        foundName="polls"
        size={1}
        why="x"
        sections={[]}
        includes={['login', 'billing']}
      />,
    );
    expect(screen.getByText('Found as polls')).toBeTruthy();
    expect(screen.getByText('Includes login, billing')).toBeTruthy();
    expect(screen.getByText('1 entry point')).toBeTruthy();
  });
});
