"""Bounded OOXML selection and copy editing. Input/output are pipes, never paths."""
import base64
import io
import json
import posixpath
import re
import sys
import zipfile

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'
X = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
RID = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id'


def require(condition):
    if not condition:
        raise ValueError()


def parse(data):
    from lxml import etree
    parser = etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False)
    node = etree.fromstring(data, parser)
    require(not node.getroottree().docinfo.doctype)
    return node


def pages(archive, path, tag):
    folder, filename = posixpath.split(path)
    rels = parse(archive.read(folder + '/_rels/' + filename + '.rels'))
    targets = {r.get('Id'): r.get('Target') for r in rels if r.get('TargetMode') != 'External'}
    for i, entry in enumerate(parse(archive.read(path)).iter('{*}' + tag), 1):
        target = targets[entry.get(RID)]
        part = posixpath.normpath(posixpath.join(folder, target)).lstrip('/')
        require(part.startswith(folder + '/'))
        yield i, entry.get('name'), part


def strings(element, namespace):
    return ''.join(t.text or '' for t in element.iter(namespace + 't'))


def selections(archive, fmt):
    if fmt == 'xlsx':
        shared = []
        if 'xl/sharedStrings.xml' in archive.namelist():
            shared = [strings(s, X) for s in parse(archive.read('xl/sharedStrings.xml')).iter(X + 'si')]
        for i, name, part in pages(archive, 'xl/workbook.xml', 'sheet'):
            root = parse(archive.read(part))
            protected = root.find(X + 'sheetProtection') is not None
            cells = list(root.iter(X + 'c'))
            require(len(cells) == len({cell.get('r') for cell in cells}))
            for cell in cells:
                addr = cell.get('r')
                require(re.fullmatch('[A-Z]{1,3}[1-9][0-9]{0,6}', addr))
                kind = cell.get('t', 'n')
                value = cell.findtext(X + 'v', '')
                formula = cell.find(X + 'f')
                if formula is not None:
                    value = '=' + (formula.text or '')
                elif kind == 's':
                    require(value.isdecimal())
                    value = shared[int(value)]
                elif kind == 'inlineStr':
                    value = strings(cell, X)
                editable = not protected and formula is None and kind in ('s', 'inlineStr', 'n')
                yield part, root, cell, f's{i}:{addr}', f'{name} · {addr}', value, editable
        return
    if fmt == 'docx':
        parts = [(1, None, 'word/document.xml')]
        ns = W
    else:
        parts = pages(archive, 'ppt/presentation.xml', 'sldId')
        ns = A
    for i, _, part in parts:
        root = parse(archive.read(part))
        for n, para in enumerate(root.iter(ns + 'p'), 1):
            label = f'第 {n} 段' if ns == W else f'第 {i} 页 · 第 {n} 段'
            key = f'p{n}' if ns == W else f'slide{i}:p{n}'
            # Do not flatten mixed runs, fields, hyperlinks or nested text boxes.
            runs = list(para.iter(ns + 't'))
            safe = len(runs) == 1 and runs[0].getparent().tag == ns+'r' and runs[0].getparent().getparent() is para
            safe = safe and all(c.tag in (ns+'pPr', ns+'r', ns+'endParaRPr') for c in para)
            safe = safe and all(c.tag in (ns+'rPr', ns+'t') for r in para.iter(ns+'r') for c in r)
            yield part, root, para, key, label, ''.join(t.text or '' for t in runs), safe


def replace(cell, fmt, value):
    if fmt == 'xlsx':
        if cell.get('t', 'n') == 'n':
            require(re.fullmatch(r'-?(?:0|[1-9]\d*)(?:\.\d+)?', value, re.ASCII) and len(value) <= 16)
            cell.find(X+'v').text = value
            return
        for old in list(cell):
            if old.tag in (X+'v', X+'is'):
                cell.remove(old)
        cell.set('t', 'inlineStr')
        inline = cell.makeelement(X+'is')
        cell.insert(0, inline)
        text = inline.makeelement(X+'t')
        inline.append(text)
    else:
        text = next(cell.iter((W if fmt == 'docx' else A)+'t'))
    if fmt != 'pptx':
        text.set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
    text.text = value


