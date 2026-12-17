"""Generate synthetic Office Open XML and PDF files for the local browser test."""
import sys
from pathlib import Path
from zipfile import ZipFile
from pypdf import PdfWriter
from pypdf.generic import DictionaryObject, NameObject, DecodedStreamObject
from openpyxl import Workbook
from pptx import Presentation

root = Path(sys.argv[1])
uploads = '--uploads' in sys.argv
if uploads:
    import secrets
    from PIL import Image, ImageDraw, ImageFont
    codes = [str(100000 + secrets.randbelow(900000)) for _ in range(5)]
    image = Image.new('RGB', (900, 240), 'white')
    font = ImageFont.truetype('/System/Library/Fonts/Supplemental/Arial.ttf', 100)
    ImageDraw.Draw(image).text((60, 40), 'Code: ' + codes[0], font=font, fill='black')
    # Uncompressed PNG exercises several real relay chunks.
    image.save(root / 'input.png', compress_level=0)
    print(' '.join(codes))

pdf = PdfWriter()
page = pdf.add_blank_page(width=600, height=750)
pdf_font = DictionaryObject({NameObject('/Type'): NameObject('/Font'),
                         NameObject('/Subtype'): NameObject('/Type1'),
                         NameObject('/BaseFont'): NameObject('/Helvetica')})
page[NameObject('/Resources')] = DictionaryObject({
    NameObject('/Font'): DictionaryObject({NameObject('/F1'): pdf_font})})
stream = DecodedStreamObject()
stream.set_data(('BT /F1 18 Tf 50 550 Td (' + (codes[1] if uploads else 'PDF-814') + ') Tj ET').encode())
page[NameObject('/Contents')] = stream
if '--preview' in sys.argv:
    pdf.add_blank_page(width=750, height=600)
if uploads:
    # No selectable text in the PDF. The code only exists in the raster.
    scan = Image.new('RGB', (900, 300), 'white')
    ImageDraw.Draw(scan).text((60, 60), 'Code: ' + codes[1], font=font, fill='black')
    from pypdf.generic import NumberObject
    raster = DecodedStreamObject()
    raster.set_data(scan.tobytes())
    for key, value in {'Type': '/XObject', 'Subtype': '/Image', 'ColorSpace': '/DeviceRGB',
                       'Width': scan.width, 'Height': scan.height, 'BitsPerComponent': 8}.items():
        raster[NameObject('/' + key)] = NameObject(value) if isinstance(value, str) else NumberObject(value)
    page[NameObject('/Resources')] = DictionaryObject({
        NameObject('/XObject'): DictionaryObject({NameObject('/Scan'): pdf._add_object(raster)})})
    stream.set_data(b'q 540 0 0 180 30 300 cm /Scan Do Q')
    page[NameObject('/Contents')] = pdf._add_object(stream)
    assert not page.extract_text().strip()
pdf.write(root / 'brief.pdf')
with ZipFile(root / 'notes.docx','w') as z:
    z.writestr('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
    z.writestr('_rels/.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
    z.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Word sample</w:t></w:r></w:p><w:p><w:r><w:t>'+(codes[2] if uploads else '示例文字。'*900+'验证编号 DOC-235')+'</w:t></w:r></w:p></w:body></w:document>')
book = Workbook()
book.create_sheet('结果')['B4'] = codes[3] if uploads else 'XLS-369'
book['结果']['C4'] = '=1+2'
if '--long' in sys.argv:
    for i in range(5, 304):
        book['结果'][f'B{i}'] = '每周工作摘要'*8
    book['结果']['B304'] = 'OFFICE_OK'
if '--preview' in sys.argv:
    from openpyxl.styles import Font, PatternFill
    cell = book['结果']['B4']
    cell.font = Font(bold=True, color='FFFFFF')
    cell.fill = PatternFill('solid', fgColor='305D89')
    progress = book['结果']['B5']
    progress.value = 0.875
    progress.number_format = '0.0%'
    book.create_sheet('预算')['D12'] = 'Budget-742'
book.save(root / 'summary.xlsx')
slides = Presentation()
slides.slides.add_slide(slides.slide_layouts[0]).shapes.title.text = codes[4] if uploads else 'PPT-457'
if '--preview' in sys.argv:
    from PIL import Image
    from io import BytesIO
    picture = BytesIO()
    Image.new('RGB', (160, 90), '#305D89').save(picture, 'PNG')
    second = slides.slides.add_slide(slides.slide_layouts[0])
    second.shapes.title.text = 'Second slide'
    second.shapes.add_picture(picture, 0, 0)
slides.save(root / 'slides.pptx')

if '--layout' in sys.argv:
    from PIL import ImageDraw, ImageFont
    from openpyxl.chart import BarChart, Reference
    report = Workbook()
    sheet = report.active
    sheet.merge_cells('A1:E1')
    sheet['A1'] = 'Quarterly revenue'
    for n, value in enumerate([15, 60, 42], 2):
        sheet.cell(n, 1, value)
    chart = BarChart()
    chart.add_data(Reference(sheet, min_col=1, min_row=2, max_row=4))
    chart.series[0].graphicalProperties.solidFill = 'E84928'
    sheet.add_chart(chart, 'A6')
    report.save(root / 'chart.xlsx')
    scan = Image.new('RGB', (960, 300), 'white')
    font = ImageFont.truetype('/System/Library/Fonts/Supplemental/Arial.ttf', 76)
    ImageDraw.Draw(scan).text((55, 80), 'INVOICE 73591', font=font, fill='black')
    scan.save(root / 'scan.png')
    scan.save(root / 'scan.pdf', resolution=144)

if uploads:
    for name in ['brief.pdf', 'notes.docx', 'summary.xlsx', 'slides.pptx']:
        (root / name).rename(root / ('input' + Path(name).suffix))
