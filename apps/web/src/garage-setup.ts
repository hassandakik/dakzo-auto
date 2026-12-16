import type { WorkshopSnapshot } from '@dakzo/core';

type SetupSnapshot = Pick<WorkshopSnapshot, 'garageId' | 'role' | 'permissions'> & {
  customers: Pick<WorkshopSnapshot['customers'][number], 'id' | 'archivedAt'>[];
  vehicles: Pick<WorkshopSnapshot['vehicles'][number], 'id' | 'customerId' | 'archivedAt'>[];
  jobs: Pick<WorkshopSnapshot['jobs'][number], 'vehicleId' | 'status'>[];
};

export type SetupSection = 'customers' | 'vehicles' | 'jobs';
type SetupStep = { section: SetupSection; complete: boolean; actionable: boolean };

export function garageSetup(data: SetupSnapshot, selectedGarageId: string): SetupStep[] {
  if (!selectedGarageId || data.garageId !== selectedGarageId || data.role !== 'owner') return [];
  const customerIds = new Set(data.customers.filter(item => !item.archivedAt).map(item => item.id));
  const vehicleIds = new Set(data.vehicles.filter(item => !item.archivedAt && customerIds.has(item.customerId)).map(item => item.id));
  const hasJob = data.jobs.some(item => item.status !== 'cancelled' && vehicleIds.has(item.vehicleId));
  const steps = [
    ['customers', customerIds.size > 0, true],
    ['vehicles', vehicleIds.size > 0, customerIds.size > 0],
    ['jobs', hasJob, vehicleIds.size > 0],
  ] as const;
  return steps.map(([section, complete, available]) => ({
    section, complete,
    actionable: !complete && available && data.permissions.some(permission => permission === section + ':write'),
  }));
}
