import { measure } from '@permitzip/bim-units';
import { freezeQuantityHandoff, quantityHandoff, stageQuantityCsv } from '../src';
import { threeOffices } from './q7-fixtures';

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
