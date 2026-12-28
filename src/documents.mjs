import { extractTextItems } from 'unpdf';
import { unzipSync, strFromU8 } from 'fflate';
import { XMLParser } from 'fast-xml-parser';

const xmlParser = new XMLParser({ ignoreAttributes: false, parseTagValue: false, processEntities: false });
const array = value => Array.isArray(value) ? value : value ? [value] : [];
export const FILE_LIMIT = 768 * 1024;
export const PACKET_LIMIT = 8;
export const DOCUMENT_TYPES = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

export const documentType = (name) => name.toLowerCase().endsWith('.pdf') ? 'pdf' : name.toLowerCase().endsWith('.xlsx') ? 'xlsx' : null;

function xmlText(value) {
  return typeof value === 'string' ? value : value && typeof value === 'object' ? String(value['#text'] ?? '') : '';
}

async function pdfSources(document, bytes) {
  const { items } = await extractTextItems(bytes);
  return items.slice(0, 12).flatMap((page, index) => {
    const text = page.map(item => item.str + (item.hasEOL ? '\n' : ' ')).join('').trim().slice(0, 3600);
    if (!text) return [];
    return [{ id: document.id + ':p' + (index + 1), documentId: document.id, document: document.name, location: 'Page ' + (index + 1), page: index + 1, text }];
  });
}

function xlsxSources(document, bytes) {
  const entries = unzipSync(bytes, { filter: file => file.originalSize < 1_800_000 && /^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(file.name) });
  function xml(path) { return entries[path] ? xmlParser.parse(strFromU8(entries[path])) : {}; }
  const strings = array(xml('xl/sharedStrings.xml').sst?.si).map(item => {
    if (item.t !== undefined) return xmlText(item.t);
    return array(item.r).map(run => xmlText(run.t)).join('');
  });
  const names = array(xml('xl/workbook.xml').workbook?.sheets?.sheet);
  const relations = array(xml('xl/_rels/workbook.xml.rels').Relationships?.Relationship);
  const sheets = Object.keys(entries).filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).slice(0, 4);
  return sheets.flatMap((path, index) => {
    const relation = relations.find(item => String(item['@_Target']).endsWith(path.slice(3)));
    const name = names.find(item => item['@_r:id'] === relation?.['@_Id'])?.['@_name'] ?? names[index]?.['@_name'] ?? 'Sheet ' + (index + 1);
    return array(xml(path).worksheet?.sheetData?.row).slice(0, 55).flatMap((row, rowIndex) => {
      const cells = array(row.c).slice(0, 20).map(cell => ({
        address: String(cell['@_r'] ?? ''),
        value: cell['@_t'] === 's' ? strings[Number(cell.v)] : cell['@_t'] === 'inlineStr' ? xmlText(cell.is?.t) : xmlText(cell.v),
      })).filter(cell => cell.address && cell.value !== '' && cell.value !== undefined);
      if (!cells.length) return [];
      const lastNumber = [...cells].reverse().find(cell => /^\d+(\.\d+)?$/.test(String(cell.value)));
      const label = cells.find(cell => /(?:total insured value|total insurable value|^tiv$)/i.test(String(cell.value)));
      const address = lastNumber?.address ?? cells.at(-1).address;
      const text = (label && lastNumber ? label.value + ': ' + lastNumber.value + '\n' : '')
        + cells.map(cell => cell.address + ' = ' + cell.value).join(' | ');
      return [{
        id: document.id + ':s' + (index + 1) + 'r' + (row['@_r'] ?? rowIndex + 1),
        documentId: document.id, document: document.name,
        location: name + ' · ' + (cells[0].address === address ? address : cells[0].address + ':' + address),
        text: text.slice(0, 1500),
      }];
    });
  });
}

export async function readDocument(document, bytes) {
  if (bytes.byteLength === 0 || bytes.byteLength > FILE_LIMIT) throw new Error('The attachment is empty or exceeds the demo size limit.');
  try {
    return document.type === 'pdf' ? await pdfSources(document, bytes) : xlsxSources(document, bytes);
  } catch {
    throw new Error('Could not read ' + document.name + '. Use a selectable-text PDF or valid XLSX file.');
  }
}
