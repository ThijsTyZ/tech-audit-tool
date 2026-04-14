import { ArchitectureAspect } from '../aspects/architecture/ArchitectureAspect';
import { ArchitectureBoundariesAspect } from '../aspects/architecture/ArchitectureBoundariesAspect';
import { DependenciesAspect } from '../aspects/architecture/DependenciesAspect';
import { EslintAspect } from '../aspects/eslint/EslintAspect';
import { EslintOverridesAspect } from '../aspects/eslint/EslintOverridesAspect';
import { LodashEslintAspect } from '../aspects/eslint/LodashEslintAspect';
import { ReactEslintAspect } from '../aspects/eslint/ReactEslintAspect';
import { SonarJsAspect } from '../aspects/eslint/SonarJsAspect';
import { VueEslintAspect } from '../aspects/eslint/VueEslintAspect';
import { GitHooksAspect } from '../aspects/process/GitHooksAspect';
import { PipelineAspect } from '../aspects/process/PipelineAspect';
import { TestCoverageAspect } from '../aspects/process/TestCoverageAspect';
import { AccessibilityAspect } from '../aspects/quality/AccessibilityAspect';
import { AiReadinessAspect } from '../aspects/quality/AiReadinessAspect';
import { AsyncPatternsAspect } from '../aspects/quality/AsyncPatternsAspect';
import { BundleSizeAspect } from '../aspects/quality/BundleSizeAspect';
import { CircularDependencyAspect } from '../aspects/quality/CircularDependencyAspect';
import { CodeCompleteAspect } from '../aspects/quality/CodeCompleteAspect';
import { CommentedCodeAspect } from '../aspects/quality/CommentedCodeAspect';
import { ComplexityAspect } from '../aspects/quality/ComplexityAspect';
import { ConsistencyAspect } from '../aspects/quality/ConsistencyAspect';
import { DeadCodeAspect } from '../aspects/quality/DeadCodeAspect';
import { DocumentationAspect } from '../aspects/quality/DocumentationAspect';
import { DryAnalysisAspect } from '../aspects/quality/DryAnalysisAspect';
import { DuplicationAspect } from '../aspects/quality/DuplicationAspect';
import { ErrorHandlingAspect } from '../aspects/quality/ErrorHandlingAspect';
import { NamingAnalysisAspect } from '../aspects/quality/NamingAnalysisAspect';
import { PerformanceAntiPatternAspect } from '../aspects/quality/PerformanceAntiPatternAspect';
import { PrettierAspect } from '../aspects/quality/PrettierAspect';
import { StrictEslintAspect } from '../aspects/quality/StrictEslintAspect';
import { TestAdequacyAspect } from '../aspects/quality/TestAdequacyAspect';
import { TodoCommentsAspect } from '../aspects/quality/TodoCommentsAspect';
import { VariableDeclarationAspect } from '../aspects/quality/VariableDeclarationAspect';
import { CodeSecurityAspect } from '../aspects/security/CodeSecurityAspect';
import { HardcodedUrlAspect } from '../aspects/security/HardcodedUrlAspect';
import { LicenseAspect } from '../aspects/security/LicenseAspect';
import { NpmAuditAspect } from '../aspects/security/NpmAuditAspect';
import { SecretsAspect } from '../aspects/security/SecretsAspect';
import { PrimitiveObsessionAspect } from '../aspects/typescript/PrimitiveObsessionAspect';
import { ReadonlyArraySpreadAspect } from '../aspects/typescript/ReadonlyArraySpreadAspect';
import { TypeScriptAspect } from '../aspects/typescript/TypeScriptAspect';
import { TypeScriptCastingAspect } from '../aspects/typescript/TypeScriptCastingAspect';
import { TypeScriptOverridesAspect } from '../aspects/typescript/TypeScriptOverridesAspect';
import { TypeScriptTypesAspect } from '../aspects/typescript/TypeScriptTypesAspect';
import { type AspectId, type AuditAspect, type AuditCategory } from '../types';

export interface AspectMetadata {
  readonly id: AspectId;
  readonly name: string;
  readonly description: string;
  readonly value: string;
  readonly category: AuditCategory;
  readonly isPullRequestRelevant?: boolean;
  readonly create: () => AuditAspect;
}

