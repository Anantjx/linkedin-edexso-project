// Dev utility: show detected indicators and evidence per commenter.
import { runPipeline } from '../src/pipeline.js';

const run = await runPipeline({ phrase: process.argv[2] || 'K12 B2B Sales' });
for (const person of run.results) {
  console.log(`\n${person.rank}. ${person.name} — ${person.role || person.headline} | ${person.indicators.length} signals`);
  for (const indicator of person.indicators) {
    console.log(`   - ${indicator.id} conf=${indicator.confidence} weight=${indicator.weight}`);
    if (indicator.evidence) console.log(`     “${indicator.evidence}”`);
  }
}
