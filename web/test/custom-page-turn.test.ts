import { expect, it } from 'vitest';
import { PageTurnQueue } from '../src/ui/custom-page-turn.ts';

it('serializes turns and marks only the trailing turn for a progress flush', async () => {
  const queue = new PageTurnQueue();
  const events: string[] = [];
  const first = queue.enqueue(async (_, last) => {
    await Promise.resolve();
    events.push(last() ? 'unexpected' : 'first');
  });
  await queue.enqueue(async (_, last) => {
    if (last()) events.push('last');
  });
  await first;
  expect(events).toEqual(['first', 'last']);
});

it('cancels queued and in-flight turns without blocking a new book', async () => {
  const queue = new PageTurnQueue();
  let release!: () => void;
  const loading = new Promise<void>((done) => {
    release = done;
  });
  const events: string[] = [];
  const first = queue.enqueue(async (current) => {
    events.push('loading');
    await loading;
    if (current()) events.push('stale');
  });
  const queued = queue.enqueue(async () => {
    events.push('queued');
  });
  await Promise.resolve();
  queue.cancel();
  await queue.enqueue(async () => {
    events.push('new');
  });
  release();
  await Promise.all([first, queued]);
  expect(events).toEqual(['loading', 'new']);
});
