import { applyShippingDates } from './payload.js';
import { deliveryRequest } from './invoice-delivery.js';
import { getCarrierExchange, saveCarrierRequest, saveCarrierResponse, setCarrierStatus } from './invoices.js';
import { archiveCarrierRequest, archiveCarrierResponse, archiveProductReference, archiveBatchSummary } from './carrier-files.js';
import { invoiceCapability } from './invoice-number.js';

const gateway = 'https://apigateway.bluedart.com/in/transportation';
const credentials = [
  'DHL_API_KEY', 'DHL_API_Secret_KEY', 'BLUE_DART_LOGIN_ID', 'BLUE_DART_SHIPPING_LICENSE_KEY',
  'CustomerTelephone', 'CustomerMobile', 'ExporterEmail', 'CustomerGSTNumber',
  'ExportImportCode', 'BankAccountNumber', 'ExporterPhoneNumber',
  'ExporterMobilePhoneNumber', 'ExporterRegistrationNumber',
];

export function missingCarrierSettings(accountOnly = false) {
  return (accountOnly ? credentials.slice(0, 4) : credentials).filter(key => {
    const value = process.env[key]?.trim();
    return !value || /\$\{[^}]+\}/.test(value);
  });
}

async function carrierPost(path, payload, token, timeout = 60_000) {
  return fetch(gateway + path, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', JWTToken: token},
    body: JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
  });
}

function liveProfile(profile) {
  return {...profile, LoginID:process.env.BLUE_DART_LOGIN_ID.trim(), LicenceKey:process.env.BLUE_DART_SHIPPING_LICENSE_KEY.trim()};
}

