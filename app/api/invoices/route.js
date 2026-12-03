import { after } from 'next/server';
import {
  generate, getBatch, listInvoices, cancelInvoice, getCarrierBatch, claimCarrierBatch, carrierStaleMs,
  getCarrierExchange, invoiceIsBooking,
  CarrierOrderConflict,
  InvoiceNumberError,
} from '../../../lib/invoices.js';
import { validate } from '../../../lib/payload.js';
import { deliveryConfig, deliveryRequest, invoiceDocuments } from '../../../lib/invoice-delivery.js';
import { successfulBatchDocuments, missingCarrierSettings, runCarrierBatch, waybillResult } from '../../../lib/blue-dart.js';
import { cancelCarrierShipment } from '../../../lib/carrier-cancellation.js';
import { defaultInvoiceStart, invoiceCapability, invoiceNumberPattern, invoiceStartPattern } from '../../../lib/invoice-number.js';

export const runtime = 'nodejs';
const options = {headers:{'Cache-Control':'no-store'}};
const error = (message, status) => Response.json({error:message}, {...options, status});
const validId = (id) => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);

function carrierProgress(id, batch) {
  if (batch.status === 'pending' || (batch.status === 'booking' && Date.now() - batch.updated > carrierStaleMs)) {
    return {id, status:'failed', message:'Booking was interrupted. Retry to resume from the locally saved carrier records.'};
  }
  return {id, status:batch.status, message:batch.message || 'Booking Blue Dart waybills.'};
}

function addCarrierNotice(result, carrier) {
  if (!carrier?.message || !['sent','preview'].includes(result.status)) return result;
  return {...result, message:[result.message, carrier.message].filter(Boolean).join(' ')};
}

export async function GET(request) {
  const id = new URL(request.url).searchParams.get('batch');
  if (!id) return Response.json(listInvoices(), options);
  if (!validId(id) || !getBatch(id)) return error('Batch not found.', 404);
  const carrier = getCarrierBatch(id);
  if (carrier && carrier.status !== 'dispatched') return Response.json(carrierProgress(id, carrier), options);
  const config = deliveryConfig();
  if (!config) return error('Configure the invoice service in .env.local.', 503);
  try {
    const result = await deliveryRequest(config, 'status', id);
    return Response.json(addCarrierNotice(result, carrier), options);
  } catch {
    return error('Could not check invoice progress. Retrying automatically.', 502);
  }
}

export async function POST(request) {
  const body = await request.json().catch(() => null);
  if (!validId(body?.id)) return error('Invalid batch ID.', 400);
  const config = deliveryConfig();
  if (!config) return error('Configure the invoice service in .env.local.', 503);
  let documents = getBatch(body.id);
  if (!documents) {
    const rows = body.rows;
    const bookCarrier = process.env.BLUE_DART_BOOKING_ENABLED === 'true';
    if (!Array.isArray(rows) || !rows.length || rows.length > 50) return error('Enter 1 to 50 orders.', 400);
    for (const [index, row] of rows.entries()) {
      const message = validate(row);
      if (message) return error('Row ' + (index + 1) + ' — ' + message, 400);
      if (bookCarrier && row.country !== 'US') return error('Row ' + (index + 1) + ' - Blue Dart booking is configured for US shipments.', 400);
    }
    const missing = bookCarrier ? missingCarrierSettings() : [];
    if (missing.length) return error('Configure ' + missing.join(', ') + ' in .env.local.', 503);
    const start = process.env.INVOICE_START_NUMBER?.trim() || defaultInvoiceStart;
    if (!invoiceStartPattern.test(start)) return error('Set INVOICE_START_NUMBER to a value like ATDHL0001.', 503);
    if (!start.startsWith('AFDHL')) {
      try {
        const expected = invoiceCapability(start);
        const capability = await deliveryRequest(config, expected.action, body.id);
        if (capability.status !== expected.status) throw new Error('Unsupported invoice prefix.');
      } catch {
        return error('Deploy the updated Apps Script before using a custom invoice prefix.', 503);
      }
    }
    try {
      documents = generate(rows, body.id, invoiceDocuments, bookCarrier);
    } catch (cause) {
      if (cause instanceof CarrierOrderConflict || cause instanceof InvoiceNumberError) return error(cause.message, 409);
      throw cause;
    }
  }
  const carrier = getCarrierBatch(body.id);
  if (carrier && carrier.status !== 'dispatched') {
    if (carrier.status === 'review') return Response.json(carrierProgress(body.id, carrier), options);
    const missing = missingCarrierSettings();
    if (missing.length) return error('Configure ' + missing.join(', ') + ' in .env.local.', 503);
    if (claimCarrierBatch(body.id)) {
      after(() => runCarrierBatch(body.id, carrier, documents, config));
    }
    return Response.json(carrierProgress(body.id, getCarrierBatch(body.id)), {...options, status:202});
  }
  try {
    if (carrier) documents = successfulBatchDocuments(documents);
    const result = await deliveryRequest(config, body.retry ? 'retry' : 'enqueue', body.id, documents);
    return Response.json(addCarrierNotice(result, carrier), {...options, status:202});
  } catch {
    return error('Could not confirm the batch with Apps Script. Use Retry batch to keep the same invoice numbers.', 502);
  }
}

export async function PATCH(request) {
  const body = await request.json().catch(() => null);
  if (typeof body?.invoice !== 'string' || !invoiceNumberPattern.test(body.invoice)) return error('Invoice not found.', 404);
  if (invoiceIsBooking(body.invoice)) return error('Wait for booking to finish before cancelling this invoice.', 409);
  const exchange = getCarrierExchange(body.invoice);
  const booking = waybillResult(exchange);
  if (booking?.AWBNo) {
    const {status, ...result} = await cancelCarrierShipment(String(booking.AWBNo).trim());
    return Response.json(result, {...options, status});
  }
  if (exchange && booking?.IsError !== true) {
    return error('Booking is uncertain. Check the Blue Dart portal before cancelling this invoice.', 409);
  }
  if (!cancelInvoice(body?.invoice)) return error('Invoice not found.', 404);
  return Response.json({cancelled:true}, options);
}
