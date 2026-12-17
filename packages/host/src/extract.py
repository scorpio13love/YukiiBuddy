"""Read one local attachment from stdin. Never open linked resources."""
import io
import json
import sys
import zipfile
from xml.etree import ElementTree as ET


def blocks(fmt, stream):
    if fmt == 'pdf':
        from pypdf import PdfReader
        pdf = PdfReader(stream)
        if pdf.is_encrypted:
            raise ValueError()
        for i, page in enumerate(pdf.pages, 1):
            yield f'第 {i} 页', page.extract_text()
        return
    with zipfile.ZipFile(stream) as archive:
        if len(archive.infolist()) > 2500 or sum(x.file_size for x in archive.infolist()) > 32 << 20:
            raise ValueError()
        if fmt == 'docx':
            root = ET.fromstring(archive.read('word/document.xml'))
            for p in root.iterfind('.//{*}p'):
                yield '', ''.join(t.text or '' for t in p.iterfind('.//{*}t'))
            return
    stream.seek(0)
    if fmt == 'xlsx':
        from openpyxl import load_workbook
        book = load_workbook(stream, read_only=True, data_only=True, keep_links=False)
        for sheet in book:
            label = sheet.title
            for row in sheet.values:
                text = '\t'.join('' if v is None else str(v) for v in row).rstrip()
                if text.strip():
                    yield label, text
                    label = ''
    elif fmt == 'pptx':
        from pptx import Presentation

        def texts(shapes):
            for shape in shapes:
                if shape.has_text_frame:
                    yield shape.text
                elif shape.has_table:
                    for row in shape.table.rows:
                        yield '\t'.join(c.text for c in row.cells)
                elif hasattr(shape, 'shapes'):
                    yield from texts(shape.shapes)
        for i, slide in enumerate(Presentation(stream).slides, 1):
            yield f'幻灯片 {i}', '\n'.join(texts(slide.shapes))


def extract():
    result = ''
    for label, text in blocks(sys.argv[1], io.BytesIO(sys.stdin.buffer.read())):
        if text.strip():
            result += (f'【{label}】\n' if label else '') + text.strip('\r\n') + '\n'
            if len(result) > 16000:
                if sys.argv[2:] == ['preview']:
                    return dict(body=result[:15999] + '…')
                return dict(error='MATERIAL_TOO_LARGE')
    return dict(body=result.rstrip()) if result else dict(error='NO_DOCUMENT_TEXT')


try:
    print(json.dumps(extract()))
except ImportError:
    print(json.dumps(dict(error='PARSER_MISSING')))
except Exception:
    print(json.dumps(dict(error='INVALID_DOCUMENT')))
