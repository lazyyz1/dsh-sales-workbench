// Compatibility entry point for Work Pulse's per-employee device projection.
export function createEmployeeCollectionStatus(_folder, { workPulseDevices = () => [] } = {}) {
  return { list(tenant, employees = []) {
    const devices = Map.groupBy(workPulseDevices(tenant), row => row.personId);
    return employees.map(row => ({ ...row, workPulse: { devices: devices.get(row.ownerId) || [] } }));
  } };
}
