#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { runPipeline } from './pipeline.js';
import { RunStore } from './store.js';
import { resultsCsv, traceabilityCsv, postsCsv, runJson } from './export.js';
import { formatDate } from './lib/text.js';

const HELP = `EDXSO school influencer discovery — CLI

Usage:
  node src/cli.js [options]

Options:
  -p, --phrase <text>    Search phrase (default: "${config.demoPhrase}")
  -m, --mode <mode>      demo | supplied | provider (default: demo)
  -c, --capture <file>   JSON capture for --mode supplied
  -o, --out <dir>        Also write exports to this directory
      --json             Print the full run JSON to stdout instead of a report
      --no-save          Do not persist the run under data/runs
  -q, --quiet            Only print the final report and export paths
  -h, --help             Show this help

Examples:
  node src/cli.js
  node src/cli.js --phrase "K12 B2B Sales"
  node src/cli.js --mode supplied --capture src/data/sample-capture.json
  node src/cli.js --json > run.json
`;

function parseArgs(argv) {
  const options = {
    phrase: config.demoPhrase,
    mode: 'demo',
    capture: null,
    out: null,
    json: false,
    save: true,
    quiet: false,
    help: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') options.help = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--no-save') options.save = false;
    else if (arg === '-q' || arg === '--quiet') options.quiet = true;
    else if (arg === '-p' || arg === '--phrase') options.phrase = argv[++i];
    else if (arg === '-m' || arg === '--mode') options.mode = argv[++i];
    else if (arg === '-c' || arg === '--capture') options.capture = argv[++i];
    else if (arg === '-o' || arg === '--out') options.out = argv[++i];
    else throw new Error(`Unknown option: ${arg}. Use --help for usage.`);
  }
  return options;
}

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (text) => (useColor ? `\u001b[${code}m${text}\u001b[0m` : String(text));
const bold = paint('1');
const dim = paint('2');
const green = paint('32');
const yellow = paint('33');
const red = paint('31');
const cyan = paint('36');

