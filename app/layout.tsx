import type { ReactNode } from 'react';

export const metadata = {
  title: 'Relay — channel operations',
  description: 'AI-native PRM. Off-portal partner activation for the long tail.',
};

const NAV = [
  { href: '/activation', label: 'Activation' },
  { href: '/registrations', label: 'Registrations' },
  { href: '/rules', label: 'Rules' },
  { href: '/content', label: 'Content' },
  { href: '/audit', label: 'Audit' },
];

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{
        margin: 0,
        fontFamily: 'ui-sans-serif, -apple-system, "Segoe UI", Roboto, sans-serif',
        color: '#16181d',
        background: '#f7f8fa',
      }}>
        <header style={{
          borderBottom: '1px solid #e3e6ea', background: '#fff',
          padding: '0 24px', display: 'flex', alignItems: 'center', gap: 28, height: 56,
        }}>
          <strong style={{ fontSize: 15, letterSpacing: '-0.01em' }}>Relay</strong>
          <nav style={{ display: 'flex', gap: 20, fontSize: 14 }}>
            {NAV.map((item) => (
              <a key={item.href} href={item.href} style={{ color: '#4a4f57', textDecoration: 'none' }}>
                {item.label}
              </a>
            ))}
          </nav>
          <span style={{ marginLeft: 'auto', fontSize: 12, color: '#8b9099' }}>
            Meridian · channel operations
          </span>
        </header>
        <main style={{ maxWidth: 1180, margin: '0 auto', padding: '28px 24px 64px' }}>{children}</main>
      </body>
    </html>
  );
}
