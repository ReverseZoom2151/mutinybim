import { measure } from '@permitzip/bim-units';
import { freezeQuantityHandoff, QUANTITY_CSV_MARK_HEADER, quantityHandoff, stageQuantityCsv, suppliedQuantityMarkPageIds } from '../src';
import { commit, threeOffices } from './q7-fixtures';

const source = { name: 'synthetic-takeoff.csv', digest: `sha256:${'a'.repeat(64)}` };

it('keeps strict units, physical row origins and notes separate from measured evidence', () => {
  const staged = stageQuantityCsv('\ufefflabel,kind,quantity,unit,markup_note\r\n"West, face",area,12,ft2,"Blue\r\nmark ""A"""\r\nWrong,length,2,ea,\r\nFixture,count,4,ea,', source);
  expect(staged).toEqual({ source, status: 'evidence_only', rows: [
    { line: 2, label: 'West, face', quantity: measure('area', 12, 'ft2'), sourceUnit: 'ft2', markupNote: 'Blue\nmark "A"' },
    { line: 5, label: 'Fixture', quantity: measure('count', 4, 'ea'), sourceUnit: 'ea' },
  ], excluded: [{ line: 4, reason: expect.stringMatching(/unit does not match/) }] });
  const model = threeOffices();
  const before = quantityHandoff(model);
  const after = quantityHandoff(model, { suppliedCsv: staged });
  expect(after.modelQuantities).toEqual(before.modelQuantities);
  expect(after.pdfMeasurements).toEqual(before.pdfMeasurements);
  expect(after.scope).toEqual(before.scope);
  expect(JSON.parse(freezeQuantityHandoff(after)).suppliedCsv).toEqual(staged);
});

it('refuses ambiguous headers, broken quoting, out-of-range numbers and excessive row counts', () => {
  const header = 'label,kind,quantity,unit\n';
  expect(() => stageQuantityCsv('label,value\nFixture,3', source)).toThrow(/Use the header/);
  expect(() => stageQuantityCsv(`${header}"Open,count,3,ea`, source)).toThrow(/no closing quote/);
  expect(() => stageQuantityCsv(`${header}${'Fixture,count,3,ea\n'.repeat(201)}`, source)).toThrow(/at most 200/);
  expect(stageQuantityCsv(`${header}A,count,2.5,ea\nB,area,1e1000,m2\nC,length,0x3,m`, source).excluded.map((row) => row.line)).toEqual([2, 3, 4]);
});


