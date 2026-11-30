"""Extract the original verses from the Baljinder Singh editions into Unicode reading pages."""

import argparse
import gzip
import json
import re
import subprocess
import tempfile
import unicodedata
from pathlib import Path

from lxml import etree

VOLUMES = [
    ('purbaradh', 'nanak-1', 20, 73),
    ('uttararadh', 'nanak-2', 24, 57),
    *((f'raas-{i}', f'raas-{i}', 16 if i == 1 else 14, count)
      for i, count in enumerate((68, 57, 69, 66, 66, 59, 61, 60, 60, 56, 61, 68), 1)),
    *((f'rut-{i}', f'rut-{i}', 14 if i in (1, 6) else 13, count)
      for i, count in enumerate((51, 50, 51, 51, 52, 58), 1)),
    ('ayan-1', 'ayan-1', 14, 51),
    ('ayan-2', 'ayan-2', 13, 36),
]
LINES_PER_PANNA = 40
GURMUKHI_FONTS = {'SriAngad', 'ShriAngad', 'Isher'}

# Isher stores visually ordered Gurmukhi glyphs in Hangul code positions.
# Translate to the equivalent SriAngad keys before resolving vowel clusters.
ISHER = {
    0xAC03: 'Ú', 0xAC04: '*', 0xAC07: '[', 0xAC08: ']',
    **dict(zip(range(0xACF5, 0xACFF), '0123456789')),
    0xAD00: '@', 0xAD03: '@', 0xAD0E: 'Ø', 0xAD0F: 'A', 0xAD10: 'E',
    **dict(zip(range(0xAD11, 0xAD34), 'aesShkKÞgßGùcCjZJøtTfFNqQdDnLpPãbBm')),
    0xAD34: 'X', 0xAD35: 'Î', 0xAD36: 'r', 0xAD37: 'l',
    0xAD39: 'v', 0xAD3A: 'V', 0xAD3B: 'w', 0xAD3C: 'W',
    0xAD3F: 'i', 0xAD40: 'I', 0xAD41: 'u', 0xAD42: 'ü', 0xAD43: 'y',
    0xAD44: 'Á', 0xAD45: 'o', 0xAD46: 'O', 0xAD47: 'z', 0xAD48: 'O', 0xAD49: 'z',
    0xAD4B: 'z', 0xAD4C: 'M', 0xAD4D: 'û', 0xAD4E: 'x', 0xAD4F: 'À',
    0xAD52: 'Ä', 0xAD53: 'H', 0xAD55: 'Â', 0xAD57: 'Ã',
    0xAD58: 'ੑ', 0xAD59: 'Œ', 0xAD5A: 'Â', 0xAD5D: 'R',
    0xAD5F: 'Í', 0xAD60: 'æ', 0xAD6E: 'ì',
}
KEYS = dict(zip(
    'aAesShkKÞgßGùcCjZJøtTfFNVqQdDnpPਫ਼bBmXrlvVãý',
    'ਅੳੲਸਸ਼ਹਕਖਖ਼ਗਗ਼ਘਙਚਛਜਜ਼ਝਞਟਠਡਢਣੜਤਥਦਧਨਪਫਫ਼ਬਭਮਯਰਲਵੜਫ਼ਲ਼',
))
KEYS.update(dict(zip('wIiuyYoOMxz', 'ਾੀਿੁੇੈੋੌੰਂੱ')))
KEYS.update({
    'W': 'ਾਂ', 'U': 'ੂ', 'ü': 'ੁ', 'Á': 'ੂ', 'û': 'ੰ', 'Ü': 'ੱ', 'À': 'ਂ',
    'L': 'ਨੂੰ', 'E': 'ਓ', '@': 'ੴ', '¡': 'ੴ', 'Ú': 'ਃ', '[': '।', ']': '॥',
    'R': '੍ਰ', 'H': '੍ਹ', 'Ã': '੍ਟ', 'Î': '੍ਯ', 'Í': '੍ਵ', 'Ä': '੍',
    'Â': '੍ਨ', 'Œ': '੍ਦ', 'œ': '੍ਦ', 'ç': '੍ਚ', 'ì': 'ਮ', 'æ': '਼', 'Ê': 'ੈ',
    **dict(zip('0123456789', '੦੧੨੩੪੫੬੭੮੯')),
})
CHARACTERS = str.maketrans(KEYS)
VOWELS = {'aw': 'ਆ', 'aW': 'ਆਂ', 'aY': 'ਐ', 'aO': 'ਔ', 'ao': 'ਓ', 'ay': 'ਏ',
          'ie': 'ਇ', 'eI': 'ਈ', 'ey': 'ਏ', 'Au': 'ਉ', 'Aü': 'ਉ', 'AU': 'ਊ', 'AÁ': 'ਊ', 'Ao': 'ਓ'}
