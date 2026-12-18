import zlib from 'node:zlib';
import type { AuditLogRecord } from '../../server/types.ts';
import {
  AUDIT_OBJECT_LABELS,
  formatAuditActionLabel,
  formatAuditDetailSummary,
  formatAuditRoleLabel,
} from './audit.ts';

// ============================================================================
// Safe Formatting & Formula Injection Neutralization
// ============================================================================

function neutralizeExcelFormula(raw: string): string {
  const s = String(raw ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ');
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatDateTimeEs(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} ${hh}:${mi}:${ss}`;
}

// ============================================================================
// Minimal Pure-TypeScript ZIP Builder (for genuine .xlsx OOXML)
// ============================================================================

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries: Array<{ name: string; content: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const compressed = zlib.deflateRawSync(entry.content);
    const crc = crc32(entry.content);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(entry.content.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(entry.content.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function colLetter(index: number): string {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/**
 * Generates a genuine OOXML Excel (.xlsx) workbook with safe formula escaping.
 */
export function buildAuditExcelXlsx(params: {
  workspaceName: string;
  events: AuditLogRecord[];
}): Buffer {
  const headers = [
    'ID',
    'Fecha y hora',
    'Usuario',
    'Rol',
    'Acción',
    'Tipo de objeto',
    'Objeto afectado',
    'Detalle',
    'Dirección IP',
  ];

  const rows: string[][] = [
    headers,
    ...params.events.map((ev) => [
      String(ev.id),
      formatDateTimeEs(ev.fechaHora),
      ev.usuarioNombre,
      formatAuditRoleLabel(ev.rol),
      formatAuditActionLabel(ev.accion),
      AUDIT_OBJECT_LABELS[ev.tipoObjeto] ?? ev.tipoObjeto,
      ev.objetoNombre || ev.objetoId || '—',
      formatAuditDetailSummary(ev),
      ev.ip || '—',
    ]),
  ];

  const sheetRowsXml = rows
    .map((cells, rIdx) => {
      const rowNum = rIdx + 1;
      const styleAttr = rIdx === 0 ? ' s="1"' : '';
      const cellsXml = cells
        .map((val, cIdx) => {
          const ref = `${colLetter(cIdx)}${rowNum}`;
          const safeVal = escapeXml(neutralizeExcelFormula(val));
          return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t>${safeVal}</t></is></c>`;
        })
        .join('');
      return `<row r="${rowNum}">${cellsXml}</row>`;
    })
    .join('');

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols>
    <col min="1" max="1" width="10" customWidth="1"/>
    <col min="2" max="2" width="22" customWidth="1"/>
    <col min="3" max="3" width="24" customWidth="1"/>
    <col min="4" max="4" width="22" customWidth="1"/>
    <col min="5" max="5" width="28" customWidth="1"/>
    <col min="6" max="6" width="16" customWidth="1"/>
    <col min="7" max="7" width="32" customWidth="1"/>
    <col min="8" max="8" width="48" customWidth="1"/>
    <col min="9" max="9" width="18" customWidth="1"/>
  </cols>
  <sheetData>${sheetRowsXml}</sheetData>
</worksheet>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="10"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1A3A2F"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
  </cellXfs>
</styleSheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Auditoria" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  return buildZip([
    { name: '[Content_Types].xml', content: Buffer.from(contentTypesXml, 'utf8') },
    { name: '_rels/.rels', content: Buffer.from(rootRelsXml, 'utf8') },
    { name: 'xl/workbook.xml', content: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', content: Buffer.from(workbookRelsXml, 'utf8') },
    { name: 'xl/styles.xml', content: Buffer.from(stylesXml, 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', content: Buffer.from(sheetXml, 'utf8') },
  ]);
}

// ============================================================================
// Pure-TypeScript Multi-Page PDF 1.4 Generator (Landscape A4 Audit Report)
// ============================================================================

function toWinAnsiPdfString(raw: string): string {
  // Replace non-Latin1 characters with clean ASCII equivalents, then escape PDF string chars
  const normalized = String(raw ?? '')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[—–]/g, '-')
    .replace(/→/g, '->')
    .replace(/·/g, '|')
    .replace(/[^\x20-\x7e\xa0-\xff]/g, '?');

  let out = '';
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    const code = normalized.charCodeAt(i);
    if (ch === '\\' || ch === '(' || ch === ')') {
      out += `\\${ch}`;
    } else if (code > 126) {
      out += `\\${code.toString(8).padStart(3, '0')}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function truncateText(text: string, maxChars: number): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 3))}...`;
}

/**
 * Generates a downloadable multi-page Landscape A4 PDF audit report without external dependencies.
 */
