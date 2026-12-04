// SPDX-License-Identifier: Apache-2.0
import { wireText } from "./protocol.mjs";

const shellWord = (text) => `'${text.replaceAll("'", "'\"'\"'")}'`;
const str = (description) => ({ type: "string", description });
const spec = (name, description, properties, required) => ({ type: "function", function: { name, description,
  parameters: { type: "object", additionalProperties: false, properties, required } } });
export const workspaceDefinitions = [
  spec("task_inventory", "List project sources with type and filename revision clues. A newer filename is not reviewed authority.", {
    root: str("Project directory relative to the evaluator workdir"),
  }, ["root"]),
  spec("task_verify_artifact", "Reopen a requested deliverable at its exact task path and check structural format and digest. Not a geometry or engineering approval.", {
    path: str("Exact deliverable path from the prompt"), format: { type: "string", enum: ["ifc", "pdf", "docx", "xlsx", "zip", "json", "svg", "py"] },
    schema: { type: "string", enum: ["IFC4", "IFC4X3_ADD2"] },
  }, ["path", "format"]),
  spec("task_replay_generator", "Rerun a delivered Python generator in a fresh working directory populated with the listed files. The process is still in the ordinary evaluator task container. Check that the designated new artifact was produced.", {
    root: str("Project directory relative to the evaluator workdir"), script: str("Python generator path relative to the project"),
    inputs: { type: "array", items: str("Explicit ordinary file paths relative to the project; no directories or evaluation material") },
    output: str("Expected generated artifact path relative to the fresh directory"),
    format: { type: "string", enum: ["ifc", "pdf", "docx", "xlsx", "zip", "json", "svg", "py"] }, schema: { type: "string", enum: ["IFC4", "IFC4X3_ADD2"] },
  }, ["root", "script", "inputs", "output", "format"]),
];

