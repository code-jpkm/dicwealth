'use client';
// Every address is served by the one client app, which reads the address itself. The data comes from /api.
import dynamic from 'next/dynamic';

const App = dynamic(() => import('../../ui/App.jsx'), { ssr: false, loading: () => <div className="spin" /> });
export default function Page() { return <App />; }
