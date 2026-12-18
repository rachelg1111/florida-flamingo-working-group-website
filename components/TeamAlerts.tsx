'use client';

import {useEffect,useRef,useState} from 'react';

type Item={id:string;kind:'sighting'|'inquiry'|'followup';created_at:string;reference:string;
  sighting_id:string|null;inquiry_id:string|null;followup_id:string|null;read_at:string|null};
type Inbox={unread:number;rows:Item[]};
const labels={sighting:'New flamingo sighting',inquiry:'New website inquiry',followup:'New observer follow-up'};
const pending='ffwg_requested_alert';

// Carry a dashboard link through the email sign-in flow without putting a
// credential in the redirect. Each lookup still requires active membership.
export function rememberAlert(query:URLSearchParams){
  const id=query.get('alert');
  if(id&&/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)){
    localStorage.setItem(pending,Date.now()+' '+id);
    history.replaceState(null,'',location.pathname);
  }
}
export function clearAlert(){localStorage.removeItem(pending);}

export default function TeamAlerts({api,navigate,busy}:{
  api:(action:string,params?:{find?:string;read?:string})=>Promise<Inbox>;
  navigate:(entry:Item)=>Promise<void>;busy:boolean;
}){
  const [inbox,setInbox]=useState<Inbox>({unread:0,rows:[]});
  const [open,setOpen]=useState(false);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const ref=useRef<HTMLDivElement>(null);
  const latest=useRef({api,navigate});
  latest.current={api,navigate};
  const epoch=useRef(0);

  async function load(read?:string){
    const version=++epoch.current;
    try{
      const data=await latest.current.api('teamInbox',{read});
      if(version===epoch.current){setInbox(data);setError('');}
    }catch{if(version===epoch.current)setError('Notifications could not be refreshed.');}
  }

  async function visit(item:Item){
    setLoading(true);
    try{
      await latest.current.navigate(item);
      setOpen(false);
      await load(item.id);
    }catch{setOpen(true);setError('This record is unavailable. Refresh the list and try again.');}
    finally{setLoading(false);}
  }
  useEffect(()=>{
    let cancelled=false;
    const refresh=()=>{if(!document.hidden)void load();};
    const [time,id]=(localStorage.getItem(pending)||'').split(' ');
    if(id&&Date.now()-Number(time)<30*60*1000){
      latest.current.api('teamInbox',{find:id}).then(async data=>{
        if(cancelled)return;
        clearAlert();
        if(data.rows[0])await visit(data.rows[0]);
        else{await load();setError('This notification is no longer available.');setOpen(true);}
      }).catch(()=>{if(!cancelled){setOpen(true);setError('Unable to open this notification.');}});
    }else{clearAlert();void load();}
    const timer=window.setInterval(refresh,60000);
    const close=(e:MouseEvent)=>{if(!ref.current?.contains(e.target as Node))setOpen(false);};
    document.addEventListener('visibilitychange',refresh);
    document.addEventListener('click',close);
    return ()=>{cancelled=true;epoch.current++;clearInterval(timer);document.removeEventListener('visibilitychange',refresh);document.removeEventListener('click',close);};
  },[]);

  return <div ref={ref} className="team-alerts" onKeyDown={e=>{if(e.key==='Escape')setOpen(false);}}>
    <button className="team-bell" aria-expanded={open} aria-controls="team-inbox" onClick={()=>{
      if(!open)void load();setOpen(!open);
    }}>
      <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <path d="M6 10a6 6 0 0 1 12 0c0 6 3 6 3 8H3c0-2 3-2 3-8ZM10 21q2 2 4 0M12 2v2"/>
      </svg>
      Notifications <span aria-live="polite" className={inbox.unread?'has-unread':''}>{error?'!':inbox.unread}</span>
    </button>
    {open&&<section className="team-inbox" id="team-inbox" aria-label="Team notifications">
      <div className="team-inbox-top"><strong>{inbox.unread} unread</strong>
        <button className="admin-link-button" onClick={()=>load()}>Refresh</button></div>
      {error&&<p role="alert">{error}</p>}
      {!inbox.rows.length&&!error&&<p>New sightings, inquiries and observer updates will appear here.</p>}
      {inbox.rows.map(item=><div key={item.id} className={item.read_at?'team-read':'team-new'}>
        <button className="team-open" disabled={busy||loading} onClick={()=>visit(item)}>
          <strong>{labels[item.kind]}</strong>
          <span>{item.reference}</span>
          <small>{new Date(item.created_at).toLocaleString()}</small>
        </button>
        {!item.read_at&&<button className="admin-link-button" disabled={loading}
          onClick={()=>load(item.id)}>Mark read</button>}
      </div>)}
    </section>}
  </div>;
}

export type ObserverUpdate={id:string;submitted_at:string;message:string;photos:{storage_path:string;original_filename:string}[]};
export function FollowUpThread({entries,view}:{entries?:ObserverUpdate[];view:(path:string)=>void}){
  if(!entries?.length)return null;
  return <section className="observer-thread" aria-label="Observer follow-ups">
    <h3>Observer follow-ups ({entries.length})</h3>
    {[...entries].sort((a,b)=>b.submitted_at.localeCompare(a.submitted_at)).map(entry=>
      <article key={entry.id} id={'followup-'+entry.id}>
        <time dateTime={entry.submitted_at}>{new Date(entry.submitted_at).toLocaleString()}</time>
        {entry.message&&<p>{entry.message}</p>}
        {entry.photos.map(photo=><button className="admin-link-button" key={photo.storage_path}
          onClick={()=>view(photo.storage_path)}>View photo · {photo.original_filename}</button>)}
      </article>)}
  </section>;
}
