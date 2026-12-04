'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Box, ChevronDown, FilePlus2, FileX2, Layers3, Plus, Search, Truck, Weight, X } from 'lucide-react';
import { orderNumberPattern, products } from '../lib/products';
import { CarrierTools } from './carrier-tools';
import { createClientUuid } from '../lib/client-uuid';


const emptyDetails = {name:'', email:'', phone:'', address1:'', address2:'', address3:'', city:'', state:'', postal:'', country:'', orderValue:''};
const makeRow = (id) => ({...emptyDetails,id,order:'',product:'',weight:'',quantity:'1',status:'idle',message:''});
const contactFields = [
  ['name','Consignee name','Full name'], ['email','Email address','recipient@example.com','email'],
  ['phone','Phone (optional)','1000000000'],
];
const addressFields = [
  ['country','Country code','US'],
  ['address1','Address line 1','Street address and number'], ['address2','Address line 2 (optional)','Apartment, suite, or unit'],
  ['address3','Address line 3 (optional)','Additional address details'], ['city','City','Washington'],
  ['state','State code','DC'], ['postal','Postal code','20002'],
];

function OrderFields({fields, row, onChange}) {
  return fields.map(([key,label,placeholder,type]) => <label key={key}>{label}
    <input type={type || 'text'} placeholder={placeholder} value={row[key]}
      required={!['phone','address2','address3'].includes(key) && (key !== 'state' || row.country.toUpperCase() === 'US')}
      maxLength={key === 'country' ? 2 : undefined}
      onChange={event => onChange({[key]:event.target.value})}/>
  </label>);
}

function OrderPicker({row, onChange, onLookup, onSelect}) {
  const [open, setOpen] = useState(false);
  const [suggestions, setSuggestions] = useState(null);
  const prefix = row.order.trim();
  const matches = open && row.status === 'idle' && suggestions?.prefix === prefix ? suggestions.orders : [];
  const inputId = 'order-' + row.id;

  useEffect(() => {
    if (!open || row.status !== 'idle' || !orderNumberPattern.test(prefix)) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch('/api/orders?prefix=' + encodeURIComponent(prefix), {signal:controller.signal});
        if (!response.ok) return;
        const orders = await response.json();
        if (!controller.signal.aborted) setSuggestions({prefix, orders});
      } catch {
        // Exact lookup remains available if suggestions fail.
      }
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, prefix, row.status]);

  function select(order) {
    setOpen(false);
    onSelect(order);
  }

  return <div onBlur={event => {
    if (event.currentTarget.contains(event.relatedTarget)) return;
    setOpen(false);
    onLookup();
  }}>
    <label htmlFor={inputId} className="mobile-label">Order no.</label>
    <div className="lookup">
      <input id={inputId} aria-label="Order number" required pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]{0,49}"
        placeholder="Enter order no." value={row.order} autoComplete="off"
        onFocus={() => setOpen(true)}
        onChange={event => {setSuggestions(null); setOpen(true); onChange(event.target.value);}}
        onKeyDown={event => {
          if (event.key === 'Escape') setOpen(false);
          if (event.key !== 'Enter') return;
          event.preventDefault();
          if (matches.length) select(matches.find(order => order === prefix) || matches[0]);
          else onLookup(true);
        }}/>
      <button type="button" className="icon-button" title="Look up order" aria-label="Look up order"
        disabled={row.status === 'loading'} onClick={() => onLookup(true)}><Search size={17}/></button>
    </div>
    {matches.length > 0 && <div className="suggestion-anchor">
      <ul className="suggestions" aria-label="Matching orders">
        {matches.map(order => <li key={order}><button type="button" onClick={() => select(order)}>{order}</button></li>)}
      </ul>
    </div>}
  </div>;
}

