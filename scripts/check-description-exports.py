"""Validate opt-in compact/full table exports; optionally validate rendered Word PDFs."""
import json
import re
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET
from pypdf import PdfReader
import fitz

ROOT = Path('artifacts/description-columns')
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
TITLE = 'Основные характеристики предложенного товара'


def compact(value):
    return re.sub(r'\s+', '', value or '')


def text(element):
    return ''.join(node.text or '' for node in element.iter(W + 't'))


def check_pdf(file, company, full, names):
    reader = PdfReader(file, strict=True)
    assert len(reader.pages) >= 2, f'{file}: long fixture must span pages'
    for page in reader.pages:
        assert abs(float(page.mediabox.width) - 595.28) < 3
        assert abs(float(page.mediabox.height) - 841.89) < 3
    output = compact(''.join(page.extract_text() or '' for page in reader.pages))
    assert (compact(TITLE) in output) == full, f'{file}: wrong header'
    for index in range(1, 5):
        for marker in (f'NAME-{company}-{index}', f'END-{company}-{index}'):
            assert marker in output, f'{file}: clipped product name {marker}'
    # Row text can continue on another page while extraction inserts adjacent
    # cells/footer text between its pieces. Read the name column spatially.
    with fitz.open(file) as document:
        left = document[0].search_for(f'NAME-{company}-1')[0].x0 - 2
        right = document[0].search_for('Особая комплектация' if full else 'Россия')[0].x0 - 1
        column = ''.join(page.get_text('text', clip=fitz.Rect(left, 0, right, page.rect.height), sort=True)
                         for page in document)
    column = compact(re.sub(r'Страница\s*\d+\s*из\s*\d+', '', column))
    for name in names:
        assert compact(name) in column, f'{file}: name text clipped inside its column'
    assert '27000,00' in output, f'{file}: lost numeric grand total'
    assert ('Особаякомплектация' in output) == full
    print('OK', file, 'A4, complete long names, header, description and total')


for company in ['ooo', 'ip', 'ip-glazyrin']:
    expected = json.loads((ROOT / (company + '-expected.json')).read_text())
    for mode in ['compact', 'full']:
        full = mode == 'full'
        file = ROOT / f'{company}-{mode}.docx'
        with zipfile.ZipFile(file) as archive:
            assert archive.testzip() is None
            document = ET.fromstring(archive.read('word/document.xml'))
        tables = [table for table in document.iter(W + 'tbl') if 'Наименование товара' in text(table)]
        assert len(tables) == 1
        table = tables[0]
        widths = [int(col.get(W + 'w')) for col in table.find(W + 'tblGrid')]
        assert widths == ([400, 2400, 2900, 800, 700, 1100, 1300] if full else [400, 5300, 800, 700, 1100, 1300])
        rows = table.findall(W + 'tr')
        assert len(rows) == 6
        assert (TITLE in text(rows[0])) == full
        assert not list(table.iter(W + 'trHeight')), 'Names must determine their own row height'
        for index, row in enumerate(rows[1:-1]):
            values = [compact(text(cell)) for cell in row.findall(W + 'tc')]
            want = [str(index + 1), compact(expected['names'][index])]
            if full:
                want.append('Особаякомплектация' if index == 0 else '')
            want.extend(['Россия', '2' if index == 0 else '1', '12000,00' if index == 0 else '1000,00', '24000,00' if index == 0 else '1000,00'])
            assert values == want, f'{file}: wrong product cells {index + 1}'
        assert compact(text(rows[-1].findall(W + 'tc')[-1])) == '27000,00'
        span = rows[-1].findall(W + 'tc')[0].find('.//' + W + 'gridSpan')
        assert span.get(W + 'val') == ('6' if full else '5')
        print('OK', file, len(widths), 'columns, name widths, all product cells and exact total')
        check_pdf(ROOT / f'{company}-{mode}.pdf', company, full, expected['names'])
        if '--rendered' in sys.argv:
            check_pdf(ROOT / 'word-rendered' / f'{company}-{mode}.pdf', company, full, expected['names'])
