/** The list in a value that may also be its JSON, or undefined */
function readList(value) {
  try {
    const list = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(list) ? list : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The answer that the AI gave to its own question, in the form that is graded:
 * true and false become the marks, and an answer in words the letter of its option
 * @param {{ options?: string|string[], correctAnswer?: any }} item
 * @param {string} questionType
 */
export function tidyEvalAnswer({ options, correctAnswer }, questionType) {
  if (questionType === 'true_false') {
    const text = String(correctAnswer).trim().toLowerCase();
    return { true: '✅', false: '❌' }[text] ?? correctAnswer;
  }
  if (questionType === 'single_choice' || questionType === 'multiple_choice') {
    const list = readList(options) ?? [];
    const letter = answer => {
      const text = String(answer).trim();
      const index = list.indexOf(answer);
      return /^[a-z]$/i.test(text) || index < 0 ? text.toUpperCase() : String.fromCharCode(65 + index);
    };
    if (questionType === 'single_choice') return letter(correctAnswer);
    return (readList(correctAnswer) ?? [correctAnswer]).map(letter);
  }
  if (correctAnswer === undefined || correctAnswer === null) return '';
  return typeof correctAnswer === 'object' ? JSON.stringify(correctAnswer) : String(correctAnswer);
}

/**
 * What is wrong with a test question, as texts; an empty list when nothing is
 * @param {{ question: string, options: string|string[], correctAnswer: string|string[] }} item
 * @param {string} questionType
 */
export function checkEvalQuestion({ question, options, correctAnswer }, questionType) {
  const errors = [];
  if (!question || typeof question !== 'string') errors.push('missing or invalid "question"');

  if (questionType === 'true_false') {
    if (correctAnswer !== '✅' && correctAnswer !== '❌') errors.push('"correctAnswer" must be "✅" or "❌"');
  } else if (questionType === 'single_choice' || questionType === 'multiple_choice') {
    const count = readList(options)?.length ?? 0;
    if (count < 2) errors.push('"options" must be a JSON array with at least 2 items');

    const letters = questionType === 'single_choice' ? [correctAnswer] : readList(correctAnswer);
    if (!letters?.length) errors.push('"correctAnswer" must be an array with at least 1 item');
    // With two options, only A and B name one
    for (const letter of letters ?? [])
      if (!/^[A-Z]$/.test(letter) || letter.charCodeAt(0) - 65 >= count)
        errors.push(`"${letter}" in "correctAnswer" is not the uppercase letter of one of the options`);
  } else if (!correctAnswer || typeof correctAnswer !== 'string') {
    errors.push('missing or invalid "correctAnswer"');
  }
  return errors;
}
