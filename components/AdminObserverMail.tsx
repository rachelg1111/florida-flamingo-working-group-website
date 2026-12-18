'use client';

import {useEffect,useRef,useState} from 'react';

const events=[
  ['submitted','Submitted'],
  ['reviewing','Under review'],
  ['verified','Verified'],
  ['unverified','Unverified'],
  ['needs_info','Additional information needed']
];
type Preview={
  enabled:boolean;
  eligible:boolean;
  mail:{sender:string;subject:string;html:string}|null;
};
type RequestPreview=(action:string,params:{event:string;message:string;id?:string})=>Promise<Preview>;

export const sightingStatuses=['new','reviewing','needs_info','verified','unverified','duplicate','archived'];
export function statusLabel(status:string){
  return events.find(([key])=>key===status)?.[1]??status.charAt(0).toUpperCase()+status.slice(1).replace('_',' ');
}

function EmailPreview({api,event,id,canWrite,recipient,save,busy,cancel}:{
  api:RequestPreview;event:string;id?:string;canWrite:boolean;recipient?:string;
  save?:(status:string,message:string)=>Promise<boolean>;busy?:boolean;cancel?:()=>void;
}){
  const [message,setMessage]=useState('');
  const [result,setResult]=useState<Preview|null>(null);
  const [error,setError]=useState('');
  // Retain the last rendering during typing, but never confirm a stale preview.
  const [rendered,setRendered]=useState<string|null>(null);
  const request=useRef(api);
  request.current=api;
  useEffect(()=>{
    let current=true;
    const timer=setTimeout(async()=>{
      try{
        const data=await request.current('previewObserverMail',{event,id,message:message.trim()});
        if(current){setResult(data);setRendered(message);setError('');}
      }catch(e){if(current)setError(e instanceof Error?e.message:'Could not load the preview.');}
    },message?300:0);
    return ()=>{current=false;clearTimeout(timer);};
  },[event,id,message]);
  const live=result?.enabled&&result.eligible;
  return <div className="observer-preview">
    {error&&<p role="alert">{error}</p>}
    {!result&&!error&&<p role="status">Loading preview…</p>}
    {result&&<>
      <div className="observer-meta">
        <strong className="observer-state">{result.enabled?'Delivery on':'Delivery off'}</strong>
        {!id&&<span>Sample report only. Previewing never sends an email.</span>}
        {id&&!live&&<span>{result.eligible?'No email will be sent.':'This report has no eligible email address.'}</span>}
      </div>
      {canWrite&&event!=='submitted'&&(!id||live)&&<label>
        {id?'Message to the observer (optional)':'Try a personal message (optional)'}
        <textarea rows={3} maxLength={800} value={message} disabled={busy} placeholder="Add a short note here…"
          onChange={e=>setMessage(e.target.value)}/>
        <small>{id?'The observer will see this message. Internal notes stay private.':'This sample is cleared when you switch templates.'}</small>
      </label>}
      {result.mail&&<>
        <div className="observer-envelope">
          <span>From</span><strong>{result.mail.sender}</strong>
          {recipient&&<><span>To</span><strong>{recipient}</strong></>}
          <span>Subject</span><strong>{result.mail.subject}</strong>
        </div>
        <iframe title="Observer email preview" sandbox="allow-popups allow-popups-to-escape-sandbox"
          srcDoc={'<meta charset="utf-8"><base target="_blank"><style>body{margin:0}</style>'+result.mail.html}/>
      </>}
    </>}
    {save&&<div className="observer-actions">
      <button onClick={cancel} disabled={busy} className="admin-link-button">Cancel</button>
      <button className="button navy small" disabled={!result||busy||!!error||rendered!==message}
        onClick={async()=>{if(await save(event,live?message.trim():''))cancel?.();}}>
        {live?'Save status and notify':'Save status only'}
      </button>
    </div>}
  </div>;
}

export function AdminObserverMail({api}:{api:RequestPreview}){
  const [event,setEvent]=useState('submitted');
  return <section className="admin-card observer-panel">
    <p className="eyebrow">FFWG SIGHTINGS</p>
    <h2>Observer emails</h2>
    <p>Review the five emails for website reports with an email address. The private link sends new details or photos to the original report in the dashboard. Opening a report or editing internal notes never sends an email.</p>
    <div className="observer-layout">
      <div className="observer-events" role="group" aria-label="Email previews">
        {events.map(([key,title],i)=><button key={key} aria-pressed={event===key} onClick={()=>setEvent(key)}>
          <span>0{i+1}</span>{title}
        </button>)}
      </div>
      <EmailPreview key={event} api={api} event={event} canWrite/>
    </div>
  </section>;
}

export function ObserverStatus({api,report,canWrite,busy,save,enabled}:{
  api:RequestPreview;report:{id:string;status:string;source:string;observer_email:string|null};
  canWrite:boolean;busy:boolean;save:(status:string,message?:string)=>Promise<boolean>;enabled:boolean;
}){
  const [pending,setPending]=useState('');
  const dialog=useRef<HTMLDialogElement>(null);
  const eligible=report.source==='website'&&!!report.observer_email;
  return <>
    <label>Status<select value={report.status} disabled={busy} onChange={e=>{
      const next=e.target.value;
      if(enabled&&eligible&&events.some(([key])=>key===next)){
        setPending(next);dialog.current?.showModal();
      }else void save(next);
    }}>
      {sightingStatuses.map(v=><option key={v} value={v}>{statusLabel(v)}</option>)}
    </select><small>{!enabled?'Status changes save immediately. Observer emails are off.':
      eligible?'You can review each email before saving. Other changes save immediately.':
      'Status changes save immediately. This report has no eligible observer email.'}</small></label>
    <dialog ref={dialog} className="observer-dialog" aria-labelledby="observer-title"
      onClose={e=>{if(!e.currentTarget.open)setPending('');}} onCancel={e=>{if(busy)e.preventDefault();}}>
      {pending&&<>
        <h2 id="observer-title">{statusLabel(pending)}</h2>
        <EmailPreview key={pending} api={api} event={pending} id={report.id}
          recipient={report.observer_email||undefined} canWrite={canWrite} busy={busy}
          save={save} cancel={()=>{setPending('');dialog.current?.close();}}/>
      </>}
    </dialog>
  </>;
}
