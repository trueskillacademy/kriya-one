// The PDF: every visible sheet one page wide, as many pages long as it needs. Works on a copy, the file stays as it is.
import { createEditSession, createGridMetrics, usedRange } from '../../../vendor/ooxml-sheet/core.js';
import { loadXlsx, saveXlsx } from './xlsx.js';

const OWN = '../../../vendor/ooxml-sheet/fonts/';
const FONTS = [
  ['Carlito', ['calibri', 'carlito', 'aptos', 'aptos narrow'], `${OWN}Carlito-`],
  ['Caladea', ['cambria', 'caladea'], `${OWN}Caladea-`],
  ['Tinos', ['times new roman', 'times', 'georgia', 'tinos'], `${OWN}Tinos-`],
  ['Cousine', ['courier new', 'courier', 'consolas', 'cousine'], `${OWN}Cousine-`],
  ['Liberation Sans', [], '../../../pdfview/pdfjs-4.10.38/standard_fonts/LiberationSans-'], // Arial, and all others
];
const FACES = [['Regular', false, false], ['Bold', true, false], ['Italic', false, true], ['BoldItalic', true, true]];

async function fontsFor(workbook) {
  const asked = new Set(['arial', ...workbook.styles.map((s) => s.font?.name), workbook.theme?.minorFont, workbook.theme?.majorFont].filter(Boolean).map((n) => n.toLowerCase()));
  const need = FONTS.filter(([name, names]) => name === 'Liberation Sans' || names.some((n) => asked.has(n)));
  const files = await Promise.all(need.flatMap(([name, names, base]) => FACES.map(async ([face, bold, italic]) => {
    const r = await fetch(new URL(`${base}${face}.ttf`, import.meta.url));
    if (!r.ok) throw new Error('A font for the PDF could not be loaded');
    const data = new Uint8Array(await r.arrayBuffer());
    const others = name === 'Liberation Sans' ? [...asked].filter((n) => !FONTS.some(([, list]) => list.includes(n))) : names.filter((n) => asked.has(n));
    return [...new Set([name, ...others])].map((family) => ({ family, bold, italic, data }));
  })));
  return files.flat();
}

export async function makePdf(source, fileName) {
  const { exportXlsxPdf } = await import('../../../vendor/ooxml-sheet/pdf.js');
  const workbook = await loadXlsx(await saveXlsx(source));
  const session = createEditSession(workbook);
  workbook.sheets.forEach((sheet, s) => {
    if (sheet.carriedSheet || sheet.state !== 'visible') return;
    const m = createGridMetrics(sheet, { zoom: 100 });
    let right = usedRange(sheet) ? m.colLeft(usedRange(sheet).end.col + 1) : 0;
    for (const { anchor } of sheet.drawings) if (anchor?.from) right = Math.max(right, anchor.to ? m.colLeft(anchor.to.col + 1) : m.colLeft(anchor.from.col) + (anchor.ext?.cx ?? 0) / 9525);
    // A sheet set up for printing keeps its paper and direction; else wide tables lie on their side.
    const was = sheet.pageSetup ?? {};
    session.setPageSetup(s, { fitToWidth: 1, fitToHeight: 0, scale: undefined, orientation: was.orientation ?? (right > 700 ? 'landscape' : 'portrait'), paperSize: was.paperSize ?? 9 });
  });
  const { bytes, report } = await exportXlsxPdf(workbook, { fonts: await fontsFor(workbook), fileName, defaultPaperSize: 9, maxPages: 2000 });
  return { bytes, report };
}
