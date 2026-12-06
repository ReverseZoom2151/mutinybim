/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { asElementId } from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { AnswerQuestionDialog } from '../src/editor/questions/AnswerQuestionDialog'
import type { QuestionRow } from '../src/editor/questions/question-rows'

const row: QuestionRow = {
  id: asElementId('review-question'), number: 'Q-1', text: 'Review the revised supply route', type: 'question', typeLabel: 'Question',
  status: 'open', statusLabel: 'Open', askOf: 'Mechanical review', askOfLabel: 'Mechanical review', about: '', elementIds: [],
  blocksIssue: false, closeBy: null, answer: null, modelAnswer: null, anchorGone: false, staleWords: null,
}
const review = {
  assignmentDigest: `sha256:${'a'.repeat(64)}`, inputDigest: `sha256:${'b'.repeat(64)}`, requestDigest: `sha256:${'c'.repeat(64)}`,
  pdf: { page: 2, digest: `sha256:${'d'.repeat(64)}` },
}

it.each(['light', 'dark'] as const)('shows the exact input and sends the receipt only by opt-in in %s', (scheme) => {
  const submit = jest.fn(() => 'The input has changed.');
  render(<MutinyThemeProvider colorScheme={scheme}><AnswerQuestionDialog row={row} namedReview={review} submit={submit} onClose={() => undefined} /></MutinyThemeProvider>);
  expect(document.querySelector<HTMLElement>('[data-mutiny-root]')?.dataset.mutinyScheme).toBe(scheme);
  expect(screen.getByText(/PDF page 2, file dddddddddddd/)).toBeVisible();
  fireEvent.change(screen.getByTestId('questions-answer-text'), { target: { value: 'Reviewed the route.' } });
  fireEvent.click(screen.getByTestId('questions-answer-save'));
  expect(submit.mock.calls[0]).toEqual([{ type: 'answer_question', questionId: row.id, answer: 'Reviewed the route.', status: 'answered' }, 'Answer question']);
  fireEvent.click(screen.getByRole('checkbox', { name: /record my named review/i }));
  fireEvent.click(screen.getByTestId('questions-answer-save'));
  expect(submit.mock.calls[1]).toEqual([{ type: 'answer_question', questionId: row.id, answer: 'Reviewed the route.', status: 'answered', reviewedRequestDigest: review.requestDigest }, 'Answer question']);
  expect(screen.getByTestId('questions-answer-refusal')).toHaveTextContent('The input has changed.');
});
