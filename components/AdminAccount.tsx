'use client';

import {useState} from 'react';

type Props = {
  currentEmail: string;
  requestChange: (address: string) => Promise<{confirmed: boolean}>;
  signOut: () => void;
};

export default function AdminAccount({currentEmail, requestChange, signOut}: Props) {
  const [email, setEmail] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState<{address: string; confirmed: boolean} | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const address = email.trim().toLowerCase();
    if (address === currentEmail.toLowerCase()) return setError('Enter a different address.');
    if (address !== repeat.trim().toLowerCase()) return setError('The two addresses must match.');
    setBusy(true);
    setError('');
    try {
      const {confirmed} = await requestChange(address);
      setSent({address, confirmed});
      setEmail('');
      setRepeat('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not request this change. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="admin-card admin-account">
    <p className="eyebrow">My account</p>
    <h2>Change sign-in email</h2>
    {sent ? <div className="admin-success" role="status">
      <strong>{sent.confirmed ? 'Email updated' : 'Check your email'}</strong>
      {!sent.confirmed && <p>Open the confirmation link sent to <b>{sent.address}</b>. Check <b>{currentEmail}</b> for a second confirmation link and open it if requested. Your current address works until the change is confirmed.</p>}
      <p>After confirmation, sign in with <b>{sent.address}</b>. Your permissions stay the same.</p>
      <button type="button" className="admin-link-button" onClick={signOut}>Sign out</button>
      {!sent.confirmed && <button type="button" className="admin-link-button" onClick={()=>setSent(null)}>Use another address</button>}
    </div> : <>
      <p>You sign in with <strong>{currentEmail}</strong>. Confirm the change by email to keep your existing access. If you no longer have access to this inbox, contact the FFWG site owner.</p>
      <form onSubmit={submit}>
        <label>New email address<input type="email" value={email} maxLength={254} required disabled={busy}
          autoComplete="email" onChange={e=>{setEmail(e.target.value);setError('');}}/></label>
        <label>Repeat new email address<input type="email" value={repeat} maxLength={254} required disabled={busy}
          autoComplete="off" onChange={e=>{setRepeat(e.target.value);setError('');}}/></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="button navy" disabled={busy}>{busy ? 'Sending…' : 'Send confirmation'}</button>
      </form>
    </>}
  </section>;
}
