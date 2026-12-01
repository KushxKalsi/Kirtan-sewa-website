const recordings = [
  { id: 'pa-csharp', tuning: 'Pa', sa: 'C♯3', hz: 138.7, sourceId: 153263 },
  { id: 'ma-csharp', tuning: 'Ma', sa: 'C♯3', hz: 138.7, sourceId: 153265 },
  { id: 'pa-bflat', tuning: 'Pa', sa: 'B♭3', hz: 235.8, sourceId: 155272 },
  { id: 'ma-bflat', tuning: 'Ma', sa: 'B♭3', hz: 235.5, sourceId: 155274 },
];

export const RECORDINGS = Object.fromEntries(recordings.map((recording) => [
  recording.id,
  {
    ...recording,
    file: `/tanpura/recordings/${recording.id}.mp3`,
    sourceUrl: `https://freesound.org/people/sankalp/sounds/${recording.sourceId}/`,
  },
]));

export const RECORDING_CREDIT = {
  author: 'Sankalp Gulati',
  licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
};
