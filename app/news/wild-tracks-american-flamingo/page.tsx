import type {Metadata} from 'next';
import Link from 'next/link';
import styles from './article.module.css';

const title='Florida’s American Flamingos Featured in South Florida PBS’s Wild Tracks';
const description='Watch the South Florida PBS Wild Tracks feature and learn how to report wild flamingo sightings in Florida.';
const path='/news/wild-tracks-american-flamingo';

export const metadata:Metadata={title,description,alternates:{canonical:path},openGraph:{title,description,url:path,type:'article',publishedTime:'2026-12-23'}};

export default function WildTracksArticle(){
  return <>
    <section className={`page-intro ${styles.head}`}>
      <div className={`container ${styles.containerInner}`}>
        <Link className={styles.back} href="/news">← News &amp; updates</Link>
        <p className={`eyebrow ${styles.date}`}>MEDIA &amp; CONSERVATION · DECEMBER 23, 2026</p>
        <h1>Florida’s American Flamingos Featured in South Florida PBS’s <em>Wild Tracks</em></h1>
        <p className={styles.subtitle}>A native Florida icon returns to the spotlight.</p>
      </div>
    </section>
    <section className={styles.articleGrid}>
      <article className={`prose ${styles.body}`}>
        <p>The Florida Flamingo Working Group is delighted to share South Florida PBS’s <em>Wild Tracks</em> digital short featuring the American flamingo (<em>Phoenicopterus ruber</em>), which premiered on December 18, 2026.</p>
        <p>The episode shines a light on the American flamingo’s native history in Florida, its resurgence across South Florida, and the importance of conserving the habitats these remarkable birds depend on.</p>
        <p>Through wildlife imagery and scientific perspectives, the feature invites viewers to discover more about Florida’s iconic pink birds and the collaborative efforts to ensure their future in the wild.</p>
        <p>We extend our sincere thanks to Nicole Malanga, Manager of Multimedia Production at South Florida PBS, for bringing this important story to a wider audience, and to Dr. Hilary Flower and the researchers, photographers, and conservation partners who contributed their expertise and imagery.</p>
        <section className={styles.cta}>
          <h2>Be part of the flamingo story</h2>
          <p>Have you spotted an American flamingo in the wild in Florida? Your observations can help researchers better understand flamingo populations, movements, and habitat use.</p>
          <p>Please include the date, location, number of birds observed, and photographs when available. Always observe wildlife from a respectful distance.</p>
          <Link className="button navy" href="/report-a-flamingo-sighting">Report a Flamingo Sighting ↗</Link>
        </section>
        <p className={styles.closing}><strong>Together, we can help ensure that Florida’s wild flamingos have a future in their native home.</strong></p>
      </article>
      <figure className={styles.featurePlayer}>
        <p className={`eyebrow ${styles.playerLabel}`}>WATCH THE EPISODE</p>
        <div className={styles.videoFrame}>
          <iframe title="South Florida PBS — Did You Know Flamingos are Native to Florida?" src="https://www.youtube-nocookie.com/embed/1vo2mX4ARkI?autoplay=0&amp;playsinline=1&amp;rel=0" allow="encrypted-media; picture-in-picture; fullscreen; clipboard-write; web-share" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" loading="lazy"/>
        </div>
        <figcaption>
          <p className={styles.videoTitle}>Did You Know Flamingos are Native to Florida?</p>
          <p className={styles.videoSource}>South Florida PBS · Wild Tracks · December 18, 2026</p>
          <a className="text-link" href="https://www.youtube.com/shorts/1vo2mX4ARkI" target="_blank" rel="noopener noreferrer">Watch on YouTube ↗</a>
          <p className={styles.credit}>Video: South Florida PBS (WPBT2 and WXEL). Media courtesy of State Library and Archives of Florida; Florida Fish and Wildlife Conservation Commission / Andy Wraithmell; Tim Barker; Dr. Mark Ian Cook; Deborah Sandidge; and Dr. Steffanie Munguía.</p>
        </figcaption>
      </figure>
    </section>
  </>;
}
