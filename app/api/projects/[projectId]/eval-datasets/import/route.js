import { NextResponse } from 'next/server';
import { db } from '@/lib/db/index';
import { nanoid } from 'nanoid';
import * as XLSX from 'xlsx';
import { jsonrepair } from 'jsonrepair';
import { withAuth } from '@/lib/auth/guard';
import { checkEvalQuestion } from '@/lib/util/eval-question';

/** The list in a cell such as ["a","b"] or ['a','b'], or undefined when it does not start like one */
function readList(text) {
  if (!text.startsWith('[')) return undefined;
  try {
    return JSON.parse(jsonrepair(text));
  } catch {
    // Refused below, because its parts would be wrong options
    return [];
  }
}

/**
 * Parse an Excel file
 */
function parseExcel(buffer, questionType) {
  const excelHeaders = {
    question: '\u9898\u76ee',
    correctAnswer: '\u6b63\u786e\u7b54\u6848',
    answer: '\u7b54\u6848',
    options: '\u9009\u9879'
  };

  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const sheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[sheetName];
  const rawData = XLSX.utils.sheet_to_json(sheet, { defval: '' });

  // A cell can hold a number, also 0
  const textOf = (row, ...columns) => {
    const column = columns.find(name => row[name] !== undefined && row[name] !== '');
    return column ? String(row[column]).trim() : '';
  };

  // Convert to normalized schema
  return rawData.map(row => {
    const item = {
      question: textOf(row, 'question', excelHeaders.question),
      correctAnswer: textOf(row, 'correctAnswer', excelHeaders.correctAnswer, excelHeaders.answer)
    };

    // Handle options (choice questions)
    if (questionType === 'single_choice' || questionType === 'multiple_choice') {
      const options = textOf(row, 'options', excelHeaders.options);
      // Fallback: split by separators
      if (options)
        item.options =
          readList(options) ??
          options
            .split(/[,;|，；]/)
            .map(o => o.trim())
            .filter(Boolean);
    }

    // Handle multiple-choice correctAnswer: a list, "A,B,C" or "ABC"
    if (questionType === 'multiple_choice') {
      const answer = item.correctAnswer.toUpperCase();
      item.correctAnswer =
        readList(item.correctAnswer) ??
        (/[,，]/.test(answer) ? answer.split(/[,，]/).map(a => a.trim()) : (answer.match(/[A-Z]/g) ?? []));
    }

    return item;
  });
}

/**
 * Parse a JSON file
 */
function parseJSON(content) {
  return JSON.parse(content);
}

/**
 * POST - Import evaluation datasets
 */
export const POST = withAuth({ scope: 'project' }, async (request, { params }) => {
  try {
    const { projectId } = params;
    const formData = await request.formData();

    const file = formData.get('file');
    const questionType = formData.get('questionType');
    const tags = formData.get('tags') || '';

    if (!file) {
      return NextResponse.json({ code: 400, error: 'Please upload a file' }, { status: 400 });
    }

    if (!questionType) {
      return NextResponse.json({ code: 400, error: 'Please select a question type' }, { status: 400 });
    }

    // Validate question type
    const validTypes = ['true_false', 'single_choice', 'multiple_choice', 'short_answer', 'open_ended'];
    if (!validTypes.includes(questionType)) {
      return NextResponse.json({ code: 400, error: `Unsupported question type: ${questionType}` }, { status: 400 });
    }

    // Get file extension
    const fileName = file.name;
    const fileExt = fileName.split('.').pop().toLowerCase();

    // Validate file type
    if (!['json', 'xls', 'xlsx'].includes(fileExt)) {
      return NextResponse.json(
        { code: 400, error: 'Unsupported file format. Please upload a json, xls, or xlsx file' },
        { status: 400 }
      );
    }

    // Read file content
    const buffer = await file.arrayBuffer();
    let data = [];

    // Parse file
    if (fileExt === 'json') {
      const content = new TextDecoder().decode(buffer);
      data = parseJSON(content);
    } else {
      data = parseExcel(Buffer.from(buffer), questionType);
    }

    if (!Array.isArray(data) || data.length === 0) {
      return NextResponse.json({ code: 400, error: 'File is empty or has an invalid format' }, { status: 400 });
    }

    // Validate data
    const errors = data.flatMap((item, i) =>
      checkEvalQuestion(item, questionType).map(error => `Item ${i + 1}: ${error}`)
    );
    if (errors.length > 0) {
      return NextResponse.json(
        {
          code: 400,
          error: 'Data validation failed',
          details: errors.slice(0, 10),
          totalErrors: errors.length
        },
        { status: 400 }
      );
    }

    // Prepare data
    const now = new Date();
    const evalDatasets = data.map(item => {
      // Normalize options
      let options = item.options;
      if (typeof options === 'string') {
        try {
          options = JSON.parse(options);
        } catch (e) {
          // Keep original on parse failure
        }
      }

      // Normalize correctAnswer
      let correctAnswer = item.correctAnswer;
      if (typeof correctAnswer === 'string' && questionType === 'multiple_choice') {
        try {
          correctAnswer = JSON.parse(correctAnswer);
        } catch (e) {
          // Keep original on parse failure
        }
      }

      return {
        id: nanoid(),
        projectId,
        question: item.question,
        questionType,
        options: options ? JSON.stringify(options) : '',
        // For multiple_choice, store correctAnswer as JSON array string
        correctAnswer: Array.isArray(correctAnswer) ? JSON.stringify(correctAnswer) : correctAnswer,
        tags: tags || '',
        note: '',
        createAt: now,
        updateAt: now
      };
    });

    // Batch insert
    const batchSize = 100;
    let insertedCount = 0;

    for (let i = 0; i < evalDatasets.length; i += batchSize) {
      const batch = evalDatasets.slice(i, i + batchSize);
      await db.evalDatasets.createMany({ data: batch });
      insertedCount += batch.length;
    }

    return NextResponse.json({
      code: 0,
      data: {
        total: insertedCount,
        questionType,
        tags
      },
      message: `Successfully imported ${insertedCount} evaluation items`
    });
  } catch (error) {
    console.error('[Import] Import failed:', error);
    return NextResponse.json(
      {
        code: 500,
        error: 'Import failed',
        message: error.message
      },
      { status: 500 }
    );
  }
});
