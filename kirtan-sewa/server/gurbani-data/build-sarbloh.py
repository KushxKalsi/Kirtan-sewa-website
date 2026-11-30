"""Extract the verse pages of Sri Sarbloh Granth Shudh Paath from its PDF."""

import argparse
from collections import defaultdict
import gzip
import json
from pathlib import Path
import re
import unicodedata

from pypdf import PdfReader


VERSE_PAGES = range(8, 721, 2)  # PDF pages 9–721 interleave verse and apparatus.
CHAPTER_PANNAS = (1, 48, 100, 117, 150)
GURMUKHI_LIPI = dict(zip(
    'aAesShkKgGcCjJtTfFNVqQdDnpPbBmXrlv',
    'ੳਅੲਸਸ਼ਹਕਖਗਘਚਛਜਝਟਠਡਢਂੜਤਥਦਧਨਪਫਬਭਮਯਰਲਵ',
    strict=True,
))
GURMUKHI_LIPI.update(dict(zip('wiIuUyYoOMx', 'ਾਿੀੁੂੇੈੋੌੰਣ', strict=True)))
GURMUKHI_LIPI.update({
    **dict(zip('0123456789', '੦੧੨੩੪੫੬੭੮੯', strict=True)),
    '<': 'ੴ', 'E': 'ਓ', 'W': 'ਾਂ', 'R': '੍ਰ', 'H': '੍ਹ', 'Í': '੍ਵ',
    '[': '।', ']': '॥', '\x00': '੍ਟ', '\x01': 'ੰ', '´': 'ੵ',
})
ASEES = dict(zip(
    'TnJ;Pjey}rxCuSiIRNmvYDVsEdXBgcpGw:obtM',
    'ੳਅੲਸਸ਼ਹਕਖਗ਼ਗਘਙਚਛਜਜ਼ਞਟਠਡਢਣੜਤਥਦਧਨਪਫਬਭਮਯਰਲਵਝ',
    strict=True,
))
ASEES.update(dict(zip('kfh[{/?\'"zA', 'ਾਿੀੁੂੇੈੋੌੰਂ', strict=True)))
ASEES.update({
    **dict(zip('úñòóôõö÷øù', '੦੧੨੩੪੫੬੭੮੯', strict=True)),
    'K': 'ਾਂ', 'U': 'ਓ', 'q': '੍ਰ', '®': '੍ਰ', '-': '੍ਰ', 'W': 'ਰੁ',
    '=': '੍ਹ', 'Q': '੍ਹ', '_': '੍ਵ', 'Î': '੍ਯ', 'ç': '੍ਚ',
    '\x00': '੍ਟ', '\x01': '੍ਤ', '\x02': 'ੰ', 'a': '਼', 'Z': 'ੱ',
    '>': 'ੴ', 'å': 'ੴ', '0': '੦', '9': '੯', ']': '॥', '.': '।', 'L': ':',
    'F': '-', '^': '–',
})
FONTS = {'GurbaniLipi': GURMUKHI_LIPI, 'Asees': ASEES}
SUBSCRIPT = re.compile(r'ਿ([ੲ\u0a15-\u0a39](?:਼|੍[\u0a15-\u0a39])*)')
SUBSCRIPT_AFTER_MARK = re.compile(r'([ਾਿੀੁੂੇੈੋੌੰਂ]+)(੍[\u0a15-\u0a39])')
VOWELS = {'ਅਾ': 'ਆ', 'ਅੈ': 'ਐ', 'ਅੌ': 'ਔ', 'ੲਿ': 'ਇ', 'ੲੀ': 'ਈ', 'ੲੇ': 'ਏ',
          'ੳੁ': 'ਉ', 'ੳੂ': 'ਊ', 'ੳੋ': 'ਓ'}
VOWEL = re.compile('|'.join(VOWELS))


def source_rows(page):
    fonts = {name: font['/BaseFont'].split('+')[-1]
             for name, font in page['/Resources']['/Font'].items()}
    rows = defaultdict(list)
    leading = 0
    for args, operator in page.get_contents().operations:
        if operator == b'BT':
            x = y = 0
        elif operator == b'Tf':
            font, size = fonts[args[0]], float(args[1])
        elif operator == b'Tm':
            x, y = map(float, args[-2:])
        elif operator == b'Td':
            x += float(args[0])
            y += float(args[1])
        elif operator == b'TL':
            leading = float(args[0])
        elif operator == b'T*':
            y -= leading
        elif operator == b'TJ' and font in FONTS and 11.5 <= size < 14.5:
            # The embedded ToUnicode tables collapse distinct letters to the same key.
            # Using the glyph bytes also keeps spaces across editorial superscripts.
            raw = b''.join(item.original_bytes if isinstance(item, str) else bytes(item)
                           for item in args[0] if isinstance(item, (str, bytes)))
            rows[round(y, 1)].append((x, font, raw.decode('latin1')))

    for _, runs in sorted(rows.items(), reverse=True):
        yield sorted(runs, key=lambda run: run[0])


def unicode_line(runs):
    text = ''.join(''.join(FONTS[font].get(char, char) for char in raw)
                   for _, font, raw in runs)
    text = SUBSCRIPT.sub(r'\1ਿ', text)
    text = SUBSCRIPT_AFTER_MARK.sub(r'\2\1', text)
    text = VOWEL.sub(lambda match: VOWELS[match[0]], text)
    text = re.sub(r'([ੰਂ])([ਾੀੁੂੇੈੋੌ])', r'\2\1', text)
    # A few source vowel and nasal glyphs are painted over one another.
    text = re.sub(r'([ਾਿੀੁੂੇੈੋੌੰਂ])\1+', r'\1', text)
    text = re.sub(r'\s*॥\s*(?=[੦-੯])', '॥', text)
    text = re.sub(r'([੦-੯])\s*॥', r'\1॥', text)
    text = re.sub(r'॥(?=[ਅ-ੜੲ-ੴ])', '॥ ', text)
    text = unicodedata.normalize('NFC', ' '.join(text.split()))
    if not re.fullmatch(r'[\u0a01-\u0a75 ।॥{}:–-]*', text):
        raise ValueError(f'Unmapped verse characters in {text!r}')
    return text


def build(source, output):
    pdf = PdfReader(source)
    pages = [[line for runs in source_rows(pdf.pages[index]) if (line := unicode_line(runs))]
             for index in VERSE_PAGES]
    if not all(pages) or not pages[0][0].startswith('ੴ ਸ੍ਰੀ ਵਾਹਿਗੁਰੂ'):
        raise ValueError('Unexpected Sarbloh verse pages')
    chapter_ends = (*[panna - 1 for panna in CHAPTER_PANNAS[1:]], len(pages))
    for panna, number in zip(chapter_ends, '੧੨੩੪੫', strict=True):
        if not pages[panna - 1][-1].endswith(f'॥{number}॥'):
            raise ValueError(f'Unexpected chapter ending on panna {panna}')
    chapters = [
        {'title': f'Chapter {number}', 'gurmukhi': pages[panna - 1][0], 'ang': panna, 'line': 0}
        for number, panna in enumerate(CHAPTER_PANNAS, start=1)
    ]
    data = json.dumps({'pages': pages, 'chapters': chapters}, ensure_ascii=False, separators=(',', ':'))
    output.write_bytes(gzip.compress(data.encode(), mtime=0))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    build(args.source, args.output)
