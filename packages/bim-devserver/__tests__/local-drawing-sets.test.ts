/** @jest-environment node */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { IssueSetResult, PrintSetResult } from '@permitzip/bim-editor/contracts/bim/drawing-set-results';
import { createLocalDataHost } from '../../bim-editor/src/host/local-data';
import { createDemoDrawingSets } from '../../bim-editor/demo/local-drawing-sets';
import type { SetStatus } from '../../bim-editor/src/editor/views-sheets/drawing-set-client';

const modelId = 'electrical-plan-demo';
const target = { modelId, projectId: modelId };

async function start(dir: string) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'packages/bim-devserver/src/server.ts'], {
    cwd: path.resolve(__dirname, '../../..'),
    env: { ...process.env, BIM_DEV_AUTHORITY_URL: '', BIM_DEV_NATIVE_SIGNIN: '0', BIM_DEV_BIND_HOST: '127.0.0.1',
      BIM_DEV_PORT: '0', BIM_DEV_EDITOR: 'lazy', BIM_DEV_MODEL: 'electrical-plan', BIM_DEV_DRAWING_SETS_DIR: dir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  let log = '';
  const timeout = setTimeout(() => child.kill('SIGKILL'), 35_000);
  const ready = new Promise<string>((resolve, reject) => {
    child.stdout.on('data', (data) => {
      log += data;
      const origin = log.match(/editor at (http:\/\/127\.0\.0\.1:\d+)\/m\//)?.[1];
      if (origin) resolve(origin);
    });
    child.stderr.on('data', (data) => { log += data; });
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`Demo exited (${code}). ${log}`)));
  });
  try {
    const origin = await ready;
    const get = (href: string, init?: RequestInit) => fetch(new URL(href, origin), init);
    const { drawingSets } = createLocalDataHost(undefined, createDemoDrawingSets('Priya', (href, init) => get(String(href), init)));
    if (!drawingSets) throw new Error('The local data host has no drawing set port.');
    return { get, drawingSets, stop: async () => { child.kill('SIGKILL'); await exited; } };
  } finally { clearTimeout(timeout); }
}

it('prints and issues from the saved model, with the same PDF and history available after a restart', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mutiny-local-sets-'));
  let server: Awaited<ReturnType<typeof start>> | undefined;
  try {
    server = await start(dir);
    expect(await (await server.get('/demo-config.json')).json()).toMatchObject({ authority: 'in-process', drawingSets: true });
    const before = await (await server.drawingSets.status(target)).json() as SetStatus;
    expect(before).toMatchObject({ check: { status: 'ready' }, history: { lastPrint: null, issues: [] } });
    if (before.check.status !== 'ready') throw new Error(before.check.message);
    const sheets = [before.check.sheets[0]!.number];
    const printed = await (await server.drawingSets.print({ ...target, input: { sheets } })).json() as PrintSetResult;
    expect(printed).toMatchObject({ status: 'printed', sheets: [{ number: sheets[0] }] });
    if (printed.status !== 'printed') throw new Error(printed.message);
    const reviewed = await (await server.drawingSets.status({ ...target, sheets })).json() as SetStatus;
    expect(reviewed).toMatchObject({ check: { comparison: { status: 'matches_print' } }, history: { lastPrint: { printedByName: 'Priya' } } });
    if (reviewed.check.status !== 'ready') throw new Error(reviewed.check.message);
    const addRevision = { number: reviewed.check.nextRevision, date: '2026-12-02', description: 'Local review' };
    const input = { name: 'Local review', sheets, expectedRevision: reviewed.check.revision, addRevision };
    const stale = await (await server.drawingSets.issue({ ...target, input: { ...input, expectedRevision: input.expectedRevision + 1 } })).json();
    expect(stale).toMatchObject({ status: 'refused' });
    const issued = await (await server.drawingSets.issue({ ...target, input })).json() as IssueSetResult;
    expect(issued).toMatchObject({ status: 'issued', revision: input.expectedRevision + 1, sheets: [{ number: sheets[0], revision: addRevision.number }], filed: { status: 'not_filed' } });
    if (issued.status !== 'issued') throw new Error(issued.message);
    expect(await (await server.drawingSets.issue({ ...target, input })).json()).toMatchObject({ status: 'already_issued', issueId: issued.issueId });
    expect(await (await server.get(issued.manifestUrl)).json()).toMatchObject({ modelRevision: issued.revision, pdfSha256: issued.pdfSha256 });
    const pdf = await server.get(issued.downloadUrl);
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    const bytes = Buffer.from(await pdf.arrayBuffer());
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(issued.pdfSha256);

    await server.stop();
    server = await start(dir);
    const reopened = await (await server.drawingSets.status(target)).json();
    expect(reopened).toMatchObject({ history: { lastPrint: { downloadUrl: printed.downloadUrl, sheets }, issues: [{ name: 'Local review', downloadUrl: issued.downloadUrl }] } });
    expect(Buffer.from(await (await server.get(issued.downloadUrl)).arrayBuffer())).toEqual(bytes);
    expect((await server.drawingSets.status({ ...target, projectId: 'other-project' })).status).toBe(404);
    expect((await server.drawingSets.status({ projectId: 'other-project', modelId: 'other-project' })).status).toBe(404);
    expect((await server.get(issued.downloadUrl, { headers: { origin: 'https://other.example' } })).status).toBe(403);
    expect((await server.get('/api/local/drawing-sets/file?path=projects%2Fother-project%2Fbuilding-model%2Fissues%2F123%2Fmanifest.json')).status).toBe(404);
    expect((await server.get(issued.manifestUrl.replace('manifest.json', '..%2Fmanifest.json'))).status).toBe(404);
  } finally {
    await server?.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 90_000);
