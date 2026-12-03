import { declaredPricing, products, orderNumberPattern } from './products.js';

export function validate(row) {
  if (!row || typeof row !== 'object') return 'Enter order details.';
  if (typeof row.order !== 'string' || !orderNumberPattern.test(row.order)) return 'Enter a valid order number.';
  if (!Object.hasOwn(products, row.product)) return 'Select a product type.';
  for (const [key, label] of Object.entries({name:'consignee name', address1:'street address', city:'city', postal:'postal code'})) {
    if (typeof row[key] !== 'string' || !row[key].trim()) return 'Enter the ' + label + '.';
  }
  if (typeof row.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email)) return 'Enter a valid consignee email.';
  if (!/^[A-Z]{2}$/.test(row.country || '')) return 'Enter a two-letter country code.';
  if (row.country === 'US' && !/^[A-Z]{2}$/.test(row.state || '')) return 'Enter a two-letter US state code.';
  if (typeof row.weight !== 'number' || !Number.isFinite(row.weight) || row.weight <= 0) return 'Enter a positive weight in kilograms.';
  if (!Number.isSafeInteger(row.quantity) || row.quantity < 1 || !Number.isSafeInteger(declaredPricing(row.quantity).total)) return 'Enter a valid whole quantity of at least 1.';
}

const env = (key) => process.env[key]?.trim() || '${' + key + '}';
const indiaDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function applyShippingDates(payload, now = new Date()) {
  const services = payload.Request.Services;
  const time = services.PickupTime;
  if (!/^(?:[01]\d|2[0-3])[0-5]\d$/.test(time)) throw new Error('Invalid pickup time.');
  const day = indiaDate.format(now);
  const dateAt = (hhmm) => '/Date(' + Date.parse(day + 'T' + hhmm.slice(0, 2) + ':' + hhmm.slice(2) + ':00+05:30') + ')/';
  services.PickupDate = dateAt(time);
  for (const item of services.itemdtl) item.InvoiceDate = dateAt('0000');
  return payload;
}

export function buildPayload(row, invoice, now) {
  const [description, code] = products[row.product];
  const {unitPrice, total} = declaredPricing(row.quantity);
  const weight = row.weight;
  const productDescription = row.product === 'Handbag' ? description : 'Customized Fashion Garments';
  const phone = row.phone || '1000000000';
  const company = 'Amazia Fashion Pvt Ltd';
  const address = ['901 Balaji Arcade', 'Mulund WEST', 'Mumbai, Maharashtra'];
  return applyShippingDates({
    Request: {
      Shipper: {
        OriginArea:'BOM', CustomerCode:'807693', CustomerName:company,
        CustomerAddress1:address[0], CustomerAddress2:address[1], CustomerAddress3:address[2],
        CustomerPincode:'400080', CustomerTelephone:env('CustomerTelephone'),
        CustomerMobile:env('CustomerMobile'), CustomerEmailID:env('ExporterEmail'),
        Sender:company, IsToPayCustomer:false, CustomerGSTNumber:env('CustomerGSTNumber'),
        CustomerBusinessPartyTypeCode:'BU',
      },
      Consignee: {
        ConsigneeName:row.name, ConsigneeAddress1:row.address1, ConsigneeAddress2:row.address2 || '',
        ConsigneeAddress3:row.address3 || '', ConsigneePincode:row.postal, ConsigneeTelephone:phone,
        ConsigneeMobile:phone, ConsigneeAttention:row.name, ConsigneeEmailID:row.email,
        ConsigneeCountryCode:row.country, ConsigneeStateCode:row.state || '',
        ConsigneeCityName:row.city, ConsigneeAddressType:'R', ConsigneeBusinessPartyTypeCode:'PR',
      },
      Services: {
        ProductCode:'H', ProductType:1, SubProductCode:'X', PieceCount:1,
        ActualWeight:weight, InvoiceNo:invoice, DeclaredValue:total, CreditReferenceNo:row.order,
        PickupTime:'1800', Officecutofftime:'1800', PDFOutputNotRequired:false,
        RegisterPickup:true, IsReversePickup:false, IsForcePickup:false, ItemCount:1,
        PrinterLableSize:3, IncotermCode:'DDP', TermsOfTrade:'DAP', IsEcomUser:1,
        IsIntlEcomCSBUser:true, CurrencyCode:'USD', ExportReason:'Commercial',
        GovNongovType:'P', NFEIFlag:false, ExportImportCode:env('ExportImportCode'),
        AuthorizedDealerCode:'6390020', BankAccountNumber:env('BankAccountNumber'),
        IsCommercialShipment:true, IsDutyTaxPaidByShipper:true, IsCargoShipment:false,
        Total_IGST_Paid:0, SupplyOfIGST:'NO', SupplyOfwoIGST:'YES', FreightCharge:0,
        CessCharge:0, PayerGSTVAT:0, ExporterCompanyName:company, ExporterPersonName:'Hardik Thakkar',
        ExporterSuiteDepartmentName:'NA', ExporterAddressLine1:address[0], ExporterAddressLine2:address[1],
        ExporterAddressLine3:address[2], ExporterCity:'Mumbai', ExporterDivision:'Maharashtra',
        ExporterDivisionCode:'27', ExporterPostalCode:'400080', ExporterCountryCode:'IN',
        ExporterCountryName:'India', ExporterPhoneNumber:env('ExporterPhoneNumber'),
        ExporterMobilePhoneNumber:env('ExporterMobilePhoneNumber'), ExporterEmail:env('ExporterEmail'),
        ExporterRegistrationNumber:env('ExporterRegistrationNumber'), ExporterRegistrationNumberTypeCode:'VAT',
        ExporterRegistrationNumberIssuerCountryCode:'IN', ExporterBusinessPartyTypeCode:'BU',
        Commodity:{CommodityDetail1:description, CommodityDetail2:productDescription, CommodityDetail3:''},
        Dimensions:[{Length:12, Breadth:8, Height:3, Count:1}],
        itemdtl:[{
          ItemID:'1', ItemName:description, ProductDesc1:productDescription,
          ItemValue:total, Itemquantity:row.quantity, HSCode:code.slice(0,8),
          ManufactureCountryCode:'IN', ManufactureCountryName:'India', countryOfOrigin:'IN',
          PerUnitRate:unitPrice, PieceID:'1', Unit:'PCS', Weight:weight,
          CommodityCode:code, TaxableAmount:total, IGSTAmount:0, IsMEISS:'0',
          TotalValue:total, InvoiceNumber:invoice,
        }],
      },
    },
    Profile:{ LoginID:'${BLUE_DART_LOGIN_ID}', LicenceKey:'${BLUE_DART_SHIPPING_LICENSE_KEY}', Api_type:'S' },
  }, now);
}

