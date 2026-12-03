// Update the existing Apps Script deployment after changing this file.
const INVOICE_CELLS = {
  invoice:'D3', invoiceDate:'I3', consigneeName:'F5', street:'F6', locality:'F7',
  country:'F8', phone:'F9', extraAddress:'F10', awb:'H11', consigneeEmail:'H12',
  origin:'B18', description:'C18', hsn:'E18', quantity:'F18', unitValue:'G18',
  igstRate:'H18', igstAmount:'I18', total:'J18', packages:'C20', freight:'J20',
  totalInWords:'C21', summaryInvoice:'C22', summaryDate:'C23', igstPaid:'C24',
  fob:'C36', declarationDate:'C40',
};
const INVOICE_PRINT_RANGE = 'B2:J42';
const MANIFEST = 'batch.json';
const PENDING_PREFIX = 'pending_invoice_';

function installInvoiceWorker() {
  const properties = PropertiesService.getScriptProperties();
  if ((properties.getProperty('INVOICE_APPS_SCRIPT_SECRET') || '').length < 32) {
    throw new Error('Set INVOICE_APPS_SCRIPT_SECRET in Script Properties first.');
  }
  if (!properties.getProperty('INVOICE_OUTPUT_FOLDER_ID')) {
    properties.setProperty('INVOICE_OUTPUT_FOLDER_ID', DriveApp.createFolder('DHL Invoice Batches').getId());
  }
  if (!ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === 'processInvoiceBatches')) {
    ScriptApp.newTrigger('processInvoiceBatches').timeBased().everyMinutes(1).create();
  }
}

function doPost(event) {
  try {
    const request = JSON.parse(event.postData.contents);
    const properties = PropertiesService.getScriptProperties();
    const secret = properties.getProperty('INVOICE_APPS_SCRIPT_SECRET');
    if (!secret || request.secret !== secret) return reply({ok:false, error:'Unauthorized.'});

    const capabilities = {
      'capabilities':'labels-supported',
      'label-mail-capability':'label-mail-supported',
      'invoice-number-capability':'configurable-invoice-supported',
      'test-invoice-capability':'test-invoice-supported',
    };
    if (Object.prototype.hasOwnProperty.call(capabilities, request.action)) {
      return reply({ok:true, status:capabilities[request.action]});
    }
    if (!/^[a-f0-9-]{36}$/.test(request.id || '')) return reply({ok:false, error:'Invalid batch ID.'});

    const root = DriveApp.getFolderById(properties.getProperty('INVOICE_OUTPUT_FOLDER_ID'));
    const key = PENDING_PREFIX + request.id;
    if (request.action === 'status') {
      return reply(batchStatus(first(root.getFoldersByName(request.id)), Boolean(properties.getProperty(key))));
    }
    if (!['enqueue','retry','enqueue-labels'].includes(request.action)) {
      return reply({ok:false, error:'Unsupported action.'});
    }
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(1000)) return reply({ok:false, error:'Invoice worker is busy.'});
    try {
      const folder = first(root.getFoldersByName(request.id)) || root.createFolder(request.id);
      let file = first(folder.getFilesByName(MANIFEST));
      const labelsOnly = request.action === 'enqueue-labels';
      let state;
      if (!file) {
        validateBatch(request, labelsOnly);
        state = {
          documents:request.documents.map(doc => saveLabel(folder, doc)),
          settings:request.settings, status:'queued', completed:0, labelsOnly,
        };
        file = folder.createFile(MANIFEST, JSON.stringify(state), MimeType.PLAIN_TEXT);
      } else {
        state = readManifest(file);
        if ((request.action === 'retry' || labelsOnly) && state.status === 'failed') {
          state.status = 'queued';
          delete state.message;
          saveManifest(file, state);
        }
      }
      if (['queued','processing'].includes(state.status)) properties.setProperty(key, folder.getId());
      return reply(batchStatus(folder, Boolean(properties.getProperty(key))));
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    console.error(error.message);
    return reply({ok:false, error:'Could not access the invoice queue.'});
  }
}

function validateBatch(request, labelsOnly) {
  const {documents, settings} = request;
  if (!Array.isArray(documents) || !documents.length || documents.length > 50 ||
      documents.some(doc => !/^[A-Z]{5}\d{4,}$/.test(doc.invoice) || !/^[a-zA-Z0-9_-]{1,50}$/.test(doc.order)) ||
      new Set(documents.map(doc => doc.invoice)).size !== documents.length ||
      documents.some(doc => (labelsOnly || doc.awb || doc.label) &&
        (!/^\d{1,20}$/.test(doc.awb) || typeof doc.label !== 'string' || !doc.label.startsWith('JVBERi0'))) ||
      !settings || !/^[\w-]+$/.test(settings.spreadsheetId) || !/^\d+$/.test(settings.sheetGid) ||
      typeof settings.dryRun !== 'boolean' || !settings.to) {
    throw new Error('Invalid invoice batch.');
  }
}

