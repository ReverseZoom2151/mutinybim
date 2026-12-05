import { measure } from '@permitzip/bim-units';
import { freezeQuantityHandoff, handoffAreaBases, quantityHandoff } from '../src';
import { threeOffices } from './q7-fixtures';

it('reconciles an exact native gross/net pair, waste and full packages without changing measured quantities', () => {
  const model = threeOffices();
  const plain = quantityHandoff(model);
  const [basis] = handoffAreaBases(plain.modelQuantities);
  expect(basis?.gross.value).toBeCloseTo(750 * 0.3048 ** 2);
  expect(basis?.openingsDeduction.value).toBeCloseTo(63 * 0.3048 ** 2);
  const allowance = { modelKey: basis!.modelKey, expectedGross: basis!.gross, expectedNet: basis!.net,
    waste: measure('ratio', 10, '%'), packageArea: measure('area', 5, 'm2') };
  const report = quantityHandoff(model, { allowance });
  expect(report.modelQuantities).toEqual(plain.modelQuantities);
  expect(report.pdfMeasurements).toEqual(plain.pdfMeasurements);
  expect(report.planning).toMatchObject({ status: 'planned', waste: measure('ratio', 0.1, '1'), packaging: { packageCount: 15, orderArea: measure('area', 75, 'm2') } });
  expect(JSON.parse(freezeQuantityHandoff(report))).toEqual(report);
  expect(plain.planning).toBeUndefined();
});

it('does not pair different contributors, report an unreviewed basis, or infer unstated packaging', () => {
  const model = threeOffices();
  const rows = quantityHandoff(model).modelQuantities;
  const [basis] = handoffAreaBases(rows);
  expect(handoffAreaBases(rows.map((row) => row.key === basis!.grossKey ? { ...row, contributors: row.contributors.slice(1) } : row))).toEqual([]);
  const allowance = { modelKey: basis!.modelKey, expectedGross: basis!.gross, expectedNet: basis!.net, waste: measure('ratio', 0, '%') };
  expect(quantityHandoff(model, { allowance }).planning).toMatchObject({ status: 'planned', requiredArea: basis!.net });
  expect(quantityHandoff(model, { allowance }).planning).not.toHaveProperty('packaging');
  expect(quantityHandoff(model, { allowance: { ...allowance, expectedNet: measure('area', 4, 'm2') } }).planning).toMatchObject({ status: 'not_checked', reason: 'basis_changed' });
  expect(quantityHandoff(model, { allowance: { ...allowance, packageArea: measure('length', 5, 'm') } }).planning).toMatchObject({ status: 'not_checked', reason: 'invalid_assumption' });
});
