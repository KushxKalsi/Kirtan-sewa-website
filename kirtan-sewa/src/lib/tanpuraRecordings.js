// Measured fundamental frequencies of individual acoustic plucks. Use the nearest recorded register
// before retuning so the string's jawari and attack stay close to the original instrument.
const BANKS = [
  { register: 'deep', sa: 138.7, notes: { pa: 103.668, ma: 92.500, 'sa-a': 138.710, 'sa-b': 138.626, low: 69.617 } },
  { register: 'mid', sa: 235.6, notes: { pa: 176.907, ma: 156.635, 'sa-a': 235.571, 'sa-b': 235.587, low: 117.957 } },
  { register: 'high', sa: 274.8, notes: { pa: 206.287, 'sa-a': 274.653, 'sa-b': 274.870, low: 138.113 } },
];

export function sampleFor(sa, note) {
  const bank = BANKS.reduce((closest, candidate) => {
    if (!candidate.notes[note]) return closest;
    return !closest || Math.abs(Math.log(sa / candidate.sa)) < Math.abs(Math.log(sa / closest.sa)) ? candidate : closest;
  }, null);
  return { url: `/tanpura/plucks/${bank.register}-${note}.mp3`, frequency: bank.notes[note] };
}

export const RECORDING_CREDIT = {
  author: 'Sankalp Gulati (sankalp)',
  // Deep: Acoustic Tanpura 4 and 5. Mid: 10 and 12. High: 2.
  recordingsUrl: 'https://freesound.org/people/sankalp/packs/9571/',
  licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
};
