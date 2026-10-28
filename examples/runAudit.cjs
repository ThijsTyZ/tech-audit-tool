// Runs a programmatic audit from a plain Node script: `node examples/runAudit.cjs [projectPath]`.
// In another project, replace '..' with 'tech-audit-tool'.
const { runAudit } = require('..');

async function main() {
  const result = await runAudit({
    projectPath: process.argv[2] ?? '.',
    aspectIds: ['todo-comments', 'typescript', 'hardcoded-urls'],
  });
  for (const aspect of result.aspects) {
    console.log(`${aspect.aspectId}: ${aspect.score}/100 (${aspect.issues.length} issues)`);
  }
  console.log(`Overall score: ${result.overallScore}/100`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
