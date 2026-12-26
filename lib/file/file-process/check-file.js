import { FILE } from '@/constant';

const SUPPORTED = /\.(md|txt|docx|pdf|epub)$/i;

/** Sorts the chosen files into those that can be uploaded, those that are too large, and those of another type */
export function checkFiles(files) {
  const unsupported = files.filter(({ name }) => !SUPPORTED.test(name));
  const tooLarge = files.filter(file => !unsupported.includes(file) && file.size > FILE.MAX_FILE_SIZE);
  const valid = files.filter(file => !unsupported.includes(file) && !tooLarge.includes(file));
  return { valid, tooLarge, unsupported };
}
