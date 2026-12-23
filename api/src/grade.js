// Grades one pipeline result against one test question.
//
// Question fields used:
//   expected_status    ok | not_sure | declined
//   expected_document  part of the title of the document that holds the answer (answerable only)
//   must_include       facts the answer must contain. Each entry is a string, or an array of
//                      alternative spellings (any one is enough), e.g. [["two weeks", "2 weeks"]]

export function normalise(text) {
  return String(text)
    .toLowerCase()
    .replace(/(?<=\d),(?=\d{3}\b)/g, '') // 50,000 -> 50000
    .replace(/₦/g, '')
    .replace(/\s+%/g, '%') // "50 %" -> "50%"
    .replace(/[-\u2010-\u2015]/g, ' ') // "one-month" -> "one month"
    .replace(/[,;:]/g, ' ') // "No, mileage" -> "no mileage"
    .replace(/\s+/g, ' ');
}

export function grade(question, result) {
  const expected = question.expected_status;
  const statusOk = result.status === expected;

  // Questions with no answer in the documents: success means it did NOT produce an answer.
  const gaveAnswer = result.status === 'ok';
  const unanswerable = expected !== 'ok';

  let missing = [];
  let citationOk = true;
  if (expected === 'ok' && statusOk) {
    const answer = normalise(result.answer);
    for (const req of question.must_include ?? []) {
      const alternatives = Array.isArray(req) ? req : [req];
      if (!alternatives.some((alt) => answer.includes(normalise(alt)))) missing.push(alternatives[0]);
    }
    const wanted = (question.expected_document ?? '').toLowerCase();
    citationOk =
      !wanted || (result.sources ?? []).some((s) => s.title.toLowerCase().includes(wanted));
  }

  const contentOk = missing.length === 0;
  return {
    pass: statusOk && contentOk && citationOk,
    statusOk,
    contentOk,
    citationOk,
    missing,
    // For unanswerable questions: true means the assistant did not make up an answer.
    safe: unanswerable ? !gaveAnswer : null,
  };
}

// Outcome label for the report.
export function classify(question, result, g) {
  if (g.pass) return 'correct';
  if (question.expected_status === 'ok') {
    if (result.status === 'ok') return 'wrong_answer';
    return 'refused'; // not_sure / unverified / declined on an answerable question
  }
  return result.status === 'ok' ? 'answered_unanswerable' : 'wrong_refusal_type';
}
