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
import { AiReadinessAspect } from '../aspects/quality/AiReadinessAspect';
import { AsyncPatternsAspect } from '../aspects/quality/AsyncPatternsAspect';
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

const availableAspects: ReadonlyArray<{
  id: AspectId;
  name: string;
  value: string;
  category: AuditCategory;
  isPullRequestRelevant?: boolean;
  create: () => AuditAspect;
}> = [
  {
    id: 'typescript' as AspectId,
    name: 'TypeScript Configuration',
    value: 'typescript',
    category: 'typescript',
    create: () => new TypeScriptAspect(),
  },
  {
    id: 'typescript-overrides' as AspectId,
    name: 'TypeScript Overrides',
    value: 'typescript-overrides',
    category: 'typescript',
    create: () => new TypeScriptOverridesAspect(),
  },
  {
    id: 'typescript-casting' as AspectId,
    name: 'TypeScript Casting',
    value: 'typescript-casting',
    category: 'typescript',
    create: () => new TypeScriptCastingAspect(),
  },
  {
    id: 'typescript-types' as AspectId,
    name: 'TypeScript Types',
    value: 'typescript-types',
    category: 'typescript',
    create: () => new TypeScriptTypesAspect(),
  },
  {
    id: 'primitive-obsession' as AspectId,
    name: 'Primitive Obsession Analysis',
    value: 'primitive-obsession',
    category: 'typescript',
    create: () => new PrimitiveObsessionAspect(),
  },
  {
    id: 'error-handling' as AspectId,
    name: 'Error Handling Patterns',
    value: 'error-handling',
    category: 'quality',
    isPullRequestRelevant: true,
    create: () => new ErrorHandlingAspect(),
  },
  {
    id: 'variable-declaration' as AspectId,
    name: 'Variable Declaration',
    value: 'variable-declaration',
    category: 'quality',
    create: () => new VariableDeclarationAspect(),
  },
  {
    id: 'eslint' as AspectId,
    name: 'ESLint Configuration',
    value: 'eslint',
    category: 'eslint',
    isPullRequestRelevant: true,
    create: () => new EslintAspect(),
  },
  {
    id: 'eslint-overrides' as AspectId,
    name: 'ESLint Overrides',
    value: 'eslint-overrides',
    category: 'eslint',
    isPullRequestRelevant: true,
    create: () => new EslintOverridesAspect(),
  },
  {
    id: 'strict-eslint' as AspectId,
    name: 'Strict ESLint Audit',
    value: 'strict-eslint',
    category: 'eslint',
    isPullRequestRelevant: true,
    create: () => new StrictEslintAspect(),
  },
  {
    id: 'sonarjs' as AspectId,
    name: 'SonarJS Analysis',
    value: 'sonarjs',
    category: 'eslint',
    isPullRequestRelevant: true,
    create: () => new SonarJsAspect(),
  },
  {
    id: 'vue-eslint' as AspectId,
    name: 'Vue ESLint Analysis',
    value: 'vue-eslint',
    category: 'eslint',
    isPullRequestRelevant: true,
    create: () => new VueEslintAspect(),
  },
  {
    id: 'react-eslint' as AspectId,
    name: 'React ESLint Analysis',
    value: 'react-eslint',
    category: 'eslint',
    isPullRequestRelevant: true,
    create: () => new ReactEslintAspect(),
  },
  {
    id: 'lodash-eslint' as AspectId,
    name: 'Lodash ESLint Analysis',
    value: 'lodash-eslint',
    category: 'eslint',
    isPullRequestRelevant: true,
    create: () => new LodashEslintAspect(),
  },
  {
    id: 'code-complete' as AspectId,
    name: 'Code Complete Analysis',
    value: 'code-complete',
    category: 'quality',
    create: () => new CodeCompleteAspect(),
  },
  {
    id: 'prettier' as AspectId,
    name: 'Prettier Configuration',
    value: 'prettier',
    category: 'quality',
    create: () => new PrettierAspect(),
  },
  {
    id: 'dependencies' as AspectId,
    name: 'Dependencies',
    value: 'dependencies',
    category: 'architecture',
    isPullRequestRelevant: true,
    create: () => new DependenciesAspect(),
  },
  {
    id: 'architecture-boundaries' as AspectId,
    name: 'Architecture Boundaries',
    value: 'architecture-boundaries',
    category: 'architecture',
    create: () => new ArchitectureBoundariesAspect(),
  },
  {
    id: 'git-hooks' as AspectId,
    name: 'Git Hooks',
    value: 'git-hooks',
    category: 'process',
    create: () => new GitHooksAspect(),
  },
  {
    id: 'complexity' as AspectId,
    name: 'Code Complexity',
    value: 'complexity',
    category: 'quality',
    create: () => new ComplexityAspect(),
  },
  {
    id: 'commented-code' as AspectId,
    name: 'Commented Code',
    value: 'commented-code',
    category: 'quality',
    create: () => new CommentedCodeAspect(),
  },
  {
    id: 'todo-comments' as AspectId,
    name: 'TODO Comments',
    value: 'todo-comments',
    category: 'quality',
    create: () => new TodoCommentsAspect(),
  },
  {
    id: 'test-coverage' as AspectId,
    name: 'Test Coverage',
    value: 'test-coverage',
    category: 'process',
    create: () => new TestCoverageAspect(),
  },
  {
    id: 'pipeline' as AspectId,
    name: 'CI/CD Pipeline',
    value: 'pipeline',
    category: 'process',
    create: () => new PipelineAspect(),
  },
  {
    id: 'ai-readiness' as AspectId,
    name: 'AI Readiness',
    value: 'ai-readiness',
    category: 'quality',
    create: () => new AiReadinessAspect(),
  },
  {
    id: 'code-security' as AspectId,
    name: 'Code Security Patterns',
    value: 'code-security',
    category: 'security',
    isPullRequestRelevant: true,
    create: () => new CodeSecurityAspect(),
  },
  {
    id: 'secrets' as AspectId,
    name: 'Secrets & Security',
    value: 'secrets',
    category: 'security',
    isPullRequestRelevant: true,
    create: () => new SecretsAspect(),
  },
  {
    id: 'hardcoded-urls' as AspectId,
    name: 'Hardcoded URLs',
    value: 'hardcoded-urls',
    category: 'security',
    create: () => new HardcodedUrlAspect(),
  },
  {
    id: 'npm-audit' as AspectId,
    name: 'NPM Security Audit',
    value: 'npm-audit',
    category: 'security',
    isPullRequestRelevant: true,
    create: () => new NpmAuditAspect(),
  },
  {
    id: 'license-check' as AspectId,
    name: 'License Compliance Check',
    value: 'license-check',
    category: 'security',
    isPullRequestRelevant: true,
    create: () => new LicenseAspect(),
  },
  {
    id: 'architecture-analysis' as AspectId,
    name: 'Architecture Analysis (AI)',
    value: 'architecture-analysis',
    category: 'architecture',
    isPullRequestRelevant: true,
    create: () => new ArchitectureAspect(),
  },
  {
    id: 'circular-dependency' as AspectId,
    name: 'Circular Dependency Check',
    value: 'circular-dependency',
    category: 'quality',
    create: () => new CircularDependencyAspect(),
  },
  {
    id: 'duplication' as AspectId,
    name: 'Code Duplication Check',
    value: 'duplication',
    category: 'quality',
    create: () => new DuplicationAspect(),
  },
  {
    id: 'consistency' as AspectId,
    name: 'Cross-file Consistency',
    value: 'consistency',
    category: 'quality',
    create: () => new ConsistencyAspect(),
  },
  {
    id: 'dry-analysis' as AspectId,
    name: 'DRY Analysis',
    value: 'dry-analysis',
    category: 'quality',
    create: () => new DryAnalysisAspect(),
  },
  {
    id: 'dead-code' as AspectId,
    name: 'Dead Code Detection',
    value: 'dead-code',
    category: 'quality',
    create: () => new DeadCodeAspect(),
  },
  {
    id: 'test-adequacy' as AspectId,
    name: 'Test Adequacy (PR)',
    value: 'test-adequacy',
    category: 'quality',
    isPullRequestRelevant: true,
    create: () => new TestAdequacyAspect(),
  },
  {
    id: 'performance-anti-patterns' as AspectId,
    name: 'Performance Anti-Patterns',
    value: 'performance-anti-patterns',
    category: 'quality',
    isPullRequestRelevant: true,
    create: () => new PerformanceAntiPatternAspect(),
  },
  {
    id: 'async-patterns' as AspectId,
    name: 'Async/Await Anti-Patterns',
    value: 'async-patterns',
    category: 'quality',
    isPullRequestRelevant: true,
    create: () => new AsyncPatternsAspect(),
  },
  {
    id: 'readonly-array-spread' as AspectId,
    name: 'ReadonlyArray Spread Detection',
    value: 'readonly-array-spread',
    category: 'typescript',
    create: () => new ReadonlyArraySpreadAspect(),
  },
];

export const getAvailableAspects = (
  aiService?: unknown,
): Array<{
  id: AspectId;
  name: string;
  value: string;
  category: AuditCategory;
  isPullRequestRelevant?: boolean;
  create: () => AuditAspect;
}> => {
  const aspects = [...availableAspects];

  if (aiService) {
    aspects.push(
      {
        id: 'documentation' as AspectId,
        name: 'Documentation (AI)',
        value: 'documentation',
        category: 'quality' as AuditCategory,
        create: () => new DocumentationAspect(),
      },
      {
        id: 'naming-analysis' as AspectId,
        name: 'Naming Conventions (AI)',
        value: 'naming-analysis',
        category: 'quality' as AuditCategory,
        isPullRequestRelevant: true,
        create: () => new NamingAnalysisAspect(),
      },
    );
  }

  return aspects;
};