const availableAspects: ReadonlyArray<AspectMetadata> = [
  {
    id: 'typescript' as AspectId,
    name: 'TypeScript Configuration',
    description: 'Checks tsconfig.json strictness and compiler options',
    value: 'typescript',
    category: 'typescript',
    create: () => new TypeScriptAspect(),
  },
  {
    id: 'typescript-overrides' as AspectId,
    name: 'TypeScript Overrides',
    description: 'Detects tsconfig overrides that weaken strict settings',
    value: 'typescript-overrides',
    category: 'typescript',
    create: () => new TypeScriptOverridesAspect(),
  },
  {
    id: 'typescript-casting' as AspectId,
    name: 'TypeScript Casting',
    description: 'Finds type assertions (as X) and non-null assertions (!)',
    value: 'typescript-casting',
    category: 'typescript',
    create: () => new TypeScriptCastingAspect(),
  },
  {
    id: 'typescript-types' as AspectId,
    name: 'TypeScript Types',
    description: 'Analyzes type coverage and any/unknown usage',
    value: 'typescript-types',
    category: 'typescript',
    create: () => new TypeScriptTypesAspect(),
  },
  {
    id: 'primitive-obsession' as AspectId,
    name: 'Primitive Obsession Analysis',
    description: 'Detects primitive types used where branded types fit',
    value: 'primitive-obsession',
    category: 'typescript',
    create: () => new PrimitiveObsessionAspect(),
  },
  {
    id: 'error-handling' as AspectId,
    name: 'Error Handling Patterns',
    description: 'Checks try/catch usage, error typing, and propagation',
    value: 'error-handling',
    category: 'quality',
    isPullRequestRelevant: true,
    create: () => new ErrorHandlingAspect(),
  },
  {
    id: 'variable-declaration' as AspectId,
    name: 'Variable Declaration',
    description: 'Checks const/let usage and immutability patterns',
    value: 'variable-declaration',
    category: 'quality',
    create: () => new VariableDeclarationAspect(),
  },
  {
    id: 'eslint' as AspectId,
    name: 'ESLint Configuration',
    description: 'Checks ESLint setup and rule configuration',
    value: 'eslint',
    category: 'eslint',
    isPullRequestRelevant: true,
    create: () => new EslintAspect(),
  },
  {
    id: 'eslint-overrides' as AspectId,
    name: 'ESLint Overrides',
    description: 'Detects eslint-disable comments in source files',
    value: 'eslint-overrides',
    category: 'eslint',
    isPullRequestRelevant: true,
    create: () => new EslintOverridesAspect(),
  },
  {
    id: 'strict-eslint' as AspectId,
    name: 'Strict ESLint Audit',
    description: 'Runs strict ESLint rules via Docker',
    value: 'strict-eslint',
    category: 'eslint',
    isPullRequestRelevant: true,
    create: () => new StrictEslintAspect(),
  },
  {
    id: 'sonarjs' as AspectId,
    name: 'SonarJS Analysis',
    description: 'Bug detection and cognitive complexity (Docker)',
    value: 'sonarjs',
    category: 'eslint',
    isPullRequestRelevant: true,
    create: () => new SonarJsAspect(),
  },
  {
    id: 'vue-eslint' as AspectId,
    name: 'Vue ESLint Analysis',
    description: 'Vue-specific linting rules via Docker',
    value: 'vue-eslint',
    category: 'eslint',
    isPullRequestRelevant: true,
    create: () => new VueEslintAspect(),
  },
  {
    id: 'react-eslint' as AspectId,
    name: 'React ESLint Analysis',
    description: 'React-specific linting rules via Docker',
    value: 'react-eslint',
    category: 'eslint',
    isPullRequestRelevant: true,
    create: () => new ReactEslintAspect(),
  },
  {
    id: 'lodash-eslint' as AspectId,
    name: 'Lodash ESLint Analysis',
    description: 'Detects inefficient Lodash usage patterns',
    value: 'lodash-eslint',
    category: 'eslint',
    isPullRequestRelevant: true,
    create: () => new LodashEslintAspect(),
  },
  {
    id: 'code-complete' as AspectId,
    name: 'Code Complete Analysis',
    description: 'Checks for TODOs, stubs, and incomplete implementations',
    value: 'code-complete',
    category: 'quality',
    create: () => new CodeCompleteAspect(),
  },
  {
    id: 'prettier' as AspectId,
    name: 'Prettier Configuration',
    description: 'Checks Prettier setup and formatting consistency',
    value: 'prettier',
    category: 'quality',
    create: () => new PrettierAspect(),
  },
  {
    id: 'dependencies' as AspectId,
    name: 'Dependencies',
    description: 'Analyzes dependency health, updates, and bloat',
    value: 'dependencies',
    category: 'architecture',
    isPullRequestRelevant: true,
    create: () => new DependenciesAspect(),
  },
  {
    id: 'architecture-boundaries' as AspectId,
    name: 'Architecture Boundaries',
    description: 'Checks module boundaries and import restrictions',
    value: 'architecture-boundaries',
    category: 'architecture',
    create: () => new ArchitectureBoundariesAspect(),
  },
  {
    id: 'git-hooks' as AspectId,
    name: 'Git Hooks',
    description: 'Checks for pre-commit and pre-push hook setup',
    value: 'git-hooks',
    category: 'process',
    create: () => new GitHooksAspect(),
  },
  {
    id: 'complexity' as AspectId,
    name: 'Code Complexity',
    description: 'Cyclomatic complexity, nesting depth, function size',
    value: 'complexity',
    category: 'quality',
    create: () => new ComplexityAspect(),
  },
  {
    id: 'commented-code' as AspectId,
    name: 'Commented Code',
    description: 'Finds commented-out code blocks in source files',
    value: 'commented-code',
    category: 'quality',
    create: () => new CommentedCodeAspect(),
  },
  {
    id: 'todo-comments' as AspectId,
    name: 'TODO Comments',
    description: 'Finds TODO, FIXME, and HACK comments in code',
    value: 'todo-comments',
    category: 'quality',
    create: () => new TodoCommentsAspect(),
  },
  {
    id: 'test-coverage' as AspectId,
    name: 'Test Coverage',
    description: 'Evaluates test file presence and coverage setup',
    value: 'test-coverage',
    category: 'process',
    create: () => new TestCoverageAspect(),
  },
  {
    id: 'pipeline' as AspectId,
    name: 'CI/CD Pipeline',
    description: 'Checks for CI/CD configuration and automation',
    value: 'pipeline',
    category: 'process',
    create: () => new PipelineAspect(),
  },
  {
    id: 'ai-readiness' as AspectId,
    name: 'AI Readiness',
    description:
      'Comprehensive check of AI coding assistant configuration, content quality, safety, and project AI-friendliness',
    value: 'ai-readiness',
    category: 'quality',
    create: () => new AiReadinessAspect(),
  },
  {
    id: 'code-security' as AspectId,
    name: 'Code Security Patterns',
    description: 'Detects XSS, injection, and insecure patterns',
    value: 'code-security',
    category: 'security',
    isPullRequestRelevant: true,
    create: () => new CodeSecurityAspect(),
  },
  {
    id: 'secrets' as AspectId,
    name: 'Secrets & Security',
    description: 'Scans for hardcoded API keys and credentials',
    value: 'secrets',
    category: 'security',
    isPullRequestRelevant: true,
    create: () => new SecretsAspect(),
  },
  {
    id: 'hardcoded-urls' as AspectId,
    name: 'Hardcoded URLs',
    description: 'Finds hardcoded URLs that should be configurable',
    value: 'hardcoded-urls',
    category: 'security',
    create: () => new HardcodedUrlAspect(),
  },
  {
    id: 'npm-audit' as AspectId,
    name: 'NPM Security Audit',
    description: 'Runs npm audit for known vulnerabilities',
    value: 'npm-audit',
    category: 'security',
    isPullRequestRelevant: true,
    create: () => new NpmAuditAspect(),
  },
  {
    id: 'license-check' as AspectId,
    name: 'License Compliance Check',
    description: 'Checks dependency licenses for compliance risks',
    value: 'license-check',
    category: 'security',
    isPullRequestRelevant: true,
    create: () => new LicenseAspect(),
  },
  {
    id: 'architecture-analysis' as AspectId,
    name: 'Architecture Analysis (AI)',
    description: 'AI-powered architecture and design review',
    value: 'architecture-analysis',
    category: 'architecture',
    isPullRequestRelevant: true,
    create: () => new ArchitectureAspect(),
  },
  {
    id: 'circular-dependency' as AspectId,
    name: 'Circular Dependency Check',
    description: 'Detects circular import chains between modules',
    value: 'circular-dependency',
    category: 'quality',
    create: () => new CircularDependencyAspect(),
  },
  {
    id: 'duplication' as AspectId,
    name: 'Code Duplication Check',
    description: 'Finds duplicate code blocks across source files',
    value: 'duplication',
    category: 'quality',
    create: () => new DuplicationAspect(),
  },
  {
    id: 'consistency' as AspectId,
    name: 'Cross-file Consistency',
    description: 'Checks naming and pattern consistency across files',
    value: 'consistency',
    category: 'quality',
    create: () => new ConsistencyAspect(),
  },
  {
    id: 'dry-analysis' as AspectId,
    name: 'DRY Analysis',
    description: 'Detects repeated logic that could be abstracted',
    value: 'dry-analysis',
    category: 'quality',
    create: () => new DryAnalysisAspect(),
  },
  {
    id: 'dead-code' as AspectId,
    name: 'Dead Code Detection',
    description: 'Finds unused exports, functions, and variables',
    value: 'dead-code',
    category: 'quality',
    create: () => new DeadCodeAspect(),
  },
  {
    id: 'test-adequacy' as AspectId,
    name: 'Test Adequacy (PR)',
    description: 'Checks if PR changes have adequate test coverage',
    value: 'test-adequacy',
    category: 'quality',
    isPullRequestRelevant: true,
    create: () => new TestAdequacyAspect(),
  },
  {
    id: 'performance-anti-patterns' as AspectId,
    name: 'Performance Anti-Patterns',
    description: 'Detects N+1 queries, memory leaks, slow patterns',
    value: 'performance-anti-patterns',
    category: 'quality',
    isPullRequestRelevant: true,
    create: () => new PerformanceAntiPatternAspect(),
  },
  {
    id: 'async-patterns' as AspectId,
    name: 'Async/Await Anti-Patterns',
    description:
      'Detects common async/await mistakes like await-in-loop, unnecessary async, mixed styles',
    value: 'async-patterns',
    category: 'quality',
    isPullRequestRelevant: true,
    create: () => new AsyncPatternsAspect(),
  },
  {
    id: 'bundle-size' as AspectId,
    name: 'Bundle Size Analysis',
    description:
      'Identifies large dependencies, missing tree-shaking support, and known heavy packages',
    value: 'bundle-size',
    category: 'quality',
    isPullRequestRelevant: true,
    create: () => new BundleSizeAspect(),
  },
  {
    id: 'accessibility' as AspectId,
    name: 'Accessibility (a11y)',
    description:
      'Detects missing alt attributes, clickable non-interactive elements, and other a11y issues',
    value: 'accessibility',
    category: 'quality',
    isPullRequestRelevant: true,
    create: () => new AccessibilityAspect(),
  },
  {
    id: 'readonly-array-spread' as AspectId,
    name: 'ReadonlyArray Spread Detection',
    description: 'Finds ReadonlyArray-to-mutable-Array conversions',
    value: 'readonly-array-spread',
    category: 'typescript',
    create: () => new ReadonlyArraySpreadAspect(),
  },
];

export const getAvailableAspects = (aiService?: unknown): Array<AspectMetadata> => {
  const aspects = [...availableAspects];

  if (aiService) {
    aspects.push(
      {
        id: 'documentation' as AspectId,
        name: 'Documentation (AI)',
        description: 'AI-powered README and documentation quality analysis',
        value: 'documentation',
        category: 'quality' as AuditCategory,
        create: () => new DocumentationAspect(),
      },
      {
        id: 'naming-analysis' as AspectId,
        name: 'Naming Conventions (AI)',
        description: 'AI-powered analysis of naming patterns and consistency',
        value: 'naming-analysis',
        category: 'quality' as AuditCategory,
        isPullRequestRelevant: true,
        create: () => new NamingAnalysisAspect(),
      },
    );
  }

  return aspects;
};