CLUSTERS = 'RHÃÎÍÂŒœçæ'
LEGACY_VOWELS = re.compile('|'.join(VOWELS))
SIHARI = re.compile(r'i([a-zA-ZÞßùøãý][' + CLUSTERS + r']*)')
METER = re.compile(r'^(?:dohrw|dohw|sOrTw|soruTw|cOpeI|cOpeé|cOpeIé|sÍYXw|sÏYXw|svYXw|sYXw|sYvXw|sORtw|dupeI|duvYXw|[\wÿ-]+ (?:CMd|Cµd))\s*:', re.I)
NUMBERED_TITLE = re.compile(r'^(?:(?:aMsU?|aDÎwX)\s*)?(\d+)\s*[.\[ï]+\s*(.*)$')
COLOPHON_COLORS = {'#9a3300', '#800000'}
TITLE_COLORS = {'#ff6500', '#800000'}


def unicode_gurmukhi(text):
    text = text.translate(ISHER).replace('Øz', 'z').replace('Ø', '').replace('Üz', 'z').replace('ö', 'R')
    text = LEGACY_VOWELS.sub(lambda match: VOWELS[match[0]], text)
    text = SIHARI.sub(r'\1i', text)
    text = text.translate(CHARACTERS)
    # Some older fonts place the nasal mark before the vowel sign.
    text = re.sub(r'([ੰਂ])([ਾੀੁੂੇੈੋੌ])', r'\2\1', text)
    text = re.sub(r'\s*॥\s*(\d+|[੦-੯]+)\s*॥', r' ॥\1॥', text)
    return unicodedata.normalize('NFC', ' '.join(text.split()))


def text_of(node):
    return ''.join(node.itertext())


def read_layout(path, xml_cache):
    xml = xml_cache / f'{path.stem}.xml'
    if not xml.exists():
        with xml.open('w') as output:
            subprocess.run(['pdftohtml', '-xml', '-nodrm', '-i', '-stdout', str(path)], stdout=output,
                           stderr=subprocess.DEVNULL, check=True)
    doc = etree.parse(xml, etree.XMLParser(recover=True))
    fonts = {
        node.get('id'): (node.get('family').split('+')[-1], int(node.get('size')), node.get('color'))
        for node in doc.iter('fontspec')
    }
    return list(doc.iter('page')), fonts


def chapter_index(pages, fonts, start, count, nanak):
    index = {}
    titles = {}
    for page in pages:
        number = int(page.get('number'))
        if number < start:
            for link in page.iter('a'):
                target = link.get('href', '').rsplit('#', 1)[-1]
                label = text_of(link).strip().translate(ISHER)
                if label.isascii() and label.isdecimal() and target.isdecimal():
                    chapter, target = int(label), int(target)
                    if 1 <= chapter <= count and target >= start:
                        index.setdefault(chapter, target)
            continue

        title_rows = []
        for line in page.findall('text'):
            font, size, color = fonts[line.get('font')]
            if font not in GURMUKHI_FONTS or color not in TITLE_COLORS or size not in (22, 23, 24):
                continue
            text = text_of(line).strip().translate(ISHER)
            if not text:
                continue
            position = int(line.get('top'))
            if title_rows and abs(title_rows[-1][0] - position) <= 3:
                title_rows[-1][1].append(text)
            else:
                title_rows.append((position, [text]))

        for _, parts in title_rows:
            match = NUMBERED_TITLE.match(' '.join(parts))
            if match and 1 <= int(match[1]) <= count:
                chapter = int(match[1])
                if chapter not in titles:
                    heading = match[2].strip('[ïð] ')
                    titles[chapter] = (number, heading)
                    if not nanak:
                        index[chapter] = number

    if len(index) != count:
        for chapter, (page, _) in sorted(titles.items()):
            index.setdefault(chapter, page)
    index[1] = start
    if len(index) != count or sorted(set(index.values())) != [index[i] for i in range(1, count + 1)]:
        raise ValueError(f'Incomplete chapter index: {sorted(set(range(1, count + 1)) - index.keys())}')

    return {
        index[number]: (number, titles[number][1] if number in titles and titles[number][0] == index[number] else '')
        for number in range(1, count + 1)
    }


