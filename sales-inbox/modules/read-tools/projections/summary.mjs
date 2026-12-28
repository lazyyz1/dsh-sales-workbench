import { coverageFor } from '../coverage.mjs';

export function project(raw, context, args) {
  return {
    status: 'unavailable',
    coverage: coverageFor(['acquisitions', 'communications', 'calls', 'deals']),
    data: { period: null, flow: null, currentStock: null, rollingWindows: null },
  };
}
