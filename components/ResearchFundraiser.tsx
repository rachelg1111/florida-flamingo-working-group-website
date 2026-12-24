import Link from 'next/link';
import styles from './researchFund.module.css';

const GOAL_CENTS = 2_000_000;
const formatMoney = (cents: number) => new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: cents % 100 ? 2 : 0,
  maximumFractionDigits: 2,
}).format(cents / 100);

export function getResearchFund() {
  // A preview is never permitted to use live checkout or claim real donations.
  const live = process.env.VERCEL_ENV === 'production' && process.env.FFWG_RESEARCH_FUND_LIVE === 'true';
  const raw = process.env.FFWG_RESEARCH_FUND_RAISED_CENTS;
  const verified = typeof raw === 'string' && /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw));
  const raised = live ? (verified ? Number(raw) : null) : 0;
  let checkout: string | null = null;
  if (live && verified && process.env.FFWG_RESEARCH_FUND_DONATION_URL) {
    try {
      const url = new URL(process.env.FFWG_RESEARCH_FUND_DONATION_URL);
      if (url.protocol === 'https:' && ['paypal.com', 'www.paypal.com'].includes(url.hostname) && !url.username && !url.password) checkout = url.href;
    } catch { /* Invalid configuration keeps donations disabled. */ }
  }
  return { raised, checkout, live, goal: GOAL_CENTS };
}

export function FundMeter() {
  const {raised, goal, live} = getResearchFund();
  const percent = raised === null ? 0 : raised / goal * 100;
  const reached = percent >= 100;
  const displayedPercent = reached ? Math.floor(percent) : percent === 0 ? 0 : Math.min(99.9, Math.floor(percent * 10) / 10);
  return <div className={styles.meter}>
    <div className={styles.meterStats}>
      <div><span className={styles.raised}>{raised === null ? 'Pending' : formatMoney(raised)}</span><span className={styles.statLabel}>{raised === null ? 'Verified total' : 'Raised'}</span></div>
      <div className={styles.goal}><strong>{formatMoney(goal)}</strong><span className={styles.statLabel}>Fundraising goal</span></div>
    </div>
    {raised === null ? <div className={styles.pendingTrack} aria-label="Fundraising total pending verification" /> :
      <progress className={styles.progress} max={goal} value={Math.min(raised, goal)} aria-label="Research fundraising progress" aria-valuetext={formatMoney(raised) + ' raised of ' + formatMoney(goal)} />}
    <div className={styles.meterDetails}><span>{raised === null ? 'Awaiting verification' : reached ? 'Goal reached!' : displayedPercent + '% funded'}</span><span>{raised === null ? '' : formatMoney(Math.max(goal - raised, 0)) + ' to go'}</span></div>
    {!live && <p className={styles.previewNote}>Preview only · donation total is illustrative.</p>}
  </div>;
}

export function ResearchFundraiserTeaser() {
  return <section className={styles.teaser} aria-labelledby="research-fund-title">
    <div className={'container ' + styles.teaserInner}>
      <div className={styles.teaserCopy}>
        <p className="eyebrow">Help fund the science</p>
        <h2 id="research-fund-title">Give Florida’s flamingos<br className={styles.desktopBreak}/> a brighter future.</h2>
        <p>Help the Florida Flamingo Working Group raise $20,000 to advance scientific research on wild American flamingos and the habitats they depend on.</p>
        <Link href="/research-fund/" className="button navy">Support flamingo research <span aria-hidden="true">↗</span></Link>
      </div>
      <div className={styles.teaserCard}><FundMeter /></div>
    </div>
  </section>;
}

export function FundDonationCard() {
  const {checkout, live} = getResearchFund();
  return <aside className={styles.donationCard} aria-label="Donate to the research fund">
    <p className="eyebrow">Florida Flamingo Research Fund</p>
    <h2>Every gift matters.</h2>
    <FundMeter />
    {checkout ? <a className={'button coral ' + styles.donate} href={checkout} target="_blank" rel="noopener noreferrer">Donate to research <span aria-hidden="true">↗</span></a> :
      <button type="button" disabled className={'button coral ' + styles.donate}>Donate to research <span aria-hidden="true">↗</span></button>}
    <p className={styles.checkoutNote}>{checkout ? 'Continue to PayPal to complete your donation.' : live ? 'Donation checkout is not available yet.' : 'Preview only — no payment will be collected.'}</p>
    <p className={styles.nonprofit}>Florida Flamingo Working Group, Inc. · 501(c)(3) nonprofit organization</p>
  </aside>;
}
