// Map data from this computer's disk (what the pipeline wrote to data/build).
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA = process.env.LAKES_DATA ?? resolve(dirname(fileURLToPath(import.meta.url)), '../data/build');
const AREA = process.env.LAKES_AREA ?? 'lakes';

export async function fromDisk() {
  const [lkp, places, walks] = await Promise.all([
    readFile(resolve(DATA, `paths-${AREA}.lkp`)),
    readFile(resolve(DATA, `places-${AREA}.json`), 'utf8'),
    readFile(resolve(DATA, `walks-${AREA}.json`), 'utf8').catch(() => '[]'),
  ]);
  return { paths: new Blob([lkp]), places: JSON.parse(places), walks: JSON.parse(walks) };
}
