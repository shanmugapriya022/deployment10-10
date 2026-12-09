import mammoth from 'mammoth';
import JSZip from 'jszip';
import { loadXlsxWorkbook, worksheetToCsv } from './spreadsheetUtils';
import { assertReadableDocumentText, UnreadableDocumentError } from './documentReadability';

/**
 * Parses any uploaded document file (.docx, .doc, .xlsx, .pdf, .txt, .md, etc.)
 * into clean, formatted human-readable text as it is in the given input document.
 */
const TEXT_DOCUMENT_EXTENSIONS = ['txt', 'md', 'csv', 'tsv', 'json', 'log', 'html', 'htm', 'xml'];

/**
 * Throws UnreadableDocumentError for a corrupted or empty .docx/.xlsx/text file
 * (or a "PDF" without a PDF header) instead of returning placeholder text, so
 * the AI is never asked to generate from content that does not exist. Other
 * formats keep their best-effort behaviour; the server re-validates uploads.
 */
export async function parseDocumentFile(file: File): Promise<string> {
  const fileName = file.name;
  const ext = fileName.split('.').pop()?.toLowerCase() || '';

  // 1. Word Document (.docx)
  if (ext === 'docx') {
    let text = '';
    try {
      const arrayBuffer = await file.arrayBuffer();
      try {
        const result = await mammoth.extractRawText({ arrayBuffer });
        text = result.value?.trim() || '';
      } catch (err) {
        console.warn("Mammoth docx parsing failed, attempting JSZip fallback:", err);
      }
      // JSZip fallback if mammoth fails or returns empty
      if (!text) text = (await extractDocxWithJSZip(arrayBuffer)).trim();
    } catch (zipErr) {
      console.warn("DOCX could not be opened:", zipErr);
      throw new UnreadableDocumentError(fileName, 'is corrupted or is not a valid Word (.docx) document');
    }
    assertReadableDocumentText(text, fileName);
    return text;
  }

  // 2. Excel Spreadsheets (.xlsx)
  if (ext === 'xlsx') {
    let sheetsText = '';
    try {
      const arrayBuffer = await file.arrayBuffer();
      const workbook = await loadXlsxWorkbook(arrayBuffer);
      workbook.worksheets.forEach(sheet => {
        const csv = worksheetToCsv(sheet);
        if (csv.trim()) {
          sheetsText += `[Sheet: ${sheet.name}]\n${csv.trim()}\n\n`;
        }
      });
    } catch (err) {
      console.warn("Excel parsing failed:", err);
      throw new UnreadableDocumentError(fileName, 'is corrupted or is not a valid Excel (.xlsx) workbook');
    }
    assertReadableDocumentText(sheetsText, fileName);
    return sheetsText.trim();
  }

  // 3. PDF Files (.pdf). Text extraction here is best-effort; the server
  // parses PDFs properly. A file without a PDF header is never a valid PDF.
  if (ext === 'pdf') {
    const text = await file.text();
    if (!text.slice(0, 1024).includes('%PDF-')) {
      throw new UnreadableDocumentError(fileName, 'is corrupted or is not a valid PDF document');
    }
    try {
      const extracted = extractPdfText(text, fileName);
      if (extracted) return extracted;
    } catch (err) {
      console.warn("PDF parsing failed:", err);
    }
  }

  // 4. Plain text formats must decode to readable text.
  if (TEXT_DOCUMENT_EXTENSIONS.includes(ext)) {
    const text = await file.text();
    assertReadableDocumentText(text, fileName);
    return text.trim();
  }

  // 5. Other formats (e.g. legacy .doc): best-effort text recovery.
  try {
    const text = await file.text();
    if (text.startsWith('PK') || /[\x00-\x08\x0E-\x1F]/.test(text.slice(0, 300))) {
      return sanitizeAndExtractDocContent(text, fileName);
    }
    return text.trim();
  } catch (err) {
    console.error("FileReader text reading failed:", err);
    return `[Attached Document: ${fileName}]`;
  }
}

/**
 * JSZip fallback helper to parse word/document.xml from a .docx binary array buffer
 */
export async function extractDocxWithJSZip(arrayBuffer: ArrayBuffer): Promise<string> {
  const zip = await JSZip.loadAsync(arrayBuffer);
  const docXml = zip.file('word/document.xml');
  if (!docXml) return '';

  const xmlText = await docXml.async('text');
  return parseWordXmlText(xmlText);
}

/**
 * Extracts formatted text lines from word/document.xml string
 */
