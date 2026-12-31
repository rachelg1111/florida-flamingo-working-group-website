import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { FundDonationCard, getResearchFund } from '@/components/ResearchFundraiser';
import styles from '@/components/researchFund.module.css';

export function generateMetadata(): Metadata {
  const {checkout} = getResearchFund();
  return {
    title: 'Florida Flamingo Research Fund',
    description: 'Help the Florida Flamingo Working Group reach its $20,000 research fundraising goal and advance the science of wild American flamingos.',
    alternates: {canonical: '/research-fund/'},
    robots: {index: Boolean(checkout), follow: true},
  };
}

const priorities = [
  ['Understand wild flamingos', 'Support research into flamingo movements, distribution, behavior, and population recovery.'],
  ['Learn about their habitats', 'Help researchers understand the coastal wetlands, feeding areas, and resting places flamingos need to thrive.'],
  ['Turn observations into evidence', 'Support field observations, data collection, analysis, and the scientific collaboration that informs conservation.'],
];

export default function ResearchFundPage() {
  return <>
    <section className={styles.hero}>
      <div className={'container ' + styles.heroGrid}>
        <div className={styles.heroCopy}>
          <p className="eyebrow">Florida Flamingo Research Fund</p>
          <h1>A future with <em>flamingos.</em></h1>
          <p>Wild American flamingos are returning to Florida. Help us better understand their lives and the habitats they depend on, so science can guide their conservation for generations to come.</p>
          <div className={styles.heroPhoto}><Image src="/images/original-10.webp" alt="A group of American flamingos in shallow coastal waters" fill sizes="(max-width: 900px) 90vw, 50vw" priority /></div>
        </div>
        <FundDonationCard />
      </div>
    </section>
    <section className={'container ' + styles.detail} aria-labelledby="why-fund-research">
      <div className={styles.detailGrid}>
        <div>
          <p className="eyebrow">Why research matters</p>
          <h2 id="why-fund-research">Better science. A better future.</h2>
          <p>There is still much to learn about Florida’s native American flamingos. With your support, the Florida Flamingo Working Group can advance the scientific understanding needed to help protect these remarkable birds.</p>
          <p>Our $20,000 fundraising goal supports research that can help inform the conservation and recovery of wild flamingos.</p>
          <Link href="/research-and-resources/" className={'text-link ' + styles.detailLink}>Explore our research <span aria-hidden="true">↗</span></Link>
        </div>
        <div className={styles.priorities}>
          {priorities.map(([title,body]) => <article className={styles.priority} key={title}><h3>{title}</h3><p>{body}</p></article>)}
        </div>
      </div>
    </section>
  </>;
}
