import { coverageFor } from '../coverage.mjs';

export function project(raw, context, args) {
  return {
    status: 'unavailable',
    coverage: coverageFor(['pipeline', 'signals']),
    data: { totalPipeline: null, byGrade: null, byStage: null, signals: null },
  };
}
