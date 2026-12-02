import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, Loader2, Minus, Play, Plus, Search, Square, Star } from 'lucide-react';
import { Link } from 'react-router-dom';
import { GURBANI_SHABAD_BOOKS, isGurbaniShabadBook } from '../../shared/gurbani';
import { api } from '../lib/api';
import { readStore, writeStore } from '../lib/storage';
import { rememberGurbaniSearch, toggleGurbaniFavourite, useGurbaniLibrary } from '../lib/gurbaniLibrary';
import { DEFAULTS, Tanpura } from '../lib/tanpura';
import { RECORDING_SETS, recordingFor, SA_SCALES, TUNINGS } from '../lib/tanpuraRecordings';
import { registerTanpuraControls, setTanpuraPlayer, stopTanpura, useTanpuraPlayer } from '../lib/tanpuraPlayer';
import { GurbaniLanguageButton, GurbaniLanguageProvider, GurbaniReadingDisplay, GurbaniReadingExtras } from './GurbaniDisplay';
import GurbaniText from './GurbaniText';
import '../styles/gurbani.css';
import '../styles/tanpura.css';

const SETTINGS_KEY = 'sewa.tanpura';
const TEXT_SIZE_KEY = 'sewa.gurbani.textSize'; // shared with the Gurbani pages
const TEXT_SIZES = [100, 115, 130, 145, 160];
const LIVE_MIN_LENGTH = 3;
const SHABAD_PREVIEW_LIMIT = 3;

function savedSettings() {
  const saved = readStore(SETTINGS_KEY, {}) || {};
  const settings = { ...DEFAULTS };
  if (typeof saved.volume === 'number' && saved.volume >= 0 && saved.volume <= 1) settings.volume = saved.volume;
  const previousTake = typeof saved.recording === 'string' && /^(pa|ma)-(csharp|bflat)$/.exec(saved.recording);
  if (previousTake) {
    settings.tuning = previousTake[1];
    settings.scale = previousTake[2] === 'bflat' ? 10 : 1;
  }
  if (Number.isInteger(saved.scale) && saved.scale >= 0 && saved.scale < SA_SCALES.length) settings.scale = saved.scale;
  if (Object.hasOwn(TUNINGS, saved.tuning)) settings.tuning = saved.tuning;
  else if (saved.first === 'ma') settings.tuning = 'ma';
  if (Object.hasOwn(RECORDING_SETS, saved.recordingSet)) settings.recordingSet = saved.recordingSet;
  return settings;
}

function tuningName({ scale, tuning }) {
  return `${TUNINGS[tuning]} · ${SA_SCALES[scale].note}3`;
}

