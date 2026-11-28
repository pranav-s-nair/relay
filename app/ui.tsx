import type { ReactNode } from 'react';

export function Card({ title, children, hint }: { title: string; children: ReactNode; hint?: string }) {
  return (
    <section style={{
      background: '#fff', border: '1px solid #e3e6ea', borderRadius: 10,
      padding: '18px 20px', marginBottom: 20,
    }}>
      <h2 style={{ margin: '0 0 2px', fontSize: 14, fontWeight: 600 }}>{title}</h2>
      {hint && <p style={{ margin: '0 0 14px', fontSize: 12, color: '#8b9099' }}>{hint}</p>}
      {children}
    </section>
  );
}

export function Stat({ label, value, note }: { label: string; value: ReactNode; note?: string }) {
  return (
    <div style={{ minWidth: 150 }}>
      <div style={{ fontSize: 12, color: '#8b9099', marginBottom: 4 }}>{label}</div>
      <div style={{ fontSize: 26, fontWeight: 600, letterSpacing: '-0.02em' }}>{value}</div>
      {note && <div style={{ fontSize: 12, color: '#8b9099', marginTop: 2 }}>{note}</div>}
    </div>
  );
}

export function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
      <thead>
        <tr>
          {head.map((h) => (
            <th key={h} style={{
              textAlign: 'left', padding: '8px 10px', borderBottom: '1px solid #e3e6ea',
              fontWeight: 500, color: '#8b9099', fontSize: 12, whiteSpace: 'nowrap',
            }}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          <tr key={i}>
            {row.map((cell, j) => (
              <td key={j} style={{ padding: '9px 10px', borderBottom: '1px solid #f0f2f4' }}>{cell}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const TONES: Record<string, { bg: string; fg: string }> = {
  conflicted: { bg: '#fdeceb', fg: '#9b2c22' },
  auto_approved: { bg: '#e8f5ec', fg: '#1d6b39' },
  approved: { bg: '#e8f5ec', fg: '#1d6b39' },
  in_review: { bg: '#fdf4e3', fg: '#8a5d10' },
  rejected: { bg: '#f1f2f4', fg: '#5c626b' },
  tail: { bg: '#eef1fd', fg: '#2e3f8f' },
  managed: { bg: '#f1f2f4', fg: '#5c626b' },
};

export function Pill({ value }: { value: string }) {
  const tone = TONES[value] ?? { bg: '#f1f2f4', fg: '#5c626b' };
  return (
    <span style={{
      background: tone.bg, color: tone.fg, borderRadius: 5,
      padding: '2px 7px', fontSize: 12, whiteSpace: 'nowrap',
    }}>{value.replace(/_/g, ' ')}</span>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p style={{ fontSize: 13, color: '#8b9099', margin: '8px 0' }}>{children}</p>;
}
