import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

const [, , converterPath] = process.argv;
if (!converterPath) {
  throw new Error('Usage: node build-sarbloh-transliterations.mjs /path/to/gurmukhi-utils');
}

const { toEnglish, toHindi, toShahmukhi } = createRequire(import.meta.url)(resolve(converterPath));
const { pages } = JSON.parse(gunzipSync(readFileSync(new URL('./sarbloh.json.gz', import.meta.url))));
const transliterations = pages.map((lines) => ({
  roman: lines.map(toEnglish),
  deva: lines.map(toHindi),
  shah: lines.map(toShahmukhi),
}));
writeFileSync(new URL('./sarbloh-transliterations.json.gz', import.meta.url), gzipSync(JSON.stringify(transliterations)));
