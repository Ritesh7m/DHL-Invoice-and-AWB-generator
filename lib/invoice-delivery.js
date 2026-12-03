const regions = new Intl.DisplayNames(['en'], {type: 'region'});

export function invoiceDocuments(results) {
  return results.map(({invoice, payload}) => {
    const {Consignee: c, Services: s} = payload.Request;
    const item = s.itemdtl[0];
    return {
      invoice,
      order: s.CreditReferenceNo,
      awb: '',
      name: c.ConsigneeName,
      street: [c.ConsigneeAddress1, c.ConsigneeAddress2, c.ConsigneeAddress3].filter(Boolean).join(', '),
      locality: [c.ConsigneeCityName, [c.ConsigneeStateCode, c.ConsigneePincode].filter(Boolean).join(' ')].filter(Boolean).join(', '),
      country: regions.of(c.ConsigneeCountryCode),
      phone: c.ConsigneeTelephone,
      email: c.ConsigneeEmailID,
      origin: item.ManufactureCountryName.toUpperCase(),
      description: item.ItemName,
      hsn: item.HSCode,
      quantity: item.Itemquantity + ' ' + item.Unit,
      unitValue: item.PerUnitRate,
      igst: item.IGSTAmount,
      total: item.TotalValue,
      packages: '1 of ' + s.PieceCount,
      freight: s.FreightCharge,
      fob: s.DeclaredValue + ' ' + s.CurrencyCode,
    };
  });
}

export function deliveryConfig() {
  const url = process.env.INVOICE_APPS_SCRIPT_URL?.trim();
  const secret = process.env.INVOICE_APPS_SCRIPT_SECRET?.trim();
  const to = process.env.INVOICE_EMAIL_TO?.trim();
  const cc = process.env.INVOICE_EMAIL_CC?.trim() || '';
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url || '') ||
      !secret || secret.length < 32 || !to) return null;
  return {
    url, secret, to, cc,
    spreadsheetId: process.env.INVOICE_TEMPLATE_SPREADSHEET_ID || '1Fd4GWCIh5B5wQi8NzH2RqdL7xILcX26Aqhj_6Fi7OnE',
    sheetGid: process.env.INVOICE_TEMPLATE_GID || '1768873588',
    dryRun: process.env.INVOICE_DRY_RUN !== 'false',
  };
}

export async function deliveryRequest(config, action, id, documents) {
  const {url, secret, ...settings} = config;
  const response = await fetch(url, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({secret, action, id, documents, settings}),
    signal: AbortSignal.timeout(20000),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('Invoice service unavailable.');
  const result = await response.json();
  if (!result.ok) throw new Error(result.error || 'Invoice service unavailable.');
  return {id, status: result.status, completed: result.completed, total: result.total, message: result.message};
}
