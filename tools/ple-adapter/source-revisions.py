# SPDX-License-Identifier: Apache-2.0
"""Bounded source locators, evaluated inside the existing workspace helper."""
import csv
import email.policy
from email.parser import BytesParser
import io
import posixpath
import resource

READ_LIMIT = 12 * 1024 * 1024
EXCERPT_LIMIT = 700
SOURCE_KINDS = {
    '.txt': 'lines', '.md': 'lines', '.csv': 'csv_cell', '.xlsx': 'xlsx_cell',
    '.docx': 'docx_paragraph', '.eml': 'email', '.dxf': 'dxf_text', '.pdf': 'pdf_page',
}
SHEET_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
LINK_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'


class UnreadableSource(ValueError):
    pass


def int_at(spec, key, upper):
    value = spec.get(key)
    if type(value) is not int or not 1 <= value <= upper:
        raise ValueError(f'Provide a one-based {key} no greater than {upper}.')
    return value


def limited_text(text):
    text = ' '.join(text.split())
    if not text:
        raise UnreadableSource('The selected location yielded no readable text.')
    return {'status': 'located', 'text': text[:EXCERPT_LIMIT], 'clipped': len(text) > EXCERPT_LIMIT}


def requested_lines(text, spec):
    first = int_at(spec, 'first', 100_000)
    last = spec.get('last', first)
    if type(last) is not int or not first <= last <= first + 19:
        raise ValueError('Select at most 20 consecutive lines.')
    lines = text.splitlines()
    if last > len(lines):
        raise UnreadableSource('The requested lines are not present.')
    return '\n'.join(lines[first - 1:last])


def xml_member(archive, name):
    matches = [part for part in archive.infolist() if part.filename == name]
    if len(matches) != 1 or matches[0].file_size > READ_LIMIT:
        raise UnreadableSource('The requested package member is missing, ambiguous or too large.')
    source = archive.read(matches[0])
    if re.search(rb'<\s*!(?:DOCTYPE|ENTITY)', source, re.I):
        raise UnreadableSource('The package member uses a document type or entity declarations.')
    return ET.fromstring(source)


def read_xlsx(archive, spec):
    cell = str(spec.get('cell', '')).upper()
    if not re.fullmatch(r'[A-Z]{1,3}[1-9][0-9]{0,6}', cell):
        raise ValueError('Choose an exact XLSX cell such as F17.')
    query = {'s': SHEET_NS}
    book = xml_member(archive, 'xl/workbook.xml')
    sheets = [s for s in book.findall('s:sheets/s:sheet', query) if s.get('name') == spec.get('sheet')]
    if len(sheets) != 1:
        raise UnreadableSource('Choose a unique, exact XLSX sheet name.')
    relationships = xml_member(archive, 'xl/_rels/workbook.xml.rels')
    ref = sheets[0].get('{' + LINK_NS + '}id')
    targets = [row for row in relationships if row.get('Id') == ref and row.get('TargetMode') != 'External'
               and row.get('Type', '').endswith('/worksheet')]
    if len(targets) != 1:
        raise UnreadableSource('This workbook sheet has no unique internal worksheet.')
    target = targets[0].get('Target', '')
    path = posixpath.normpath(target.lstrip('/') if target.startswith('/') else 'xl/' + target)
    if not path.startswith('xl/') or '\\' in path:
        raise UnreadableSource('The workbook target is not an internal worksheet path.')
    rows = xml_member(archive, path).findall('.//s:sheetData/s:row/s:c', query)
    cells = [row for row in rows if row.get('r') == cell]
    if len(cells) != 1:
        raise UnreadableSource('This exact cell is empty or ambiguous.')
    row = cells[0]
    if row.find('s:f', query) is not None:
        raise UnreadableSource('This is a formula cell. Its cached value is not source authority.')
    if row.get('t') == 'e':
        raise UnreadableSource('The cell stores a spreadsheet error.')
    value = row.findtext('s:v', default='', namespaces=query)
    if row.get('t') == 'inlineStr':
        return ''.join(t.text or '' for t in row.findall('.//s:t', query))
    if row.get('t') == 's':
        entries = xml_member(archive, 'xl/sharedStrings.xml').findall('s:si', query)
        if not value.isdecimal() or int(value) >= len(entries):
            raise UnreadableSource('This shared-string cell references an unavailable value.')
        return ''.join(t.text or '' for t in entries[int(value)].findall('.//s:t', query))
    return value


