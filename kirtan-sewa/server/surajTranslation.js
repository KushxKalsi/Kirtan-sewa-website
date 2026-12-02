import { readFileSync } from 'node:fs';
import { SURAJ_PARKASH_VOLUMES } from '../shared/surajParkash.js';
import { gurbaniDraftRequest, gurbaniTranslationDraft } from './gurbaniTranslation.js';

const opening = JSON.parse(readFileSync(new URL('./gurbani-data/suraj-opening-translation.json', import.meta.url), 'utf8'));
const englishEdition = JSON.parse(readFileSync(new URL('./gurbani-data/suraj-english-edition.json', import.meta.url), 'utf8'));

export function surajPublishedTranslation(volume, chapter, language) {
  if (language === 'en') {
    const edition = englishEdition[volume]?.find(([first, last]) => first <= chapter && chapter <= last);
    return {
      url: edition?.[2] || 'https://gurupurshotam.com/history-of-the-gurus/',
      label: 'English edition by Jaswinder Singh Sehmbi',
    };
  }
  const raas = Number(/^raas-(\d+)$/.exec(volume)?.[1]);
  if (raas === 1 || (raas >= 4 && raas <= 9)) {
    return {
      url: `https://sikhitihas.org/granths/suraj-granth/raas-${raas}/ansu-${String(chapter).padStart(2, '0')}/`,
      label: raas === 1 ? 'Bhai Vir Singh’s Punjabi notes on Sikhitihas' : 'Punjabi meanings on Sikhitihas',
    };
  }
  // SearchGurbani numbers the Raas, Rut and Ayan from 1 after the two Nanak Parkash volumes.
  const index = SURAJ_PARKASH_VOLUMES.findIndex(({ id }) => id === volume);
  const url = index < 2
    ? 'https://www.searchgurbani.com/sri-nanak-prakash'
    : `https://www.searchgurbani.com/sri-gur-pratap-suraj-granth/chapters/${index - 1}/Sri-Gur-Pratap-Suraj-${SURAJ_PARKASH_VOLUMES[index].title.replaceAll(' ', '-')}`;
  return {
    url,
    label: 'Punjabi commentary on SearchGurbani',
  };
}

export function surajDraftRequest({ volume, panna, language, lines }) {
  const entries = volume === 'raas-1' ? opening[panna]?.[language] : undefined;
  return gurbaniDraftRequest({
    edition: `suraj-translation-v1-${volume}`, work: "Kavi Santokh Singh's Suraj Parkash Granth",
    panna, language, lines, opening: entries, openingKind: 'reading',
  });
}

export function surajTranslation({ create, ...page }) {
  return gurbaniTranslationDraft(surajDraftRequest(page), create);
}
