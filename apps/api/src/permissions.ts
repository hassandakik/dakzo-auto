export const roles = ['owner', 'manager', 'technician', 'viewer'] as const;
export type GarageRole = (typeof roles)[number];

export const permissions = [
  'garage:read', 'garage:manage', 'team:manage',
  'customers:read', 'customers:write', 'vehicles:read', 'vehicles:write',
  'appointments:read', 'appointments:write', 'jobs:read', 'jobs:write',
  'diagnostics:read', 'diagnostics:run', 'inventory:read', 'inventory:write',
  'invoices:read', 'invoices:write',
] as const;
export type Permission = (typeof permissions)[number];

const readOnly: readonly Permission[] = ['garage:read', 'customers:read', 'vehicles:read', 'appointments:read', 'jobs:read', 'diagnostics:read', 'inventory:read'];
const byRole: Record<GarageRole, readonly Permission[]> = {
  owner: permissions,
  manager: permissions.filter(permission => permission !== 'garage:manage' && permission !== 'team:manage'),
  technician: [...readOnly, 'jobs:write', 'diagnostics:run'],
  viewer: readOnly,
};

export function isGarageRole(value: unknown): value is GarageRole {
  return typeof value === 'string' && (roles as readonly string[]).includes(value);
}

export function permissionsFor(role: GarageRole): Permission[] {
  return isGarageRole(role) ? [...byRole[role]] : [];
}

export function hasPermission(role: GarageRole, permission: Permission): boolean {
  return isGarageRole(role) && byRole[role].includes(permission);
}
