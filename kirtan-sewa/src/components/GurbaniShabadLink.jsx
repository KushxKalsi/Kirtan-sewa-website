import { Link } from 'react-router-dom';
import { GURBANI_SHABAD_BOOKS, isGurbaniShabadBook } from '../../shared/gurbani';
import { GurbaniReadingExtras } from './GurbaniDisplay';
import GurbaniText from './GurbaniText';

export default function GurbaniShabadLink({ line, context, onClick, previewScript }) {
  const book = isGurbaniShabadBook(line.book) ? line.book : 'sggs';
  const { title, pageLabel } = GURBANI_SHABAD_BOOKS[book];
  const source = book === 'dasam' && previewScript ? 'Dasam' : title;
  const search = new URLSearchParams(context);
  search.set('line', line.id);
  if (book !== 'sggs') search.set('book', book);
  return (
    <Link className="gurbani-result" to={`/gurbani/shabad/${line.shabadId}?${search}`} onClick={onClick}>
      <span className="gurbani-result-ang">
        {book !== 'sggs' && `${source} · `}{pageLabel} {line.ang}
      </span>
      {previewScript !== 'roman' && <span lang="pa-Guru" className="gurmukhi gurbani-verse"><GurbaniText text={line.text} /></span>}
      {previewScript !== 'gurmukhi' && <span className="gurbani-roman" lang="pa-Latn"><GurbaniText text={line.roman} /></span>}
      <GurbaniReadingExtras id={line.id} roman={line.roman} romanShown={previewScript !== 'gurmukhi'} />
    </Link>
  );
}
