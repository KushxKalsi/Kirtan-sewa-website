import Anthropic from '@anthropic-ai/sdk';
import { GURBANI_READING_BOOKS, SARBLOH_TRANSLATION_LANGUAGES } from '../../shared/gurbani.js';
import { SURAJ_PARKASH_VOLUMES, SURAJ_TRANSLATION_LANGUAGES } from '../../shared/surajParkash.js';
import { initDb, gurbani } from '../db.js';
import { gurbaniDraftParams, isGurbaniDraftComplete, loadGurbaniDraft, parseGurbaniDraft, sarblohDraftRequest, saveGurbaniDraft } from '../gurbaniTranslation.js';
import { surajDraftRequest } from '../surajTranslation.js';

async function* pages(work) {
  if (work === 'sarbloh') {
    for (let panna = 1; panna <= GURBANI_READING_BOOKS.sarbloh.lastAng; panna++) {
      const lines = (await gurbani.ang(panna, 'sarbloh')).map(({ text }) => text);
      for (const language of SARBLOH_TRANSLATION_LANGUAGES) yield sarblohDraftRequest({ panna, language, lines });
    }
    return;
  }

  for (const { id: volume } of SURAJ_PARKASH_VOLUMES) {
    const { lastPanna } = await gurbani.surajPanna(volume, 1);
    for (let panna = 1; panna <= lastPanna; panna++) {
      const { lines } = await gurbani.surajPanna(volume, panna);
      for (const language of SURAJ_TRANSLATION_LANGUAGES) yield surajDraftRequest({ volume, panna, language, lines });
    }
  }
}

async function main([command, work, value]) {
  if (!['sarbloh', 'suraj'].includes(work) || !['status', 'submit', 'import'].includes(command) ||
      (command === 'submit' && value !== undefined && !/^[1-9]\d*$/.test(value)) ||
      (command === 'import' && !value?.startsWith('msgbatch_')) || (command === 'status' && value !== undefined)) {
    throw new Error('Usage: node server/gurbani-data/translate-granths.mjs status|submit|import sarbloh|suraj [submit limit or import batch ID]');
  }

  if (command !== 'status' && !process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is required.');
  await initDb();

  if (command === 'status') {
    const counts = new Map();
    for await (const page of pages(work)) {
      const count = counts.get(page.language) ?? { complete: 0, partial: 0, missing: 0 };
      const draft = await loadGurbaniDraft(page);
      count[draft ? (draft.partial ? 'partial' : 'complete') : 'missing']++;
      counts.set(page.language, count);
    }
    console.table(Object.fromEntries(counts));
    return;
  }

  const batches = new Anthropic({ maxRetries: 0 }).beta.messages.batches;
  if (command === 'submit') {
    const requests = [];
    for await (const page of pages(work)) {
      if ((await loadGurbaniDraft(page))?.partial !== false) {
        requests.push({ custom_id: page.key, params: gurbaniDraftParams(page) });
        if (requests.length >= (value === undefined ? Infinity : Number(value))) break;
      }
    }
    if (!requests.length) { console.log('All pannas have complete drafts.'); return; }
    const batch = await batches.create({ requests });
    console.log(`Submitted ${requests.length} panna translations in ${batch.id}.`);
    return;
  }

  const requests = new Map();
  for await (const page of pages(work)) requests.set(page.key, page);
  let saved = 0;
  let skipped = 0;
  let incomplete = 0;
  for await (const { custom_id: key, result } of await batches.results(value)) {
    const page = requests.get(key);
    if (!page || (await loadGurbaniDraft(page))?.partial === false) {
      skipped++;
      continue;
    }
    if (result.type === 'succeeded') {
      let entries;
      try { entries = parseGurbaniDraft(page, result.message); } catch { /* reported as incomplete below */ }
      if (isGurbaniDraftComplete(page, entries)) {
        await saveGurbaniDraft(page, entries, { batch: true });
        saved++;
        continue;
      }
    }
    incomplete++;
  }
  console.log(`Imported ${saved} complete drafts. Skipped ${skipped}. Incomplete or failed ${incomplete}.`);
  if (incomplete) process.exitCode = 1;
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
process.exit(process.exitCode ?? 0);
