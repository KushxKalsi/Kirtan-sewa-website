const PAUSE_MARK = /([^\s.,;]+)([.,;])(?=\s|$|\p{Script=Gurmukhi})|(^|\s)\.([^\s.,;]+)(?=\s|$)/gu;
const PAUSE_TYPES = { ',': 'comma', '.': 'period', ';': 'semicolon' };
const GURMUKHI_CHARACTER = /\p{Script=Gurmukhi}/u;

export default function GurbaniText({ text }) {
  if (!text || !/[.,;]/u.test(text)) return text;

  const parts = [];
  let end = 0;
  for (const match of text.matchAll(PAUSE_MARK)) {
    const [token, wordBefore, punctuation, space, wordAfter] = match;
    const pause = PAUSE_TYPES[punctuation ?? '.'];
    parts.push(
      text.slice(end, match.index),
      space,
      <mark className="gurbani-pause-word" data-pause={pause} key={match.index}>{wordBefore ?? wordAfter}</mark>,
    );
    end = match.index + token.length;
    if (punctuation && GURMUKHI_CHARACTER.test(text.charAt(end))) parts.push(' ');
  }
  return parts.length ? [...parts, text.slice(end)] : text;
}
