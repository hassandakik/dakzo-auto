import type { AdapterState } from './contracts.ts';

/** Presentation gates complement the controller's independent authorization checks. */
export function adapterUi(state: AdapterState, scanAttempted = false) {
  const allowed = state.access && state.foreground;
  const pending = ['preparing', 'scanning', 'connecting', 'identifying'].includes(state.phase);
  const busy = pending || state.phase === 'disconnecting';
  const settled = !busy && state.phase !== 'ready';
  const clean = state.issue !== 'cleanup_failed';
  const canConnect = allowed && (settled || state.phase === 'scanning') && clean && state.radio === 'on';
  return {
    busy,
    ready: allowed && state.phase === 'ready' && state.radio === 'on' && state.identity !== null && state.selected !== null && state.issue === null,
    canScan: allowed && settled && clean,
    canConnect,
    canReconnect: canConnect && settled && state.selected !== null && !['unsupported_adapter', 'identity_invalid'].includes(state.issue ?? ''),
    canCancel: pending,
    canDisconnect: clean && state.phase !== 'disconnecting' && (state.phase === 'ready' || state.selected !== null),
    emptyScan: allowed && scanAttempted && state.phase === 'idle' && state.issue === null && state.candidates.length === 0 && state.selected === null,
  };
}

/** BLE names and reported firmware are untrusted display data, never executable text. */
export function displayAdapterText(value: string | null | undefined): string {
  const cleaned = (value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').trim();
  return Array.from(cleaned).slice(0, 80).join('') || '—';
}
