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
import { CircularDependencyAspect } from '../aspects/quality/CircularDependencyAspect';
import { CodeCompleteAspect } from '../aspects/quality/CodeCompleteAspect';
import { CommentedCodeAspect } from '../aspects/quality/CommentedCodeAspect';
import { ComplexityAspect } from '../aspects/quality/ComplexityAspect';
import { DocumentationAspect } from '../aspects/quality/DocumentationAspect';
import { DuplicationAspect } from '../aspects/quality/DuplicationAspect';
import { NamingAnalysisAspect } from '../aspects/quality/NamingAnalysisAspect';
import { PrettierAspect } from '../aspects/quality/PrettierAspect';
import { StrictEslintAspect } from '../aspects/quality/StrictEslintAspect';
import { TodoCommentsAspect } from '../aspects/quality/TodoCommentsAspect';
import { VariableDeclarationAspect } from '../aspects/quality/VariableDeclarationAspect';
import { HardcodedUrlAspect } from '../aspects/security/HardcodedUrlAspect';
import { LicenseAspect } from '../aspects/security/LicenseAspect';
import { NpmAuditAspect } from '../aspects/security/NpmAuditAspect';
import { SecretsAspect } from '../aspects/security/SecretsAspect';
import { PrimitiveObsessionAspect } from '../aspects/typescript/PrimitiveObsessionAspect';
import { TypeScriptAspect } from '../aspects/typescript/TypeScriptAspect';
import { TypeScriptCastingAspect } from '../aspects/typescript/TypeScriptCastingAspect';
import { TypeScriptOverridesAspect } from '../aspects/typescript/TypeScriptOverridesAspect';
import { TypeScriptTypesAspect } from '../aspects/typescript/TypeScriptTypesAspect';
import { type AspectId, type AuditAspect } from '../types';

