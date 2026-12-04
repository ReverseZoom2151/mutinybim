# SPDX-License-Identifier: Apache-2.0
"""Reopen document deliverables using independent task-side format readers."""


def independent_document(path, format):
    unavailable = {
        'pdf': 'Poppler pdfinfo', 'docx': 'python-docx', 'xlsx': 'openpyxl',
    }[format]
    try:
        if format == 'pdf':
            program = shutil.which('pdfinfo')
            if not program:
                raise ImportError()
            with tempfile.TemporaryFile() as output:
                result = subprocess.run([program, str(path.absolute())], stdout=output, stderr=subprocess.DEVNULL,
                                        timeout=18, preexec_fn=child_reader_limits,
                                        env={**os.environ, 'LC_ALL': 'C'})
                output.seek(0)
                fields = output.read().decode('utf-8', errors='replace')
                pages = re.search(r'^Pages:\s*([1-9][0-9]*)\s*$', fields, re.MULTILINE)
                if result.returncode or not pages:
                    return {'ok': False, 'available': True, 'reader': unavailable, 'error': 'The PDF did not reopen with a readable page count.'}
            return {'ok': True, 'available': True, 'reader': unavailable, 'pages': int(pages[1]),
                    'scope': 'Independent page-tree readback. Does not verify page appearance or OCR.'}
        if format == 'docx':
            import docx
            document = docx.Document(str(path))
            return {'ok': True, 'available': True, 'reader': unavailable, 'readerVersion': docx.__version__,
                    'paragraphs': len(document.paragraphs), 'tables': len(document.tables),
                    'scope': 'Reopened document and its first-level body. Does not verify page layout.'}
        import openpyxl
        book = openpyxl.load_workbook(str(path), read_only=True, data_only=False, keep_links=False)
        try:
            sheets = book.worksheets
            for sheet in sheets:
                # Materialize a bounded range to reject unreadable initial worksheet content.
                tuple(sheet.iter_rows(min_row=1, max_row=5, min_col=1, max_col=32, values_only=True))
            return {'ok': len(sheets) > 0, 'available': True, 'reader': unavailable,
                    'readerVersion': openpyxl.__version__, 'worksheets': len(sheets),
                    'scope': 'Reopened workbook and sampled the start of each worksheet. No formula recalculation.'}
        finally:
            book.close()
    except ImportError:
        return {'ok': False, 'available': False, 'reader': unavailable, 'error': 'This task has no usable independent document reader.'}
    except Exception:
        return {'ok': False, 'available': True, 'reader': unavailable, 'error': 'The independent reader could not reopen this artifact within its limits.'}


def not_a_json_constant(value):
    raise ValueError(f'{value} is not a JSON number.')