function wrap(text, width = 110) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    if ((line + ' ' + word).trim().length > width) {
      lines.push(line.trim());
      line = word;
    } else {
      line += ` ${word}`;
    }
  }
  if (line.trim()) lines.push(line.trim());
  return lines.join('\n');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(HELP);
    return 0;
  }

  let capture = null;
  if (options.mode === 'supplied') {
    if (!options.capture) throw new Error('--mode supplied requires --capture <file>.');
    capture = JSON.parse(await fs.readFile(path.resolve(options.capture), 'utf8'));
  }

  const tty = !options.json;
  if (tty && !options.quiet) {
    console.log(bold('\nEDXSO · School Influencer Discovery'));
    console.log(dim(`Phrase: “${options.phrase}” · mode: ${options.mode}\n`));
  }

  const run = await runPipeline({
    phrase: options.phrase,
    mode: options.mode,
    capture,
    onEvent: (event) => {
      if (!tty || options.quiet || event.type !== 'stage' || event.status === 'pending') return;
      if (event.status === 'running') process.stdout.write(dim(`▸ [${event.index}/${event.total}] ${event.name}…`));
      if (event.status === 'complete') process.stdout.write(`\r${green('✓')} [${event.index}/${event.total}] ${event.name} ${dim(`(${event.durationMs}ms)`)} ${dim(event.summary ?? '')}\n`);
      if (event.status === 'failed') process.stdout.write(`\r${red('✗')} [${event.index}/${event.total}] ${event.name} — ${event.summary}\n`);
    }
  });

  if (options.json) {
    process.stdout.write(runJson(run));
  } else {
    console.log(`\n${bold('POSTS')} ${dim(`(${run.posts.length})`)}`);
    run.posts.forEach((post, index) => {
      console.log(`\n ${index + 1}. ${bold(post.author?.name ?? 'Unknown')} · ${dim(formatDate(post.postedAt))}`);
      console.log(`    ${cyan(post.url)}`);
      console.log(`    ${wrap(post.snippet, 108).replace(/\n/g, '\n    ')}`);
      console.log(dim(`    ${post.commenterCount} commenter(s) extracted`));
    });

    console.log(`\n${bold('COMMENTERS')} ${dim(`(${run.counts.uniqueProfiles} unique profiles, de-duplicated)`)}`);
    for (const person of run.commenters) {
      const posts = [...new Set(person.comments.map((comment) => comment.postId))].join(', ');
      console.log(` • ${person.name} — ${person.headline || person.role || 'role unavailable'}`);
      console.log(`   ${cyan(person.profileUrl)} ${dim(`· ${posts}`)}`);
    }

    console.log(`\n${bold('RANKED RESULTS')} ${dim(`(top ${Math.min(10, run.results.length)} of ${run.results.length})`)}`);
    for (const person of run.results.slice(0, 10)) {
      const tierColor = person.tier === 'A' ? green : person.tier === 'B' ? yellow : dim;
      console.log(
        `\n ${bold(String(person.rank).padStart(2))}. ${tierColor(`[${person.tier}]`)} ${bold(person.name)} ${dim(`— score ${person.score}`)}`
      );
      console.log(`     ${person.role || person.headline || 'Role unavailable'}${person.organisation ? ` @ ${person.organisation}` : ''}${person.location ? ` · ${person.location}` : ''}`);
      console.log(`     ${cyan(person.profileUrl)}`);
      if (person.indicators.length) {
        console.log(`     ${dim('Signals:')} ${person.indicators.map((item) => item.label).join(', ')}`);
      }
      console.log(`     ${wrap(person.explanation, 104).replace(/\n/g, '\n     ')}`);
      console.log(`     ${dim('Outreach:')} ${wrap(person.outreachAngle, 104).replace(/\n/g, '\n     ')}`);
    }

    if (run.warnings.length) {
      console.log(`\n${yellow('WARNINGS')}`);
      for (const warning of run.warnings) console.log(`  ! ${wrap(warning, 106).replace(/\n/g, '\n    ')}`);
    }
  }

  const exportPaths = [];
  if (options.save) {
    const store = new RunStore({ dataDir: config.dataDir, retentionDays: config.retentionDays });
    await store.init();
    await store.save(run);
    exportPaths.push(path.join(store.runsDir, `${run.runId}.json`));
    exportPaths.push(path.join(store.runsDir, `${run.runId}.results.csv`));
    exportPaths.push(path.join(store.runsDir, `${run.runId}.traceability.csv`));
  }

  if (options.out) {
    const outDir = path.resolve(options.out);
    await fs.mkdir(outDir, { recursive: true });
    const base = path.join(outDir, run.runId);
    await fs.writeFile(`${base}.json`, runJson(run), 'utf8');
    await fs.writeFile(`${base}.results.csv`, resultsCsv(run), 'utf8');
    await fs.writeFile(`${base}.traceability.csv`, traceabilityCsv(run), 'utf8');
    await fs.writeFile(`${base}.posts.csv`, postsCsv(run), 'utf8');
    exportPaths.push(`${base}.json`, `${base}.results.csv`, `${base}.traceability.csv`, `${base}.posts.csv`);
  }

  if (tty) {
    console.log(`\n${bold('RUN')} ${run.runId} · ${run.durationMs}ms · ${run.counts.posts} posts · ${run.counts.uniqueProfiles} people`);
    if (exportPaths.length) {
      console.log(bold('EXPORTS'));
      for (const file of exportPaths) console.log(`  ${file}`);
    }
    console.log(dim(`\n${run.meta.disclaimer}\n`));
  }
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(red(`\nError: ${error.message}`));
    if (error.run?.stages) {
      const failed = error.run.stages.find((stage) => stage.status === 'failed');
      if (failed) console.error(red(`Stage: ${failed.name}`));
    }
    process.exit(1);
  });
