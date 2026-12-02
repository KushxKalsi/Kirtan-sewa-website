export const SA_SCALES = [
  ['c', 'C', 'Safed 1'],
  ['csharp', 'C♯', 'Kali 1'],
  ['d', 'D', 'Safed 2'],
  ['dsharp', 'D♯', 'Kali 2'],
  ['e', 'E', 'Safed 3'],
  ['f', 'F', 'Safed 4'],
  ['fsharp', 'F♯', 'Kali 3'],
  ['g', 'G', 'Safed 5'],
  ['gsharp', 'G♯', 'Kali 4'],
  ['a', 'A', 'Safed 6'],
  ['bflat', 'B♭', 'Kali 5'],
  ['b', 'B', 'Safed 7'],
].map(([slug, note, harmonium], scale) => ({
  slug,
  note,
  harmonium,
  hz: 440 * 2 ** ((scale - 21) / 12),
}));

export const TUNINGS = { pa: 'Pa', ma: 'Ma' };
export const RECORDING_SETS = { youtube: 'YouTube loops', live: 'Live takes' };

const YOUTUBE_LICENCE = 'https://www.youtube.com/t/creative_commons';

// Video ID and measured Sa of each excerpt, used for small pitch corrections.
const youtubeRecordings = {
  pa: {
    c: ['OIuduQ1e5AM', 129.98],
    csharp: ['ilmHxkiKCDE', 137.59],
    d: ['c7A9SrZavSo', 145.82],
    dsharp: ['a9Mi_Qc3bCQ', 154.8],
    e: ['oh05ytCOer0', 163.91],
    f: ['KRsc-VHG2zw', 173.66],
    fsharp: ['2Ant5KJJEfo', 184.04],
    g: ['z55MgwsyXxI', 194.98],
    gsharp: ['oOhF0MbqyCM', 206.81],
    a: ['rq_K3Bv4ZwA', 218.29],
    bflat: ['aR5HFqhMRUk', 231.94],
    b: ['4ceXi79m3L4', 245.8],
  },
  ma: {
    c: ['Wc6Nu2oYpbw', 130.32],
    csharp: ['Z28CKrP7JM0', 138.11],
    d: ['JPehsx0RSus', 146.24],
    dsharp: ['-jSlnwMPVBk', 155.03],
    e: ['rfMCp2xZdIc', 164.24],
    f: ['Id2TMEsnID8', 173.66],
    fsharp: ['Y8QpueL9_fk', 184.25],
    g: ['FnGeBMa5hCs', 195.66],
    gsharp: ['EzpMh4dxREw', 207.35],
    a: ['XlNY5HEODwQ', 219.68],
    bflat: ['uniQ692qta0', 232.81],
    b: ['bjeaEWE9ysk', 246.59],
  },
};

const gulati = {
  user: 'sankalp',
  author: 'Sankalp Gulati',
  licence: 'CC BY 4.0',
  licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
};

const liveRecordings = {
  pa: [
    { id: 'pa-csharp', hz: 138.83, sourceId: 153263, ...gulati },
    {
      id: 'pa-e', hz: 162, user: 'iluppai', sourceId: 148850, author: 'iluppai',
      licence: 'CC0', licenceUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    },
    {
      id: 'pa-fsharp', hz: 186.47, title: 'tamboora', author: 'thefootagebox',
      sourceUrl: 'https://www.youtube.com/watch?v=vsWnHzLze6M',
      licence: 'CC BY', licenceUrl: YOUTUBE_LICENCE,
    },
    { id: 'pa-bflat', hz: 235.64, sourceId: 155272, ...gulati },
  ],
  ma: [
    { id: 'ma-csharp', hz: 138.89, sourceId: 153265, ...gulati },
    { id: 'ma-bflat', hz: 235.56, sourceId: 155274, ...gulati },
  ],
};

export function recordingFor({ scale, tuning, recordingSet = 'youtube' }) {
  const { hz, note, slug } = SA_SCALES[scale];
  if (recordingSet === 'youtube') {
    const [videoId, recordedHz] = youtubeRecordings[tuning][slug];
    return {
      id: `youtube-${tuning}-${slug}`,
      file: `/tanpura/recordings/youtube/${tuning}-${slug}.mp3`,
      title: `Tanpura · ${note} · Sa–${TUNINGS[tuning]}`,
      author: 'FREE LOOPS',
      sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
      licence: 'CC BY',
      licenceUrl: YOUTUBE_LICENCE,
      rate: hz / recordedHz,
    };
  }

  const distance = (take) => Math.abs(Math.log2(hz / take.hz));
  const take = liveRecordings[tuning].reduce((nearest, candidate) =>
    distance(candidate) < distance(nearest) ? candidate : nearest,
  );
  return {
    ...take,
    file: `/tanpura/recordings/${take.id}.mp3`,
    sourceUrl: take.sourceUrl ?? `https://freesound.org/people/${take.user}/sounds/${take.sourceId}/`,
    rate: hz / take.hz,
  };
}
