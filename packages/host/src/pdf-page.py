"""Rasterize just one page. Do not load links, run actions or write the source to disk."""
import base64
import io
import json
import sys


def render():
    import pypdfium2 as pdfium
    number = int(sys.argv[1])
    with pdfium.PdfDocument(sys.stdin.buffer.read()) as document:
        if not 1 <= number <= len(document):
            raise ValueError()
        page = document[number - 1]
        width, height = page.get_size()
        if not 0 < min(width, height) <= max(width, height) <= 100000:
            raise ValueError()
        bitmap = page.render(scale=min(3, 2200 / max(width, height)))
        output = io.BytesIO()
        bitmap.to_pil().convert('RGB').save(output, 'JPEG', quality=92, subsampling=0)
        return dict(page=number, count=len(document),
                    src='data:image/jpeg;base64,' + base64.b64encode(output.getvalue()).decode('ascii'))


try:
    print(json.dumps(render()))
except Exception:
    print('{}')
