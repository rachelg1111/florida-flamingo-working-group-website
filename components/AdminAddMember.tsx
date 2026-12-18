'use client';

import {useState} from 'react';

export default function AdminAddMember({busy,add}:{
  busy:boolean;
  add:(email:string,role:string)=>Promise<boolean>;
}){
  const [email,setEmail]=useState('');
  const [role,setRole]=useState('reviewer');
  return <form className="admin-add-member" onSubmit={async e=>{
    e.preventDefault();
    const address=email.trim().toLowerCase();
    if(role==='admin'&&!confirm('Give '+address+' admin access? Admins can edit and delete sightings and manage imports.'))return;
    if(await add(address,role)){setEmail('');setRole('reviewer');}
  }}>
    <label>New member email
      <input required type="email" autoComplete="off" maxLength={254} placeholder="name@example.org"
        disabled={busy} value={email} onChange={e=>setEmail(e.target.value)}/>
    </label>
    <label>New member role
      <select disabled={busy} value={role} onChange={e=>setRole(e.target.value)}>
        <option value="reviewer">Reviewer</option><option value="admin">Admin</option>
      </select>
    </label>
    <button className="button navy small" disabled={busy||!email.trim()}>Add member</button>
    <small>Access starts immediately. Members can request their own sign-in link from the admin page.</small>
  </form>;
}