export default function Dashboard() {
  const [view,setView] = useState('home');
  const [rows,setRows] = useState([makeRow(1)]);
  const [batch,setBatch] = useState(null);
  const submitting = useRef(false);
  const submittedRows = useRef(null);
  const [history,setHistory] = useState([]);
  const [cancel,setCancel] = useState('');
  const [notice,setNotice] = useState('');

  const [busy,setBusy] = useState(false);
  const nextId = useRef(1);
  const requests = useRef(new Map());

  useEffect(() => {
    function restoreView() {
      const screen = new URLSearchParams(window.location.search).get('view');
      setNotice('');

      setCancel('');
      setView(['generate','cancel','carrier'].includes(screen) ? screen : 'home');
    }
    restoreView();
    const pending = localStorage.getItem('dhl-invoice-batch');
    if (pending) setBatch({id:pending,status:'checking'});
    window.addEventListener('popstate', restoreView);
    return () => window.removeEventListener('popstate', restoreView);
  }, []);

  useEffect(() => {
    if (view === 'cancel') void loadHistory();
  }, [view]);

  function patch(id, values) {
    setRows(current => current.map(row => row.id === id ? {...row,...values} : row));
  }
  function changeOrder(row, value) {
    requests.current.get(row.id)?.abort();
    requests.current.delete(row.id);
    patch(row.id,{...emptyDetails,order:value,status:'idle',message:''});
  }
  function remove(row) {
    requests.current.get(row.id)?.abort();
    requests.current.delete(row.id);
    setRows(current => current.filter(item => item.id !== row.id));
  }
  async function lookup(row, retry = false) {
    const order = row.order.trim();
    if (!orderNumberPattern.test(order) || requests.current.has(row.id) || (!retry && row.status !== 'idle')) return;
    const controller = new AbortController();
    requests.current.set(row.id,controller);
    patch(row.id,{order,status:'loading',message:'Looking up order…'});
    try {
      const response = await fetch('/api/orders?order=' + encodeURIComponent(order), {signal:controller.signal});
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (response.ok) patch(row.id,{...data,status:'found',message:'Order found · review details'});
      else patch(row.id,{status:response.status === 404 ? 'manual' : 'failed',message:data.error});
    } catch {
      if (!controller.signal.aborted) patch(row.id,{status:'failed',message:'Order lookup unavailable. Enter details below or retry.'});
    } finally {
      if (requests.current.get(row.id) === controller) requests.current.delete(row.id);
    }
  }
  async function loadHistory() {
    setHistory([]);
    setBusy(true);
    try {
      const response = await fetch('/api/invoices');
      if (!response.ok) throw new Error();
      setHistory(await response.json());
    } catch {setNotice('Invoice records could not be loaded.');}
    finally {setBusy(false);}
  }
  function navigate(screen) {
    const url = new URL(window.location.href);
    if (screen === 'home') url.searchParams.delete('view');
    else url.searchParams.set('view', screen);
    if (url.href !== window.location.href) window.history.pushState(null, '', url);
    setNotice('');

    setCancel('');
    setView(screen);
  }
  const batchId = batch?.id;
  const batchStatus = batch?.status;
  const batchComplete = ['sent','preview'].includes(batchStatus);
  const batchLocked = Boolean(batch) && !batchComplete;

  useEffect(() => {
    if (!batchComplete) return;
    if (localStorage.getItem('dhl-invoice-batch') === batchId) {
      localStorage.removeItem('dhl-invoice-batch');
    }
    submittedRows.current = null;
    setRows([makeRow(++nextId.current)]);
  }, [batchComplete, batchId]);

  useEffect(() => {
    if (!batchId || !['checking','booking','queued','processing','sending'].includes(batchStatus)) return;
    const controller = new AbortController();
    let timer;
    async function check() {
      try {
        const response = await fetch('/api/invoices?batch=' + encodeURIComponent(batchId), {signal:controller.signal});
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (response.ok && data.status !== 'missing') {
          setBatch(data);
          setNotice('');
        } else if (response.status === 404 || data.status === 'missing') {
          setBatch({id:batchId,status:'unconfirmed'});
        } else {
          setNotice(data.error);
        }
      } catch {
        if (!controller.signal.aborted) setNotice('Progress is temporarily unavailable. Retrying automatically.');
      }
      if (!controller.signal.aborted) timer = setTimeout(check, 5000);
    }
    timer = setTimeout(check, batchStatus === 'checking' ? 0 : 5000);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [batchId, batchStatus]);

  async function sendBatch(id, rowsToSend, retry = false) {
    if (submitting.current) return;
    submitting.current = true;
    if (rowsToSend) submittedRows.current = rowsToSend;
    setBusy(true);
    setNotice('');
    localStorage.setItem('dhl-invoice-batch', id);
    try {
      const response = await fetch('/api/invoices', {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id, rows:rowsToSend || submittedRows.current, retry}),
      });
      const data = await response.json();
      if (response.ok) {
        setBatch(data);
      } else {
        setNotice(data.error || 'Could not queue invoices.');
        if (response.status === 502 || retry) setBatch({id,status:'unconfirmed'});
        else localStorage.removeItem('dhl-invoice-batch');
      }
    } catch {
      setBatch({id,status:'checking'});
      setNotice('Checking whether the batch was received.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function submit(event) {
    event.preventDefault();
    if (batchLocked || busy) return;
    const orderRows = rows.map(row => ({
      ...Object.fromEntries(Object.entries(row).filter(([,value]) => typeof value === 'string').map(([key,value]) => [key,value.trim()])),
      country:row.country.trim().toUpperCase(),state:row.state.trim().toUpperCase(),
      weight:Number(row.weight), quantity:Number(row.quantity),
    }));
    void sendBatch(createClientUuid(), orderRows);
  }

  function clearBatch() {
    localStorage.removeItem('dhl-invoice-batch');
    submittedRows.current = null;
    setRows([makeRow(++nextId.current)]);
    setBatch(null);
    setNotice('');
  }

  async function confirmCancel() {
    setBusy(true);
    setNotice('');
    try {
      const response = await fetch('/api/invoices',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({invoice:cancel})});
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Cancellation failed.');
      setHistory(current => current.map(row => row.invoice === cancel ? {...row,cancelled:1} : row));
      setCancel('');
      if (result.warning) setNotice(result.warning);
    } catch (error) {setNotice(error.message || 'Could not confirm cancellation.');}
    finally {setBusy(false);}
  }
  return <>
    <header className="topbar"><div className="shell brand">
      <button type="button" onClick={() => navigate('home')} disabled={busy}><span className="brand-icon"><Truck size={22}/></span><span>DHL Request Builder</span></button>
    </div></header>
    <main className="shell main">
      {view === 'home' ? <>
        <h1>Invoices</h1>
        <div className="actions">
          <button className="action-card" onClick={() => navigate('generate')}><span className="action-icon"><FilePlus2 size={64} strokeWidth={1.4}/></span><span>Generate Invoice</span><span className="arrow"><ArrowRight size={21}/></span></button>
          <button className="action-card cancel-card" onClick={() => navigate('cancel')}><span className="action-icon"><FileX2 size={64} strokeWidth={1.4}/></span><span>Cancel Invoice</span><span className="arrow"><ArrowRight size={21}/></span></button>
        </div>
      </> : <>
        <button type="button" className="back" disabled={busy} onClick={() => navigate('home')}><ArrowLeft size={17}/> Invoices</button>
        <h1>{view === 'generate' ? 'Generate Invoice' : view === 'carrier' ? 'Blue Dart tools' : 'Cancel Invoice'}</h1>
        {view === 'carrier' ? <CarrierTools/> : view === 'generate' ? <>
          <form className="batch-form" onSubmit={submit}>
            <fieldset className="builder" disabled={busy || batchLocked}>
              <div className="row-grid columns" aria-hidden="true">
                <span><Search size={18}/> Order no.</span><span><Weight size={18}/> Weight (kg)</span><span><Box size={18}/> Quantity</span><span><Layers3 size={18}/> Order type</span><span/>
              </div>
              {rows.map((row,index) => <section className="order" key={row.id} aria-label={'Order row ' + (index + 1)}>
                <div className="row-grid row-inputs">
                  <OrderPicker row={row} onChange={value => changeOrder(row,value)}
                    onLookup={retry => lookup(row,retry)} onSelect={order => lookup({...row,order},true)}/>
                  <label><span className="mobile-label">Weight (kg)</span><input aria-label="Weight in kilograms" required type="number" min="0.001" step="any" placeholder="0.633" value={row.weight} onChange={e => patch(row.id,{weight:e.target.value})}/></label>
                  <label><span className="mobile-label">Quantity</span><input aria-label="Quantity" required type="number" min="1" step="1" value={row.quantity} onChange={e => patch(row.id,{quantity:e.target.value})}/></label>
                  <label><span className="mobile-label">Order type</span><span className="product-picker"><select aria-label="Order type" required value={row.product} onChange={e => patch(row.id,{product:e.target.value})}><option value="">Select a product</option>{Object.keys(products).map(product => <option key={product}>{product}</option>)}</select><ChevronDown size={16} aria-hidden="true"/></span></label>
                  {rows.length > 1 && <button type="button" className="icon-button remove" aria-label={'Remove order row ' + (index + 1)} onClick={() => remove(row)}><X size={20}/></button>}
                </div>
                {row.message && row.status !== 'found' && <p role="status" className={'status ' + row.status}>{row.message}</p>}
                {['found','manual','failed'].includes(row.status) && <div className="details">
                  <div className="detail-grid contact-grid">
                    <OrderFields fields={contactFields} row={row} onChange={values => patch(row.id,values)}/>
                  </div>
                  <details className="order-address" onInvalid={event => {event.currentTarget.open = true;}}>
                    <summary>Address details</summary>
                    <div className="detail-grid">
                      <OrderFields fields={addressFields} row={row} onChange={values => patch(row.id,values)}/>
                    </div>
                  </details>
                </div>}
              </section>)}
              <div className="toolbar invoice-footer">
                <button type="button" className="secondary" disabled={rows.length >= 50} onClick={() => {const row = makeRow(++nextId.current);setRows(current => [...current,row]);}}><Plus size={20}/> Add order</button>
              </div>
            </fieldset>
            <div className="toolbar batch-submit">
              <button type="submit" className="primary" disabled={busy || batchLocked || rows.some(row => ['idle','loading'].includes(row.status))}>Submit orders <ArrowRight size={17}/></button>
            </div>
          </form>
          {notice && <p role="alert" className="notice">{notice}</p>}
          {batch && <section className="panel" aria-label="Invoice batch">
            <p role="status">{batch.message || (batch.status === 'unconfirmed'
              ? 'Batch submission could not be confirmed.'
              : batch.total ? batch.completed + ' of ' + batch.total + ' invoices ready.'
                : 'Checking invoice batch…')}</p>
            {['failed','unconfirmed'].includes(batch.status) && <button type="button" className="secondary"
              disabled={busy} onClick={() => sendBatch(batch.id, undefined, true)}>Retry batch</button>}
            {['failed','review','unconfirmed'].includes(batch.status) && <button type="button"
              className="secondary" disabled={busy} onClick={clearBatch}>Clear batch</button>}
          </section>}
        </> : <section className="panel">
          <p className="reference">For booked shipments, Blue Dart must confirm waybill cancellation before the invoice is marked cancelled.</p>
          {notice && <p role="alert" className="notice">{notice}</p>}
          {!history.length && <p role="status">{busy ? 'Loading invoices…' : notice ? '' : 'No invoices generated yet.'}</p>}
          {history.map(record => <div className="history-row" key={record.invoice}>
            <div><strong>{record.invoice}</strong><small>Order {record.order_id}</small></div>
            {record.cancelled ? <span className="status found">Cancelled</span>
              : cancel === record.invoice ? <div className="confirm">
                <button className="secondary" disabled={busy} onClick={() => setCancel('')}>Keep invoice</button>
                <button className="danger" disabled={busy} onClick={confirmCancel}>Confirm cancellation</button>
              </div> : <button className="danger" disabled={busy} onClick={() => setCancel(record.invoice)}><FileX2 size={17}/> Cancel invoice</button>}
          </div>)}
        </section>}
      </>}
    </main>
  </>;
}

