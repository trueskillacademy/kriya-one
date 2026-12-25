// .xlsx in and out. The editor's own functions guess the kind: unknown bytes become a .csv, and saving without a kind
// writes a .csv. Here only .xlsx goes in or out, and what is not one never reaches a file of the person's.
import { loadWorkbook, saveWorkbook } from '../../../vendor/ooxml-sheet/core.js';

const isZip = (b) => b.length > 100 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;

export async function loadXlsx(bytes) {
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error('This file has a password or is an old .xls. Sheet cannot open it: save it as .xlsx without a password first');
  if (!isZip(bytes)) throw new Error('This is not an Excel file, or it is damaged');
  return loadWorkbook(bytes);
}
export async function saveXlsx(workbook) {
  const bytes = await saveWorkbook(workbook, 'xlsx');
  if (!isZip(bytes)) throw new Error('The Excel file could not be made. Nothing was written');
  return bytes;
}
