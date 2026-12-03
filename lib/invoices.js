
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildPayload } from './payload.js';
import { defaultInvoiceStart, invoiceNumberPattern, invoiceStartPattern } from './invoice-number.js';

let db;

function database() {
  if (db) return db;

  const dir = resolve(process.env.INVOICE_DATA_DIR || '.data');
  mkdirSync(dir, { recursive: true });

  const connection = new DatabaseSync(
    resolve(dir, 'invoices.sqlite')
  );

  connection.exec(`
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS invoices (
      number INTEGER PRIMARY KEY AUTOINCREMENT CHECK(number >= 17),
      order_id TEXT NOT NULL,
      created TEXT NOT NULL,
      cancelled INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS test_invoice (
      invoice TEXT PRIMARY KEY CHECK(invoice = 'ATDHL0001'),
      order_id TEXT NOT NULL,
      created TEXT NOT NULL,
      cancelled INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS configured_invoices (
      invoice TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      created TEXT NOT NULL,
      cancelled INTEGER NOT NULL DEFAULT 0
    );

    CREATE VIEW IF NOT EXISTS all_invoice_records AS
    SELECT 'AFDHL' || printf('%04d', number) AS invoice, order_id, created, cancelled, number
      FROM invoices
    UNION ALL
    SELECT invoice, order_id, created, cancelled, NULL FROM test_invoice
    UNION ALL
    SELECT invoice, order_id, created, cancelled, NULL FROM configured_invoices;

    CREATE TABLE IF NOT EXISTS invoice_batches (
      id TEXT PRIMARY KEY,
      documents TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS carrier_batches (
      id TEXT PRIMARY KEY,
      payloads TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      updated INTEGER NOT NULL,
      message TEXT
    );

    CREATE TABLE IF NOT EXISTS carrier_exchanges (
      invoice TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      request_json TEXT NOT NULL,
      http_status INTEGER,
      response_body TEXT
    );
    CREATE TABLE IF NOT EXISTS carrier_cancellations (
      awb TEXT PRIMARY KEY,
      request_id TEXT NOT NULL,
      http_status INTEGER,
      response_body TEXT
    );

    -- Start numbering from 17
    INSERT INTO sqlite_sequence (name, seq)
    SELECT 'invoices', 16
    WHERE NOT EXISTS (
      SELECT 1 FROM sqlite_sequence WHERE name = 'invoices'
    );

    -- Never reduce an existing sequence
    UPDATE sqlite_sequence
    SET seq = MAX(seq, 16)
    WHERE name = 'invoices';
  `);

  db = connection;
  return db;
}


const format = (number) =>
  'AFDHL' + String(number).padStart(4, '0');

export class CarrierOrderConflict extends Error {}
export class InvoiceNumberError extends Error {}

export function generate(rows, batchId, makeDocuments, bookCarrier = false) {
  const conn = database();
  const now = new Date();

  conn.exec('BEGIN IMMEDIATE');

  try {
    if (batchId) {
      const existing = conn.prepare('SELECT documents FROM invoice_batches WHERE id = ?').get(batchId);
      if (existing) {
        conn.exec('COMMIT');
        return JSON.parse(existing.documents);
      }
    }
    const start = process.env.INVOICE_START_NUMBER?.trim() || defaultInvoiceStart;
    if (!invoiceStartPattern.test(start)) throw new InvoiceNumberError('Invoice start must have five uppercase letters and four or five digits.');
    const prefix = start.slice(0, 5);
    const digits = start.slice(5);
    const latest = conn.prepare(`
      SELECT MAX(CAST(substr(invoice, 6) AS INTEGER)) AS number
      FROM all_invoice_records WHERE substr(invoice, 1, 5) = ?
    `).get(prefix).number ?? 0;
    const legacySequence = prefix === 'AFDHL'
      ? conn.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'invoices'").get().seq
      : 0;
    const first = Math.max(Number(digits), latest + 1, legacySequence + 1);
    if (first + rows.length - 1 > 99999) throw new InvoiceNumberError('This invoice prefix has reached its five-digit limit. Configure a new prefix.');
    if (bookCarrier) {
      const activeOrder = conn.prepare(`
        SELECT 1 FROM all_invoice_records AS invoice
        JOIN carrier_exchanges AS exchange
          ON exchange.invoice = invoice.invoice
        WHERE invoice.order_id = ? AND invoice.cancelled = 0 AND (
          CASE WHEN json_valid(exchange.response_body)
            THEN COALESCE(json_extract(exchange.response_body, '$.GenerateWayBillResult.IsError'), 0) != 1
              OR COALESCE(length(json_extract(exchange.response_body, '$.GenerateWayBillResult.AWBNo')), 0) > 0
            ELSE 1 END
        )
      `);
      const pendingOrder = conn.prepare(`
        SELECT 1 FROM carrier_batches AS batch
        JOIN invoice_batches AS saved ON saved.id = batch.id
        JOIN json_each(saved.documents) AS doc
        WHERE batch.status IN ('pending', 'booking') AND json_extract(doc.value, '$.order') = ?
      `);
      const orders = new Set();
      for (const {order} of rows) {
        if (orders.has(order) || activeOrder.get(order) || pendingOrder.get(order)) {
          throw new CarrierOrderConflict('Order ' + order + ' is repeated, already booked, or awaiting carrier confirmation.');
        }
        orders.add(order);
      }
    }
    const insert = conn.prepare(
      'INSERT INTO configured_invoices (invoice, order_id, created) VALUES (?, ?, ?)'
    );

    const results = rows.map((row, index) => {
      const invoice = prefix + String(first + index).padStart(digits.length, '0');
      insert.run(invoice, row.order, now.toISOString());

      return {
        invoice,
        payload: buildPayload(row, invoice, now)
      };
    });

    const documents = batchId ? makeDocuments(results) : results;
    if (batchId) {
      conn.prepare('INSERT INTO invoice_batches (id, documents) VALUES (?, ?)')
        .run(batchId, JSON.stringify(documents));
      if (bookCarrier) {
        conn.prepare('INSERT INTO carrier_batches (id, payloads, updated) VALUES (?, ?, ?)')
          .run(batchId, JSON.stringify(results.map(({payload}) => payload)), Date.now());
      }
    }
    conn.exec('COMMIT');
    return documents;

  } catch (error) {
    conn.exec('ROLLBACK');
    throw error;
  }
}