export function buildAuditReportPdf(params: {
  workspaceName: string;
  generatedBy: string;
  filterSummary: string;
  events: AuditLogRecord[];
}): Buffer {
  const pageWidth = 842; // A4 landscape pts
  const pageHeight = 595;
  const marginX = 32;
  const rowsPerPage = 24;

  const totalPages = Math.max(1, Math.ceil(params.events.length / rowsPerPage));
  const pageStreams: string[] = [];

  for (let p = 0; p < totalPages; p += 1) {
    const slice = params.events.slice(p * rowsPerPage, (p + 1) * rowsPerPage);
    const ops: string[] = [];

    // Header band
    ops.push('0.10 0.23 0.18 rg');
    ops.push(`${marginX} ${pageHeight - 66} ${pageWidth - marginX * 2} 38 re f`);
    ops.push('1 1 1 rg');
    ops.push('BT /F2 13 Tf');
    ops.push(`${marginX + 12} ${pageHeight - 48} Td (${toWinAnsiPdfString(`LegalCloud AI — Reporte de Auditoría (${params.workspaceName})`)}) Tj ET`);
    ops.push('BT /F1 8.5 Tf');
    ops.push(`${marginX + 12} ${pageHeight - 60} Td (${toWinAnsiPdfString(`Generado por: ${params.generatedBy}  |  Fecha: ${formatDateTimeEs(new Date().toISOString())}  |  Registros: ${params.events.length}`)}) Tj ET`);

    // Filter subtitle
    ops.push('0.25 0.28 0.30 rg');
    ops.push('BT /F1 8 Tf');
    ops.push(`${marginX} ${pageHeight - 82} Td (${toWinAnsiPdfString(`Filtros: ${truncateText(params.filterSummary || 'Todos los registros permitidos', 135)}`)}) Tj ET`);

    // Column header bar
    const headerY = pageHeight - 104;
    ops.push('0.93 0.94 0.95 rg');
    ops.push(`${marginX} ${headerY - 4} ${pageWidth - marginX * 2} 18 re f`);
    ops.push('0.12 0.14 0.16 rg');
    ops.push('BT /F2 8 Tf');
    ops.push(`${marginX + 4} ${headerY + 2} Td (Fecha y hora) Tj ET`);
    ops.push(`BT /F2 8 Tf ${marginX + 105} ${headerY + 2} Td (Usuario / Rol) Tj ET`);
    ops.push(`BT /F2 8 Tf ${marginX + 245} ${headerY + 2} Td (Accion) Tj ET`);
    ops.push(`BT /F2 8 Tf ${marginX + 390} ${headerY + 2} Td (Objeto afectado) Tj ET`);
    ops.push(`BT /F2 8 Tf ${marginX + 555} ${headerY + 2} Td (Detalle) Tj ET`);

    let y = headerY - 20;
    if (slice.length === 0) {
      ops.push('0.40 0.43 0.46 rg');
      ops.push(`BT /F1 9 Tf ${marginX + 6} ${y} Td (${toWinAnsiPdfString('No se encontraron eventos de auditoría para los filtros seleccionados.')}) Tj ET`);
    } else {
      slice.forEach((ev, idx) => {
        if (idx % 2 === 1) {
          ops.push('0.97 0.98 0.98 rg');
          ops.push(`${marginX} ${y - 4} ${pageWidth - marginX * 2} 17 re f`);
        }
        ops.push('0.15 0.17 0.19 rg');
        const dateStr = formatDateTimeEs(ev.fechaHora);
        const userStr = truncateText(`${ev.usuarioNombre} (${formatAuditRoleLabel(ev.rol)})`, 28);
        const actionStr = truncateText(formatAuditActionLabel(ev.accion), 28);
        const objStr = truncateText(
          `[${AUDIT_OBJECT_LABELS[ev.tipoObjeto] ?? ev.tipoObjeto}] ${ev.objetoNombre || ev.objetoId || '-'}`,
          32,
        );
        const detStr = truncateText(formatAuditDetailSummary(ev), 46);

        ops.push(`BT /F1 7.5 Tf ${marginX + 4} ${y} Td (${toWinAnsiPdfString(dateStr)}) Tj ET`);
        ops.push(`BT /F1 7.5 Tf ${marginX + 105} ${y} Td (${toWinAnsiPdfString(userStr)}) Tj ET`);
        ops.push(`BT /F1 7.5 Tf ${marginX + 245} ${y} Td (${toWinAnsiPdfString(actionStr)}) Tj ET`);
        ops.push(`BT /F1 7.5 Tf ${marginX + 390} ${y} Td (${toWinAnsiPdfString(objStr)}) Tj ET`);
        ops.push(`BT /F1 7.5 Tf ${marginX + 555} ${y} Td (${toWinAnsiPdfString(detStr)}) Tj ET`);
        y -= 18;
      });
    }

    // Footer
    ops.push('0.45 0.48 0.50 rg');
    ops.push(`BT /F1 7.5 Tf ${marginX} 22 Td (${toWinAnsiPdfString('Registro de auditoría inmutable (solo lectura) — LegalCloud AI')}) Tj ET`);
    ops.push(`BT /F1 7.5 Tf ${pageWidth - marginX - 78} 22 Td (${toWinAnsiPdfString(`Pagina ${p + 1} de ${totalPages}`)}) Tj ET`);

    pageStreams.push(ops.join('\n'));
  }

  // Assemble PDF objects
  // 1: Catalog, 2: Pages, 3: Helvetica, 4: Helvetica-Bold, then pairs of (Page, Stream)
  const objects: string[] = [];
  const pageObjIds: number[] = [];

  for (let i = 0; i < pageStreams.length; i += 1) {
    pageObjIds.push(5 + i * 2);
  }

  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push(`2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>\nendobj\n`);
  objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n');
  objects.push('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n');

  pageStreams.forEach((stream, idx) => {
    const pageId = 5 + idx * 2;
    const contentId = pageId + 1;
    const len = Buffer.byteLength(stream, 'latin1');
    objects.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    );
    objects.push(`${contentId} 0 obj\n<< /Length ${len} >>\nstream\n${stream}\nendstream\nendobj\n`);
  });

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%\xff\xff\xff\xff\n', 'latin1')];
  const offsets: number[] = [0];
  let cursor = chunks[0].length;

  for (const obj of objects) {
    offsets.push(cursor);
    const buf = Buffer.from(obj, 'latin1');
    chunks.push(buf);
    cursor += buf.length;
  }

  const xrefOffset = cursor;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`];
  for (let i = 1; i < offsets.length; i += 1) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xrefLines.join('') + trailer, 'latin1'));

  return Buffer.concat(chunks);
}
