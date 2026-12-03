# DHL Request Builder

Create commercial invoice PDFs, book Blue Dart waybills, and email invoices and AWB labels together.

## Setup

Requires Node.js 22.13+.

```powershell
npm install
if (-not (Test-Path .env.local)) { Copy-Item .env.example .env.local }
npm run dev
```

Set the order lookup, shipper, exporter, and invoice settings using [.env.example](.env.example). Open [localhost:3000](http://localhost:3000).

## Invoice delivery

1. Paste [Code.gs](apps-script/Code.gs) into Apps Script using the sending account. Give that account access to copy the Google Sheets template.
2. Set the same `INVOICE_APPS_SCRIPT_SECRET` in Script Properties and `.env.local`. Run `installInvoiceWorker` once and authorize it.
3. Deploy as a web app that executes as you and allows Anyone access. Set `INVOICE_APPS_SCRIPT_URL` to the `/exec` URL and configure the template ID, tab GID, and To and CC recipients. Use comma-separated addresses. Restart the app.

## Daily use

- **Generate Invoice** loads order details. Review them, enter weight in kg and quantity, select the product, and submit. Use **Retry batch** to reuse saved bookings and invoice numbers.
- **Cancel Invoice** marks a booked invoice cancelled after Blue Dart confirms AWB cancellation. Pickup cancellation is separate.
- For a PDF preview, set `BLUE_DART_BOOKING_ENABLED=false` and `INVOICE_DRY_RUN=true`. PDFs go to **DHL Invoice Batches** in Google Drive. Live booking requires Blue Dart credentials and `BLUE_DART_BOOKING_ENABLED=true`. This creates a real AWB and pickup even in email dry run. Set `INVOICE_DRY_RUN=false` to send email for new batches.

Set `INVOICE_START_NUMBER` to your invoice series, such as `AFDHL0017`, and restart after environment changes. Keep `.data/invoices.sqlite` for numbering and history. Carrier request and response JSON files are stored under `data/blue-dart/`.

For production, run `npm run build` and then `npm start`.
