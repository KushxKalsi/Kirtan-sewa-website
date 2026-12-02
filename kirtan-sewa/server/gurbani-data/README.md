# Gurbani corpus and paath library

`sggs.json.gz` contains all 60,555 lines of Sri Guru Granth Sahib Ji from [Shabad OS Database 4.8.7](https://github.com/shabados/database/releases/tag/4.8.7), maintained by the Shabad OS contributors. It covers all 1,430 angs and retains the source's 5,549 shabad groupings, line IDs, order, pauses and Roman transliterations. The data is distributed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). See the [upstream license](https://raw.githubusercontent.com/shabados/database/4.8.7/LICENSE.md).

The export selects Sri Guru Granth Sahib Ji and its Roman transliteration from the release and converts the source's legacy Gurmukhi encoding to Unicode with [gurmukhi-utils 3.2.2](https://github.com/shabados/gurmukhi-utils/tree/3.2.2). Each row contains the line ID, shabad ID, ang, Unicode Gurmukhi text and Roman transliteration.

`dasam.json.gz` contains all 67,758 lines of Sri Dasam Granth across its 1,428 pannas, preserving the release's 5,470 shabad groupings and Roman transliteration. It uses the same export format and license.

`paaths.json.gz` contains the 29 named paaths in the same release and all 40 vaars of Bhai Gurdas Ji. It preserves the source’s reading order and converts the Gurmukhi text and titles to Unicode. The Vaaran index uses source pauri boundaries. The reading display includes Bhai Vir Singh’s Punjabi meanings and Dr. Jodh Singh’s English translation under the same data license.

`vaaran.json.gz` indexes all 40 vaars for Gurbani search. It uses the same corpus format with the vaar number in place of the ang and retains the source pauri and line IDs for the reader and translations.

`chapters.json.gz` indexes the opening lines of the 51 sections of Sri Guru Granth Sahib Ji and 17 sections of Sri Dasam Granth. The paath indexes use source headings, line groups, and numbered verses. The file also carries the source ID of each paath line in reading order.

`reading-display.jsonl.gz` supplies English, Punjabi and Spanish translations and Roman, Devanagari and Shahmukhi transliterations from the same [Shabad OS release](https://github.com/shabados/database/releases/tag/4.8.7) under CC BY-SA 4.0. The export matches by source line ID, trims surrounding whitespace and skips blank entries. Its first record credits the translators and editions, and the following records index the available text by source line. For English in Sri Dasam Granth, the source places some translations at the end of a stanza and has gaps in Charitropakhyan. Spanish is available for Sri Guru Granth Sahib Ji, including its lines used in paaths. The reader displays coverage and credits for the selected editions.

To regenerate the seed, download `database.sqlite` from the release above, install `gurmukhi-utils@3.2.2` in a temporary directory, and run the following with Node.js 22.13 or newer.

```bash
node server/gurbani-data/build-seed.mjs /path/to/database.sqlite /path/to/node_modules/gurmukhi-utils
```

When `DATABASE_URL` is set, the server imports the bundled corpus and paaths into dedicated Postgres tables on first use or startup. For local development without Postgres, the server reads the same bundled data directly. Reading and search requests use the bundled data without an external Gurbani service.

## Sri Sarab Loh Granth

`sarbloh.json.gz` contains the original Gurmukhi verse and five chapter starts from Jasvant Singh’s critical edition, [Sri Sarbloh Granth Shudh Paath](https://archive.org/details/sarbloh_critical_edition). The archive marks the edition as public domain. The export uses the original Gurbani Lipi and Asees glyphs on the verse pages and leaves out the editor’s manuscript variants, superscripts and apparatus. The 357 pannas follow the order of the edition’s verse pages, starting at Panna 1 in the app. The reader serves the bundled Unicode text directly.

`sarbloh-transliterations.json.gz` matches each Gurmukhi line with automatically converted Roman, Devanagari and Shahmukhi readings from [gurmukhi-utils 3.2.2](https://github.com/shabados/gurmukhi-utils/tree/3.2.2). The reader highlights the words before the edition’s single and double dandas using the existing pause colours.

`sarbloh-opening-translation.json` contains draft Punjabi, English and Spanish meanings for the opening passages. The reader shows a draft label and indicates the opening coverage. With the existing `ANTHROPIC_API_KEY` configured, readers can request a draft for any panna. The draft service caches by language and source text and only generates when readers select the button.

The Languages dialog links to the corresponding chapter in [Baba Santa Singh Ji’s Sampooran Steek](https://vidhia.com/Bani/Complete-Sri-Sarbloh-Granth-Sahib-Ji-Steek.pdf), published by Buddha Dal. The scan’s page numbers follow its own edition.

To regenerate the text and transliterations, use Python 3.10 or newer with `pypdf`, Node.js, and a temporary installation of `gurmukhi-utils@3.2.2`. Download `sarbloh_critical_edition.pdf` from the archive entry above and run the two exporters in order.

```bash
python3 server/gurbani-data/build-sarbloh.py /path/to/sarbloh_critical_edition.pdf server/gurbani-data/sarbloh.json.gz
node server/gurbani-data/build-sarbloh-transliterations.mjs /path/to/node_modules/gurmukhi-utils
```

## Suraj Parkash Granth

`suraj-parkash.json.gz` contains the original Gurmukhi verse by Kavi Santokh Singh. It covers the two parts of Sri Nanak Parkash, the twelve Raas, six Rut and two Ayan. The reader loads it directly from the server seed. Each volume has its own panna numbers. Every chapter starts on a new panna, with up to 40 lines per panna.

The export uses the [Bhai Baljinder Singh editions of Sri Gur Pratap Suraj Granth](https://www.sonapreet.net/library/Suraj%20Parkash%20By%20Santokh%20Singh%20Ji/) and the corresponding editions of [Sri Nanak Parkash Purbaradh](https://library.gurmat.info/download/sri-nanak-parkash-vol-1-bhai-santokh-singh_pa.pdf) and [Uttararadh](https://library.gurmat.info/download/sri-nanak-parkash-vol-2-bhai-santokh-singh_pa.pdf). It uses the page layout and font metadata to select verse, metre labels and chapter headings, then converts the SriAngad and Isher font encodings to Unicode. The converted text follows these editions and can retain transcription and typography variations.

`suraj-opening-translation.json` supplies English and Punjabi meanings for Raas 1, Pannas 1–50. Each language uses the zero-based line index where a heading, stanza, or part of a stanza ends on that panna. The meanings follow the bundled text and keep calendar dates and durations as given in the poem. Bhai Vir Singh’s notes and Jaswinder Singh Sehmbi’s English edition provide references for Ansu 1–10. [Raas 1 commentary](https://sikhitihas.org/granths/suraj-granth/raas-1/) · [English edition, Ansu 1–5](https://gurupurshotam.com/1-1-1-5/) · [English edition, Ansu 6–10](https://gurupurshotam.com/1-6-1-10/)

`suraj-english-edition.json` maps chapter ranges to Jaswinder Singh Sehmbi’s [published English edition](https://gurupurshotam.com/history-of-the-gurus/). The Languages dialog also links to Punjabi commentary on Sikhitihas and SearchGurbani. With the server’s existing `ANTHROPIC_API_KEY` configured, readers can request labelled AI drafts on later pannas.

To regenerate it, install Python 3 with `lxml` and Poppler's `pdftohtml`. Place the editions in one directory as `nanak-1.pdf`, `nanak-2.pdf`, `raas-1.pdf` through `raas-12.pdf`, `rut-1.pdf` through `rut-6.pdf`, and `ayan-1.pdf` and `ayan-2.pdf`.

```bash
python3 server/gurbani-data/build-suraj-parkash.py /path/to/editions server/gurbani-data/suraj-parkash.json.gz
```

## Translation batches

`translate-granths.mjs` works with the server’s `DATABASE_URL` or `DATA_DIR`. It uses the same source passages and cache keys as the reader. A panna counts as complete when every passage has an entry in the selected language. Imported AI drafts appear under the existing Languages control and retain the draft label.

```bash
node server/gurbani-data/translate-granths.mjs status sarbloh
node server/gurbani-data/translate-granths.mjs submit sarbloh 10
node server/gurbani-data/translate-granths.mjs import sarbloh msgbatch_...
```

Use `suraj` for the Suraj Parkash volumes. `submit` and `import` use `ANTHROPIC_API_KEY`. The optional limit caps the number of requests in a paid batch. After the batch finishes, import its ID and check coverage again. Untranslated passages stay eligible for another batch.