export function parseWordXmlText(xmlText: string): string {
  if (!xmlText) return '';

  // Extract paragraphs <w:p>
  const paragraphs: string[] = [];
  const pMatches = xmlText.match(/<w:p\b[\s\S]*?<\/w:p>/g) || [];

  for (const p of pMatches) {
    // Extract all text elements <w:t> in this paragraph
    const tMatches = p.match(/<w:t[^>]*>(.*?)<\/w:t>/g) || [];
    const line = tMatches.map(t => {
      return t
        .replace(/<[^>]+>/g, '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'");
    }).join('');

    if (line.trim()) {
      paragraphs.push(line.trim());
    }
  }

  if (paragraphs.length > 0) {
    return paragraphs.join('\n\n');
  }

  // Fallback: strip tags
  return xmlText
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts printable text strings from raw PDF text stream
 */
export function extractPdfText(rawPdfText: string, fileName: string): string {
  const matches: string[] = [];
  const textGroupRegex = /\(([^()]{2,1000})\)/g;
  let match;
  while ((match = textGroupRegex.exec(rawPdfText)) !== null) {
    const extracted = match[1].replace(/\\[nrtbf]/g, ' ').trim();
    if (
      extracted.length > 2 && 
      /^[a-zA-Z0-9\s.,;:!?'"-/()#@$&%*+=\[\]{}<>\/]+$/.test(extracted) && 
      !extracted.includes('/Font') && 
      !extracted.includes('/Type') &&
      !extracted.includes('/Catalog') &&
      !extracted.includes('Identity')
    ) {
      matches.push(extracted);
    }
  }

  if (matches.length > 3) {
    const uniqueLines = Array.from(new Set(matches));
    return uniqueLines.join('\n');
  }

  const cleaned = rawPdfText
    .replace(/%PDF-[\s\S]*?obj/gi, '')
    .replace(/<<[\s\S]*?>>/gi, '')
    .replace(/stream[\s\S]*?endstream/gi, '')
    .replace(/xref[\s\S]*?trailer/gi, '')
    .replace(/[^\x20-\x7E\n\r]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length > 20) {
    return cleaned;
  }

  return `Document (${fileName || 'Requirements.pdf'})\n\nRequirements specification document attached for AI scenario synthesis.`;
}

/**
 * Sanitizes and extracts readable content if raw text contains binary zip headers (PK...) or raw XML/PDF syntax
 */
export function sanitizeAndExtractDocContent(rawText: string, fileName: string = ''): string {
  if (!rawText) return '';
  const trimmed = rawText.trim();

  // Handle Zip / Docx binary data (starts with PK\x03\x04 or contains word/document.xml / [Content_Types].xml)
  if (trimmed.startsWith('PK') || trimmed.includes('[Content_Types].xml') || trimmed.includes('word/document.xml')) {
    // Try to extract text inside <w:t> or <w:p> XML tags if word/document.xml string is in rawText
    if (trimmed.includes('word/document.xml') || trimmed.includes('<w:t')) {
      const extracted = parseWordXmlText(trimmed);
      if (extracted && !extracted.startsWith('PK')) return extracted;
    }

    // Try extracting clean text inside XML tags or parenthesis
    const xmlTagMatches: string[] = [];
    const tTagRegex = /<w:t[^>]*>(.*?)<\/w:t>/gi;
    let tMatch;
    while ((tMatch = tTagRegex.exec(trimmed)) !== null) {
      const val = tMatch[1].replace(/<[^>]+>/g, '').trim();
      if (val.length > 1) xmlTagMatches.push(val);
    }

    if (xmlTagMatches.length > 0) {
      return xmlTagMatches.join('\n\n');
    }

    // Extract readable ASCII string words
    const asciiWords = trimmed
      .replace(/[^\x20-\x7E\n\r]/g, ' ')
      .replace(/PK[\s\S]*?xml/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const cleanWords = asciiWords
      .split(' ')
      .filter(w => w.length > 2 && /^[a-zA-Z0-9.,;:!?'"()-]+$/.test(w) && !w.includes('xml') && !w.includes('rels') && !w.includes('Schema'));

    if (cleanWords.length > 10) {
      return cleanWords.join(' ');
    }

    return `Document File: ${fileName || 'Requirements Document'}\n\nDocument uploaded for AI synthesis.`;
  }

  // Handle PDF raw text
  if (trimmed.startsWith('%PDF') || trimmed.includes('/Type /Catalog') || trimmed.includes('/Font') || trimmed.includes('/Pages')) {
    return extractPdfText(trimmed, fileName);
  }

  return rawText;
}