function saveLabel(folder, document) {
  const {label, ...fields} = document;
  if (!label) return fields;
  const filename = fields.invoice + '-AWB-' + fields.awb + '.pdf';
  if (!first(folder.getFilesByName(filename))) {
    folder.createFile(Utilities.newBlob(Utilities.base64Decode(label), 'application/pdf', filename));
  }
  return {...fields, labelFile:filename};
}

function processInvoiceBatches() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  const deadline = Date.now() + 45000;
  try {
    const properties = PropertiesService.getScriptProperties();
    for (const [key, id] of Object.entries(properties.getProperties())) {
      if (Date.now() >= deadline) break;
      if (!key.startsWith(PENDING_PREFIX)) continue;
      const folder = DriveApp.getFolderById(id);
      const file = first(folder.getFilesByName(MANIFEST));
      const state = readManifest(file);
      try {
        if (state.status === 'sending') {
          state.status = 'review';
          state.message = 'Email delivery is uncertain. Check the sending mailbox before resending.';
        } else if (['queued','processing'].includes(state.status)) {
          processBatch(folder, file, state, deadline);
        }
      } catch (error) {
        console.error(error.message);
        if (['sending','sent'].includes(state.status)) {
          state.status = 'review';
          state.message = 'Email delivery is uncertain. Check the sending mailbox before resending.';
        } else {
          state.status = 'failed';
          state.message = (state.currentOrder ? 'Order ' + state.currentOrder + ': ' : '') +
            'Batch failed. Check Apps Script Executions for details, then retry.';
        }
      }
      saveManifest(file, state);
      if (!['queued','processing'].includes(state.status)) properties.deleteProperty(key);
    }
  } finally {
    lock.releaseLock();
  }
}

function processBatch(folder, manifest, state, deadline) {
  state.status = 'processing';
  saveManifest(manifest, state);
  for (let index = state.completed; index < state.documents.length; index++) {
    if (Date.now() >= deadline) return;
    const doc = state.documents[index];
    state.currentOrder = doc.order;
    const name = pdfName(doc);
    if (!state.labelsOnly && !first(folder.getFilesByName(name))) {
      folder.createFile(makeInvoicePdf(folder, state.settings, doc, name));
    }
    state.completed = index + 1;
    saveManifest(manifest, state);
  }
  delete state.currentOrder;
  if (state.settings.dryRun) {
    state.status = 'preview';
    state.message = state.completed + (state.labelsOnly ? ' labels' : ' invoice PDFs') + ' saved in Drive. Preview mode is on.';
    return;
  }
  if (Date.now() >= deadline) return;
  const files = state.documents.flatMap(doc =>
    (state.labelsOnly ? [doc.labelFile] : [pdfName(doc), doc.labelFile].filter(Boolean))
      .map(name => name && first(folder.getFilesByName(name)))
  );
  if (files.some(file => !file)) throw new Error('An attachment is missing from Drive.');
  if (files.reduce((bytes, file) => bytes + file.getSize(), 0) > 25000000) {
    throw new Error('Combined attachments exceed 25 MB.');
  }
  const {to, cc} = state.settings;
  const attachments = files.map(file => file.getBlob());
  const message = shipmentEmailBody(state.documents, state.labelsOnly);
  state.status = 'sending';
  saveManifest(manifest, state);
  MailApp.sendEmail({
    to, ...(cc ? {cc} : {}),
    subject:(state.labelsOnly ? 'Blue Dart AWB labels' : 'DHL invoices') + ' - ' + state.completed + ' order(s) [' + folder.getName() + ']',
    ...message,
    attachments,
  });
  state.status = 'sent';
  state.message = state.completed + (state.labelsOnly ? ' AWB labels emailed.' : ' invoices generated and emailed.');
  saveManifest(manifest, state);
}