def read_dxf(data, spec):
    handle = str(spec.get('handle', '')).upper()
    if not re.fullmatch(r'[0-9A-F]{1,16}', handle):
        raise ValueError('Provide the existing DXF TEXT, MTEXT or ATTRIB handle as hexadecimal.')
    lines = data.decode('utf-8-sig').splitlines()
    if len(lines) % 2:
        raise UnreadableSource('This source is not an ordinary, paired ASCII/UTF-8 DXF.')
    record, found, active = [], [], False
    for code, value in zip(lines[::2], lines[1::2]):
        code = code.strip()
        if code != '0':
            record.append((code, value))
            continue
        if record:
            typ = record[0][1].strip()
            if typ == 'SECTION':
                active = ('2', 'ENTITIES') in [(k, v.strip()) for k, v in record]
            elif typ == 'ENDSEC':
                active = False
            elif active and typ in ('TEXT', 'MTEXT', 'ATTRIB') and any(k == '5' and v.strip().upper() == handle for k, v in record):
                found.append(''.join(v for k, v in record if k in ('1', '3')).replace('\\P', '\n'))
        record = [(code, value)]
    if len(found) != 1:
        raise UnreadableSource('This handle does not name one supported text entity in the ENTITIES section.')
    return found[0]


def child_reader_limits():
    resource.setrlimit(resource.RLIMIT_FSIZE, (64 * 1024, 64 * 1024))
    resource.setrlimit(resource.RLIMIT_AS, (768 * 1024 * 1024, 768 * 1024 * 1024))


def read_pdf(data, spec):
    page = str(int_at(spec, 'page', 5000))
    program = shutil.which('pdftotext')
    if not program:
        raise UnreadableSource('This task image has no pdftotext reader. The PDF has not been read.')
    with tempfile.TemporaryFile() as output:
        p = subprocess.run([program, '-f', page, '-l', page, '-layout', '-nopgbrk', '-', '-'],
                           input=data, stdout=output, stderr=subprocess.DEVNULL, timeout=8, preexec_fn=child_reader_limits)
        if p.returncode:
            raise UnreadableSource('This PDF page did not return plain text within the reader limits.')
        output.seek(0)
        text = output.read().decode('utf-8')
    return requested_lines(text, spec) if 'first' in spec else text


def read_source_text(suffix, data, locator):
    kind = locator.get('kind')
    if SOURCE_KINDS.get(suffix) != kind:
        raise UnreadableSource('This format does not support the requested locator.')
    if data is None:
        raise UnreadableSource('The source is above the text-reader byte limit.')
    if kind == 'pdf_page':
        return read_pdf(data, locator)
    if kind == 'lines':
        return requested_lines(data.decode('utf-8-sig'), locator)
    if kind == 'csv_cell':
        row = int_at(locator, 'row', 100_000)
        col = int_at(locator, 'column', 1000)
        for i, record in enumerate(csv.reader(io.StringIO(data.decode('utf-8-sig'), newline='')), 1):
            if i == row and len(record) >= col:
                return record[col - 1]
        raise UnreadableSource('This CSV row and column do not contain a value.')
    if kind == 'dxf_text':
        return read_dxf(data, locator)
    if kind == 'email':
        message = BytesParser(policy=email.policy.default).parsebytes(data)
        section = locator.get('section')
        if section in ('Subject', 'Date', 'From', 'To'):
            return str(message.get(section, ''))
        if section == 'body':
            body = message.get_body(preferencelist=('plain',))
            if body is not None:
                return requested_lines(body.get_content(), locator)
        raise UnreadableSource('This email locator does not select a supported header or plain-text body.')
    if kind in ('docx_paragraph', 'xlsx_cell'):
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            if len(archive.infolist()) > 4000:
                raise UnreadableSource('Too many package entries to inspect.')
            if kind == 'xlsx_cell':
                return read_xlsx(archive, locator)
            ns = {'w': WORD_NS}
            doc = xml_member(archive, 'word/document.xml')
            paras = doc.findall('w:body/w:p', ns)
            n = int_at(locator, 'paragraph', 50_000)
            if n > len(paras):
                raise UnreadableSource('This top-level DOCX paragraph is absent.')
            return ''.join(t.text or '' for t in paras[n - 1].findall('.//w:t', ns))
    raise UnreadableSource('No supported source locator was selected.')


