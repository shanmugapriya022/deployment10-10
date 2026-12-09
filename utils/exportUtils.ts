import { saveAs } from 'file-saver';
import ExcelJS from 'exceljs';
import { getProjectCreditSummary, getProjectPlanSync } from '../services/tokenConsumptionService';
import { toast } from 'sonner';
import { toSafeSheetName } from './spreadsheetUtils';

export interface PreparedExportDownload {
  blob: Blob;
  fileName: string;
}

/**
 * Checks if the current or specified project has exhausted its credit pool or is expired/gated.
 */
export const isProjectCreditExhausted = (projectId?: string, projectName?: string): boolean => {
  if (typeof window === 'undefined') return false;
  try {
    const activeProjId = projectId || (window as any).__automatiqa_active_project_id || localStorage.getItem('automatiqa_active_project_id') || undefined;
    const activeProjName = projectName || (window as any).__automatiqa_active_project_name || localStorage.getItem('automatiqa_active_project_name') || undefined;
    const summary = getProjectCreditSummary(activeProjId, activeProjName);
    const plan = getProjectPlanSync(activeProjId, activeProjName);
    return summary.remainingCredits <= 0 || (plan.remainingCredits !== undefined && plan.remainingCredits <= 0) || summary.isGated;
  } catch (e) {
    return false;
  }
};

/**
 * Escapes a cell value for standard CSV (RFC 4180)
 */
export const escapeCsvCell = (val: any): string => {
  if (val === null || val === undefined) return '""';
  const str = String(val);
  // If the cell contains quotes, commas, or newlines, enclose in quotes and double internal quotes
  if (str.includes('"') || str.includes(',') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return `"${str}"`;
};

/**
 * Converts an array of objects to standard CSV string
 */
export const jsonToCsvString = (data: Record<string, any>[]): string => {
  if (!data || data.length === 0) return '';
  const headers = Object.keys(data[0]);
  const headerRow = headers.map(escapeCsvCell).join(',');
  const rows = data.map(item => 
    headers.map(h => escapeCsvCell(item[h] ?? '')).join(',')
  );
  return [headerRow, ...rows].join('\r\n');
};

/**
 * Fallback browser download trigger using DOM element
 */
const triggerBlobDownloadFallback = (blob: Blob, filename: string) => {
  try {
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.style.display = 'none';
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
    }, 1000);
  } catch (err) {
    console.error('[exportUtils] Fallback download failed:', err);
  }
};

/** Excel caps a single cell at 32,767 characters. */
const EXCEL_MAX_CELL_LENGTH = 32767;

export { toSafeSheetName };

/** Removes characters that browsers or operating systems reject in file names. */
export const toSafeFileName = (fileName: string): string =>
  String(fileName || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\s+/g, '_').trim() || 'export';

const toExcelCellValue = (value: any): any => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean' || value instanceof Date) return value;
  const text = Array.isArray(value)
    ? value.map(item => (typeof item === 'object' && item !== null ? JSON.stringify(item) : String(item ?? ''))).join('\n')
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value);
  return text.length > EXCEL_MAX_CELL_LENGTH ? `${text.slice(0, EXCEL_MAX_CELL_LENGTH - 15)}... [truncated]` : text;
};

/** Builds an Excel file without triggering a browser download. */
export const prepareExcelDownload = async (
  data: Record<string, any>[],
  fileName: string,
  sheetName: string = 'Sheet1'
): Promise<PreparedExportDownload> => {
  const baseName = toSafeFileName(fileName.replace(/\.xlsx$/i, ''));
  const safeName = `${baseName}.xlsx`;
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet(toSafeSheetName(sheetName));
  if (data.length > 0) {
    // Rows can carry different keys (custom field layouts); use their union.
    const headers = Array.from(new Set(data.flatMap(item => Object.keys(item || {}))));
    worksheet.addRow(headers);
    data.forEach(item => worksheet.addRow(headers.map(header => toExcelCellValue(item?.[header]))));
  }

  const buffer = await workbook.xlsx.writeBuffer();
  const arrayBuffer = new Uint8Array(buffer).slice().buffer as ArrayBuffer;
  return {
    blob: new Blob([arrayBuffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    }),
    fileName: safeName
  };
};

/** Builds a CSV file without triggering a browser download. */
export const prepareCsvDownload = (
  data: Record<string, any>[] | string,
  fileName: string
): PreparedExportDownload => {
  const safeName = `${toSafeFileName(fileName.replace(/\.csv$/i, ''))}.csv`;
  const csvContent = typeof data === 'string' ? data : jsonToCsvString(data);
  return {
    blob: new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' }),
    fileName: safeName
  };
};

/** Starts a prepared download directly from a fresh user click. */
export const triggerPreparedDownload = ({ blob, fileName }: PreparedExportDownload): void => {
  try {
    saveAs(blob, fileName);
  } catch (saveAsErr) {
    console.warn('[exportUtils] saveAs failed, attempting DOM anchor fallback:', saveAsErr);
    triggerBlobDownloadFallback(blob, fileName);
  }
};

/**
 * Downloads data as an Excel (.xlsx) file
 */
export const downloadExcel = async (
  data: Record<string, any>[],
  fileName: string,
  sheetName: string = 'Sheet1',
  creditAlreadyValidated: boolean = false
) => {
  if (!creditAlreadyValidated && isProjectCreditExhausted()) {
    toast.error("Project credit limit reached. Export Excel and Export CSV are restricted when available credits are exhausted.", {
      duration: 5000
    });
    return;
  }

  try {
    const prepared = await prepareExcelDownload(data, fileName, sheetName);
    triggerPreparedDownload(prepared);
  } catch (err) {
    console.error('[exportUtils] Failed to generate Excel file:', err);
    toast.error('Failed to generate Excel file.');
  }
};

/**
 * Downloads data as a CSV (.csv) file with UTF-8 BOM
 */
export const downloadCsv = (
  data: Record<string, any>[] | string,
  fileName: string,
  creditAlreadyValidated: boolean = false
) => {
  if (!creditAlreadyValidated && isProjectCreditExhausted()) {
    toast.error("Project credit limit reached. Export Excel and Export CSV are restricted when available credits are exhausted.", {
      duration: 5000
    });
    return;
  }

  try {
    triggerPreparedDownload(prepareCsvDownload(data, fileName));
  } catch (err) {
    console.error('[exportUtils] Failed to generate CSV file:', err);
    throw err;
  }
};
