import type {Metadata} from 'next';
import ObserverFollowUp from '@/components/ObserverFollowUp';

export const metadata:Metadata={
  title:'Add details to a sighting',
  referrer:'no-referrer',
  robots:{index:false,follow:false}
};
export default function FollowUpPage(){
  return <section className="container section followup-page">
    <p className="eyebrow">FLORIDA FLAMINGO WORKING GROUP</p>
    <h1>Add to your sighting</h1>
    <ObserverFollowUp/>
  </section>;
}
