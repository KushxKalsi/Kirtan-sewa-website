import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { BookOpen, ChevronDown, List } from 'lucide-react';
import { ASA_DI_VAAR_PAATH_ID, GURBANI_READING_BOOKS, GURBANI_DISPLAY, SARBLOH_TRANSLATION_LANGUAGES, SARBLOH_TRANSLITERATION_SCRIPTS, gurbaniAngPath, isGurbaniReadingPage, isVaaranPaath } from '../../shared/gurbani';
import { SURAJ_PARKASH_VOLUMES, SURAJ_TRANSLATION_LANGUAGES, surajParkashPath } from '../../shared/surajParkash';
import { api } from '../lib/api';
import { GurbaniReadingDisplay, GurbaniReadingExtras, useGurbaniLanguages } from '../components/GurbaniDisplay';
import GurbaniText from '../components/GurbaniText';
import Modal from '../components/Modal';
import GurbaniPage from './GurbaniPage';
import { SaveAngButton } from './GurbaniPlaylists';

const READ_BACK = { to: '/gurbani/read', label: 'Back to Read' };
const SURAJ_PARKASH_TITLE = 'Suraj Parkash Granth';
const SURAJ_PARKASH_GURMUKHI = 'ਸ੍ਰੀ ਗੁਰ ਪ੍ਰਤਾਪ ਸੂਰਜ ਗ੍ਰੰਥ';
const SARBLOH_READING_LANGUAGES = [...SARBLOH_TRANSLATION_LANGUAGES, ...SARBLOH_TRANSLITERATION_SCRIPTS];
const VAARAN_TITLE = 'Vaaran Bhai Gurdas Ji';
const VAARAN_GURMUKHI = 'ਵਾਰਾਂ ਭਾਈ ਗੁਰਦਾਸ ਜੀ';
const VAARAN_PATH = '/gurbani/read/paath/vaaran';
const VAARAN_LANGUAGES = ['pa', 'en', 'roman', 'deva', 'shah'];

function useReading(load) {
  const [response, setResponse] = useState(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).then(
      (data) => { if (!controller.signal.aborted) setResponse({ load, data }); },
      (error) => { if (!controller.signal.aborted) setResponse({ load, error: error.message, missing: error.status === 404 }); },
    );
    return () => controller.abort();
  }, [load, attempt]);

  return {
    response: response?.load === load ? response : null,
    retry() {
      setResponse(null);
      setAttempt((count) => count + 1);
    },
  };
}

function ReadingStatus({ response, retry, message }) {
  if (!response) return <p role="status">{message}</p>;
  if (!response.error) return null;
  return <p role="alert">{response.error} {!response.missing && <button className="gurbani-text-button" type="button" onClick={retry}>Try again</button>}</p>;
}

