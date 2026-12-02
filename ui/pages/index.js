import Head from 'next/head';
import dynamic from 'next/dynamic';

// the app needs window.api and the DOM, so it only ever renders in the window, never at build time
const App = dynamic(() => import('../components/App'), { ssr: false });

export default function Home() {
  return <>
    <Head><title>Workmate Desk</title><meta name="viewport" content="width=device-width, initial-scale=1" /></Head>
    <div className="wallpaper" aria-hidden="true"><i /><i /><i /><i /><i /><b /></div>
    <App />
  </>;
}
