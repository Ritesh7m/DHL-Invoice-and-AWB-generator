export const invoiceNumberPattern = /^[A-Z]{5}\d{4,}$/;
export const invoiceStartPattern = /^[A-Z]{5}\d{4,5}$/;
export const defaultInvoiceStart = 'AFDHL0017';

export function invoiceCapability(invoice) {
  return invoice.startsWith('AFDHL')
    ? {action:'capabilities', status:'labels-supported'}
    : {action:'invoice-number-capability', status:'configurable-invoice-supported'};
}