// The evaluator, not this server, executes this bounded, static standard-library helper.
// Paths are passed as JSON argv data. The helper does not import a grader or walk outside the requested project.
const helper = String.raw`
import ast, hashlib, json, os, re, shutil, signal, subprocess, sys, tempfile, zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

EXCLUDE = {'.git', 'node_modules', 'tests', 'grading', 'grader', 'verifier', 'reference_answers', 'ground_truth', 'artifacts', 'solutions'}
CATEGORIES = {'.dwg':'CAD', '.dxf':'CAD', '.ifc':'BIM', '.rvt':'BIM', '.pdf':'document', '.docx':'document', '.doc':'document', '.txt':'document', '.md':'document', '.xlsx':'spreadsheet', '.xls':'spreadsheet', '.csv':'spreadsheet', '.eml':'correspondence', '.msg':'correspondence', '.png':'image', '.jpg':'image', '.tif':'image', '.zip':'archive'}
FORMATS = {'ifc','pdf','docx','xlsx','zip','json','svg','py'}
LIMIT = 256 * 1024 * 1024

def project_file(root, text):
    relative = Path(text)
    if relative.is_absolute() or any(p.casefold() in EXCLUDE or p in ('..', '') for p in relative.parts):
        raise ValueError('Choose an explicit project path without traversal or evaluation material.')
    selected = root / relative
    partial = root
    for part in relative.parts:
        partial = partial / part
        if partial.is_symlink():
            raise ValueError('A source path is a link. Use the actual project file.')
    return selected

def inventory(root):
    if not root.is_dir():
        raise ValueError('Choose an existing project directory.')
    rows = []
    clipped = False
    budget = 0
    for parent, directories, filenames in os.walk(root, followlinks=False):
        directories[:] = sorted(n for n in directories if n.casefold() not in EXCLUDE and not n.startswith('.') and not (Path(parent)/n).is_symlink())
        budget += len(directories) + len(filenames) + 1
        for n in sorted(filenames):
            if n.startswith('.'):
                continue
            file = Path(parent)/n
            if file.is_symlink() or not file.is_file():
                continue
            rel = str(file.relative_to(root))
            if len(rel.encode()) > 260:
                clipped = True
                continue
            signals = []
            for label, pat in [('superseded', r'(?i)\b(super[ _-]?seded|obsolete|cancelled)\b'), ('draft', r'(?i)\b(draft|prelim(?:inary)?|wip)\b'), ('supplement', r'(?i)\b(addend(?:um|a)|supplement(?:al)?|amendment)\b')]:
                if re.search(pat, n.replace('_', ' ')):
                    signals.append(label)
            revision = re.search(r'(?i)(?:^|[\s._-])rev(?:ision)?[\s._-]*([a-z0-9]{1,6})(?=$|[\s._-])', n)
            rows.append({'path':rel, 'type':CATEGORIES.get(file.suffix.casefold(),'other'), 'bytes':file.stat().st_size, 'clues':signals,
                'revisionClue':revision.group(1).upper() if revision else None, 'authority':'unreviewed'})
            if len(rows) == 120:
                return {'rows':rows, 'truncated':True, 'filesRead':False}
        if budget > 2500:
            return {'rows':rows, 'truncated':True, 'filesRead':False}
    return {'rows':rows, 'truncated':clipped, 'filesRead':False}

def inspect(path, format, schema):
    if format not in FORMATS or (schema and (format != 'ifc' or schema not in ('IFC4','IFC4X3_ADD2'))):
        raise ValueError('Select a supported format and apply a schema only to IFC.')
    if any(p.casefold() in EXCLUDE or p == '..' for p in path.parts) or any(p.is_symlink() for p in [path, *path.parents]) or not path.is_file() or path.suffix.casefold() != '.' + format:
        raise ValueError('The requested output is missing, a link, or has the wrong extension.')
    size = path.stat().st_size
    if size < 1 or size > LIMIT:
        raise ValueError('The requested output is empty or above the verifier byte limit.')
    with path.open('rb') as file:
        digest = hashlib.file_digest(file, 'sha256').hexdigest()
        file.seek(0)
        head = file.read(32768)
        file.seek(max(0,size-32768))
        tail = file.read()
    evidence = {'format':format, 'bytes':size, 'sha256':'sha256:'+digest, 'scope':'file structure only'}
    if format == 'ifc':
        found = re.search(rb"FILE_SCHEMA\s*\(\(\s*'([^']+)'\s*\)\s*\)", head)
        if not (head.startswith(b'ISO-10303-21;') and found and tail.rstrip().endswith(b'END-ISO-10303-21;')):
            raise ValueError('The file is missing the STEP IFC header or trailer.')
        evidence['schema'] = found.group(1).decode('ascii')
        if schema and evidence['schema'] != schema:
            raise ValueError('The IFC header does not match the requested schema.')
        evidence['scope'] = 'STEP header and trailer; no schema or geometry validation'
    elif format == 'pdf':
        if not (head.startswith(b'%PDF-') and b'startxref' in tail and tail.rstrip().endswith(b'%%EOF')):
            raise ValueError('The file does not have a PDF header and complete trailer.')
        evidence['scope'] = 'PDF header and trailer; no page rendering'
    elif format in ('zip','docx','xlsx'):
        with zipfile.ZipFile(path) as archive:
            entries = archive.infolist()
            if not entries or len(entries) > 4000 or sum(e.file_size for e in entries) > LIMIT:
                raise ValueError('The package entries are empty or above verification limits.')
            keys = {e.filename for e in entries}
            if len(keys) != len(entries) or any(Path(key).is_absolute() or '..' in Path(key).parts or '\\' in key for key in keys):
                raise ValueError('The package includes duplicate or invalid member paths.')
            required = {'docx': {'[Content_Types].xml','word/document.xml'}, 'xlsx': {'[Content_Types].xml','xl/workbook.xml'}}.get(format,set())
            if not required.issubset(keys) or archive.testzip() is not None:
                raise ValueError('The package has missing or corrupt members.')
            evidence['entries'] = len(entries)
            evidence['scope'] = 'package parts and byte integrity; no application rendering'
    elif format in ('json','svg','py'):
        if size > 16 * 1024 * 1024:
            raise ValueError('The text output is above its parser limit.')
        text = path.read_text(encoding='utf-8-sig')
        if format == 'json': json.loads(text)
        if format == 'py': ast.parse(text)
        if format == 'svg':
            if '<!DOCTYPE' in text or ET.fromstring(text).tag not in ('svg','{http://www.w3.org/2000/svg}svg'):
                raise ValueError('The output is not an ordinary SVG document.')
    return evidence

def replay(args):
    project = project_file(Path.cwd(), args['root'])
    names = [args['script']] + args['inputs']
    if len(set(names)) != len(names) or len(names) > 60 or not args['script'].endswith('.py'):
        raise ValueError('Choose one Python generator and at most 59 distinct input files.')
    inputs = [project_file(project, name) for name in names]
    if any(not f.is_file() for f in inputs) or sum(f.stat().st_size for f in inputs) > LIMIT:
        raise ValueError('Every input must exist as an ordinary file within the input byte limit.')
    with tempfile.TemporaryDirectory(prefix='mutiny-ple-replay-') as tmp:
        root = Path(tmp).resolve()
        for source, name in zip(inputs, names):
            target = project_file(root, name)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
        output = project_file(root, args['output'])
        if output.exists():
            raise ValueError('The generated artifact must be a new path, not an input file.')
        # This is the ordinary evaluator task subprocess, not execution on the model relay host.
        # Generated diagnostics are kept outside the harness logs.
        runner = subprocess.Popen([sys.executable,args['script']],cwd=root,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)
        try:
            exit_code = runner.wait(timeout=75)
        finally:
            try: os.killpg(runner.pid, signal.SIGKILL)
            except ProcessLookupError: pass
            runner.wait()
        if exit_code:
            raise ValueError('The generator did not succeed in a fresh directory with only its named inputs.')
        return {'replayed':True, 'scopeOfIsolation':'fresh working directory, not a separate filesystem sandbox', 'inputCount':len(inputs)-1, 'output':args['output'], **inspect(project_file(root, args['output']),args['format'],args.get('schema'))}

try:
    args = json.loads(sys.argv[2])
    if sys.argv[1] == 'inventory': result = inventory(project_file(Path.cwd(),args['root']))
    if sys.argv[1] == 'inspect': result = inspect(Path(args['path']),args['format'],args.get('schema'))
    if sys.argv[1] == 'replay': result = replay(args)
    print(json.dumps({'ok':True, **result}, ensure_ascii=False))
except Exception as failure:
    print(json.dumps({'ok':False,'error':str(failure)[:300]}))
`;

export async function inspectWorkspace(task, name, args) {
  const action = { task_inventory: "inventory", task_verify_artifact: "inspect", task_replay_generator: "replay" }[name];
  if (!action) throw new Error("Choose a known inspection operation.");
  for (const field of ({ inventory: ["root"], inspect: ["path", "format"], replay: ["root", "script", "output", "format"] }[action])) {
    wireText(args[field], field);
  }
  if (action === "replay") {
    if (!Array.isArray(args.inputs) || args.inputs.length > 59) throw new Error("List up to 59 explicit input files.");
    for (const path of args.inputs) wireText(path, "Input file path");
  }
  if (Buffer.byteLength(JSON.stringify(args)) > 30_000) throw new Error("Reduce the size of the file request.");
  const result = await task.request({ type: "exec", timeout_sec: 100, command: `python3 -c ${shellWord(helper)} ${action} ${shellWord(JSON.stringify(args))}` });
  if (result.exit_code !== 0 || result.truncated) return { ok: false, error: "The task did not return a complete verifier response." };
  return JSON.parse(result.output);
}