export function getBatch(id) {
  const batch = database().prepare('SELECT documents FROM invoice_batches WHERE id = ?').get(id);
  return batch ? JSON.parse(batch.documents) : null;
}

export const carrierStaleMs = 120_000;

export function getCarrierBatch(id) {
  return database().prepare('SELECT * FROM carrier_batches WHERE id = ?').get(id);
}

export function claimCarrierBatch(id) {
  const now = Date.now();
  return Boolean(database().prepare(`
    UPDATE carrier_batches SET status = 'booking', updated = ?, message = NULL
    WHERE id = ? AND (
      status IN ('pending', 'failed') OR (status = 'booking' AND updated < ?)
    )
  `).run(now, id, now - carrierStaleMs).changes);
}

export function setCarrierStatus(id, status, message = null) {
  database().prepare('UPDATE carrier_batches SET status = ?, updated = ?, message = ? WHERE id = ?')
    .run(status, Date.now(), message, id);
}

export function getCarrierExchange(invoice) {
  return database().prepare('SELECT request_json, http_status, response_body FROM carrier_exchanges WHERE invoice = ?')
    .get(invoice);
}

export function getCancellation(awb) {
  return database().prepare('SELECT * FROM carrier_cancellations WHERE awb = ?').get(awb);
}

export function claimCancellation(awb, id) {
  return Boolean(database().prepare(`
    INSERT INTO carrier_cancellations (awb, request_id) VALUES (?, ?)
    ON CONFLICT(awb) DO NOTHING
  `).run(awb, id).changes);
}

export function saveCancellation(awb, httpStatus, body) {
  database().prepare('UPDATE carrier_cancellations SET http_status = ?, response_body = ? WHERE awb = ?')
    .run(httpStatus, body, awb);
}

export function invoicesForAwb(awb) {
  return database().prepare(`
    SELECT invoice FROM carrier_exchanges
    WHERE CASE WHEN json_valid(response_body)
      THEN CAST(json_extract(response_body, '$.GenerateWayBillResult.AWBNo') AS TEXT) END = ?
  `).all(awb).map(row => row.invoice);
}

export function invoiceIsBooking(invoice) {
  return Boolean(database().prepare(`
    SELECT 1 FROM carrier_batches AS batch
    JOIN invoice_batches AS saved ON saved.id = batch.id
    JOIN json_each(saved.documents) AS doc
    WHERE batch.status IN ('pending', 'booking') AND json_extract(doc.value, '$.invoice') = ?
  `).get(invoice));
}

export function saveCarrierRequest(id, invoice, request) {
  database().prepare('INSERT INTO carrier_exchanges (invoice, batch_id, request_json) VALUES (?, ?, ?)')
    .run(invoice, id, request);
}

export function saveCarrierResponse(invoice, status, body) {
  database().prepare('UPDATE carrier_exchanges SET http_status = ?, response_body = ? WHERE invoice = ?')
    .run(status, body, invoice);
}

export function listInvoices() {
  return database()
    .prepare(`
      SELECT invoice, order_id, created, cancelled
      FROM all_invoice_records
      ORDER BY created DESC, invoice DESC
    `)
    .all();
}

export function cancelInvoice(invoice) {
  if (
    typeof invoice !== 'string' ||
    !invoiceNumberPattern.test(invoice)
  ) {
    return false;
  }
  const conn = database();
  if (conn.prepare('UPDATE configured_invoices SET cancelled = 1 WHERE invoice = ?').run(invoice).changes) return true;
  if (conn.prepare('UPDATE test_invoice SET cancelled = 1 WHERE invoice = ?').run(invoice).changes) return true;

  const number = Number(invoice.slice(5));

  if (format(number) !== invoice) return false;

  return Boolean(
    database()
      .prepare(
        'UPDATE invoices SET cancelled = 1 WHERE number = ?'
      )
      .run(number).changes
  );
}
