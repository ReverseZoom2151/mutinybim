/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { createShowcaseDemoModel } from '@permitzip/bim-first-party/seed'
import { asElementId, executeCommand, type ModelState } from '@permitzip/bim-kernel'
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
  const choose = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Scope of this group change' })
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
