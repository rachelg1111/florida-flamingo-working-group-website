'use client';

import {useEffect,useRef,useState} from 'react';

const endpoint='https://umvxpiswwxsvfotuylin.supabase.co/functions/v1/observer-followup';

export default function ObserverFollowUp(){
  const code=useRef('');
  const request=useRef('');
  const [stage,setStage]=useState<'checking'|'closed'|'error'|'form'|'preview'|'done'>('checking');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [attempt,setAttempt]=useState(0);

  useEffect(()=>{
    // A URL fragment never reaches the web server. Keep it only in this tab's
    // memory and remove it from the address bar before displaying the form.
    if(!request.current){
      code.current=window.location.hash.slice(1);
      history.replaceState(null,'',location.pathname);
      request.current=crypto.randomUUID();
    }
    if(code.current==='preview'){setStage('preview');return;}
    if(!/^[a-f0-9]{64}$/.test(code.current)){setStage('closed');return;}
    const controller=new AbortController();
    const body=new FormData();
    body.set('token',code.current);body.set('request',request.current);body.set('mode','check');
    setStage('checking');
    fetch(endpoint,{method:'POST',body,signal:controller.signal,referrerPolicy:'no-referrer'})
      .then(async res=>{
        const data=await res.json();
        if(!controller.signal.aborted)setStage(res.ok&&data.ready?'form':res.status===410?'closed':'error');
      }).catch(()=>{if(!controller.signal.aborted)setStage('error');});
    return ()=>controller.abort();
  },[attempt]);

  if(stage==='checking')return <p role="status">Checking your link…</p>;
  if(stage==='error')return <div className="admin-card"><p>We couldn’t check your link. Please try again.</p>
    <button className="button navy" onClick={()=>setAttempt(n=>n+1)}>Try again</button></div>;
  if(stage==='closed')return <div className="admin-card"><h2>Use your private link</h2>
    <p>Open “Add details or photos” in your latest sighting email. Each link works once for 30 days.</p>
    <a className="button navy" href="/contact-us/">Contact the team</a></div>;
  if(stage==='done')return <div className="admin-card" role="status"><h2>Thank you!</h2>
    <p>Your update is attached to your original sighting in the team’s private dashboard.</p>
    <a className="button navy" href="/">Back to FFWG</a></div>;

  async function submit(event:React.FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(stage!=='form'||busy)return;
    const body=new FormData(event.currentTarget);
    const files=body.getAll('photos').filter((v):v is File=>v instanceof File&&v.size>0);
    if(!String(body.get('message')||'').trim()&&!files.length){setError('Please include a message or a photo.');return;}
    if(files.length>3||files.some(file=>file.size>10*1024*1024)){setError('Choose up to three photos, 10 MB each.');return;}
    body.set('token',code.current);body.set('request',request.current);
    setError('');setBusy(true);
    try{
      const res=await fetch(endpoint,{method:'POST',body,referrerPolicy:'no-referrer'});
      const result=await res.json();
      if(res.status===410){setStage('closed');return;}
      if(!res.ok||!result.ok){setError(result.error||'Please try again.');return;}
      code.current='';setStage('done');
    }catch{setError('We couldn’t confirm your update. Please try again.');}
    finally{setBusy(false);}
  }
  return <form onChange={()=>{if(error)setError('');}} onSubmit={submit} className="admin-card followup-form">
    {stage==='preview'&&<strong className="admin-notice">Preview only. This form won’t send anything.</strong>}
    <p>Share a message, a photo, or both. Your update goes straight to the team reviewing your original report. No sign-in is needed.</p>
    <label>Your message<textarea name="message" rows={5} maxLength={5000} disabled={busy}
      placeholder="What else did you notice about the birds?"/></label>
    <label>Add photos<input name="photos" type="file" multiple disabled={busy}
      accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif"/>
      <small>Up to three photos, 10 MB each. JPG, PNG, WebP, HEIC or HEIF.</small>
    </label>
    <label hidden style={{display:'none'}}>Website<input name="website" tabIndex={-1} autoComplete="off"/></label>
    <small>Check your update before sending. You can use this link once. The same <a href="/privacy/" target="_blank" rel="noreferrer">privacy terms</a> apply to your original sighting and this update.</small>
    {error&&<strong role="alert">{error}</strong>}
    <button className="button navy" disabled={stage==='preview'||busy}>{busy?'Sending…':'Send to the review team'}</button>
  </form>;
}
