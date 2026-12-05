export const POLL_MS = 5000;
export const HISTORY_POINTS = 60;

export const sdlcStatusColors: Record<string, string> = {
  in_progress: 'var(--theme-info)',
  completed: 'var(--theme-success)',
  blocked: 'var(--theme-danger)',
  pending: 'var(--theme-warning)',
  verified: 'var(--theme-link)'
};

export function pushSample(history: number[], value: unknown): number[] {
  if (typeof value !== 'number' || Number.isNaN(value)) return history;
  const next = [...history, value];
  return next.length > HISTORY_POINTS ? next.slice(next.length - HISTORY_POINTS) : next;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return v.toFixed(i === 0 ? 0 : 1) + ' ' + units[i];
}

export function formatUptime(seconds: number | null | undefined): string {
  if (!seconds || seconds <= 0) return '-';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function formatTokens(t: unknown): string {
  const n = Number(t);
  if (!n) return '0';
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
  return String(t);
}

export function sparklinePath(history: number[]): string {
  if (!history || history.length < 2) return '';
  const max = Math.max(10, ...history);
  const step = 100 / (HISTORY_POINTS - 1);
  const offset = HISTORY_POINTS - history.length;
  return history
    .map((v, i) => {
      const x = (offset + i) * step;
      const y = 34 - (Math.min(v, max) / max) * 32;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

export function sparklineArea(history: number[]): string {
  const line = sparklinePath(history);
  if (!line) return '';
  return `${line} L100,34 L0,34 Z`;
}

export function ringStroke(pct: number | null | undefined): { strokeDashoffset: string } {
  const p = Math.min(100, Math.max(0, pct || 0));
  return { strokeDashoffset: String(100 - p) };
}

export function pctTone(pct: number | null | undefined): string {
  const p = pct ?? 0;
  if (p >= 85) return 'var(--theme-danger)';
  if (p >= 60) return 'var(--theme-warning)';
  return 'var(--theme-success)';
}

export function formatPct(pct: unknown): string {
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return '-';
  return pct + '%';
}

export function formatUsd(usd: unknown): string {
  if (typeof usd !== 'number' || !Number.isFinite(usd)) return '-';
  const abs = Math.abs(usd);
  const sign = usd < 0 ? '−' : '';
  return abs >= 1000 ? sign + '$' + (abs / 1000).toFixed(1) + 'k' : sign + '$' + abs.toFixed(2);
}
