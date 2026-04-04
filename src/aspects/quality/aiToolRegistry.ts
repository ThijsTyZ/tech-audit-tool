// AI Tool Registry — declarative definitions of AI coding assistant tools
// Last reviewed: 2026-04-02 — update quarterly

export interface AiToolFilePattern {
  readonly path: string;
  readonly isDirectory?: boolean;
  readonly description: string;
}

export type ContentCheck =
  | 'minLength'
  | 'hasHeadings'
  | 'hasCodeBlocks'
  | 'hasKeyPhrases'
  | 'isNotStub';

export interface ContentQualityRule {
  readonly name: string;
  readonly check: ContentCheck;
  readonly parameter?: number | ReadonlyArray<string>;
}

export type AiToolCategory = 'instructions' | 'safety' | 'documentation';

export interface AiToolDefinition {
  readonly id: string;
  readonly name: string;
  readonly category: AiToolCategory;
  readonly files: ReadonlyArray<AiToolFilePattern>;
  readonly contentQualityRules: ReadonlyArray<ContentQualityRule>;
  readonly weight: number;
  readonly learnMoreUrl?: string;
}

const instructionRules: ReadonlyArray<ContentQualityRule> = [
  { name: 'Minimum length', check: 'minLength', parameter: 200 },
  { name: 'Has headings', check: 'hasHeadings' },
  { name: 'Not a stub', check: 'isNotStub' },
];

const documentationRules: ReadonlyArray<ContentQualityRule> = [
  { name: 'Minimum length', check: 'minLength', parameter: 200 },
  { name: 'Has headings', check: 'hasHeadings' },
  { name: 'Has code blocks', check: 'hasCodeBlocks' },
  {
    name: 'Has key phrases',
    check: 'hasKeyPhrases',
    parameter: ['architecture', 'setup', 'convention', 'pattern', 'instruction'],
  },
];

const safetyRules: ReadonlyArray<ContentQualityRule> = [{ name: 'Not a stub', check: 'isNotStub' }];

export const aiToolRegistry: ReadonlyArray<AiToolDefinition> = [
  // --- Instructions category ---
  {
    id: 'cursor',
    name: 'Cursor',
    category: 'instructions',
    files: [
      { path: '.cursorrules', description: 'Cursor rules file' },
      { path: '.cursor/rules/', isDirectory: true, description: 'Cursor rules directory' },
    ],
    contentQualityRules: instructionRules,
    weight: 1,
    learnMoreUrl: 'https://docs.cursor.com/context/rules-for-ai',
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    category: 'instructions',
    files: [
      { path: 'CLAUDE.md', description: 'Claude Code instructions file' },
      { path: '.claude/', isDirectory: true, description: 'Claude configuration directory' },
      {
        path: '.claude/commands/',
        isDirectory: true,
        description: 'Claude custom commands directory',
      },
    ],
    contentQualityRules: instructionRules,
    weight: 1,
    learnMoreUrl: 'https://docs.anthropic.com/en/docs/claude-code',
  },
  {
    id: 'github-copilot',
    name: 'GitHub Copilot',
    category: 'instructions',
    files: [
      {
        path: '.github/copilot-instructions.md',
        description: 'Copilot instructions (in .github)',
      },
      { path: 'copilot-instructions.md', description: 'Copilot instructions (root)' },
      { path: '.github/copilot/', isDirectory: true, description: 'Copilot config directory' },
    ],
    contentQualityRules: instructionRules,
    weight: 1,
    learnMoreUrl:
      'https://docs.github.com/en/copilot/customizing-copilot/adding-repository-custom-instructions-for-github-copilot',
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    category: 'instructions',
    files: [
      { path: '.windsurfrules', description: 'Windsurf rules file' },
      { path: '.windsurf/rules/', isDirectory: true, description: 'Windsurf rules directory' },
    ],
    contentQualityRules: instructionRules,
    weight: 1,
    learnMoreUrl: 'https://docs.windsurf.com/windsurf/cascade#rules',
  },
  {
    id: 'cline',
    name: 'Cline',
    category: 'instructions',
    files: [
      { path: '.clinerules', description: 'Cline rules file' },
      { path: '.cline/', isDirectory: true, description: 'Cline configuration directory' },
    ],
    contentQualityRules: instructionRules,
    weight: 1,
  },
  {
    id: 'aider',
    name: 'Aider',
    category: 'instructions',
    files: [
      { path: '.aider.conf.yml', description: 'Aider configuration file' },
      { path: '.aiderignore', description: 'Aider ignore file' },
    ],
    contentQualityRules: [{ name: 'Not a stub', check: 'isNotStub' }],
    weight: 1,
  },
  {
    id: 'continue-dev',
    name: 'Continue.dev',
    category: 'instructions',
    files: [
      { path: '.continue/', isDirectory: true, description: 'Continue.dev config directory' },
      { path: '.continuerules', description: 'Continue.dev rules file' },
    ],
    contentQualityRules: instructionRules,
    weight: 1,
    learnMoreUrl: 'https://docs.continue.dev',
  },
  {
    id: 'amazon-q',
    name: 'Amazon Q',
    category: 'instructions',
    files: [
      { path: '.amazonq/', isDirectory: true, description: 'Amazon Q configuration directory' },
    ],
    contentQualityRules: instructionRules,
    weight: 1,
  },
  {
    id: 'gemini',
    name: 'Gemini',
    category: 'instructions',
    files: [{ path: '.gemini/', isDirectory: true, description: 'Gemini config directory' }],
    contentQualityRules: instructionRules,
    weight: 1,
  },
  // --- Safety category ---
  {
    id: 'ai-exclude',
    name: 'AI Exclude',
    category: 'safety',
    files: [{ path: '.aiexclude', description: 'AI file exclusion list' }],
    contentQualityRules: safetyRules,
    weight: 2,
  },
  // --- Documentation category ---
  {
    id: 'ai-docs',
    name: 'AI Documentation',
    category: 'documentation',
    files: [
      { path: 'AI.md', description: 'AI documentation (root)' },
      { path: 'docs/ai.md', description: 'AI documentation (docs/)' },
      { path: 'docs/AI.md', description: 'AI documentation (docs/ uppercase)' },
      { path: '.ai/README.md', description: 'AI readme (.ai/)' },
      { path: '.ai/instructions.md', description: 'AI instructions (.ai/)' },
    ],
    contentQualityRules: documentationRules,
    weight: 1,
  },
];

export function getToolsByCategory(category: AiToolCategory): ReadonlyArray<AiToolDefinition> {
  return aiToolRegistry.filter((tool) => tool.category === category);
}
