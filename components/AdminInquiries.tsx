'use client';

import {useEffect,useImperativeHandle,useRef,useState,type Ref} from 'react';
import {Stamp,ViewedBy,eastern,type SightingActivity} from './AdminReviewActivity';
import {statusLabel} from './AdminObserverMail';

const statuses=['new','reviewing','responded','closed','spam'] as const;
type Status=typeof statuses[number];
type Mark={email:string;at:string;status:Status};
type Activity={
  viewers:SightingActivity['viewers']; revision:string;
  saved:Mark|null; changed:Mark|null; responded:Mark|null;
};
type Summary={
  id:string;reference_no:number;submitted_at:string;name:string;topic:string;status:Status;
  activity?:Activity;
};
type Inquiry=Summary & {email:string;message:string;internal_notes:string|null;activity:Activity};
type Api=(action:string,params:Record<string,string|boolean>)=>Promise<any>;
export type InquiryPanel={open:(id:string)=>Promise<void>};

function InquiryHistory({item}:{item:Inquiry}){
  const {responded,changed,saved,viewers}=item.activity;
  return <section className="review-activity" aria-label="Inquiry activity">
    {responded && <div>
      <h3>{item.status==='responded'?'Marked responded by':'Last marked responded by'}</h3>
      <Stamp {...responded}/>
    </div>}
    {changed && changed.status!=='responded' && <div>
      <h3>Status changed by</h3><Stamp {...changed}/>
    </div>}
    {saved && saved.at!==changed?.at && <div>
      <h3>Last saved by</h3><Stamp {...saved}/>
    </div>}
    <ViewedBy viewers={viewers}/>
  </section>;
}

