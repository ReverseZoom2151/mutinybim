/** @jest-environment jsdom */
/**
 * The marker survives drawing: a confirmation opened from an approval control
 * is drawn in a portal, outside any marked parent, so it carries the marker
 * itself (#3449, slice 2).
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import { asRevision, DEFAULT_SETTINGS, type ModelState } from '@permitzip/bim-kernel'
import { APPROVAL_CONTROL_ATTRIBUTE, APPROVAL_CONTROL_SELECTOR, Button } from '@permitzip/bim-ui'
import { BranchApprovalDialog } from '../src/editor/branches/BranchApprovalDialog'
import { ConfirmAction } from '../src/ui/confirm-action'

it('marks the trigger and the confirmation of an approval ConfirmAction', () => {
  const onConfirm = jest.fn()
  render(<ConfirmAction title="Merge into Main?" confirmLabel="Confirm merge" onConfirm={onConfirm} approval="pull-request-merge">
    <Button>Merge pull request</Button>
  </ConfirmAction>)
  const trigger = screen.getByRole('button', { name: 'Merge pull request' })
  expect(trigger).toHaveAttribute(APPROVAL_CONTROL_ATTRIBUTE, 'pull-request-merge')
  fireEvent.click(trigger)
  const confirm = screen.getByRole('button', { name: 'Confirm merge' })
  expect(confirm.closest(APPROVAL_CONTROL_SELECTOR)).toHaveAttribute(APPROVAL_CONTROL_ATTRIBUTE, 'pull-request-merge')
  expect(trigger.contains(confirm)).toBe(false)
})

it('leaves an ordinary ConfirmAction unmarked', () => {
  render(<ConfirmAction title="Delete it?" onConfirm={jest.fn()}><Button>Delete</Button></ConfirmAction>)
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  expect(document.querySelector(APPROVAL_CONTROL_SELECTOR)).toBeNull()
})

it('marks every control of the branch approval rule', () => {
  const main: ModelState = { modelId: 'sample', revision: asRevision(8), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  render(<BranchApprovalDialog main={main} pending={false} submit={jest.fn(() => null)} onClose={jest.fn()} />)
  const controls = [...screen.getAllByRole('button'), screen.getByRole('combobox')]
  expect(controls.length).toBeGreaterThan(2)
  for (const control of controls) expect(control.closest(APPROVAL_CONTROL_SELECTOR)).toHaveAttribute(APPROVAL_CONTROL_ATTRIBUTE, 'branch-approval-rule')
})