def tool_page(archive, fmt, offset):
    # Count serialized UTF-16 units, matching JSON.stringify in the Harness.
    # Reserve room for revision, cursor and wrapper. Split long text on code points.
    rows, used, index = [], 0, 0
    for _, _, _, key, label, value, editable in selections(archive, fmt):
        if not value.strip():
            continue
        for start in range(0, len(value), 4000):
            if index >= offset:
                row = dict(key=key, label=label[:160], text=value[start:start+4000],
                           editable=editable and len(value) <= 4000)
                if len(value) > 4000:
                    row.update(part=start//4000 + 1, parts=(len(value)+3999)//4000)
                size = len(json.dumps(row, ensure_ascii=False).encode('utf-16-le'))//2 + 1
                if len(rows) >= 300 or used + size > 30000:
                    return dict(rows=rows, truncated=True, nextOffset=index)
                rows.append(row)
                used += size
            index += 1
    require(offset <= index)
    return dict(rows=rows, truncated=False, nextOffset=None)


def create_sheet(rows):
    from openpyxl import Workbook, load_workbook
    from openpyxl.styles import Font, PatternFill
    from openpyxl.utils import get_column_letter

    book = Workbook()
    sheet = book.active
    sheet.title = '数据'
    sheet.freeze_panes = 'A2'
    widths = [12] * len(rows[0])
    for i, row in enumerate(rows, 1):
        for j, value in enumerate(row, 1):
            cell = sheet.cell(i, j, value)
            if isinstance(value, str):
                # Treat even formula-like input as literal user data.
                cell.data_type = 's'
            if i == 1:
                cell.fill = PatternFill('solid', fgColor='305D89')
                cell.font = Font(bold=True, color='FFFFFF')
            widths[j-1] = max(widths[j-1], min(48, len(str(value))*2+3))
    for i, width in enumerate(widths, 1):
        sheet.column_dimensions[get_column_letter(i)].width = width
    output = io.BytesIO()
    book.save(output)
    output.seek(0)
    check = load_workbook(output, read_only=True, keep_links=False)
    try:
        require(check.active.max_row == len(rows) and check.active.max_column == len(widths))
        require(next(check.active.values) == tuple(rows[0]))
    finally:
        check.close()
    return dict(data=base64.b64encode(output.getvalue()).decode('ascii'))


def rgb(value):
    if value and re.fullmatch(r'(?:[\da-fA-F]{2})?[\da-fA-F]{6}', value):
        return '#' + value[-6:]


def sheet_style(archive):
    """Keep style metadata separate from raw values used by tools and quotes."""
    from openpyxl.styles.numbers import BUILTIN_FORMATS
    from openpyxl.utils.datetime import from_excel, MAC_EPOCH, WINDOWS_EPOCH
    props = parse(archive.read('xl/workbook.xml')).find(X + 'workbookPr')
    epoch = MAC_EPOCH if props is not None and props.get('date1904') in ('1','true') else WINDOWS_EPOCH
    root = parse(archive.read('xl/styles.xml'))
    fonts, fills, styles = (root.find(X + tag) for tag in ('fonts', 'fills', 'cellXfs'))
    formats = dict(BUILTIN_FORMATS)
    for fmt in root.iter(X + 'numFmt'):
        formats[int(fmt.get('numFmtId'))] = fmt.get('formatCode', '')

    def read(cell, value):
        style = styles[int(cell.get('s', '0'))]
        font = fonts[int(style.get('fontId', '0'))]
        fill = fills[int(style.get('fillId', '0'))]
        fg = font.find(X + 'color')
        bg = fill.find(X + 'patternFill/' + X + 'fgColor')
        align = style.find(X + 'alignment')
        out = dict(bold=font.find(X + 'b') is not None,
                   italic=font.find(X + 'i') is not None,
                   color=rgb(fg.get('rgb')) if fg is not None else None,
                   fill=rgb(bg.get('rgb')) if bg is not None else None)
        if align is not None and align.get('horizontal') in ('left','center','right'):
            out['align'] = align.get('horizontal')
        if cell.get('t', 'n') == 'n' and not value.startswith('='):
            out.setdefault('align', 'right')
            fmt = formats.get(int(style.get('numFmtId', '0')), '').lower()
            if re.fullmatch(r'0(?:\.0{1,6})?%', fmt):
                digits = len(fmt.partition('.')[2].rstrip('%'))
                out['display'] = f'{float(value):.{digits}%}'
            elif fmt in ('yyyy-mm-dd', 'yyyy/m/d', 'mm-dd-yy', 'mm/dd/yyyy', 'm/d/yy'):
                out['display'] = from_excel(float(value), epoch).strftime('%Y-%m-%d')
            elif re.fullmatch(r'#,##0(?:\.0{1,6})?', fmt):
                out['display'] = f'{float(value):,.{len(fmt.partition(".")[2])}f}'
        return {k: v for k, v in out.items() if v}
    return read


def paragraph_style(node, fmt):
    if fmt == 'docx':
        alignment = node.find(W + 'pPr/' + W + 'jc')
        style = node.find(W + 'pPr/' + W + 'pStyle')
        title = style is not None and style.get(W + 'val', '').lower().startswith(('heading', 'title'))
        align = alignment.get(W + 'val') if alignment is not None else None
        bold = node.find('.//' + W + 'b') is not None
    else:
        props = node.find(A + 'pPr')
        align = {'ctr':'center', 'r':'right'}.get(props.get('algn')) if props is not None else None
        title = any(p.get('type') in ('title', 'ctrTitle') for parent in node.iterancestors()
                    if parent.tag.endswith('}sp') for p in parent.iter('{*}ph'))
        bold = any(r.get('b') == '1' for r in node.iter(A + 'rPr'))
    return dict(title=title, bold=bold, align=align if align in ('center','right') else None)


def pictures(archive, part, root, budget):
    """Only embedded raster images. Do not follow external relationships."""
    if not budget[0] or root.find('.//' + A + 'blip') is None:
        return []
    folder, filename = posixpath.split(part)
    rel = folder + '/_rels/' + filename + '.rels'
    if rel not in archive.namelist():
        return []
    targets = {r.get('Id'): r.get('Target') for r in parse(archive.read(rel))
               if r.get('TargetMode') != 'External' and r.get('Type','').endswith('/image')}
    output = []
    for blip in root.iter(A + 'blip'):
        if budget[0] <= 0 or budget[1] <= 0:
            break
        target = targets.get(blip.get(RID.removesuffix('id') + 'embed'))
        if not target:
            continue
        path = posixpath.normpath(posixpath.join(folder, target)).lstrip('/')
        if not path.startswith(part.split('/')[0] + '/media/'):
            continue
        budget[0] -= 1
        try:
            from PIL import Image
            image = Image.open(io.BytesIO(archive.read(path)), formats=['JPEG', 'PNG'])
            if image.width * image.height > 12_000_000:
                continue
            image.thumbnail((1200, 1000))
            buf = io.BytesIO()
            image.convert('RGBA').save(buf, 'PNG')
            if buf.tell() <= budget[1]:
                budget[1] -= buf.tell()
                output.append('data:image/png;base64,' + base64.b64encode(buf.getvalue()).decode('ascii'))
        except Exception:
            continue
    return output


def save_copy(archive, fmt, edits, limit):
    from lxml import etree
    pending = {item['key']: item['text'] for item in edits}
    require(0 < len(edits) == len(pending) <= 100)
    # Selections in one sheet or slide share an XML root. Serialize it only once.
    changed = {}
    for part, root, node, key, _, value, editable in selections(archive, fmt):
        if key not in pending:
            continue
        if not editable or len(value) > 4000:
            return dict(error='OFFICE_READ_ONLY')
        replacement = pending.pop(key)
        require(0 < len(replacement) <= 4000 and replacement.strip() and replacement != value)
        require(changed.setdefault(part, root) is root)
        replace(node, fmt, replacement)
        if not pending:
            break
    if pending:
        return dict(error='SELECTION_NOT_FOUND')

    output = io.BytesIO()
    with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED) as dest:
        for name in archive.namelist():
            body = (etree.tostring(changed[name], encoding='UTF-8', xml_declaration=True)
                    if name in changed else archive.read(name))
            dest.writestr(name, body)
    require(output.tell() <= limit)
    return dict(data=base64.b64encode(output.getvalue()).decode('ascii'))