function InquiryDetails({item,api,onSave,onCollapse,stale}:{
  item:Inquiry;api:Api;onSave:(row:Inquiry)=>void;onCollapse:()=>void;stale:boolean;
}){
  const [status,setStatus]=useState(item.status);
  const [notes,setNotes]=useState(item.internal_notes||'');
  const [saving,setSaving]=useState(false);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const changed=status!==item.status||notes!==(item.internal_notes||'');
  const valid=/^[^\s@,;<>?#]+@[^\s@,;<>?#]+\.[^\s@,;<>?#]+$/.test(item.email);
  const address=encodeURIComponent(item.email).replace('%40','@');
  async function save(){
    setSaving(true);setError('');setNotice('');
    try{
      const {row}=await api('updateContactInquiry',{id:item.id,status,internal_notes:notes,revision:item.activity.revision});
      setNotes(row.internal_notes||'');setStatus(row.status);onSave(row);
      setNotice('Inquiry saved.');
    }catch(e){setError(e instanceof Error?e.message:'Could not save the inquiry.');}
    finally{setSaving(false);}
  }
  return <div className="inquiry-details" id={'details-'+item.id}>
    <div className="inquiry-message">
      <p><strong>{item.name}</strong> · {item.email}</p>
      <p>{item.message}</p>
      {stale?<p role="alert">A teammate saved changes. Keep a copy of your unsaved notes, then collapse and reopen this inquiry before replying.</p>
        :valid?<a className="button small inquiry-toggle" aria-describedby={'mail-hint-'+item.id}
        href={'mailto:'+address+'?subject='+encodeURIComponent('Florida Flamingo Working Group: '+item.topic)}>Reply by email</a>
        :<p role="alert">Check the contact address before replying.</p>}
      {!stale&&valid&&<p className="admin-muted" id={'mail-hint-'+item.id}>
        Opens your email app. Check the <strong>From</strong> address. The dashboard won’t get a copy.
        After sending, select <strong>Responded</strong> and save.
      </p>}
    </div>
    <InquiryHistory item={item}/>
    <div className="inquiry-fields">
      <label>Status<select disabled={saving} value={status} onChange={e=>{
        setStatus(e.target.value as Status);setNotice('');
      }}>{statuses.map(key=><option key={key} value={key}>{statusLabel(key)}</option>)}</select></label>
      <label>Internal notes<textarea rows={3} maxLength={10000} disabled={saving} value={notes}
        onChange={e=>{setNotes(e.target.value);setNotice('');}}/></label>
    </div>
    <div className="inquiry-actions">
      <button className="button navy small" onClick={save} disabled={saving||stale}>{saving?'Saving…':'Save inquiry'}</button>
      <button className="inquiry-toggle" disabled={saving} onClick={()=>{
        if(!changed||window.confirm('Discard unsaved changes to this inquiry?'))onCollapse();
      }}>Collapse inquiry</button>
      {notice&&<span role="status">{notice}</span>}
      {error&&<span role="alert">{error}</span>}
    </div>
  </div>;
}

export default function AdminInquiries({active,api,ref}:{active:boolean;api:Api;ref:Ref<InquiryPanel>}){
  const [rows,setRows]=useState<Summary[]>([]);
  const [opened,setOpened]=useState<Record<string,Inquiry>>({});
  const [loading,setLoading]=useState(false);
  const [opening,setOpening]=useState('');
  const [error,setError]=useState('');
  const [target,setTarget]=useState('');
  const request=useRef(0);

  async function refresh(){
    const turn=++request.current;
    setLoading(true);setError('');
    try{
      const result=await api('listContactInquiries',{summaryOnly:true});
      if(request.current!==turn)return;
      setRows(result.rows);
      if(result.activityUnavailable)setError('Inquiry history is temporarily unavailable.');
    }catch(e){if(request.current===turn)setError(e instanceof Error?e.message:'Could not load inquiries.');}
    finally{if(request.current===turn)setLoading(false);}
  }
  useEffect(()=>{
    if(active)void refresh();
    // Opening the tab refreshes summaries only. Never stamp a view on mount or refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[active]);

  function show(item:Inquiry){
    // A late list response must not replace a newer save.
    request.current++;setLoading(false);
    setOpened(current=>({...current,[item.id]:item}));
    setRows(current=>current.some(row=>row.id===item.id)
      ?current.map(row=>row.id===item.id?item:row):[item,...current]);
  }
  async function open(id:string){
    if(!opened[id]){
      setOpening(id);setError('');
      try{
        const {row}=await api('viewContactInquiry',{id});
        show(row);
      }finally{setOpening('');}
    }
    setTarget(id);
  }
  // A notification opens exactly its own record, including older items outside the list.
  useImperativeHandle(ref,()=>({open}));
  useEffect(()=>{
    if(!active||!target)return;
    const card=document.getElementById('inquiry-'+target);
    card?.focus({preventScroll:true});
    card?.scrollIntoView({block:'start'});
    setTarget('');
  },[active,target]);

  const ids=new Set(rows.map(q=>q.id));
  const visible=[...Object.values(opened).filter(q=>!ids.has(q.id)),...rows];
  return <div hidden={!active}>
    <div className="admin-import inquiry-list">
      <div className="admin-card inquiry-head">
        <div><p className="eyebrow">Contact form</p><h2>Inquiries</h2>
          <p>Open an inquiry to read the message and see who has viewed it. Opening it records your email and the time.</p>
        </div>
        <button className="inquiry-toggle" disabled={loading} onClick={refresh}>{loading?'Refreshing…':'Refresh list'}</button>
      </div>
      {error&&<p role="alert">{error}</p>}
      {!loading&&!error&&!visible.length&&<div className="admin-card">No inquiries yet.</div>}
      {visible.map(summary=>{
        const detail=opened[summary.id];
        const stale=!!detail&&!!summary.activity&&summary.activity.revision!==detail.activity.revision;
        const item=detail&&summary.activity&&!stale?{...detail,activity:summary.activity}:detail;
        const q=item||summary;
        const activity=q.activity;
        const reference='FFWG-C-'+new Date(q.submitted_at).getUTCFullYear()+'-'+String(q.reference_no).padStart(5,'0');
        return <article className="admin-card inquiry-card" key={q.id} id={'inquiry-'+q.id} tabIndex={-1}>
          <div className="inquiry-head">
            <div>
              <div className="inquiry-meta">
                <span className={'status-pill '+q.status}>{statusLabel(q.status)}</span>
                <span>{reference}</span>
                <time dateTime={q.submitted_at}>{eastern.format(new Date(q.submitted_at))}</time>
              </div>
              <h3>{q.topic}</h3>
              {!item&&<><strong>{q.name}</strong>
                {activity?.responded&&<small>Marked responded by {activity.responded.email}</small>}
                {activity?.viewers[0]&&<small>Last viewed by {activity.viewers[0].email}</small>}
              </>}
            </div>
            {!item&&<button className="button small navy" aria-label={'Open inquiry '+reference} disabled={!!opening}
              onClick={()=>open(q.id).catch(()=>setError('Could not open this inquiry. Refresh the list and try again.'))}>
              {opening===q.id?'Opening…':'Open inquiry'}
            </button>}
          </div>
          {item&&<InquiryDetails item={item} api={api} onSave={show} stale={stale}
            onCollapse={()=>setOpened(current=>{const next={...current};delete next[q.id];return next;})}/>}
        </article>;
      })}
    </div>
  </div>;
}
