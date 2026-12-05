import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { createLiveHls } from '../src/sources/live-hls.ts';

const hasFfmpeg = spawnSync(process.env.MEDIA_FFMPEG_PATH || 'ffmpeg', ['-version']).status === 0;

test('live remuxers cap concurrency, stop on revocation, and release capacity', { skip: !hasFfmpeg }, async () => {
  const controller = new AbortController();
  const inputs = Array.from({ length: 4 }, () => new PassThrough());
  const jobs = await Promise.all(inputs.map((input) => createLiveHls(input, 'mpegts', controller.signal)));
  try {
    const extra = new PassThrough();
    await assert.rejects(createLiveHls(extra, 'mpegts', controller.signal), { code: 'RELAY_BUSY' });
    assert.equal(extra.destroyed, true);
    controller.abort();
    await Promise.all(jobs.map((job) => job.stop()));
    assert.ok(inputs.every((input) => input.destroyed));
    await assert.rejects(jobs[0]!.read('index.m3u8'));
    const replacement = await createLiveHls(new PassThrough(), 'flv', new AbortController().signal);
    await replacement.stop();
    await replacement.stop();
  } finally {
    controller.abort();
    await Promise.all(jobs.map((job) => job.stop()));
  }
});

test('missing FFmpeg fails promptly and closes its input', async () => {
  const previous = process.env.MEDIA_FFMPEG_PATH;
  const input = new PassThrough();
  process.env.MEDIA_FFMPEG_PATH = '/missing-reader-ffmpeg';
  const job = await createLiveHls(input, 'mpegts', new AbortController().signal);
  try {
    await assert.rejects(job.read('index.m3u8'));
    assert.equal(input.destroyed, true);
  } finally {
    await job.stop();
    if (previous === undefined) delete process.env.MEDIA_FFMPEG_PATH;
    else process.env.MEDIA_FFMPEG_PATH = previous;
  }
});