function TanpuraOptions({ label, name, options, selected, onChange }) {
  return (
    <fieldset className="tanpura-choices">
      <legend className="tanpura-label">{label}</legend>
      <div className="tanpura-options">
        {Object.entries(options).map(([id, text]) => (
          <label className="tanpura-choice" key={id}>
            <input type="radio" name={name} value={id} checked={selected === id}
              onChange={() => onChange(id)} />
            <span>{text}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function TanpuraPanel({ settings, change, playing, toggle, busy }) {
  const pitch = SA_SCALES[settings.scale];
  const current = recordingFor(settings);
  return (
    <section className="tanpura-card glass" aria-labelledby="tanpura-title">
      <div className="tanpura-head">
        <div>
          <h2 id="tanpura-title">Classical Tanpura</h2>
          <p className="muted">Recorded Pa and Ma drones for riyaz.</p>
        </div>
        <button type="button" className={`tanpura-play${playing ? ' on' : ''}`} onClick={toggle} disabled={busy} aria-pressed={playing}
          aria-label={playing ? 'Stop tanpura' : 'Play tanpura'} aria-busy={busy}>
          {busy ? <Loader2 size={26} className="spin" /> : playing ? <Square size={24} fill="currentColor" /> : <Play size={28} fill="currentColor" />}
        </button>
      </div>

      <fieldset className="tanpura-choices">
        <legend className="tanpura-label">Sa <span>{pitch.note}3 · {pitch.hz.toFixed(1)} Hz</span></legend>
        <div className="tanpura-scales">
          {SA_SCALES.map(({ note, harmonium }, scale) => (
            <label className="tanpura-choice" key={note}>
              <input type="radio" name="tanpura-scale" value={scale} checked={settings.scale === scale}
                onChange={() => change({ scale })} />
              <span>
                <strong>{note}</strong>
                <small>{harmonium}</small>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <TanpuraOptions label="Tuning" name="tanpura-tuning" options={TUNINGS} selected={settings.tuning}
        onChange={(tuning) => change({ tuning })} />
      <TanpuraOptions label="Recording" name="tanpura-recording-set" options={RECORDING_SETS} selected={settings.recordingSet}
        onChange={(recordingSet) => change({ recordingSet })} />

      <label className="tanpura-volume">
        <span>Volume <em>{Math.round(settings.volume * 100)}%</em></span>
        <input type="range" min="0" max="1" step="0.01" value={settings.volume}
          aria-valuetext={`${Math.round(settings.volume * 100)} percent`}
          onChange={(event) => change({ volume: Number(event.target.value) })} />
      </label>

      <p className="tanpura-credit">
        <a href={current.sourceUrl} target="_blank" rel="noreferrer">
          {current.title ? `“${current.title}” by ${current.author}` : `Recording by ${current.author}`}
        </a>{' · '}
        <a href={current.licenceUrl} target="_blank" rel="noreferrer">{current.licence}</a> · Edited for looping, pitch, and volume.
      </p>
    </section>
  );
}

/* ---------------- Shabad reader ---------------- */

function ShabadList({ lines, onOpen }) {
  const visible = lines.slice(0, SHABAD_PREVIEW_LIMIT);
  return (
    <GurbaniReadingDisplay ids={visible.map(({ id }) => id)} hasRoman>
      <ul className="gurbani-result-list tanpura-results">
        {visible.map((line) => {
          const book = isGurbaniShabadBook(line.book) ? line.book : 'sggs';
          const { title, pageLabel } = GURBANI_SHABAD_BOOKS[book];
          return (
            <li key={line.shabadId + line.id}>
              <button type="button" className="gurbani-result" onClick={() => onOpen(line)}>
                <span className="gurbani-result-ang">{book !== 'sggs' && `${title} · `}{pageLabel} {line.ang}</span>
                <span lang="pa-Guru" className="gurmukhi gurbani-verse"><GurbaniText text={line.text} /></span>
                {line.roman && <span className="gurbani-roman" lang="pa-Latn"><GurbaniText text={line.roman} /></span>}
                <GurbaniReadingExtras id={line.id} roman={line.roman} romanShown />
              </button>
            </li>
          );
        })}
      </ul>
    </GurbaniReadingDisplay>
  );
}

function ShabadSearch({ onOpen }) {
  const { favourites, history } = useGurbaniLibrary();
  const [query, setQuery] = useState('');
  const [response, setResponse] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const typed = query.trim();
  const ready = (typed.match(/[\p{L}\p{M}]/gu)?.length || 0) >= LIVE_MIN_LENGTH;
  const key = `${typed}:${attempt}`;

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.searchGurbani(typed, 1, controller.signal).then(
        (data) => { if (!controller.signal.aborted) setResponse({ key, data }); },
        (error) => { if (!controller.signal.aborted) setResponse({ key, error: error.message }); },
      );
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, ready, typed]);

  const current = response?.key === key ? response : null;
  const results = current?.data?.results;
  const open = (line) => {
    rememberGurbaniSearch(line);
    onOpen(line);
  };

  return (
    <>
      <form className="tanpura-search" role="search" aria-label="Find a shabad" onSubmit={(e) => e.preventDefault()}>
        <Search size={18} aria-hidden="true" />
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} maxLength={160}
          placeholder="ਤੇਰਾ ਕੀਤਾ  ·  tera kita  ·  first letters" aria-label="Search a shabad in Gurmukhi or Romanized Punjabi"
          enterKeyHint="search" autoComplete="off" autoCapitalize="off" spellCheck={false} />
      </form>

      {ready ? (
        <div className="tanpura-found">
          {!current && <p role="status" className="muted">Searching…</p>}
          {current?.error && <p role="alert">{current.error} <button type="button" className="gurbani-text-button" onClick={() => setAttempt((n) => n + 1)}>Try again</button></p>}
          {results?.length === 0 && <p role="status" className="muted">No shabads found for “{typed}”. Try fewer words or a different spelling.</p>}
          {results?.length > 0 && <ShabadList lines={results} onOpen={open} />}
          {results && (results.length > SHABAD_PREVIEW_LIMIT || current.data.hasMore) && (
            <Link className="btn btn-ghost btn-sm tanpura-all-matches"
              to={{ pathname: '/gurbani/search', search: new URLSearchParams({ q: typed }).toString() }}>See all matches</Link>
          )}
        </div>
      ) : (
        <>
          <p className="muted tanpura-hint">Type {LIVE_MIN_LENGTH} letters of any line — in Gurmukhi, Romanized Punjabi, or the first letter of each word.</p>
          {favourites.length > 0 && (
            <div className="tanpura-saved">
              <h4><Star size={15} /> Favourite shabads</h4>
              <ShabadList lines={favourites} onOpen={onOpen} />
            </div>
          )}
          {history.length > 0 && (
            <div className="tanpura-saved">
              <h4><BookOpen size={15} /> Recently opened</h4>
              <ShabadList lines={history} onOpen={onOpen} />
            </div>
          )}
        </>
      )}
    </>
  );
}

function ShabadView({ line, onBack }) {
  const { favourites } = useGurbaniLibrary();
  const [response, setResponse] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const book = isGurbaniShabadBook(line.book) ? line.book : 'sggs';
  const { title, pageLabel, languages } = GURBANI_SHABAD_BOOKS[book];
  const passage = book === 'vaaran' ? 'Pauri' : 'Shabad';
  const saved = favourites.some((x) => x.shabadId === line.shabadId);

  useEffect(() => {
    const controller = new AbortController();
    setResponse(null);
    api.gurbaniShabad(line.shabadId, book, controller.signal).then(
      (data) => { if (!controller.signal.aborted) setResponse({ data }); },
      (error) => { if (!controller.signal.aborted) setResponse({ error: error.message, missing: error.status === 404 }); },
    );
    return () => controller.abort();
  }, [line.shabadId, book, attempt]);

  const lines = response?.data?.lines;
  const firstAng = lines?.[0]?.ang;
  const lastAng = lines?.at(-1)?.ang;

  return (
    <div className="tanpura-shabad">
      <div className="tanpura-shabad-bar">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onBack}><ArrowLeft size={16} /> Back</button>
        {lines && <span className="muted">{title} · {pageLabel} {firstAng}{firstAng === lastAng ? '' : `–${lastAng}`}</span>}
        <button type="button" className="icon-btn gurbani-favourite-toggle" data-saved={saved} aria-label={saved ? 'Remove from favourites' : 'Add to favourites'}
          onClick={() => toggleGurbaniFavourite(line)}>
          <Star size={18} fill={saved ? 'currentColor' : 'none'} />
        </button>
      </div>
      {!response && <p role="status" className="muted">Loading {passage.toLowerCase()}…</p>}
      {response?.error && (
        <p role="alert">{response.error} {!response.missing && <button className="gurbani-text-button" type="button" onClick={() => setAttempt((n) => n + 1)}>Try again</button>}</p>
      )}
      {lines && (
        <GurbaniReadingDisplay ids={lines.map(({ id }) => id)} hasRoman availableLanguages={languages}>
          <article className="gurbani-shabad" aria-label={passage}>
            {lines.map((l) => (
              <div key={l.id} className={`gurbani-shabad-line${l.id === line.id ? ' gurbani-matched-line' : ''}`}>
                <p lang="pa-Guru" className="gurmukhi gurbani-verse"><GurbaniText text={l.text} /></p>
                <GurbaniReadingExtras id={l.id} roman={l.roman} />
              </div>
            ))}
          </article>
        </GurbaniReadingDisplay>
      )}
    </div>
  );
}

function ShabadReader({ settings, playing, toggle, busy }) {
  const [open, setOpen] = useState(null);
  const [sizeIndex, setSizeIndex] = useState(() => Math.max(0, TEXT_SIZES.indexOf(readStore(TEXT_SIZE_KEY, 100))));
  const top = useRef(null);
  const size = (next) => {
    setSizeIndex(next);
    writeStore(TEXT_SIZE_KEY, TEXT_SIZES[next]);
  };
  const show = (line) => {
    setOpen(line);
    requestAnimationFrame(() => top.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  return (
    <section className="tanpura-reader glass" aria-labelledby="tanpura-reader-title" style={{ '--gurbani-text-scale': TEXT_SIZES[sizeIndex] / 100 }} ref={top}>
      <div className="tanpura-mini">
        <button type="button" className={`tanpura-mini-play${playing ? ' on' : ''}`} onClick={toggle} disabled={busy} aria-label={playing ? 'Stop tanpura' : 'Play tanpura'}>
          {busy ? <Loader2 size={15} className="spin" /> : playing ? <Square size={13} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
        </button>
        <span className="tanpura-mini-name">Tanpura · {tuningName(settings)}{playing && <i className="tanpura-dot" />}</span>
        <div className="tanpura-mini-tools">
          <button type="button" className="icon-btn" aria-label="Smaller text" disabled={sizeIndex === 0} onClick={() => size(sizeIndex - 1)}><Minus size={15} /></button>
          <span aria-live="polite">{TEXT_SIZES[sizeIndex]}%</span>
          <button type="button" className="icon-btn" aria-label="Bigger text" disabled={sizeIndex === TEXT_SIZES.length - 1} onClick={() => size(sizeIndex + 1)}><Plus size={15} /></button>
          <GurbaniLanguageButton availableLanguages={GURBANI_SHABAD_BOOKS[open?.book]?.languages} />
        </div>
      </div>
      <h3 id="tanpura-reader-title"><BookOpen size={18} /> Read a shabad</h3>
      {open ? <ShabadView line={open} onBack={() => setOpen(null)} /> : <ShabadSearch onOpen={show} />}
      <p className="gurbani-credit">Gurbani from <a href="https://github.com/shabados/database/releases/tag/4.8.7" target="_blank" rel="noreferrer">Shabad OS</a> · CC BY-SA 4.0</p>
    </section>
  );
}

/* ---------------- The tab ---------------- */

// One tanpura for the whole visit: it is made the first time this tab opens and is never closed, so it keeps
// playing while you read Gurbani or use other tabs. The floating player (TanpuraDock) can stop it from anywhere.
let engine = null;
function getEngine(settings) {
  if (!engine) {
    engine = new Tanpura(settings);
    registerTanpuraControls({
      stop: () => {
        engine.stop();
        setTanpuraPlayer({ playing: false });
      },
    });
  }
  return engine;
}

export default function TeamTanpura() {
  const [settings, setSettings] = useState(savedSettings);
  const [tanpura] = useState(() => getEngine(settings));
  const { playing } = useTanpuraPlayer();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    tanpura.prepare().catch(() => {}); // get the sound ready now, so Play starts at once
    setTanpuraPlayer({ panelOpen: true });
    return () => setTanpuraPlayer({ panelOpen: false }); // leaving the tab does NOT stop the sound
  }, [tanpura]);

  useEffect(() => {
    setTanpuraPlayer({ label: tuningName(settings) });
  }, [settings.scale, settings.tuning]);

  const change = (next) => {
    const merged = { ...settings, ...next };
    setSettings(merged);
    writeStore(SETTINGS_KEY, merged);
    setError('');
    tanpura.update(next).catch((failure) => {
      stopTanpura();
      setError(failure.message || 'Could not change the tanpura tuning.');
    });
  };

  const toggle = async () => {
    if (playing) {
      stopTanpura();
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (await tanpura.start()) setTanpuraPlayer({ playing: true });
    } catch (e) {
      setError(e.message || 'Could not start the tanpura.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <GurbaniLanguageProvider>
      <div className="tanpura-tab">
        <TanpuraPanel settings={settings} change={change} playing={playing} toggle={toggle} busy={busy} />
        {error && <p className="form-error" role="alert">{error}</p>}
        <ShabadReader settings={settings} playing={playing} toggle={toggle} busy={busy} />
      </div>
    </GurbaniLanguageProvider>
  );
}
