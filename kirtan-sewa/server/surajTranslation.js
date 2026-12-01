import { readFileSync } from 'node:fs';
import { SURAJ_PARKASH_VOLUMES } from '../shared/surajParkash.js';
import { gurbaniTranslationDraft } from './gurbaniTranslation.js';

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
  if (raas === 1 || (raas >= 4 && raas <= 8)) {
    return {
      url: `https://sikhitihas.org/granths/suraj-granth/raas-${raas}/ansu-${String(chapter).padStart(2, '0')}/`,
      label: 'Bhai Vir Singh’s Punjabi notes on Sikhitihas',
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

export async function surajTranslation({ volume, panna, language, lines, create = false }) {
  if (volume === 'raas-1' && panna === 1) return { entries: opening[language], kind: 'reading' };

  return gurbaniTranslationDraft({
    edition: `suraj-translation-v1-${volume}`, work: "Kavi Santokh Singh's Suraj Parkash Granth",
    panna, language, lines, create,
  });
}
