import type { MobileState } from '../mobile-controller.ts';
import type { AdapterAccess, AdapterControllerView } from './contracts.ts';

export function adapterAccessFor(state: MobileState, now = Date.now()): AdapterAccess {
  const session = state.session;
  const garage = session?.garages.find(value => value.id === state.selectedGarageId);
  const expiresAt = Date.parse(session?.expiresAt ?? '');
  if (!['online', 'offline'].includes(state.phase) || !state.origin || !session?.user || !garage?.permissions.includes('diagnostics:run') || !Number.isFinite(expiresAt) || expiresAt <= now) return null;
  return { scope: JSON.stringify([state.origin, session.user.id, garage.id, garage.role, [...new Set(garage.permissions)].sort()]), expiresAt };
}

/** Apply changes synchronously with the account state, independently of React rendering. */
export function bindAdapterAccess(mobile: { getState(): MobileState; subscribe(listener: () => void): () => void }, adapter: AdapterControllerView): () => void {
  const update = () => adapter.setAccess(adapterAccessFor(mobile.getState()));
  const remove = mobile.subscribe(update); update(); return remove;
}
