import { orderNumberPattern } from '../../../lib/products.js';

const options = {headers:{'Cache-Control':'no-store'}};
const error = (message, status) => Response.json({error:message}, {...options, status});
const first = (...values) => values.find(value => typeof value === 'string' && value.trim())?.trim() || '';

export async function GET(request) {
  const params = new URL(request.url).searchParams;
  const search = params.has('prefix');
  const order = params.get(search ? 'prefix' : 'order') || '';
  if (!orderNumberPattern.test(order)) return error('Enter a valid order number.', 400);
  const base = process.env.ORDER_API_BASE_URL || 'http://34.29.29.128/getSingleOrder';
  try {
    const searchUrl = search && process.env.ORDER_SEARCH_API_URL?.trim();
    const url = searchUrl ? new URL(searchUrl) : new URL(base.replace(/\/+$/, '') + '/' + encodeURIComponent(order));
    if (searchUrl) url.searchParams.set('prefix', order);
    const upstream = await fetch(url, {
      cache:'no-store', signal:AbortSignal.timeout(8000),
    });
    if (search && upstream.status === 404) return Response.json([], options);
    if (upstream.status === 404) return error('Order not found. Enter the details below.', 404);
    if (!upstream.ok) throw new Error('Order lookup failed');
    const records = await upstream.json();
    if (!Array.isArray(records)) throw new Error('Unexpected order response');
    if (search) {
      const prefix = order.toLowerCase();
      const matches = new Set();
      for (const item of records) {
        const id = String(item?.Order_ID ?? '');
        if (orderNumberPattern.test(id) && id.toLowerCase().startsWith(prefix)) matches.add(id);
        if (matches.size === 10) break;
      }
      return Response.json([...matches], options);
    }
    const record = records.find(item => String(item?.Order_ID) === order);
    if (!record) return error('Order not found. Enter the details below.', 404);
    return Response.json({
      name:first(record.Shipping_Name, record.Customer_Name),
      email:first(record.Shipping_Email, record.Buyer_email, record.Website_Email),
      phone:first(record.Shipping_Phone),
      address1:first(record.Shipping_Address1, record.Address_Line1),
      address2:first(record.Shipping_Address2, record.Address_Line2),
      address3:first(record.Shipping_Address3, record.Address_Line3),
      city:first(record.Shipping_City, record.Address_City),
      state:first(record.Shipping_State_Code, record.Address_State_Code,
        record.Shipping_Country_Code === record.Billing_Country_Code && record.Shipping_Zipcode
          && record.Shipping_Zipcode === record.Billing_Zip_Code && record.Billing_State_Code,
        record.Shipping_State, record.Address_State).toUpperCase(),
      postal:first(record.Shipping_Zipcode, record.Address_postalCode),
      country:first(record.Shipping_Country_Code, record.Address_Country_Code).toUpperCase(),
      orderValue:first(record.Order_Value, record.Order_Total),
    }, options);
  } catch {
    return error('Order lookup unavailable. Enter details below or retry.', 502);
  }
}

