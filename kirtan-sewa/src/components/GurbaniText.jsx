const PAUSE_MARK = /([^\s.,;]+)([.,;])(?=\s|$|\p{Script=Gurmukhi})|(^|\s)\.([^\s.,;]+)(?=\s|$)/gu;
const DANDA_MARK = /([^\s.,;।॥]+)(\s*)([।॥])/;
const PAUSE_AND_DANDA_MARK = new RegExp(`${PAUSE_MARK.source}|${DANDA_MARK.source}`, 'gu');
const PAUSE_TYPES = { ',': 'comma', '.': 'period', ';': 'semicolon', '।': 'period', '॥': 'semicolon' };
const GURMUKHI_CHARACTER = /\p{Script=Gurmukhi}/u;

export default function GurbaniText({ text, dandaPauses = false }) {
  if (!text || !(dandaPauses ? /[.,;।॥]/u : /[.,;]/u).test(text)) return text;

  const parts = [];
  let end = 0;
  for (const match of text.matchAll(dandaPauses ? PAUSE_AND_DANDA_MARK : PAUSE_MARK)) {
    const [token, wordBefore, punctuation, space, wordAfter, dandaWord, dandaSpace, danda] = match;
    if (danda && !/[ਅ-ੜ]/u.test(dandaWord)) continue;
    const pause = PAUSE_TYPES[danda ?? punctuation ?? '.'];
    parts.push(
      text.slice(end, match.index),
      space,
      <mark className="gurbani-pause-word" data-pause={pause} key={match.index}>{dandaWord ?? wordBefore ?? wordAfter}</mark>,
      dandaSpace,
      danda,
    );
    end = match.index + token.length;
    if (punctuation && GURMUKHI_CHARACTER.test(text.charAt(end))) parts.push(' ');
  }
  return parts.length ? [...parts, text.slice(end)] : text;
}
