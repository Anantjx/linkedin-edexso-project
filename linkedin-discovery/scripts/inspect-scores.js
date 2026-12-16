// Dev utility: run the pipeline and print a compact score breakdown.
// Usage: node scripts/inspect-scores.js ["phrase"] [mode]
import { runPipeline } from '../src/pipeline.js';

const phrase = process.argv[2] || 'K12 B2B Sales';
const mode = process.argv[3] || 'demo';
const run = await runPipeline({ phrase, mode });

console.log(`\n${run.counts.uniqueProfiles} people · ${run.counts.posts} posts · ${run.durationMs}ms\n`);
for (const person of run.results) {
  console.log(
    [
      String(person.rank).padStart(2),
      person.tier,
      String(person.score).padStart(5),
      person.name.padEnd(22).slice(0, 22),
      `sem=${person.similarity.semantic.toFixed(2)}`,
      `raw=${person.similarity.combined.toFixed(2)}`,
      `p=${person.similarity.persona.toFixed(2)}`,
      `q=${person.similarity.phrase.toFixed(2)}`,
      `ind=${person.breakdown.indicators.value.toFixed(2)}(${person.indicators.length})`,
      `role=${person.breakdown.roleDepth.value.toFixed(2)}`,
      `eng=${person.breakdown.engagement.value.toFixed(2)}`
    ].join('  ')
  );
}
