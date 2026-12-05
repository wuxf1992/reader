import { cp, mkdir } from 'node:fs/promises';
const target = new URL('../dist/tv/vendor/', import.meta.url);
await mkdir(target, { recursive: true });
await cp(new URL('../src/tv/vendor/', import.meta.url), target, { recursive: true });
