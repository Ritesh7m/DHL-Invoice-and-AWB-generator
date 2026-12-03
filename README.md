# DHL Request Builder

Requires Node.js 22.13 or newer. Run these commands in PowerShell.

```powershell
npm install
Copy-Item .env.example .env.local
npm run dev
```

Open [localhost:3000](http://localhost:3000). Fill in the exporter and shipper values in `.env.local`. Unset values appear as placeholders in the generated JSON. The dashboard runs on loopback. Invoice delivery uses the order details and invoice number from the generated payload. Carrier booking can be enabled for the same submission.

Type an order number and select a matching order to load its shipping details. Press Enter or click Search to look up a complete order number directly. For partial matches, set `ORDER_SEARCH_API_URL` in `.env.local` to the database-backed search endpoint. It must accept `?prefix=` and return a JSON array of records with an `Order_ID` field. Without this setting, suggestions use the existing order lookup endpoint and depend on the matches it returns. Review the shipping details or fill them in manually if lookup fails. Supply the recipient email if the lookup returns none. Blank phone numbers use `1000000000`.

Each row produces one JSON payload and one invoice number. The counter starts at `AFDHL0017` for a fresh database and persists in `.data/invoices.sqlite`. Keep that file when moving or restarting the app. Each row represents one package with one product type. Package dimensions are fixed at 20 × 20 × 3. Enter weight in kilograms, for example 0.633 for 633 grams. Quantities below four cost USD 5 per unit. Quantities of four or more cost USD 3 per unit. Declared value, ItemValue, TotalValue, and TaxableAmount use quantity times the per-unit rate. The three printed dates use the day the PDF is generated in Asia/Kolkata. The header uses 03 Dec 2026 and the summary and declaration use 3 December 2026. When carrier booking is enabled, the invoice uses the AWB returned by Blue Dart.

Cancel Invoice retains the invoice number. For booked shipments it requires confirmation from Blue Dart before marking the invoice cancelled.


## Google Sheets invoice delivery

1. In the Google account that should send invoices, create an Apps Script project at https://script.google.com/ and paste [apps-script/Code.gs](apps-script/Code.gs) into its editor. Give that account access to the template and permission to copy it.
2. Generate a random secret, for example with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Put it in both `.env.local` and Apps Script **Project Settings → Script Properties**, using the key `INVOICE_APPS_SCRIPT_SECRET`. Keep the secret out of browser code.
3. In the Apps Script editor, run `installInvoiceWorker` once and grant the requested permissions. It creates a private **DHL Invoice Batches** Drive folder and installs a trigger that runs every minute. To select an existing private folder, set the optional `INVOICE_OUTPUT_FOLDER_ID` Script Property before running the installer.
4. Select **Deploy → New deployment → Web app**, choose **Execute as Me** and **Who has access: Anyone** so the Next.js server can authenticate with the shared secret. Use this deployment only if your Workspace allows that access setting. Copy the `/exec` URL into `INVOICE_APPS_SCRIPT_URL` in `.env.local`.
5. Copy the remaining invoice settings from `.env.example` into `.env.local`, confirm the template ID, GID, and recipients, then restart Next.js. Leave `INVOICE_DRY_RUN=true` for the first tests.
6. Submit one order with test details and check the PDF in **DHL Invoice Batches**. Verify the placement of the consignee details, invoice number, price, AWB, all three dates, and signature. The default cell mapping and print range were transcribed from the sample screenshot. If needed, adjust `INVOICE_CELLS` and `INVOICE_PRINT_RANGE` in Apps Script, then update the deployment to a new version. Exporter and declaration text, including the signature and LUT details, come from the live template.
7. Test a 15-order preview batch to check progress and attachment size. When the PDFs look correct, set `INVOICE_DRY_RUN=false`, restart Next.js, and submit a new batch. A preview batch never sends an email.

Submit creates one PDF per order and queues the entire batch in Apps Script. The worker saves progress between runs. It sends one email to the configured To and CC after all PDFs are ready. Use **Retry batch** to keep the original invoice numbers and reuse completed PDFs after a failed export. If the dashboard reports uncertain email delivery, check the sending mailbox before resending. The script will hold a batch that exceeds 25 MB of attachments.

Drive holds the invoice PDFs and batch manifests, which contain customer data. Keep the output folder private and manage retention there. Keep `.data/invoices.sqlite` when restarting or moving the app.

## Blue Dart waybills

For live US bookings, configure the four carrier credentials in `.env.local` using `.env.example`. Keep the existing shipper and exporter values configured there as well. Update your existing Apps Script web app deployment to a new version of [apps-script/Code.gs](apps-script/Code.gs) before setting `BLUE_DART_BOOKING_ENABLED=true`. The new deployment reports label support to the app before it submits a booking.

Submit books each shipment and registers its pickup. The carrier payload uses today's Asia/Kolkata date at the configured pickup time for PickupDate and midnight for InvoiceDate. The PDF uses the day it is generated in Asia/Kolkata. The AWB from Blue Dart fills the invoice and the returned PDF label joins the invoice in one batch email. With carrier booking disabled, Submit uses the existing invoice-only flow. With booking enabled, `INVOICE_DRY_RUN=true` still books real shipments and suppresses only email.

The carrier archive writes `data/blue-dart/requests/blue-dart-request-<order>.json` and `data/blue-dart/responses/blue-dart-response-<order>.json`. Repeat bookings add the invoice number as a suffix. The responses folder also holds batch summaries. Live product lookup updates `reference/blue-dart-products.json` under the same root. Set `BLUE_DART_DATA_DIR` to change the archive root. Requests omit the live login and licence credentials. Responses include the original HTTP status and carrier body. The SQLite `carrier_exchanges` records support retries. Keep the archive and database private. A retry reuses any successful response already saved. If the dashboard reports an uncertain booking or missing label, review the carrier portal and local response before submitting that shipment again.

## Prototype workflows

- The carrier endpoint can archive draft request JSON without assigning invoice numbers or making carrier calls. Submit assigns the live invoice numbers and resolves the IST dates again.
- **Submit** books single or multiple shipments and emails successful invoices and labels together. If Blue Dart explicitly rejects an order, the batch continues and reports that order separately. If a booking is uncertain, review the saved response before proceeding.
- **Blue Dart tools** downloads the live product and sub-product response, cancels an AWB by number, and resends one or several saved labels in one label-only email. Live product lookup is a carrier service reference. The invoice product descriptions and HSN codes use the local catalog.
- **Cancel Invoice** cancels the linked carrier AWB when present. Blue Dart can reject cancellations after manifesting or scanning. Pickup cancellation is a separate operation.

Product and cancellation requests and responses use the same JSON archive root as waybill generation. Cancellation records and booking checks survive app restarts. Deploy a new version of the existing Apps Script web app to enable label-only resend. It uses the existing invoice To, CC and dry-run settings. No new carrier credentials are required.

## Configure invoice numbering

Set INVOICE_START_NUMBER in .env.local and restart Next.js. Use five uppercase letters followed by four or five digits, such as ATDHL0001. Each prefix has its own sequence. A higher start skips ahead. A lower start resumes after the latest number already issued for that prefix. When you switch back to AFDHL, the app keeps the regular sequence and existing invoice records. Retries keep their original numbers.

For a custom prefix, the deployed Apps Script must respond to the authenticated invoice-number-capability action with status configurable-invoice-supported, and its invoice validator must accept /^[A-Z]{5}\d{4,}$/. Publish a new version of the existing web app after both changes.