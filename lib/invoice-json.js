export function stringifyInvoice(value, space) {
  return JSON.stringify(value, null, space).replace(/("DeclaredValue":\s*)(\d+)(?=\s*[,}])/g, '$1$2.0');
}