def edition_row_segments(page, fonts):
    segments = []
    for node in page.findall('text'):
        raw = text_of(node).translate(ISHER)
        if not raw.strip():
            continue
        family, size, color = fonts[node.get('font')]
        top, left, width, height = (int(node.get(key)) for key in ('top', 'left', 'width', 'height'))
        if not 65 <= top < int(page.get('height')) - 65:
            continue
        gurmukhi = family in GURMUKHI_FONTS
        verse = gurmukhi and color == '#000000' and size in (24, 25)
        colophon = gurmukhi and color in COLOPHON_COLORS and size == 22
        header = gurmukhi and color == '#000000' and size >= 26
        invocation = gurmukhi and size >= 20 and color in ('#000000', '#000080') and (
            raw.strip().startswith(('@ siqgur', '@ SRI vwihgurU', 'SRI vwihgurU jI kI Pq', 'SRI BgvqI jI shwie'))
        )
        meter = gurmukhi and color == '#ff0000' and bool(METER.match(raw.strip()))
        punctuation = not gurmukhi and color == '#000000' and size >= 20 and bool(re.fullmatch(r'[\s,.:;!?"“”‘’()\-]+', raw))
        if verse or colophon or header or invocation or meter or punctuation:
            segments.append((top + 0.78 * height, left, left + width, verse or colophon or header or invocation, raw))
    return sorted(segments)


def page_lines(page, fonts):
    groups = []
    for segment in edition_row_segments(page, fonts):
        if not groups or segment[0] - groups[-1][0][0] > 5:
            groups.append([])
        groups[-1].append(segment)

    for group in groups:
        if not any(segment[3] for segment in group):
            continue
        text, end = '', 0
        for _, left, right, _, raw in sorted(group, key=lambda segment: segment[1]):
            if text and not text[-1].isspace() and not raw[0].isspace() and left - end > 3:
                text += ' '
            text += raw
            end = right
        line = unicode_gurmukhi(text)
        line = re.sub(r'[+*†‡¹²³¢£¼½<]+', '', line).strip()
        if re.search(r'[\u0A05-\u0A5E\u0A74]', line) or re.fullmatch(r'॥[੦-੯ ]+॥', line):
            yield line


def volume_data(path, xml_cache, start, count):
    pages, fonts = read_layout(path, xml_cache)
    nanak = path.stem.startswith('nanak-')
    chapter_starts = chapter_index(pages, fonts, start, count, nanak)
    chapters, output, lines = [], [], []
    for page in pages:
        number = int(page.get('number'))
        if number < start:
            continue
        if number in chapter_starts:
            if lines:
                output.append(lines)
                lines = []
            chapter, heading = chapter_starts[number]
            title = f'{"Adhyai" if nanak else "Ansu"} {chapter}'
            chapters.append({'title': title, 'gurmukhi': unicode_gurmukhi(heading).strip('[]।॥ '), 'ang': len(output) + 1, 'line': 0})
        for line in page_lines(page, fonts):
            lines.append(line)
            if len(lines) == LINES_PER_PANNA:
                output.append(lines)
                lines = []
    if lines:
        output.append(lines)
    if not output or chapters[-1]['ang'] > len(output):
        raise ValueError(f'Text missing from {path.name}')
    return {'pages': output, 'chapters': chapters}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path, help='Directory containing the source editions')
    parser.add_argument('output', type=Path, help='Path for the compressed reading data')
    parser.add_argument('--xml-cache', type=Path, help='Directory for extracted page layouts')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temporary:
        xml_cache = args.xml_cache or Path(temporary)
        result = {}
        for volume, filename, start, count in VOLUMES:
            try:
                result[volume] = volume_data(args.source / f'{filename}.pdf', xml_cache, start, count)
            except ValueError as error:
                raise ValueError(f'{volume}: {error}') from error
            lines = sum(map(len, result[volume]['pages']))
            print(f'{volume}: {lines} lines, {len(result[volume]["chapters"])} chapters')
        data = json.dumps(result, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        args.output.write_bytes(gzip.compress(data, compresslevel=9, mtime=0))


if __name__ == '__main__':
    main()
