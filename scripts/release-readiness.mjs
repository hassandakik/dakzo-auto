import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const gates = Object.freeze({
  10: Object.freeze(['simulatedWorkflow', 'realWorkshop', 'physicalDevice', 'accessibility', 'pilotDefectsClosed']),
  11: Object.freeze(['releaseBuilds', 'restoreDrill', 'rollbackDrill', 'alertDrill', 'accountRecoveryDrill', 'internalApproval']),
  12: Object.freeze(['garageIsolation', 'sandboxBilling', 'supportDrill', 'compatibilityEvidence', 'launchApproval']),
});

export function evaluateReadiness(input) {
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const present = value => typeof value === 'string' && value.trim().length > 0;
  if (!record(input) || !/^[0-9a-f]{40}$/.test(input.candidateCommit) || !record(input.evidence)) throw new Error('Expected a candidate commit SHA and an evidence object.');
  const allowed = Object.values(gates).flat();
  if (Object.keys(input.evidence).some(key => !allowed.includes(key))) throw new Error('Unexpected evidence ID.');
  const verified = key => {
    if (!Object.hasOwn(input.evidence, key)) return false;
    const e = input.evidence[key];
    return record(e) && e.status === 'passed' && e.commit === input.candidateCommit && present(e.reviewer) && present(e.reference);
  };
  const phases = Object.entries(gates).map(([phase, ids]) => {
    const missing = ids.filter(id => !verified(id));
    return { phase: Number(phase), ready: missing.length === 0, missing };
  });
  return { ready: phases.every(phase => phase.ready), phases };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node scripts/release-readiness.mjs <evidence.json>');
    const result = evaluateReadiness(JSON.parse(readFileSync(process.argv[2], 'utf8')));
    console.log(JSON.stringify(result, null, 2));
    if (!result.ready) process.exitCode = 1;
  } catch {
    console.error('Invalid or unreadable readiness evidence. See docs/release-acceptance-10-12.md.');
    process.exitCode = 2;
  }
}
