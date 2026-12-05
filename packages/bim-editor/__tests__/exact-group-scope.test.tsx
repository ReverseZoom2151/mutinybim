/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { createShowcaseDemoModel } from '@permitzip/bim-first-party/seed'
import { asElementId, asRevision, executeCommand, type ModelState } from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { ElementOrganizationFields } from '../src/editor/organization/ElementOrganizationFields'
import { exactGroupScopes } from '../src/editor/organization/exact-group-scope'

function fixture(): ModelState {
  const showroom = createShowcaseDemoModel()
  const part = Object.values(showroom.elements).find((element) => element.kind === 'part')
  if (!part) throw new Error('Part missing from synthetic fixture')
  const type = showroom.elements[part.typeId]
  if (type?.kind !== 'part_type') throw new Error('Part type missing from synthetic fixture')
  const typeA = { ...type, id: asElementId('scope-type-a') }
  const typeB = { ...type, id: asElementId('scope-type-b') }
  const create = executeCommand(showroom, { type: 'create_group', groupId: 'target-group', name: 'Scope group' })
  if (!create.ok) throw new Error(create.error.message)
  return { ...create.model, elements: {
    ...create.model.elements,
    [typeA.id]: typeA,
    [typeB.id]: typeB,
    'scope-a1': { ...part, id: asElementId('scope-a1'), typeId: typeA.id },
    'scope-a2': { ...part, id: asElementId('scope-a2'), typeId: typeA.id },
    'scope-b1': { ...part, id: asElementId('scope-b1'), typeId: typeB.id },
    'scope-b2': { ...part, id: asElementId('scope-b2'), typeId: typeB.id },
    'scope-away': { ...part, id: asElementId('scope-away'), typeId: typeA.id },
  } }
}

const selected = ['scope-a1', 'scope-a2', 'scope-b1', 'scope-b2']

test('groups by exact type ID, not a shared type name or all instances in the model', () => {
  const model = fixture()
  const scopes = exactGroupScopes(model, [...selected, 'scope-a1', 'missing'])
  expect(scopes.find(({ key }) => key === 'type:scope-type-a')).toMatchObject({ label: expect.stringContaining('(scope-type-a)'), ids: ['scope-a1', 'scope-a2'] })
  expect(scopes.find(({ key }) => key === 'type:scope-type-b')).toMatchObject({ label: expect.stringContaining('(scope-type-b)'), ids: ['scope-b1', 'scope-b2'] })
  expect(scopes.find(({ key }) => key.startsWith('class:'))?.ids).toEqual(selected)
  expect(scopes.flatMap((scope) => scope.ids)).not.toContain('scope-away')
})

it.each(['light', 'dark'] as const)('scopes the group preview without changing the selection in %s mode', (colorScheme) => {
  const model = fixture()
  const submit = jest.fn(() => null)
  const { rerender } = render(<MutinyThemeProvider colorScheme={colorScheme}>
    <ElementOrganizationFields model={model} ids={selected} submit={submit} canEdit blockedReason="" />
  </MutinyThemeProvider>)
  const choose = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Scope of group and phase changes' })
  expect(choose.closest<HTMLElement>('[data-mutiny-root]')?.dataset.mutinyScheme).toBe(colorScheme)
  expect(choose.options[0]?.textContent).toBe('All selected (4)')
  expect(choose.querySelector('option[value="type:scope-type-a"]')?.textContent).toMatch(/scope-type-a.*2$/)
  fireEvent.change(choose, { target: { value: 'type:scope-type-a' } })
  expect(submit).not.toHaveBeenCalled()

  const openGroup = () => fireEvent.keyDown(screen.getByTestId('element-group'), { key: 'ArrowDown' })
  openGroup()
  fireEvent.click(screen.getByRole('option', { name: 'Scope group' }))
  expect(screen.getByRole('status').textContent).toContain('Applies to 2 of 2 selected.')
  expect(submit).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(submit).not.toHaveBeenCalled()
  expect(choose.value).toBe('type:scope-type-a')

  openGroup()
  fireEvent.click(screen.getByRole('option', { name: 'Scope group' }))
  fireEvent.click(screen.getByRole('button', { name: 'Apply group change' }))
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'assign_elements_to_group', groupId: 'target-group', ids: ['scope-a1', 'scope-a2'] }),
    expect.any(String),
  )
  expect(model.elements['scope-away']?.groupId).toBeUndefined()
  rerender(<MutinyThemeProvider colorScheme={colorScheme}>
    <ElementOrganizationFields model={model} ids={['scope-b1', 'scope-b2']} submit={submit} canEdit blockedReason="" />
  </MutinyThemeProvider>)
  expect(screen.getByText('Choose a new scope to continue.')).toBeTruthy()
  expect(screen.getByTestId<HTMLButtonElement>('element-group').disabled).toBe(true)
})

