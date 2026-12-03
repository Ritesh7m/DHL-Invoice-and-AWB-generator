import { randomUUID } from 'node:crypto';
import { cancelWaybill, missingCarrierSettings } from './blue-dart.js';
import { archiveCarrierResponse } from './carrier-files.js';
import { cancelInvoice, claimCancellation, getCancellation, invoiceIsBooking, invoicesForAwb, saveCancellation } from './invoices.js';

export async function cancelCarrierShipment(awb) {
  if (typeof awb !== 'string' || !/^\d{11,12}$/.test(awb)) {
    return {status:400, error:'Enter an 11- or 12-digit Blue Dart AWB.'};
  }
  const invoices = invoicesForAwb(awb);
  if (invoices.some(invoiceIsBooking)) {
    return {status:409, error:'Wait for the invoice batch to finish before cancelling its waybill.'};
  }
  let saved = getCancellation(awb);
  if (!saved) {
    const missing = missingCarrierSettings(true);
    if (missing.length) return {status:503, error:'Configure ' + missing.join(', ') + ' in .env.local.'};
    const id = randomUUID();
    try {
      const result = await cancelWaybill(id, awb, () => {
        if (!claimCancellation(awb, id)) throw new Error('Cancellation already submitted.');
      });
      saveCancellation(awb, result.httpStatus, result.body);
    } catch {
      if (!getCancellation(awb)) return {status:502, error:'Could not prepare Blue Dart cancellation. Check your account configuration.'};
    }
    saved = getCancellation(awb);
  }
  if (!saved?.response_body) {
    return {status:409, error:'Cancellation is in progress or its outcome is uncertain. Check the Blue Dart portal before submitting again.'};
  }
  let result;
  let archived = true;
  try {
    archiveCarrierResponse(saved.request_id, 'cancel-' + awb, saved.http_status, saved.response_body);
  } catch {
    archived = false;
  }
  try {
    const body = JSON.parse(saved.response_body);
    result = body?.CancelWaybillResult ?? body?.CancelWayBillResult;
  } catch {
    // The stored response remains available for reconciliation.
  }
  if (result?.IsError === true) return {status:422, error:'Blue Dart rejected the cancellation. Check the saved response.'};
  if (saved.http_status < 200 || saved.http_status >= 300 || result?.IsError !== false) {
    return {status:409, error:'Blue Dart did not confirm cancellation. Review the saved response and the carrier portal.'};
  }
  invoices.forEach(cancelInvoice);
  return {status:200, cancelled:true, awb, ...(archived ? {} : {warning:'Cancellation confirmed. The response is in SQLite because the JSON archive could not be written.'})};
}
