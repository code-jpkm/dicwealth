import '@fontsource-variable/plus-jakarta-sans/wght.css';
import './globals.css';

export const metadata = { title: 'DIC Wealth', description: 'One platform for a mutual fund distribution and broking business', robots: { index: false, follow: false }, manifest: '/manifest.webmanifest', appleWebApp: { capable: true, title: 'DIC Wealth', statusBarStyle: 'default' }, icons: { apple: '/icons/apple-180.png' } };
export const viewport = { width: 'device-width', initialScale: 1, themeColor: '#eef1f8' };

export default function RootLayout({ children }) {
  return <html lang="en" data-theme="light" suppressHydrationWarning><body>{children}</body></html>;
}