const availableAspects: ReadonlyArray<{
  id: AspectId;
  name: string;
  value: string;
  isPrRelevant?: boolean;
  create: () => AuditAspect;
}> = [
  {
    id: 'typescript' as AspectId,
    name: 'TypeScript Configuration',
    value: 'typescript',
    create: () => new TypeScriptAspect(),
  },
  {
    id: 'typescript-overrides' as AspectId,
    name: 'TypeScript Overrides',
    value: 'typescript-overrides',
    create: () => new TypeScriptOverridesAspect(),
  },
  {
    id: 'typescript-casting' as AspectId,
    name: 'TypeScript Casting',
    value: 'typescript-casting',
    create: () => new TypeScriptCastingAspect(),
  },
  {
    id: 'typescript-types' as AspectId,
    name: 'TypeScript Types',
    value: 'typescript-types',
    create: () => new TypeScriptTypesAspect(),
  },
  {
    id: 'primitive-obsession' as AspectId,
    name: 'Primitive Obsession Analysis',
    value: 'primitive-obsession',
    create: () => new PrimitiveObsessionAspect(),
  },
  {
    id: 'variable-declaration' as AspectId,
    name: 'Variable Declaration',
    value: 'variable-declaration',
    create: () => new VariableDeclarationAspect(),
  },
  {
    id: 'eslint' as AspectId,
    name: 'ESLint Configuration',
    value: 'eslint',
    isPrRelevant: true,
    create: () => new EslintAspect(),
  },
  {
    id: 'eslint-overrides' as AspectId,
    name: 'ESLint Overrides',
    value: 'eslint-overrides',
    isPrRelevant: true,
    create: () => new EslintOverridesAspect(),
  },
  {
    id: 'strict-eslint' as AspectId,
    name: 'Strict ESLint Audit',
    value: 'strict-eslint',
    isPrRelevant: true,
    create: () => new StrictEslintAspect(),
  },
  {
    id: 'sonarjs' as AspectId,
    name: 'SonarJS Analysis',
    value: 'sonarjs',
    isPrRelevant: true,
    create: () => new SonarJsAspect(),
  },
  {
    id: 'vue-eslint' as AspectId,
    name: 'Vue ESLint Analysis',
    value: 'vue-eslint',
    isPrRelevant: true,
    create: () => new VueEslintAspect(),
  },
  {
    id: 'react-eslint' as AspectId,
    name: 'React ESLint Analysis',
    value: 'react-eslint',
    isPrRelevant: true,
    create: () => new ReactEslintAspect(),
  },
  {
    id: 'lodash-eslint' as AspectId,
    name: 'Lodash ESLint Analysis',
    value: 'lodash-eslint',
    isPrRelevant: true,
    create: () => new LodashEslintAspect(),
  },
  {
    id: 'code-complete' as AspectId,
    name: 'Code Complete Analysis',
    value: 'code-complete',
    create: () => new CodeCompleteAspect(),
  },
  {
    id: 'prettier' as AspectId,
    name: 'Prettier Configuration',
    value: 'prettier',
    create: () => new PrettierAspect(),
  },
  {
    id: 'dependencies' as AspectId,
    name: 'Dependencies',
    value: 'dependencies',
    isPrRelevant: true,
    create: () => new DependenciesAspect(),
  },
  {
    id: 'architecture-boundaries' as AspectId,
    name: 'Architecture Boundaries',
    value: 'architecture-boundaries',
    create: () => new ArchitectureBoundariesAspect(),
  },
  {
    id: 'git-hooks' as AspectId,
    name: 'Git Hooks',
    value: 'git-hooks',
    create: () => new GitHooksAspect(),
  },
  {
    id: 'complexity' as AspectId,
    name: 'Code Complexity',
    value: 'complexity',
    create: () => new ComplexityAspect(),
  },
  {
    id: 'commented-code' as AspectId,
    name: 'Commented Code',
    value: 'commented-code',
    create: () => new CommentedCodeAspect(),
  },
  {
    id: 'todo-comments' as AspectId,
    name: 'TODO Comments',
    value: 'todo-comments',
    create: () => new TodoCommentsAspect(),
  },
  {
    id: 'test-coverage' as AspectId,
    name: 'Test Coverage',
    value: 'test-coverage',
    create: () => new TestCoverageAspect(),
  },
  {
    id: 'pipeline' as AspectId,
    name: 'CI/CD Pipeline',
    value: 'pipeline',
    create: () => new PipelineAspect(),
  },
  {
    id: 'ai-readiness' as AspectId,
    name: 'AI Readiness',
    value: 'ai-readiness',
    create: () => new AiReadinessAspect(),
  },
  {
    id: 'secrets' as AspectId,
    name: 'Secrets & Security',
    value: 'secrets',
    isPrRelevant: true,
    create: () => new SecretsAspect(),
  },
  {
    id: 'hardcoded-urls' as AspectId,
    name: 'Hardcoded URLs',
    value: 'hardcoded-urls',
    create: () => new HardcodedUrlAspect(),
  },
  {
    id: 'npm-audit' as AspectId,
    name: 'NPM Security Audit',
    value: 'npm-audit',
    isPrRelevant: true,
    create: () => new NpmAuditAspect(),
  },
  {
    id: 'license-check' as AspectId,
    name: 'License Compliance Check',
    value: 'license-check',
    isPrRelevant: true,
    create: () => new LicenseAspect(),
  },
  {
    id: 'architecture-analysis' as AspectId,
    name: 'Architecture Analysis (AI)',
    value: 'architecture-analysis',
    isPrRelevant: true,
    create: () => new ArchitectureAspect(),
  },
  {
    id: 'circular-dependency' as AspectId,
    name: 'Circular Dependency Check',
    value: 'circular-dependency',
    create: () => new CircularDependencyAspect(),
  },
  {
    id: 'duplication' as AspectId,
    name: 'Code Duplication Check',
    value: 'duplication',
    create: () => new DuplicationAspect(),
  },
];

export const getAvailableAspects = (
  aiService?: unknown,
): Array<{
  id: AspectId;
  name: string;
  value: string;
  isPrRelevant?: boolean;
  create: () => AuditAspect;
}> => {
  const aspects = [...availableAspects];

  if (aiService) {
    aspects.push(
      {
        id: 'documentation' as AspectId,
        name: 'Documentation (AI)',
        value: 'documentation',
        create: () => new DocumentationAspect(),
      },
      {
        id: 'naming-analysis' as AspectId,
        name: 'Naming Conventions (AI)',
        value: 'naming-analysis',
        isPrRelevant: true,
        create: () => new NamingAnalysisAspect(),
      },
    );
  }

  return aspects;
};