it.each(['light', 'dark'] as const)('reviews Built in on the exact scoped subset and preserves mixed demolition in %s mode', (colorScheme) => {
  const initial = fixture()
  const created = executeCommand(initial, { type: 'create_phase', phaseId: 'scope-renewal', name: 'Renewal', after: 'phase-new' })
  if (!created.ok) throw new Error(created.error.message)
  const model: ModelState = { ...created.model, elements: {
    ...created.model.elements,
    'scope-a1': { ...created.model.elements['scope-a1']!, phaseCreated: 'phase-existing', phaseDemolished: 'scope-renewal' },
    'scope-a2': { ...created.model.elements['scope-a2']!, phaseCreated: 'phase-new', phaseDemolished: 'phase-new' },
  } }
  const submit = jest.fn(() => null)
  const wrap = (state: ModelState) => <MutinyThemeProvider colorScheme={colorScheme}>
    <ElementOrganizationFields model={state} ids={selected} submit={submit} canEdit blockedReason="" />
  </MutinyThemeProvider>
  const { rerender } = render(wrap(model))
  const choose = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Scope of group and phase changes' })
  expect(choose.closest<HTMLElement>('[data-mutiny-root]')?.dataset.mutinyScheme).toBe(colorScheme)
  fireEvent.change(choose, { target: { value: 'type:scope-type-a' } })
  expect(screen.getByTestId('element-phase-created-current').textContent).toContain('Mixed Built in')
  const open = () => fireEvent.keyDown(screen.getByTestId('element-phase-created'), { key: 'ArrowDown' })
  const preview = () => { open(); fireEvent.click(screen.getByRole('option', { name: 'Renewal' })) }
  preview()
  const text = screen.getByRole('status').textContent
  expect(text).toContain('Applies to 1 of 2 selected.')
  expect(text).toContain('1 would be demolished before being built')
  expect(text).toContain('Built in before: Existing (1), New construction (1). New Built in: Renewal.')
  expect(submit).not.toHaveBeenCalled()
  const moved = { ...model, revision: asRevision(model.revision + 1) }
  rerender(wrap(moved))
  expect(screen.getByRole('status').textContent).toContain('The model or selection changed.')
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Apply Built in change' }).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  preview()
  fireEvent.click(screen.getByRole('button', { name: 'Apply Built in change' }))
  expect(submit).toHaveBeenCalledTimes(1)
  expect(submit).toHaveBeenCalledWith(
    { type: 'set_element_phases', phaseCreated: 'scope-renewal', ids: ['scope-a1'] }, expect.any(String),
  )
  expect(choose.value).toBe('type:scope-type-a')
  expect(model.elements['scope-a1']?.phaseDemolished).toBe('scope-renewal')
  expect(model.elements['scope-a2']?.phaseDemolished).toBe('phase-new')
  expect(model.elements['scope-away']?.phaseCreated).toBe(created.model.elements['scope-away']?.phaseCreated)
})

it.each(['light', 'dark'] as const)('uses the same exact type scope for bulk demolition and restore in %s mode', (colorScheme) => {
  const initial = fixture()
  // An authored phase ID can equal a former internal select sentinel.
  const next = executeCommand(initial, { type: 'create_phase', phaseId: 'none', name: 'Later work', after: 'phase-new' })
  if (!next.ok) throw new Error(next.error.message)
  let head: ModelState = { ...next.model, elements: {
    ...next.model.elements,
    'scope-a1': { ...next.model.elements['scope-a1']!, phaseCreated: 'phase-existing', phaseDemolished: 'none' },
    'scope-a2': { ...next.model.elements['scope-a2']!, phaseCreated: 'none' },
  } }
  const starting = head
  const submit = jest.fn((command: Parameters<typeof executeCommand>[1]) => {
    const result = executeCommand(head, command)
    if (!result.ok) return result.error.message
    head = { ...result.model, revision: asRevision(head.revision + 1) }
    return null
  })
  const wrap = () => <MutinyThemeProvider colorScheme={colorScheme}>
    <ElementOrganizationFields model={head} ids={selected} submit={submit} canEdit blockedReason="" />
  </MutinyThemeProvider>
  const { rerender } = render(wrap())
  const choose = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Scope of group and phase changes' })
  fireEvent.change(choose, { target: { value: 'type:scope-type-a' } })
  expect(screen.getByTestId('element-phase-demolished-current').textContent).toContain('Mixed Demolished in')

  const chooseNew = () => {
    fireEvent.keyDown(screen.getByTestId('element-phase-demolished'), { key: 'ArrowDown' })
    fireEvent.click(screen.getByRole('option', { name: 'New construction' }))
  }
  chooseNew()
  expect(screen.getByRole('status').textContent).toContain('Applies to 1 of 2 selected.')
  expect(screen.getByRole('status').textContent).toContain('1 would be demolished before being built')
  expect(screen.getByRole('status').textContent).toContain('Later work (1), Not demolished (1)')
  expect(submit).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(head).toBe(starting)

  chooseNew()
  head = { ...head, revision: asRevision(head.revision + 1) }
  rerender(wrap())
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Apply Demolished in change' }).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  chooseNew()
  fireEvent.click(screen.getByRole('button', { name: 'Apply Demolished in change' }))
  expect(submit).toHaveBeenLastCalledWith({
    type: 'set_element_phases', ids: ['scope-a1'], phaseDemolished: 'phase-new',
  }, expect.any(String))
  expect(head.elements['scope-a1']).toMatchObject({ phaseCreated: 'phase-existing', phaseDemolished: 'phase-new' })
  for (const id of ['scope-a2', 'scope-b1', 'scope-b2', 'scope-away']) expect(head.elements[id]).toBe(starting.elements[id])

  rerender(wrap())
  fireEvent.click(screen.getByTestId('element-undemolish'))
  expect(screen.getByRole('status').textContent).toContain('New Demolished in: Not demolished.')
  expect(submit).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Apply Demolished in change' }))
  expect(submit).toHaveBeenLastCalledWith({ type: 'set_element_phases', ids: ['scope-a1'], phaseDemolished: null }, expect.any(String))
  expect(head.elements['scope-a1']?.phaseDemolished).toBeUndefined()
  expect(head.elements['scope-a1']?.phaseCreated).toBe('phase-existing')
  expect(head.elements['scope-a1']?.groupId).toBe(starting.elements['scope-a1']?.groupId)
})
