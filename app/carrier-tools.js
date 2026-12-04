'use client';

import { useEffect, useState } from 'react';
import { invoiceNumberPattern } from '../lib/invoice-number';
import { createClientUuid } from '../lib/client-uuid';

async function carrierAction(body) {
  const response = await fetch('/api/carrier', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Carrier operation failed.');
  return data;
}

function downloadJson(name, data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], {type:'application/json'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function CarrierTools() {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState(false);
  const [awb, setAwb] = useState('');
  const [invoiceInput, setInvoiceInput] = useState('');
  const [job, setJob] = useState(null);
  const [labelStatus, setLabelStatus] = useState('');

  useEffect(() => {
    const saved = sessionStorage.getItem('blue-dart-label-job');
    if (saved) setJob(JSON.parse(saved));
  }, []);

  async function run(action) {
    setBusy(true);
    setNotice('');
    setFailed(false);
    try {
      await action();
    } catch (error) {
      setFailed(true);
      setNotice(error.message || 'Carrier operation failed.');
    } finally {
      setBusy(false);
    }
  }

  async function sendLabels() {
    const next = job || {
      id:createClientUuid(),
      invoices:invoiceInput.trim().toUpperCase().split(/[\s,]+/).filter(Boolean),
    };
    if (!next.invoices.length || next.invoices.some(invoice => !invoiceNumberPattern.test(invoice))) {
      throw new Error('Enter valid invoice numbers, such as AFDHL0017.');
    }
    sessionStorage.setItem('blue-dart-label-job', JSON.stringify(next));
    setJob(next);
    const result = await carrierAction({action:'labels', ...next});
    setLabelStatus(result.status);
    setNotice(result.message || 'Label email queued.');
  }

  return <div className="carrier-tools">
    {notice && <p className={failed ? 'notice' : 'carrier-feedback'} role={failed ? 'alert' : 'status'}>{notice}</p>}
    <div className="carrier-tools-grid">
    <section className="panel carrier-reference">
      <div>
        <h2>Carrier products</h2>
        <p className="reference">Download Blue Dart’s current product and sub-product codes.</p>
      </div>
      <button type="button" className="secondary" disabled={busy} onClick={() => run(async () => {
        const result = await carrierAction({action:'products'});
        downloadJson('blue-dart-products.json', result.products);
        setNotice('Product and sub-product JSON downloaded.');
      })}>Download product list</button>
    </section>
    <section className="panel">
      <h2>Cancel a waybill</h2>
      <p className="reference">Enter the 11- or 12-digit AWB to request cancellation from Blue Dart.</p>
      <form onSubmit={event => {
        event.preventDefault();
        const number = awb.trim();
        if (!window.confirm('Cancel Blue Dart AWB ' + number + '?')) return;
        void run(async () => {
          const result = await carrierAction({action:'cancel', awb:number, confirm:true});
          setNotice(result.warning || 'Blue Dart confirmed cancellation for AWB ' + number + '.');
          setAwb('');
        });
      }}>
        <label>AWB number<input required pattern="[0-9]{11,12}" inputMode="numeric" value={awb} onChange={event => setAwb(event.target.value)}/></label>
        <div className="toolbar"><button className="danger" disabled={busy}>Cancel waybill</button></div>
      </form>
    </section>
    <section className="panel">
      <h2>Resend AWB labels</h2>
      <p className="reference">Enter one or more invoice numbers, separated by commas. All saved labels go in one email.</p>
      <form onSubmit={event => {event.preventDefault(); void run(sendLabels);}}>
        <label>Invoice numbers<input required placeholder="AFDHL0017, AFDHL0018"
          value={job ? job.invoices.join(', ') : invoiceInput} onChange={event => setInvoiceInput(event.target.value)}
          disabled={Boolean(job)}/></label>
        <div className="toolbar">
          <button className="secondary" disabled={busy || ['queued','processing','sending','sent','preview','review'].includes(labelStatus)}>
            {job ? 'Retry label email' : 'Send labels only'}
          </button>
          {job && <button type="button" className="secondary" disabled={busy} onClick={() => run(async () => {
            const response = await fetch('/api/carrier?id=' + encodeURIComponent(job.id));
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || 'Could not check email status.');
            setLabelStatus(result.status);
            setNotice(result.message || 'Label email status: ' + result.status);
          })}>Check email status</button>}
          {job && <button type="button" className="secondary" disabled={busy || ['queued','processing','sending','review'].includes(labelStatus)} onClick={() => {
            sessionStorage.removeItem('blue-dart-label-job');
            setJob(null);
            setLabelStatus('');
            setNotice('');
          }}>Clear selection</button>}
        </div>
      </form>
    </section>
    </div>
  </div>;
}