describe('pinned CSV drawing marks', () => {
  const digest = 'sha256:' + 'b'.repeat(64);
  const marker = (label: string, id: string, page: number, drawDigest: string, shape: string, coordinates: string) =>
    [label, 'count', 17, 'ea', 'Supplied by reviewer', id, page, drawDigest, shape, coordinates].join(',');
  const base = threeOffices();
  const level = Object.values(base.elements).find((element) => element.kind === 'level')!;
  const add = (m: typeof base, id: string, pdfPage: number, sourceDigest?: string) =>
    commit(m, { type: 'place_underlay', underlayId: id, levelId: level.id, source: {
      format: 'pdf', provider: 'demo', ref: id + '-file', name: id + '.pdf', page: pdfPage, ...(sourceDigest ? { sourceDigest } : {}),
    } });
  const primary = add(base, 'r1', 1, digest);
  const model = add(add(primary, 'r2', 2, digest), 'r3', 1);
  const observed = new Map([
    ['r1', { digest, size: { x: 100, y: 80 } }],
    ['r2', { digest, size: { x: 30, y: 20 } }],
  ]);

  it('pins point, path and outline independently to the exact page without measuring the stated quantity', () => {
    const suppliedCsv = stageQuantityCsv([
      QUANTITY_CSV_MARK_HEADER,
      marker('Point', 'r1', 1, digest, 'point', '0 80'),
      marker('Line', 'r2', 2, digest, 'polyline', '0 0 | 30 20'),
      marker('Area', 'r1', 1, digest, 'polygon', '0 0 | 99 0 | 50 40'),
      'Note only,count,3,ea,No geometry,,,,,',
    ].join('\n'), source);
    expect(suppliedQuantityMarkPageIds(suppliedCsv)).toEqual(['r1', 'r2']);
    const before = quantityHandoff(model);
    const after = quantityHandoff(model, { suppliedCsv, observedMarkupPages: observed });
    expect(after.suppliedMarkups?.map((row) => [row.line, row.state])).toEqual([[2, 'on_page'], [3, 'on_page'], [4, 'on_page']]);
    expect(after.suppliedMarkups?.[0]).toMatchObject({ mark: { digest, points: [{ x: 0, y: 80 }] }, pageSize: { x: 100, y: 80 } });
    expect(after.suppliedCsv?.rows.map((row) => row.quantity.value)).toEqual([17, 17, 17, 3]);
    expect(after.modelQuantities).toEqual(before.modelQuantities);
    expect(after.pdfMeasurements).toEqual(before.pdfMeasurements);
    expect(after.scope).toEqual(before.scope);
    expect(after.capture).toEqual(before.capture);
    expect(JSON.parse(freezeQuantityHandoff(after)).suppliedMarkups).toEqual(after.suppliedMarkups);
  });

  it('keeps unavailable, unpinned, stale and invalid marks separate from the supplied quantities', () => {
    const suppliedCsv = stageQuantityCsv([
      QUANTITY_CSV_MARK_HEADER,
      marker('Out of bounds', 'r1', 1, digest, 'point', '101 15'),
      marker('Crosses itself', 'r1', 1, digest, 'polygon', '0 0 | 20 20 | 0 20 | 20 0'),
      marker('Unpinned', 'r3', 1, digest, 'point', '5 5'),
      marker('Wrong page', 'r2', 1, digest, 'point', '5 5'),
      marker('No drawing', 'absent', 1, digest, 'point', '5 5'),
      marker('Wrong shape', 'r1', 1, digest, 'polyline', '5 5'),
      marker('Bad proof', 'r1', 1, 'preview-' + digest, 'point', '5 5'),
      marker('Valid', 'r2', 2, digest, 'point', '5 5'),
    ].join('\n'), source);
    expect(suppliedCsv.excluded).toHaveLength(0);
    expect(suppliedCsv.rows).toHaveLength(8);
    const full = quantityHandoff(model, { suppliedCsv, observedMarkupPages: observed });
    expect(full.suppliedMarkups?.map((row) => row.state)).toEqual(['invalid', 'invalid', 'unread', 'stale', 'missing', 'invalid', 'invalid', 'on_page']);
    const inconsistent = new Map(observed);
    inconsistent.set('r2', { digest: 'sha256:' + 'c'.repeat(64), size: { x: 30, y: 20 } });
    expect(quantityHandoff(model, { suppliedCsv, observedMarkupPages: inconsistent }).suppliedMarkups?.[7]?.state).toBe('stale');
    inconsistent.set('r2', { digest: 'preview-' + digest, size: { x: 30, y: 20 } });
    expect(quantityHandoff(model, { suppliedCsv, observedMarkupPages: inconsistent }).suppliedMarkups?.[7]?.state).toBe('unread');
    expect(quantityHandoff(model, { suppliedCsv }).suppliedMarkups?.[7]?.state).toBe('unread');
    expect(JSON.parse(freezeQuantityHandoff(full)).suppliedMarkups[7].state).toBe('on_page');
  });

  it('bounds named pages and dense marks without measuring or excluding their quantity rows', () => {
    const suppliedCsv = stageQuantityCsv([QUANTITY_CSV_MARK_HEADER,
      marker('Dense', 'r1', 1, digest, 'polyline', Array(65).fill('1 1').join('|')),
      ...Array.from({ length: 21 }, (_, i) => marker('Mark', 'draw-' + i, 1, digest, 'point', '5 5')),
    ].join('\n'), source);
    expect(suppliedCsv.rows).toHaveLength(22);
    expect(suppliedQuantityMarkPageIds(suppliedCsv)).toHaveLength(20);
    expect(suppliedCsv.rows[0]?.markup).toEqual({ invalid: expect.stringMatching(/64 points/) });
    expect(suppliedCsv.rows[21]?.markup).toEqual({ invalid: expect.stringMatching(/20 named/) });
  });
});
