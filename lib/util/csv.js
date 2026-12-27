/**
 * The rows of a CSV text, as objects with the names of its first row. A quoted field may hold commas, line breaks and ""
 * @param {string} text
 * @returns {object[]}
 */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  const endField = () => {
    row.push(field.trim());
    field = '';
  };
  const endRow = () => {
    endField();
    if (row.some(Boolean)) rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') field += text[++i];
      else quoted = false;
    } else if (char === '"' && !field.trim()) {
      // Only at the start: the sign of 5" is part of the text
      field = '';
      quoted = true;
    } else if (char === ',') endField();
    else if (char === '\n') endRow();
    else field += char;
  }
  endRow();

  const [names = [], ...values] = rows;
  return values.map(cells => Object.fromEntries(names.map((name, i) => [name, cells[i] ?? ''])));
}

/** One row of a CSV text. Every cell is quoted, so that it may hold commas, line breaks and quotes */
export const csvRow = cells => cells.map(cell => `"${String(cell ?? '').replaceAll('"', '""')}"`).join(',');
