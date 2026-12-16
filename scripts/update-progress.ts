import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

type Status = 'complete' | 'in_progress' | 'planned' | 'blocked' | 'paused';
type Phase = { id: number; title: string; status: Status; deliverable: string; completion: string };
type Progress = { updatedOn: string; phases: Phase[] };
const root = fileURLToPath(new URL('../', import.meta.url));
const progress = JSON.parse(await readFile(resolve(root, 'docs/progress.json'), 'utf8')) as Progress;
const labels: Record<Status, string> = { complete: 'Complete', in_progress: 'In progress', planned: 'Planned', blocked: 'Blocked', paused: 'Paused' };
if (!/^\d{4}-\d{2}-\d{2}$/.test(progress.updatedOn) || !Array.isArray(progress.phases) || !progress.phases.length) throw new Error('Invalid progress document');
for (const [index, phase] of progress.phases.entries()) {
  if (phase.id !== index + 1 || !Object.hasOwn(labels, phase.status) || ![phase.title, phase.deliverable, phase.completion].every(value => typeof value === 'string' && value.length > 0)) throw new Error(`Invalid phase at position ${index + 1}`);
}
const complete = progress.phases.filter(phase => phase.status === 'complete').length;
const active = progress.phases.filter(phase => phase.status === 'in_progress').length;
const paused = progress.phases.filter(phase => phase.status === 'paused').length;
const remaining = progress.phases.length - complete;
const xml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const cell = (value: string) => value.replaceAll('|', '\\|').replaceAll('\n', ' ');
const width = 880 / progress.phases.length;
const colors: Record<Status, string> = { complete: '#087c75', in_progress: '#d79a2a', planned: '#e5ecee', blocked: '#c35a50', paused: '#627b9b' };
const summary = `${complete} of ${progress.phases.length} phases complete · ${remaining} remaining`;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="164" viewBox="0 0 960 164" role="img" aria-labelledby="title description">
  <title id="title">DAKZO Auto delivery progress</title>
  <desc id="description">${xml(summary)}. ${active} in progress; ${paused} paused. Each segment represents one phase, not an estimate of engineering effort or vehicle coverage.</desc>
  <rect width="960" height="164" rx="16" fill="#f6f8f9"/>
  <text x="40" y="34" font-family="Arial, sans-serif" font-size="15" font-weight="700" fill="#17333e">DAKZO AUTO · DELIVERY PROGRESS</text>
  <text x="40" y="61" font-family="Arial, sans-serif" font-size="18" fill="#17333e">${xml(summary)}</text>
${progress.phases.map((phase, index) => `  <rect x="${40 + index * width}" y="80" width="${width - 5}" height="24" rx="5" fill="${colors[phase.status]}"><title>${xml(`${phase.id}. ${phase.title}: ${labels[phase.status]}`)}</title></rect>
  <text x="${40 + index * width + (width - 5) / 2}" y="123" text-anchor="middle" font-family="Arial, sans-serif" font-size="12" fill="#526a74">${phase.id}</text>`).join('\n')}
  <text x="40" y="148" font-family="Arial, sans-serif" font-size="12" fill="#526a74">Teal: complete · Amber: in progress · Blue: paused · Gray: planned · Red: blocked · Updated ${progress.updatedOn}</text>
</svg>
`;
const markdown = `# DAKZO Auto delivery roadmap

![DAKZO Auto phase progress](progress.svg)

**${summary}.** ${active} currently in progress; ${paused} paused. Updated ${progress.updatedOn}.

These delivery phases group the original research and design topics in [the product scope](product-scope.md) into implementation milestones. The count gives every phase equal weight. It does not measure engineering effort, production readiness or the percentage of vehicles supported. Compatibility is recorded separately for exact vehicle and module configurations.

| Phase | Deliverable | Status |
|---|---|---|
${progress.phases.map(phase => `| ${phase.id} | ${cell(phase.title)} | ${labels[phase.status]} |`).join('\n')}

## What remains in each phase

${progress.phases.map(phase => `### ${phase.id}. ${phase.title}

${phase.deliverable}

**Completion gate:** ${phase.completion}
`).join('\n')}
## Updating this progress bar

After each phase, update its status and completion evidence in [progress.json](progress.json), set the update date, then run \`npm run progress:update\`. Commit the JSON, this roadmap and the generated SVG together. \`npm run progress:check\` verifies that the displayed progress matches the recorded phases.

A phase becomes complete only after its stated validation passes. A planned phase must not be marked in progress before work starts. Public deployment remains outside the current authorization.
`;
const outputs = [['docs/progress.svg', svg], ['docs/roadmap.md', markdown]] as const;
for (const [file, content] of outputs) {
  if (process.argv.includes('--check')) {
    const current = await readFile(resolve(root, file), 'utf8').catch(() => '');
    if (current !== content) throw new Error(`${file} is out of date; run npm run progress:update`);
  } else await writeFile(resolve(root, file), content);
}
console.log(summary);
