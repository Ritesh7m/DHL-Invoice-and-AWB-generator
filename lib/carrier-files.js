import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { invoiceNumberPattern } from './invoice-number.js';

function archiveDirectory(folder) {
  return resolve(process.env.BLUE_DART_DATA_DIR || 'data/blue-dart', folder);
}

function writeJson(folder, filename, document) {
  const directory = archiveDirectory(folder);
  mkdirSync(directory, {recursive:true, mode:0o700});
  const destination = resolve(directory, filename + '.json');
  const temporary = destination + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, JSON.stringify(document, null, 2) + '\n', {flag:'wx', mode:0o600});
    renameSync(temporary, destination);
  } finally {
    rmSync(temporary, {force:true});
  }
}

function archiveKey(id, invoice, order) {
  if (!/^[a-f0-9-]{36}$/.test(id) ||
      !(invoiceNumberPattern.test(invoice) || /^(?:draft-\d+|cancel-\d{11,12}|products)$/.test(invoice))) {
    throw new Error('Invalid carrier archive identifier.');
  }
  if (!invoiceNumberPattern.test(invoice)) return invoice + '-' + id;
  if (typeof order !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,49}$/.test(order)) {
    throw new Error('Invalid carrier archive order number.');
  }
  const requestFile = resolve(archiveDirectory('requests'), 'blue-dart-request-' + order + '.json');
  if (existsSync(requestFile)) {
    const previous = JSON.parse(readFileSync(requestFile, 'utf8'));
    if (previous.Request?.Services?.itemdtl?.[0]?.InvoiceNumber !== invoice) return order + '-' + invoice;
  }
  return order;
}

export function archiveCarrierRequest(id, invoice, requestJson, order) {
  writeJson('requests', 'blue-dart-request-' + archiveKey(id, invoice, order), JSON.parse(requestJson));
}

export function archiveCarrierResponse(id, invoice, httpStatus, body, order) {
  const filename = 'blue-dart-response-' + archiveKey(id, invoice, order);
  let response;
  try {
    response = JSON.parse(body);
  } catch {
    writeJson('responses', filename, {httpStatus, rawBody:body});
    return;
  }
  writeJson('responses', filename, {httpStatus, response});
}

export function archiveProductReference(products) {
  writeJson('reference', 'blue-dart-products', products);
}

export function archiveBatchSummary(id, orders) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid carrier batch ID.');
  writeJson('responses', 'blue-dart-batch-' + id + '-result', {batchId:id, orders});
}