function shipmentEmailBody(documents, labelsOnly) {
  const opening = labelsOnly ? 'The AWB labels are attached.' : 'The shipment documents are attached.';
  const columns = ['Invoice number', 'Order number', 'AWB number'];
  const rows = documents.map(doc => [doc.invoice, doc.order, doc.awb || 'Pending']);
  const escape = value => String(value).replace(/[&<>"']/g, char =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[char]
  );
  const cellStyle = 'padding:10px 12px;text-align:left;border:1px solid #d8e1df;';
  const headers = columns.map(text =>
    '<th scope="col" style="' + cellStyle + 'background:#184b4d;color:#ffffff;">' + text + '</th>'
  ).join('');
  const entries = rows.map((row, index) =>
    '<tr style="background:' + (index % 2 ? '#f2f7f6' : '#ffffff') + ';">' +
    row.map(value => '<td style="' + cellStyle + '">' + escape(value) + '</td>').join('') + '</tr>'
  ).join('');
  return {
    body:opening + '\n\n' + [columns, ...rows].map(row => row.join(' | ')).join('\n'),
    htmlBody:'<div style="font:14px Arial,sans-serif;color:#1e2d2c;"><p>' + opening + '</p>' +
      '<table style="border-collapse:collapse;"><thead><tr>' + headers + '</tr></thead><tbody>' +
      entries + '</tbody></table></div>',
  };
}

function invoiceDates(now) {
  const [year, month, day] = Utilities.formatDate(now, 'Asia/Kolkata', 'yyyy-MM-dd').split('-');
  const names = 'January February March April May June July August September October November December'.split(' ');
  const monthName = names[Number(month) - 1];
  const full = Number(day) + ' ' + monthName + ' ' + year;
  return {
    invoiceDate:day + ' ' + monthName.slice(0, 3) + ' ' + year,
    summaryDate:full,
    declarationDate:full,
  };
}

function makeInvoicePdf(folder, settings, doc, name) {
  const template = SpreadsheetApp.openById(settings.spreadsheetId);
  const source = template.getSheets().find(sheet => String(sheet.getSheetId()) === String(settings.sheetGid));
  if (!source) throw new Error('The invoice template tab GID was not found.');
  const workingName = 'working-' + doc.invoice;
  const previous = first(folder.getFilesByName(workingName));
  if (previous) previous.setTrashed(true);
  const copy = DriveApp.getFileById(settings.spreadsheetId).makeCopy(workingName, folder);
  try {
    const sheet = SpreadsheetApp.openById(copy.getId()).getSheetByName(source.getName());
    const values = {
      ...doc, ...invoiceDates(new Date()), summaryInvoice:doc.invoice,
      consigneeName:doc.name, extraAddress:'', consigneeEmail:doc.email,
      igstAmount:doc.igst, igstPaid:doc.igst, igstRate:'0%',
      totalInWords:dollarsInWords(doc.total),
    };
    const used = new Set();
    for (const [field, cell] of Object.entries(INVOICE_CELLS)) {
      const range = sheet.getRange(cell);
      const target = range.getMergedRanges()[0]?.getCell(1, 1) || range;
      const address = target.getA1Notation();
      if (used.has(address)) throw new Error('Two invoice fields target cell ' + address);
      used.add(address);
      const value = values[field];
      if (value === '') target.clearContent();
      else target.setValue(typeof value === 'string' ? "'" + value : value);
    }
    SpreadsheetApp.flush();
    const range = sheet.getRange(INVOICE_PRINT_RANGE);
    const query = [
      'format=pdf', 'size=A4', 'portrait=true', 'scale=4', 'gridlines=false',
      'sheetnames=false', 'printtitle=false', 'pagenum=UNDEFINED',
      'gid=' + sheet.getSheetId(), 'r1=' + (range.getRow() - 1), 'c1=' + (range.getColumn() - 1),
      'r2=' + range.getLastRow(), 'c2=' + range.getLastColumn(),
    ].join('&');
    const response = UrlFetchApp.fetch('https://docs.google.com/spreadsheets/d/' + copy.getId() + '/export?' + query, {
      headers:{Authorization:'Bearer ' + ScriptApp.getOAuthToken()}, muteHttpExceptions:true,
    });
    const blob = response.getBlob();
    if (response.getResponseCode() !== 200 || !String(blob.getContentType()).startsWith('application/pdf')) {
      throw new Error('Google Sheets PDF export failed (HTTP ' + response.getResponseCode() + ').');
    }
    return blob.setName(name);
  } finally {
    copy.setTrashed(true);
  }
}

function dollarsInWords(total) {
  const small = 'ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE THIRTEEN FOURTEEN FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN'.split(' ');
  const tens = 'ZERO TEN TWENTY THIRTY FORTY FIFTY SIXTY SEVENTY EIGHTY NINETY'.split(' ');
  const scales = ['', 'THOUSAND', 'MILLION', 'BILLION', 'TRILLION', 'QUADRILLION'];
  function chunk(n) {
    const words = [];
    if (n >= 100) words.push(small[Math.floor(n / 100)], 'HUNDRED');
    n %= 100;
    if (n >= 20) words.push(tens[Math.floor(n / 10)] + (n % 10 ? '-' + small[n % 10] : ''));
    else if (n) words.push(small[n]);
    return words.join(' ');
  }
  const parts = [];
  for (let n = total, index = 0; n > 0; n = Math.floor(n / 1000), index++) {
    if (n % 1000) parts.unshift([chunk(n % 1000), scales[index]].filter(Boolean).join(' '));
  }
  return (parts.join(' ') || 'ZERO') + (total === 1 ? ' US DOLLAR' : ' US DOLLARS');
}

function pdfName(doc) {
  return doc.invoice + '-' + doc.order + '.pdf';
}
function first(iterator) {
  return iterator.hasNext() ? iterator.next() : null;
}
function readManifest(file) {
  return JSON.parse(file.getBlob().getDataAsString());
}
function saveManifest(file, state) {
  file.setContent(JSON.stringify(state));
}
function batchStatus(folder, pending) {
  const file = folder && first(folder.getFilesByName(MANIFEST));
  if (!file) return {ok:true, status:'missing'};
  const state = readManifest(file);
  if (!pending && ['queued','processing'].includes(state.status)) return {ok:true, status:'missing'};
  return {ok:true, status:state.status, completed:state.completed, total:state.documents.length, message:state.message};
}
function reply(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}
