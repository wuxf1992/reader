import { describe, expect, it } from 'vitest';
import {
  extractResolutionHint,
  formatLatency,
  formatResolution,
  formatSpeed,
  parseLineLabel,
} from '../src/features/video/live-player-helpers.ts';

describe('live-player-helpers', () => {
  it('parses line labels and marks bad lines', () => {
    expect(parseLineLabel('播放', 0)).toEqual({ name: '线路 1', meta: '', bad: false });
    expect(parseLineLabel('联通源 (1080p · 标错)', 1)).toEqual({
      name: '联通源',
      meta: '1080p',
      bad: true,
    });
  });

  it('extracts resolution hints from URLs', () => {
    expect(extractResolutionHint('http://example.com/live/4k.m3u8')).toBe('4K');
    expect(extractResolutionHint('http://example.com/live/1080p.m3u8')).toBe('1080p');
    expect(extractResolutionHint('http://example.com/live/hd_stream.m3u8')).toBe('高清');
    expect(extractResolutionHint('http://example.com/live/plain.m3u8')).toBe('');
  });

  it('formats speed, resolution, and latency badges', () => {
    expect(formatSpeed(2 * 1024 * 1024)).toBe('2.0 MB/s');
    expect(formatSpeed(512 * 1024)).toBe('512 KB/s');
    expect(formatResolution(1920, 1080)).toBe('1080p');
    expect(formatResolution(1280, 720)).toBe('720p');
    expect(formatLatency({ state: 'ok', ms: 180, at: 0 })).toEqual({ text: '180ms', tone: 'is-fast' });
    expect(formatLatency({ state: 'ok', ms: 1200, at: 0 })).toEqual({ text: '1.2s', tone: 'is-slow' });
    expect(formatLatency({ state: 'timeout', at: 0 })).toEqual({ text: '超时', tone: 'is-slow' });
  });
});
