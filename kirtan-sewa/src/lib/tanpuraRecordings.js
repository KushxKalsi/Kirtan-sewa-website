export const SA_SCALES = [
  ['C', 'Safed 1'],
  ['C♯', 'Kali 1'],
  ['D', 'Safed 2'],
  ['D♯', 'Kali 2'],
  ['E', 'Safed 3'],
  ['F', 'Safed 4'],
  ['F♯', 'Kali 3'],
  ['G', 'Safed 5'],
  ['G♯', 'Kali 4'],
  ['A', 'Safed 6'],
  ['B♭', 'Kali 5'],
  ['B', 'Safed 7'],
].map(([note, harmonium], scale) => ({
  note,
  harmonium,
  hz: 440 * 2 ** ((scale - 21) / 12),
}));

export const TUNINGS = { pa: 'Pa', ma: 'Ma' };

const gulati = {
  user: 'sankalp',
  author: 'Sankalp Gulati',
  licence: 'CC BY 4.0',
  licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
};

const recordings = {
  pa: [
    { id: 'pa-csharp', hz: 138.83, sourceId: 153263, ...gulati },
    {
      id: 'pa-e', hz: 162, user: 'iluppai', sourceId: 148850, author: 'iluppai',
      licence: 'CC0', licenceUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    },
    { id: 'pa-bflat', hz: 235.64, sourceId: 155272, ...gulati },
  ],
  ma: [
    { id: 'ma-csharp', hz: 138.89, sourceId: 153265, ...gulati },
    { id: 'ma-bflat', hz: 235.56, sourceId: 155274, ...gulati },
  ],
};

export function recordingFor({ scale, tuning }) {
  const { hz } = SA_SCALES[scale];
  const distance = (take) => Math.abs(Math.log2(hz / take.hz));
  const take = recordings[tuning].reduce((nearest, candidate) =>
    distance(candidate) < distance(nearest) ? candidate : nearest,
  );
  return {
    ...take,
    file: `/tanpura/recordings/${take.id}.mp3`,
    sourceUrl: `https://freesound.org/people/${take.user}/sounds/${take.sourceId}/`,
    rate: hz / take.hz,
  };
}