function ReadingLines({ label, lines, lineIds, translations, dandaPauses, availableLanguages }) {
  const { hash, key } = useLocation();
  useEffect(() => {
    if (!/^#gurbani-line-\d+$/.test(hash)) return;
    const frame = requestAnimationFrame(() => {
      const target = document.getElementById(hash.slice(1));
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [hash, key, lines]);

  return (
    <GurbaniReadingDisplay ids={lineIds} availableLanguages={availableLanguages}>
      <article className="gurbani-shabad" aria-label={label}>
        {lines.map((line, index) => (
          <div key={index} id={`gurbani-line-${index}`} tabIndex={-1} className="gurbani-reading-line">
            <p lang="pa-Guru" className="gurmukhi gurbani-verse"><GurbaniText text={line} dandaPauses={dandaPauses} /></p>
            <GurbaniReadingExtras id={lineIds?.[index]}
              translations={translations && Object.fromEntries(Object.entries(translations).map(([language, entries]) => [language, entries[index]]))} />
          </div>
        ))}
      </article>
    </GurbaniReadingDisplay>
  );
}

function ChapterPicker({ chapters, status, pageLabel, label = 'Go to chapter', onSelect }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button type="button" className="btn btn-ghost btn-sm" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <List size={17} aria-hidden="true" /> {label}
      </button>
      <Modal open={open} onClose={close} title={label}>
        {status}
        {chapters && (
          <ul className="gurbani-chapter-list">
            {chapters.map((chapter) => (
              <li key={`${chapter.ang || 0}:${chapter.line}`}>
                <button type="button" className="gurbani-result" onClick={() => { close(); onSelect(chapter); }}>
                  {chapter.gurmukhiTitle ? (
                    <span className="gurmukhi" lang="pa-Guru">
                      <strong>{chapter.gurmukhiTitle}</strong>
                      {chapter.gurmukhi && <> — <GurbaniText text={chapter.gurmukhi} /></>}
                    </span>
                  ) : (
                    <>
                      {chapter.title && <span><GurbaniText text={chapter.title} /></span>}
                      {chapter.gurmukhi && <span className="gurmukhi" lang="pa-Guru"><GurbaniText text={chapter.gurmukhi} /></span>}
                      <span className="gurbani-result-ang">{chapter.ang ? `${pageLabel} ${chapter.ang}` : `Line ${chapter.line + 1}`}</span>
                    </>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Modal>
    </>
  );
}

function chapterHash(line) {
  return `#gurbani-line-${line}`;
}

function paathPath(id) {
  return `/gurbani/read/paath/${id}`;
}

function PaathLink({ to, title, gurmukhi }) {
  return <li><Link to={to} className="gurbani-result">
    <span className="gurmukhi gurbani-verse" lang="pa-Guru">{gurmukhi}</span>
    <span className="gurbani-roman">{title}</span>
  </Link></li>;
}

export function GurbaniRead() {
  const { response, retry } = useReading(api.gurbaniPaaths);
  const paaths = response?.data?.paaths;

  return (
    <GurbaniPage title="Read Gurbani" back={{ to: '/gurbani', label: 'Back to Gurbani' }}>
      <div className="gurbani-books">
        {Object.entries(GURBANI_READING_BOOKS).map(([book, { title, gurmukhi, lastAng, pageLabel }]) => (
          <Link key={book} className="gurbani-read-feature" to={gurbaniAngPath(book, 1)}>
            <BookOpen size={24} aria-hidden="true" />
            <span><strong>{title}</strong><span className="gurmukhi" lang="pa-Guru">{gurmukhi}</span><span>Read all {lastAng.toLocaleString('en-IN')} {pageLabel.toLowerCase()}s</span></span>
          </Link>
        ))}
        <Link className="gurbani-read-feature" to={surajParkashPath('raas-1')}>
          <BookOpen size={24} aria-hidden="true" />
          <span>
            <strong>{SURAJ_PARKASH_TITLE}</strong>
            <span className="gurmukhi" lang="pa-Guru">{SURAJ_PARKASH_GURMUKHI}</span>
            <span>Read all {SURAJ_PARKASH_VOLUMES.length} volumes in Gurmukhi</span>
          </span>
        </Link>
      </div>
      <section className="gurbani-read-library" aria-labelledby="gurbani-paaths-title">
        <h2 id="gurbani-paaths-title">Paaths</h2>
        <ReadingStatus response={response} retry={retry} message="Loading paaths…" />
        {paaths && (
          <ul className="gurbani-paath-list">
            {paaths.some(({ id }) => isVaaranPaath(id)) && <PaathLink to={VAARAN_PATH} title={VAARAN_TITLE} gurmukhi={VAARAN_GURMUKHI} />}
            {paaths.filter(({ id }) => !isVaaranPaath(id)).map(({ id, ...paath }) => (
              <PaathLink key={id} to={paathPath(id)} {...paath} />
            ))}
          </ul>
        )}
      </section>
    </GurbaniPage>
  );
}

export function GurbaniVaaran() {
  const { response, retry } = useReading(api.gurbaniPaaths);
  return <GurbaniPage title={VAARAN_TITLE} gurmukhi={VAARAN_GURMUKHI} back={READ_BACK} availableLanguages={VAARAN_LANGUAGES}>
    <ReadingStatus response={response} retry={retry} message="Loading vaars…" />
    {response?.data && <ul className="gurbani-paath-list">
      {response.data.paaths.filter(({ id }) => isVaaranPaath(id)).map(({ id, ...paath }) => (
        <PaathLink key={id} to={paathPath(id)} {...paath} />
      ))}
    </ul>}
  </GurbaniPage>;
}

export function GurbaniSurajVolume() {
  const { volume, panna = '1' } = useParams();
  const navigate = useNavigate();
  const index = SURAJ_PARKASH_VOLUMES.findIndex(({ id }) => id === volume);
  const selected = SURAJ_PARKASH_VOLUMES[index];
  const load = useCallback((signal) => api.surajPanna(volume, panna, signal), [volume, panna]);
  const loadEdition = useCallback((language, options) => api.surajTranslation(volume, panna, language, options), [volume, panna]);
  const { response, retry } = useReading(load);
  const data = response?.data;
  const previousVolume = SURAJ_PARKASH_VOLUMES[index - 1];
  const nextVolume = SURAJ_PARKASH_VOLUMES[index + 1];
  const previous = data?.panna > 1 ? surajParkashPath(volume, data.panna - 1)
    : previousVolume && surajParkashPath(previousVolume.id, data?.previousVolumeLastPanna);
  const next = data?.panna < data?.lastPanna ? surajParkashPath(volume, data.panna + 1)
    : nextVolume && surajParkashPath(nextVolume.id);

  function jumpToPanna(event) {
    event.preventDefault();
    const chosenPanna = Number(new FormData(event.currentTarget).get('panna'));
    if (Number.isInteger(chosenPanna) && chosenPanna >= 1 && chosenPanna <= data.lastPanna) {
      navigate(surajParkashPath(volume, chosenPanna));
    }
  }

  return (
    <GurbaniPage title={SURAJ_PARKASH_TITLE} gurmukhi={SURAJ_PARKASH_GURMUKHI}
      subtitle={data ? `${selected.title} · Panna ${data.panna} of ${data.lastPanna}` : selected?.title} back={READ_BACK} adjustableText
      availableLanguages={SURAJ_TRANSLATION_LANGUAGES} readingSources={data?.sources}
      credit={<>Original verse by Kavi Santokh Singh from the <a href="https://www.sonapreet.net/library/Suraj%20Parkash%20By%20Santokh%20Singh%20Ji/">Bhai Baljinder Singh editions</a>.
        Panna numbers apply to this reader.</>}>
      <div className="gurbani-reader-actions">
        <div className="gurbani-ang-form">
          <label htmlFor="suraj-volume">Volume</label>
          <span className="gurbani-volume-select">
            <select id="suraj-volume" value={selected?.id ?? ''} onChange={(event) => navigate(surajParkashPath(event.target.value))}>
              {!selected && <option value="" disabled>Choose a volume</option>}
              {SURAJ_PARKASH_VOLUMES.map(({ id, title }) => <option value={id} key={id}>{title}</option>)}
            </select>
            <ChevronDown size={16} aria-hidden="true" />
          </span>
        </div>
        {data && (
          <form className="gurbani-ang-form" onSubmit={jumpToPanna}>
            <label htmlFor="suraj-panna">Go to Panna</label>
            <input key={panna} id="suraj-panna" name="panna" type="number" min="1" max={data.lastPanna} defaultValue={data.panna} required />
            <button type="submit" className="btn btn-primary btn-sm">Go</button>
          </form>
        )}
      </div>
      <ReadingStatus response={response} retry={retry} message="Loading Panna…" />
      {data && (
        <>
          <PageNavigation previous={previous} next={next} pageLabel="Panna" label="Page navigation above reading">
            <ChapterPicker chapters={data.chapters} pageLabel="Panna"
              onSelect={({ ang, line }) => navigate({ pathname: surajParkashPath(volume, ang), hash: chapterHash(line) })} />
          </PageNavigation>
          <PannaReading key={`${volume}:${data.panna}`} label={`${selected.title} · Panna ${data.panna}`} data={data}
            loadEdition={loadEdition} availableLanguages={SURAJ_TRANSLATION_LANGUAGES} />
          <PageNavigation previous={previous} next={next} pageLabel="Panna" label="Page navigation below reading" footer />
        </>
      )}
    </GurbaniPage>
  );
}

function PannaEdition({ loadEdition, language, onEntries }) {
  const [create, setCreate] = useState(false);
  const load = useCallback((signal) => loadEdition(language, { create, signal }), [loadEdition, language, create]);
  const { response, retry } = useReading(load);
  const data = response?.data;
  const { name, translation } = GURBANI_DISPLAY[language];
  const edition = translation ? 'translation' : 'transliteration';

  useEffect(() => {
    if (data?.entries) onEntries(language, data.entries);
  }, [data, language, onEntries]);

  if (data?.entries && !translation) return null;

  return (
    <div className="gurbani-reading-note">
      <ReadingStatus response={response} retry={retry} message={create ? `Preparing ${name} draft…` : `Loading ${name} ${edition}…`} />
      {data?.entries && <span>{name} {data.kind === 'draft' ? 'AI draft translation' : 'translation'} {data.partial ? 'for part of this panna' : 'by stanza'}. </span>}
      {data?.canGenerate && (
        <>
          <button className="btn btn-ghost btn-sm" type="button" onClick={() => { setCreate(true); retry(); }}>
            Generate {name} draft
          </button>{' '}
        </>
      )}
      {data && !data.entries && !data.canGenerate && <span>{name} inline {edition} is unavailable for this panna. </span>}
    </div>
  );
}

function PannaReading({ label, data, loadEdition, availableLanguages, dandaPauses }) {
  const languages = useGurbaniLanguages();
  const [translations, setTranslations] = useState({});
  const addEntries = useCallback((language, entries) => {
    setTranslations((current) => ({ ...current, [language]: entries }));
  }, []);

  return (
    <>
      {availableLanguages.filter((language) => languages.includes(language)).map((language) => (
        <PannaEdition key={language} loadEdition={loadEdition} language={language} onEntries={addEntries} />
      ))}
      <ReadingLines label={label} lines={data.lines} translations={translations} dandaPauses={dandaPauses} />
    </>
  );
}

export function GurbaniPaath() {
  const { id } = useParams();
  const vaaran = isVaaranPaath(Number(id));
  const availableLanguages = vaaran ? VAARAN_LANGUAGES : undefined;
  const navigate = useNavigate();
  const load = useCallback((signal) => api.gurbaniPaath(id, signal), [id]);
  const { response, retry } = useReading(load);
  const paath = response?.data;
  return (
    <GurbaniPage title={paath?.title || 'Paath'} gurmukhi={paath?.gurmukhi} subtitle={vaaran ? VAARAN_TITLE : undefined}
      back={vaaran ? { to: VAARAN_PATH, label: 'Back to Vaaran' } : READ_BACK} adjustableText availableLanguages={availableLanguages}>
      <ReadingStatus response={response} retry={retry} message="Loading paath…" />
      {paath && (
        <>
          <ReadingLines label={paath.title} lines={paath.lines} lineIds={paath.lineIds} availableLanguages={availableLanguages} />
          <div className="gurbani-pagination gurbani-reader-footer">
            {vaaran && isVaaranPaath(paath.id - 1) && <Link className="btn btn-ghost btn-sm" to={paathPath(paath.id - 1)}>Previous vaar</Link>}
            <ChapterPicker chapters={paath.chapters} label={paath.id === ASA_DI_VAAR_PAATH_ID ? 'Go to chakka' : vaaran ? 'Go to pauri' : undefined}
              onSelect={({ line }) => navigate({ hash: chapterHash(line) })} />
            {vaaran && isVaaranPaath(paath.id + 1) && <Link className="btn btn-ghost btn-sm gurbani-next-ang" to={paathPath(paath.id + 1)}>Next vaar</Link>}
          </div>
        </>
      )}
    </GurbaniPage>
  );
}

function PageNavigation({ previous, next, pageLabel, label, footer = false, children }) {
  return (
    <nav className={`gurbani-pagination gurbani-ang-navigation${footer ? ' gurbani-reader-footer' : ''}`} aria-label={label}>
      {previous && <Link className="btn btn-ghost btn-sm" to={previous}>Previous {pageLabel}</Link>}
      {children}
      {next && <Link className="btn btn-ghost btn-sm gurbani-next-ang" to={next}>Next {pageLabel}</Link>}
    </nav>
  );
}

function AngNavigation({ book, ang, ...props }) {
  const { lastAng, pageLabel } = GURBANI_READING_BOOKS[book];
  return <PageNavigation previous={ang > 1 && gurbaniAngPath(book, ang - 1)}
    next={ang < lastAng && gurbaniAngPath(book, ang + 1)} pageLabel={pageLabel} {...props} />;
}

export function GurbaniAng({ book }) {
  const { ang } = useParams();
  const { title, gurmukhi, lastAng, pageLabel, source } = GURBANI_READING_BOOKS[book];
  const sarbloh = book === 'sarbloh';
  const navigate = useNavigate();
  const load = useCallback((signal) => api.gurbaniAng(ang, book, signal), [ang, book]);
  const { response, retry } = useReading(load);
  const data = response?.data;
  const loadSarblohEdition = useCallback((language, options) => GURBANI_DISPLAY[language].translation
    ? api.sarblohTranslation(ang, language, options)
    : api.sarblohTransliteration(ang, language, options.signal), [ang]);
  const loadChapters = useCallback((signal) => api.gurbaniChapters(book, signal), [book]);
  const { response: chapterResponse, retry: retryChapters } = useReading(loadChapters);

  function jumpToAng(event) {
    event.preventDefault();
    const chosenAng = Number(new FormData(event.currentTarget).get('ang'));
    if (isGurbaniReadingPage(book, chosenAng)) navigate(gurbaniAngPath(book, chosenAng));
  }

  return (
    <GurbaniPage title={title} gurmukhi={gurmukhi} subtitle={data && `${pageLabel} ${data.ang} of ${lastAng}`} back={READ_BACK} adjustableText
      availableLanguages={sarbloh ? SARBLOH_READING_LANGUAGES : undefined} readingSources={data?.sources}
      credit={source && <>Gurmukhi text from <a href={source}>Sri Sarbloh Granth Shudh Paath</a>, edited by Jasvant Singh. Panna numbers follow this reader.</>}>
      <form className="gurbani-ang-form" onSubmit={jumpToAng}>
        <label htmlFor="gurbani-ang">Go to {pageLabel}</label>
        <input key={ang} id="gurbani-ang" name="ang" type="number" min="1" max={lastAng} defaultValue={isGurbaniReadingPage(book, Number(ang)) ? ang : 1} required />
        <button type="submit" className="btn btn-primary btn-sm">Go</button>
      </form>
      <ReadingStatus response={response} retry={retry} message={`Loading ${pageLabel}…`} />
      {data && (
        <>
          <AngNavigation book={book} ang={data.ang} label="Page navigation above reading">
            <SaveAngButton book={book} ang={data.ang} />
          </AngNavigation>
          {sarbloh ? (
            <PannaReading key={data.ang} label={`${pageLabel} ${data.ang}`} data={data} loadEdition={loadSarblohEdition}
              availableLanguages={SARBLOH_READING_LANGUAGES} dandaPauses />
          ) : <ReadingLines label={`${pageLabel} ${data.ang}`} lines={data.lines} lineIds={data.lineIds} />}
          <AngNavigation book={book} ang={data.ang} label="Page navigation below reading" footer>
            <ChapterPicker chapters={chapterResponse?.data?.chapters} pageLabel={pageLabel}
              status={<ReadingStatus response={chapterResponse} retry={retryChapters} message="Loading chapters…" />}
              onSelect={({ ang: chapterAng, line }) => navigate({ pathname: gurbaniAngPath(book, chapterAng), hash: chapterHash(line) })} />
          </AngNavigation>
        </>
      )}
    </GurbaniPage>
  );
}
