export const GURBANI_BOOKS = {
  sggs: { title: 'Sri Guru Granth Sahib Ji', gurmukhi: 'ਸ੍ਰੀ ਗੁਰੂ ਗ੍ਰੰਥ ਸਾਹਿਬ ਜੀ', pageLabel: 'Ang', lastAng: 1430, route: 'ang' },
  dasam: { title: 'Sri Dasam Granth', gurmukhi: 'ਸ੍ਰੀ ਦਸਮ ਗ੍ਰੰਥ', pageLabel: 'Panna', lastAng: 1428, route: 'dasam' },
};

export const VAARAN_BOOK = {
  title: 'Vaaran Bhai Gurdas Ji',
  gurmukhi: 'ਵਾਰਾਂ ਭਾਈ ਗੁਰਦਾਸ ਜੀ',
  pageLabel: 'Vaar',
  languages: ['pa', 'en', 'roman', 'deva', 'shah'],
};
export const GURBANI_SHABAD_BOOKS = { ...GURBANI_BOOKS, vaaran: VAARAN_BOOK };

export const GURBANI_READING_BOOKS = {
  ...GURBANI_BOOKS,
  sarbloh: {
    title: 'Sri Sarab Loh Granth',
    gurmukhi: 'ਸ੍ਰੀ ਸਰਬਲੋਹ ਗ੍ਰੰਥ',
    pageLabel: 'Panna',
    lastAng: 357,
    route: 'sarbloh',
    source: 'https://archive.org/details/sarbloh_critical_edition',
  },
};

export const GURBANI_DISPLAY = {
  pa: { label: 'ਪੰਜਾਬੀ', name: 'Punjabi', lang: 'pa-Guru', translation: true },
  en: { label: 'English', name: 'English', lang: 'en', translation: true },
  es: { label: 'Español', name: 'Spanish', lang: 'es', translation: true },
  roman: { label: 'Roman', name: 'Roman', lang: 'pa-Latn' },
  deva: { label: 'देवनागरी', name: 'Devanagari', lang: 'pa-Deva' },
  shah: { label: 'شاہ مکھی', name: 'Shahmukhi', lang: 'pa-Arab', rtl: true },
};
export const GURBANI_DISPLAY_LIMIT = 2200;
export const SARBLOH_TRANSLATION_LANGUAGES = ['pa', 'en', 'es'];
export const SARBLOH_TRANSLITERATION_SCRIPTS = ['roman', 'deva', 'shah'];

export const ASA_DI_VAAR_PAATH_ID = 13;
export const VAARAN_PAATH_ID_OFFSET = 100;
export const VAARAN_COUNT = 40;

export function isVaaranPaath(id) {
  return Number.isInteger(id) && id > VAARAN_PAATH_ID_OFFSET && id <= VAARAN_PAATH_ID_OFFSET + VAARAN_COUNT;
}

export function isGurbaniShabadBook(book) {
  return typeof book === 'string' && Object.hasOwn(GURBANI_SHABAD_BOOKS, book);
}

export function isGurbaniReadingPage(book, ang) {
  return typeof book === 'string' && Object.hasOwn(GURBANI_READING_BOOKS, book)
    && Number.isInteger(ang) && ang >= 1 && ang <= GURBANI_READING_BOOKS[book].lastAng;
}

export function isGurbaniShabadLine(book, shabadId, lineId) {
  return isGurbaniShabadBook(book)
    && typeof shabadId === 'string' && /^[a-z0-9]{3}$/i.test(shabadId)
    && typeof lineId === 'string' && /^[a-z0-9]{4}$/i.test(lineId);
}

export function gurbaniAngPath(book, ang) {
  return `/gurbani/read/${GURBANI_READING_BOOKS[book].route}/${ang}`;
}
