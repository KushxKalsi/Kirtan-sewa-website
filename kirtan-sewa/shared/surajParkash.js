export const SURAJ_TRANSLATION_LANGUAGES = ['pa', 'en'];

export const SURAJ_PARKASH_VOLUMES = [
  { id: 'purbaradh', title: 'Sri Nanak Parkash · Purbaradh' },
  { id: 'uttararadh', title: 'Sri Nanak Parkash · Uttararadh' },
  ...[['Raas', 12], ['Rut', 6], ['Ayan', 2]].flatMap(([title, count]) =>
    Array.from({ length: count }, (_, index) => ({
      id: `${title.toLowerCase()}-${index + 1}`,
      title: `${title} ${index + 1}`,
    }))),
];

export function surajParkashPath(volume, panna = 1) {
  return `/gurbani/read/suraj-parkash/${volume}/${panna}`;
}