async function getToken() {
  const response = await fetch(gateway + '/token/v1/login', {
    headers: {ClientID: process.env.DHL_API_KEY.trim(), clientSecret: process.env.DHL_API_Secret_KEY.trim()},
    redirect: 'error',
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) throw new Error('Carrier login failed.');
  const {JWTToken} = await response.json();
  if (typeof JWTToken !== 'string' || JWTToken.split('.').length !== 3) {
    throw new Error('Carrier JWT missing.');
  }
  return JWTToken;
}

export function waybillResult(exchange) {
  try {
    return JSON.parse(exchange?.response_body)?.GenerateWayBillResult;
  } catch {
    return null;
  }
}

function rejectedBooking(exchange) {
  const result = waybillResult(exchange);
  return result?.IsError === true && !result.AWBNo;
}

function bookedDocument(document, exchange) {
  const order = 'Order ' + document.order + ': ';
  const result = waybillResult(exchange);
  const awb = String(result?.AWBNo || '').trim();
  if (result?.IsError === true && !awb) {
    throw new BookingReview(order + 'Blue Dart rejected this shipment. Check the locally saved response before submitting it again.');
  }
  if (!(exchange?.http_status >= 200 && exchange.http_status < 300) || result?.IsError !== false || !/^\d{1,20}$/.test(awb)) {
    throw new BookingReview(order + 'Blue Dart booking could not be confirmed. Check the carrier portal before booking again.');
  }
  const bytes = result.AWBPrintContent;
  if (Array.isArray(bytes) && bytes.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
    const pdf = Buffer.from(bytes);
    if (pdf.subarray(0, 5).toString() === '%PDF-') return {...document, awb, label: pdf.toString('base64')};
  }
  throw new BookingReview(order + 'Blue Dart returned AWB ' + awb + ' without a valid PDF label. Retrieve the label before sending.');
}

class BookingReview extends Error {}

export function bookedDocuments(documents) {
  return documents.map(document => bookedDocument(document, getCarrierExchange(document.invoice)));
}

export function successfulBatchDocuments(documents) {
  return bookedDocuments(documents.filter(document => !rejectedBooking(getCarrierExchange(document.invoice))));
}

export async function runCarrierBatch(id, batch, documents, config) {
  try {
    const expected = invoiceCapability(documents[0].invoice);
    const capability = await deliveryRequest(config, expected.action, id);
    if (capability.status !== expected.status) {
      setCarrierStatus(id, 'failed', 'Deploy the updated Apps Script before booking shipments.');
      return;
    }
  } catch {
    setCarrierStatus(id, 'failed', 'Apps Script could not confirm label support. Deploy the updated script and retry.');
    return;
  }

  let stage = 'booking';
  try {
    const payloads = JSON.parse(batch.payloads);
    const completed = [];
    const rejected = [];
    function collect(document, exchange) {
      if (rejectedBooking(exchange)) rejected.push(document.order);
      else completed.push(bookedDocument(document, exchange));
    }
    for (const [index, document] of documents.entries()) {
      setCarrierStatus(id, 'booking', completed.length + ' of ' + documents.length + ' waybills booked.');
      const saved = getCarrierExchange(document.invoice);
      if (saved) {
        stage = 'archive';
        archiveCarrierRequest(id, document.invoice, saved.request_json, document.order);
        if (saved.response_body !== null) {
          archiveCarrierResponse(id, document.invoice, saved.http_status, saved.response_body, document.order);
        }
        collect(document, saved);
        continue;
      }
      stage = 'login';
      const token = await getToken();
      const payload = applyShippingDates(payloads[index]);
      if (payload.Request.Services.InvoiceNo.length > 10) {
        payload.Request.Services.InvoiceNo = payload.Request.Services.InvoiceNo.slice(3);
      }
      // Keep the exact shipment body in the audit, with the two profile credentials redacted.
      const requestJson = JSON.stringify(payload);
      archiveCarrierRequest(id, document.invoice, requestJson, document.order);
      saveCarrierRequest(id, document.invoice, requestJson);
      payload.Profile = liveProfile(payload.Profile);
      stage = 'booking';
      const response = await carrierPost('/waybill/v1/GenerateWayBill', payload, token);
      const responseBody = await response.text();
      saveCarrierResponse(document.invoice, response.status, responseBody);
      stage = 'archive';
      archiveCarrierResponse(id, document.invoice, response.status, responseBody, document.order);
      collect(document, {http_status: response.status, response_body: responseBody});
    }
    stage = 'archive';
    archiveBatchSummary(id, documents.map(({order, invoice}) => {
      const exchange = getCarrierExchange(invoice);
      const result = waybillResult(exchange);
      return {order, invoice, status:rejectedBooking(exchange) ? 'rejected' : 'booked', awb:result?.AWBNo ?? null};
    }));
    const rejectedMessage = rejected.length ? ' Blue Dart rejected order(s) ' + rejected.join(', ') + '. See the saved responses.' : '';
    if (!completed.length) {
      setCarrierStatus(id, 'review', 'No waybills booked.' + rejectedMessage);
      return;
    }
    stage = 'delivery';
    setCarrierStatus(id, 'booking', 'Waybills booked. Queuing invoices and labels.');
    await deliveryRequest(config, 'enqueue', id, completed);
    setCarrierStatus(id, 'dispatched', rejectedMessage.trim() || null);
  } catch (cause) {
    if (cause instanceof BookingReview) {
      setCarrierStatus(id, 'review', cause.message);
    } else if (stage === 'delivery') {
      setCarrierStatus(id, 'failed', 'Waybills are saved locally. Retry to queue the invoices and labels again.');
    } else if (stage === 'archive') {
      setCarrierStatus(id, 'failed', 'Could not write the carrier JSON file. Check the data folder and retry.');
    } else if (stage === 'login') {
      setCarrierStatus(id, 'failed', 'Blue Dart login or request preparation failed. Check the configuration and retry.');
    } else {
      setCarrierStatus(id, 'review', 'A Blue Dart booking could not be confirmed. Check the carrier portal and the local request before booking again.');
    }
  }
}

export async function fetchCarrierProducts(id) {
  const token = await getToken();
  const profile = {Api_type:'S', LoginID:'[redacted]', LicenceKey:'[redacted]'};
  archiveCarrierRequest(id, 'products', JSON.stringify({profile}));
  const response = await carrierPost('/allproduct/v1/GetAllProductsAndSubProducts', {profile:liveProfile(profile)}, token, 30_000);
  const body = await response.text();
  archiveCarrierResponse(id, 'products', response.status, body);
  const result = JSON.parse(body);
  const products = result?.GetAllProductsAndSubProductsResult;
  if (!response.ok || !products || products.IsError === true) throw new Error('Product lookup rejected.');
  archiveProductReference(result);
  return result;
}

export async function cancelWaybill(id, awb, beforeSend) {
  const token = await getToken();
  const payload = {Request:{AWBNo:awb}, Profile:{Api_type:'S', LoginID:'[redacted]', LicenceKey:'[redacted]'}};
  const filename = 'cancel-' + awb;
  archiveCarrierRequest(id, filename, JSON.stringify(payload));
  payload.Profile = liveProfile(payload.Profile);
  beforeSend();
  const response = await carrierPost('/waybill/v1/CancelWaybill', payload, token);
  const body = await response.text();
  return {httpStatus:response.status, body};
}