def process(req):
    if req.get('rows') and req['format'] == 'xlsx':
        return create_sheet(req['rows'])
    fmt = req['format']
    require(fmt in ('docx', 'xlsx', 'pptx'))
    data = base64.b64decode(req['data'], validate=True)
    preview = not req.get("edit") and "offset" not in req
    limit = (32 if preview or req.get("nodeDocument") is True else 8) << 20
    require(0 < len(data) <= limit)
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        parts = archive.infolist()
        require(len(parts) == len(set(archive.namelist())) <= 2500)
        require(sum(p.file_size for p in parts) <= 32 << 20)
        if 'offset' in req:
            return tool_page(archive, fmt, req['offset'])
        edit = req.get('edit')
        if edit:
            require(not any('vbaproject' in p.filename.lower() or '_xmlsignatures/' in p.filename.lower() for p in parts))
            return save_copy(archive, fmt, edit, limit)
        rows, size = [], 0
        decoration = None
        if fmt == 'xlsx' and 'xl/styles.xml' in archive.namelist():
            try:
                decoration = sheet_style(archive)
            except Exception:
                pass
        image_budget = [12, 3 << 20]
        illustrated = set()
        for part, root, node, key, label, value, editable in selections(archive, fmt):
            images = []
            if fmt != 'xlsx' and (fmt == 'docx' or part not in illustrated):
                illustrated.add(part)
                try:
                    images = pictures(archive, part, node if fmt == 'docx' else root, image_budget)
                except Exception:
                    pass
            if not value.strip() and not images:
                continue
            if len(rows) == 300 or size >= 16000:
                return dict(rows=rows, truncated=True)
            excerpt = value[:16000-size]
            rows.append(dict(key=key, label=label[:160], text=excerpt, editable=editable and len(value) <= 4000 and value == excerpt))
            if images:
                rows[-1]['images'] = images
            try:
                if decoration:
                    rows[-1]['style'] = decoration(node, excerpt)
                elif fmt != 'xlsx':
                    rows[-1]['style'] = paragraph_style(node, fmt)
            except Exception:
                pass  # Invalid optional styles must not hide the raw content.
            if excerpt != value:
                return dict(rows=rows, truncated=True)
            size += len(excerpt)
        return dict(rows=rows, truncated=False)


if __name__ == '__main__':
    try:
        print(json.dumps(process(json.load(sys.stdin)), ensure_ascii=False))
    except ImportError:
        print(json.dumps(dict(error='PARSER_MISSING')))
    except Exception:
        print(json.dumps(dict(error='INVALID_DOCUMENT')))
