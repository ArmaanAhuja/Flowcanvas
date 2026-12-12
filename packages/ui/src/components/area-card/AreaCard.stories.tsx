import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button } from '../button/Button';
import { AreaCard } from './AreaCard';

// Real-looking content: Rallly's polls area as the engine finds it at the corpus pin.
const meta = {
  title: 'Components/AreaCard',
  component: AreaCard,
  args: {
    name: 'polls',
    size: 250,
    why: 'Found from /polls, /poll, /private and 19 more',
    sections: [
      {
        label: 'Screens',
        count: 10,
        names: [
          '/:locale/poll/:urlId',
          '/:locale/poll/:urlId/edit',
          '/:locale/polls',
          '/:locale/polls/:pollId',
          '/:locale/polls/:pollId/activity',
        ],
      },
      {
        label: 'API endpoints',
        count: 55,
        names: [
          'DELETE /api/private/polls/:pollId',
          'GET /api/private/polls',
          'mutation polls.book',
          'mutation polls.close',
          'query polls.get',
        ],
      },
      { label: 'Data', count: 17, names: ['Comment', 'Event', 'Option', 'Participant', 'Poll'] },
      { label: 'Jobs', count: 0, names: [] },
      { label: 'Outside services', count: 2, names: ['email · nodemailer', 'payments · stripe'] },
      { label: 'Elements', count: 185, names: [] },
    ],
    actions: (
      <>
        <Button size="sm">Rename</Button>
        <Button size="sm">Merge</Button>
      </>
    ),
  },
} satisfies Meta<typeof AreaCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Found: Story = {};

export const Renamed: Story = {
  args: { name: 'Scheduling', foundName: 'polls' },
};

export const Merged: Story = {
  args: {
    name: 'settings',
    size: 229,
    includes: ['login'],
    why: 'Found from /settings, billing, calendars and 13 more',
  },
};

export const Scripts: Story = {
  args: {
    name: 'Scripts',
    size: 92,
    why: 'The commands in package.json files',
    sections: [
      {
        label: 'Scripts',
        count: 92,
        names: [
          '@rallly/billing: checkout-expiry',
          '@rallly/web: build',
          '@rallly/web: dev',
          'build',
          'dev',
        ],
      },
    ],
  },
};
