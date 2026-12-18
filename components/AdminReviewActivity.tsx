export type SightingActivity = {
  verified_by: string | null;
  verified_at: string | null;
  viewers: {email: string; at: string; count: number}[];
};

export const eastern = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric',
  hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

export function Stamp({email, at}: {email: string; at: string}) {
  return <>
    <span>{email === 'system' ? 'System correction' : email}</span>
    <time dateTime={at}>{eastern.format(new Date(at))}</time>
  </>;
}

export function ViewedBy({viewers}: Pick<SightingActivity,'viewers'>) {
  return <div>
    <h3>Viewed by</h3>
    {viewers.length ? <ul>
      {viewers.map(v => <li key={v.email}>
        <Stamp email={v.email} at={v.at}/>
        {v.count > 1 && <small>{v.count} views · latest shown</small>}
      </li>)}
    </ul> : <span>No views recorded yet</span>}
  </div>;
}

export function ReviewSummary({activity, verified}: {activity?: SightingActivity; verified: boolean}) {
  if (!activity) return null;
  const last = activity.viewers[0];
  return <div className="review-summary">
    {verified && activity.verified_by && <small>
      {activity.verified_by === 'system' ? 'System correction' : 'Verified by ' + activity.verified_by}
    </small>}
    {last && <small>Last viewed by {last.email}</small>}
  </div>;
}

export function AdminReviewActivity({activity, verified, error}: {
  activity?: SightingActivity; verified: boolean; error: boolean;
}) {
  return <section className="review-activity" aria-label="Review activity" aria-live="polite">
    {error && <p role="alert">Could not confirm this view. Reopen the sighting to try again.</p>}
    {activity ? <>
      {verified && <div>
        <h3>{activity.verified_by === 'system' ? 'Verification' : 'Verified by'}</h3>
        {activity.verified_by && activity.verified_at
          ? <Stamp email={activity.verified_by} at={activity.verified_at}/>
          : <span>Verifier not recorded</span>}
      </div>}
      <ViewedBy viewers={activity.viewers}/>
    </> : <span>Review history unavailable</span>}
  </section>;
}
