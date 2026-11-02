// Example tech-audit plugin. Use it from a project's .techauditrc.json:
//   { "plugins": ["./path/to/plugin-example"] }   or, once published, the package name.
// Types: import('tech-audit-tool').TechAuditPlugin (JSDoc below) or `satisfies TechAuditPlugin`
// in TypeScript.

/** Packages the organization has replaced; importing them is flagged. */
const bannedImports = new Map([
  ['moment', 'Use date-fns or Temporal instead of moment.'],
  ['request', 'Use the built-in fetch instead of the deprecated request package.'],
]);

const sourceFilePattern = /\.(?:[cm]?[jt]sx?)$/;
const importPattern = /(?:from\s+|require\(\s*|import\(\s*)['"]([^'"]+)['"]/g;

/** @type {import('tech-audit-tool').AuditAspect} */
const bannedImportsAspect = {
  id: 'org-banned-imports',
  name: 'Banned imports (org policy)',
  async run(context) {
    const issues = [];
    for (const filePath of context.files.filter((file) => sourceFilePattern.test(file))) {
      const lines = (await context.readFile(filePath)).split('\n');
      lines.forEach((line, index) => {
        for (const match of line.matchAll(importPattern)) {
          const packageName = match[1];
          const reason = bannedImports.get(packageName);
          if (reason !== undefined) {
            issues.push({
              severity: 'medium',
              message: `Banned import "${packageName}"`,
              filePath,
              line: index + 1,
              recommendation: reason,
            });
          }
        }
      });
    }
    return {
      aspectId: 'org-banned-imports',
      aspectName: 'Banned imports (org policy)',
      score: Math.max(0, 100 - issues.length * 10),
      summary:
        issues.length === 0 ? 'No banned imports.' : `${issues.length} banned import(s) found.`,
      details: `Banned packages: ${[...bannedImports.keys()].join(', ')}.`,
      issues,
    };
  },
};

/** @type {import('tech-audit-tool').AuditAspect} */
const codeOwnersAspect = {
  id: 'org-codeowners',
  name: 'CODEOWNERS present (org policy)',
  async run(context) {
    const candidates = ['CODEOWNERS', '.github/CODEOWNERS', 'docs/CODEOWNERS'];
    for (const candidate of candidates) {
      if (await context.fileExists(candidate)) {
        return {
          aspectId: 'org-codeowners',
          aspectName: 'CODEOWNERS present (org policy)',
          score: 100,
          summary: `Code owners are defined in ${candidate}.`,
          details: '',
          issues: [],
        };
      }
    }
    return {
      aspectId: 'org-codeowners',
      aspectName: 'CODEOWNERS present (org policy)',
      score: 0,
      summary: 'No CODEOWNERS file found.',
      details: `Looked for: ${candidates.join(', ')}.`,
      issues: [
        {
          severity: 'high',
          message: 'No CODEOWNERS file',
          recommendation: 'Add .github/CODEOWNERS so every change gets a responsible reviewer.',
        },
      ],
    };
  },
};

/** @type {import('tech-audit-tool').TechAuditPlugin} */
module.exports = {
  name: 'tech-audit-plugin-example',
  aspects: [
    {
      id: 'org-banned-imports',
      name: 'Banned imports (org policy)',
      description: 'Flags imports of packages the organization has replaced',
      category: 'architecture',
      isPullRequestRelevant: true,
      create: () => bannedImportsAspect,
    },
    {
      id: 'org-codeowners',
      name: 'CODEOWNERS present (org policy)',
      description: 'Requires a CODEOWNERS file',
      category: 'process',
      create: () => codeOwnersAspect,
    },
  ],
};
