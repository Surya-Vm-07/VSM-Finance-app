import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The vendored browser build of ExcelJS, run in this realm the way the page runs it. */
export function loadExcelJS(): any {
  const code = readFileSync(join(__dirname, '..', 'vendor', 'exceljs-4.4.0.min.js'), 'utf8');
  const win: any = {};
  // eslint-disable-next-line no-new-func
  new Function('window', 'self', 'exports', 'module', 'define', code)(win, win, undefined, undefined, undefined);
  return win.ExcelJS;
}
