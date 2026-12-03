import { randomUUID } from 'node:crypto';
import { buildPayload, validate } from '../../../lib/payload.js';
import { bookedDocuments, fetchCarrierProducts, missingCarrierSettings, waybillResult } from '../../../lib/blue-dart.js';
import { archiveCarrierRequest } from '../../../lib/carrier-files.js';
import { cancelCarrierShipment } from '../../../lib/carrier-cancellation.js';
import { getCancellation, getCarrierExchange, listInvoices } from '../../../lib/invoices.js';
import { deliveryConfig, deliveryRequest } from '../../../lib/invoice-delivery.js';
import { invoiceNumberPattern } from '../../../lib/invoice-number.js';

export const runtime = 'nodejs';
const reply = (data, status = 200) => Response.json(data, {status, headers:{'Cache-Control':'no-store'}});
const validId = id => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);

export async function GET(request) {
  const id = new URL(request.url).searchParams.get('id');
  const config = deliveryConfig();
  if (!validId(id)) return reply({error:'Invalid email job ID.'}, 400);
  if (!config) return reply({error:'Configure invoice delivery in .env.local.'}, 503);
  try {
    return reply(await deliveryRequest(config, 'status', id));
  } catch {
    return reply({error:'Could not check email status.'}, 502);
  }
}

export async function POST(request) {
  const body = await request.json().catch(() => null);
  if (!body) return reply({error:'Invalid request.'}, 400);
  const id = validId(body.id) ? body.id : randomUUID();
  try {
    if (body.action === 'prepare') {
      if (!Array.isArray(body.rows) || !body.rows.length || body.rows.length > 50) {
        return reply({error:'Enter 1 to 50 orders.'}, 400);
      }
      for (const [index, row] of body.rows.entries()) {
        const message = validate(row);
        if (message || row.country !== 'US') return reply({error:'Row ' + (index + 1) + ': ' + (message || 'Blue Dart booking is configured for US shipments.')}, 400);
      }
      const now = new Date();
      const requests = body.rows.map((row, index) => {
        const name = 'draft-' + (index + 1);
        const payload = buildPayload(row, 'DRAFT' + String(index + 1).padStart(4, '0'), now);
        archiveCarrierRequest(id, name, JSON.stringify(payload));
        return {order:row.order, payload};
      });
      return reply({id, requests});
    }
    if (body.action === 'products') {
      const missing = missingCarrierSettings(true);
      if (missing.length) return reply({error:'Configure ' + missing.join(', ') + ' in .env.local.'}, 503);
      return reply({id, products:await fetchCarrierProducts(id)});
    }
    if (body.action === 'cancel' && body.confirm === true) {
      const {status, ...result} = await cancelCarrierShipment(body.awb);
      return reply(result, status);
    }
    if (body.action === 'labels') {
      const ids = body.invoices;
      const config = deliveryConfig();
      if (!config) return reply({error:'Configure invoice delivery in .env.local.'}, 503);
      if (!validId(body.id) || !Array.isArray(ids) || !ids.length || ids.length > 50 ||
          ids.some(invoice => typeof invoice !== 'string' || !invoiceNumberPattern.test(invoice))) {
        return reply({error:'Enter 1 to 50 invoice numbers.'}, 400);
      }
      const records = new Map(listInvoices().map(record => [record.invoice, record]));
      let documents;
      try {
        documents = bookedDocuments([...new Set(ids)].map(invoice => {
          const record = records.get(invoice);
          const awb = String(waybillResult(getCarrierExchange(invoice))?.AWBNo || '');
          if (!record || record.cancelled || getCancellation(awb)) throw new Error('Label unavailable.');
          return {invoice, order:record.order_id};
        }));
      } catch {
        return reply({error:'Select active invoices with saved Blue Dart labels.'}, 409);
      }
      const capability = await deliveryRequest(config, 'label-mail-capability', id);
      if (capability.status !== 'label-mail-supported') return reply({error:'Deploy the updated Apps Script to resend labels.'}, 503);
      return reply(await deliveryRequest(config, 'enqueue-labels', id, documents), 202);
    }
    return reply({error:'Unsupported carrier action.'}, 400);
  } catch {
    return reply({error:'Carrier operation failed. Check the local archive or the Apps Script deployment. For a label email, check its status before requeuing.'}, 502);
  }
}
