// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { createShowcaseDemoModel } from '@permitzip/bim-first-party/seed'
import { buildSheetSceneFor } from '@permitzip/bim-kernel'
import { pressurizationView } from '../src/editor/balance/pressurization-rows'

installFirstPartyAddOns()

it('shows both streams on M-301 and in the building detail but warns once about the unassigned ERV', () => {
  const model = createShowcaseDemoModel('erv-editor')
  const view = pressurizationView(model.elements, { kind: 'model' })
  const building = view.rows.find((row) => row.id === 'building')
  expect(building?.net).toBe('+150 cfm')
  expect(building?.items.filter((item) => item.partId === 'erv-1').map((item) => item.id)).toEqual([
    'erv-1:exhaust',
    'erv-1:outdoor_air',
  ])
  expect(view.unassigned.filter((label) => label === 'ERV-1')).toHaveLength(1)
  const printed = buildSheetSceneFor(model, 'sheet-m301', { projectName: 'ERV streams' })
    .primitives.flatMap((p) => p.kind === 'text' ? [p.text] : [])
  expect(printed).toEqual(expect.arrayContaining(['−400 (planned)', '+450 (planned)']))
}, 120_000)