def pin_source(root, relative, locator=None):
    path = project_file(root, relative)
    if path.relative_to(root).as_posix() != relative or any(p.startswith('.') for p in Path(relative).parts):
        raise ValueError('Use a normalized, project-relative source path.')
    if not path.is_file() or path.stat().st_size > LIMIT:
        raise ValueError('Select an ordinary project source within the file size limit.')
    suffix = path.suffix.casefold()
    kind = SOURCE_KINDS.get(suffix)
    with path.open('rb') as stream:
        size = os.fstat(stream.fileno()).st_size
        data = stream.read(READ_LIMIT + 1) if locator and kind and size <= READ_LIMIT else None
        if data is not None and len(data) <= READ_LIMIT:
            size = len(data)
            sha = hashlib.sha256(data).hexdigest()
        else:
            data = None
            stream.seek(0)
            sha = hashlib.file_digest(stream, 'sha256').hexdigest()
    result = {'path': relative, 'sha256': 'sha256:' + sha, 'bytes': size, 'locatorKind': kind}
    if locator is None:
        return {**result, 'read': {'status': 'not_requested' if kind else 'unsupported'}}
    if not isinstance(locator, dict):
        raise ValueError('Use a locator object.')
    try:
        evidence = limited_text(read_source_text(suffix, data, locator))
    except (ValueError, KeyError, LookupError, TypeError, csv.Error, ET.ParseError,
            OSError, zipfile.BadZipFile, subprocess.TimeoutExpired) as err:
        detail = str(err) if isinstance(err, (UnreadableSource, ValueError)) else 'The selected source could not be opened at that location.'
        evidence = {'status': 'unreadable' if kind else 'unsupported', 'reason': detail[:200]}
    return {**result, 'locator': locator, 'read': evidence}


def normalize_quote(text):
    return ' '.join(text.split()).casefold()


def review_revisions(root, args):
    candidates = args['candidates']
    if len(set(candidates)) != len(candidates):
        raise ValueError('List each candidate path only once.')
    pins = {name: pin_source(root, name) for name in candidates}
    findings = {name: [] for name in candidates}
    for decision in args['decisions']:
        target = decision['target']
        cite = decision['cite']
        replaced_by = decision.get('replacedBy')
        state = decision['disposition']
        if target not in pins or state not in ('current', 'superseded'):
            raise ValueError('Decisions must name a candidate and current or superseded.')
        if (state == 'current' and replaced_by is not None) or (state == 'superseded' and (replaced_by not in pins or replaced_by == target)):
            raise ValueError('Superseded sources must point to a different known replacement.')
        item = pin_source(root, cite['path'], cite['locator'])
        quote = normalize_quote(cite['quote'])
        read = item['read']
        valid = (pins[target]['sha256'] == decision['targetSha256'] and item['sha256'] == cite['sha256']
                 and len(quote) >= 12 and read.get('status') == 'located'
                 and quote in normalize_quote(read.get('text', '')))
        findings[target].append({
            'disposition': state, 'replacedBy': replaced_by, 'checked': valid,
            'citation': {'path': item['path'], 'sha256': item['sha256'], 'locator': item['locator'],
                         **({'excerpt': cite['quote']} if valid else {'readStatus': read['status']})},
        })
    edges = {}
    current = []
    reasons = []
    for name in candidates:
        observed = findings[name]
        valid = {(f['disposition'], f['replacedBy']) for f in observed if f['checked']}
        if not observed:
            reasons.append({'path': name, 'code': 'no_reviewed_citation'})
        elif any(not f['checked'] for f in observed):
            reasons.append({'path': name, 'code': 'stale_or_unreadable_citation'})
        elif len(valid) != 1:
            reasons.append({'path': name, 'code': 'contradictory_dispositions'})
        else:
            state, nxt = next(iter(valid))
            if state == 'current':
                current.append(name)
            else:
                edges[name] = nxt
    if len(current) != 1:
        reasons.append({'code': 'no_unique_current', 'paths': current})
    else:
        for start in candidates:
            seen = set()
            cursor = start
            while cursor in edges and cursor not in seen:
                seen.add(cursor)
                cursor = edges[cursor]
            if cursor != current[0]:
                reasons.append({'path': start, 'code': 'no_chain_to_current'})
    resolved = not reasons
    return {
        'scope': args['scope'], 'resolved': resolved, 'current': current[0] if resolved else None, 'reasons': reasons,
        'rows': [{**pins[name], 'disposition': ('current' if name == current[0] else 'superseded') if resolved else 'unclear',
                  'citations': findings[name]} for name in candidates],
        'meaning': 'Caller-supplied dispositions with verified bytes and excerpts for these candidates only. No authorship, signature, or semantic authorization verified.',
    }
