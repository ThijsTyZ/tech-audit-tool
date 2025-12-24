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
import { CodeCompleteAspect } from '../aspects/quality/CodeCompleteAspect';
import { CommentedCodeAspect } from '../aspects/quality/CommentedCodeAspect';
import { ComplexityAspect } from '../aspects/quality/ComplexityAspect';
import { DocumentationAspect } from '../aspects/quality/DocumentationAspect';
import { NamingAnalysisAspect } from '../aspects/quality/NamingAnalysisAspect';
import { PrettierAspect } from '../aspects/quality/PrettierAspect';
import { StrictEslintAspect } from '../aspects/quality/StrictEslintAspect';
import { TodoCommentsAspect } from '../aspects/quality/TodoCommentsAspect';
import { VariableDeclarationAspect } from '../aspects/quality/VariableDeclarationAspect';
import { HardcodedUrlAspect } from '../aspects/security/HardcodedUrlAspect';
import { SecretsAspect } from '../aspects/security/SecretsAspect';
import { TypeScriptAspect } from '../aspects/typescript/TypeScriptAspect';
import { TypeScriptCastingAspect } from '../aspects/typescript/TypeScriptCastingAspect';
import { TypeScriptOverridesAspect } from '../aspects/typescript/TypeScriptOverridesAspect';
import { TypeScriptTypesAspect } from '../aspects/typescript/TypeScriptTypesAspect';
import { PrimitiveObsessionAspect } from '../aspects/typescript/PrimitiveObsessionAspect';
import { type AuditAspect } from '../types';

const availableAspects: ReadonlyArray<{
  id: string;
  name: string;
  value: string;
  create: () => AuditAspect;
}> = [
  {
    id: 'typescript',
    name: 'TypeScript Configuration',
    value: 'typescript',
    create: () => new TypeScriptAspect(),
  },
  {
    id: 'typescript-overrides',
    name: 'TypeScript Overrides',
    value: 'typescript-overrides',
    create: () => new TypeScriptOverridesAspect(),
  },
  {
    id: 'typescript-casting',
    name: 'TypeScript Casting',
    value: 'typescript-casting',
    create: () => new TypeScriptCastingAspect(),
  },
  {
    id: 'typescript-types',
    name: 'TypeScript Types',
    value: 'typescript-types',
    create: () => new TypeScriptTypesAspect(),
  },
  {
    id: 'primitive-obsession',
    name: 'Primitive Obsession Analysis',
    value: 'primitive-obsession',
    create: () => new PrimitiveObsessionAspect(),
  },
  {
    id: 'variable-declaration',
    name: 'Variable Declaration',
    value: 'variable-declaration',
    create: () => new VariableDeclarationAspect(),
  },
  {
    id: 'eslint',
    name: 'ESLint Configuration',
    value: 'eslint',
    create: () => new EslintAspect(),
  },
  {
    id: 'eslint-overrides',
    name: 'ESLint Overrides',
    value: 'eslint-overrides',
    create: () => new EslintOverridesAspect(),
  },
  {
    id: 'strict-eslint',
    name: 'Strict ESLint Audit',
    value: 'strict-eslint',
    create: () => new StrictEslintAspect(),
  },
  {
    id: 'sonarjs',
    name: 'SonarJS Analysis',
    value: 'sonarjs',
    create: () => new SonarJsAspect(),
  },
  {
    id: 'vue-eslint',
    name: 'Vue ESLint Analysis',
    value: 'vue-eslint',
    create: () => new VueEslintAspect(),
  },
  {
    id: 'react-eslint',
    name: 'React ESLint Analysis',
    value: 'react-eslint',
    create: () => new ReactEslintAspect(),
  },
  {
    id: 'lodash-eslint',
    name: 'Lodash ESLint Analysis',
    value: 'lodash-eslint',
    create: () => new LodashEslintAspect(),
  },
  {
    id: 'code-complete',
    name: 'Code Complete Analysis',
    value: 'code-complete',
    create: () => new CodeCompleteAspect(),
  },
  {
    id: 'prettier',
    name: 'Prettier Configuration',
    value: 'prettier',
    create: () => new PrettierAspect(),
  },
  {
    id: 'dependencies',
    name: 'Dependencies',
    value: 'dependencies',
    create: () => new DependenciesAspect(),
  },
  {
    id: 'architecture-boundaries',
    name: 'Architecture Boundaries',
    value: 'architecture-boundaries',
    create: () => new ArchitectureBoundariesAspect(),
  },
  {
    id: 'git-hooks',
    name: 'Git Hooks',
    value: 'git-hooks',
    create: () => new GitHooksAspect(),
  },
  {
    id: 'complexity',
    name: 'Code Complexity',
    value: 'complexity',
    create: () => new ComplexityAspect(),
  },
  {
    id: 'commented-code',
    name: 'Commented Code',
    value: 'commented-code',
    create: () => new CommentedCodeAspect(),
  },
  {
    id: 'todo-comments',
    name: 'TODO Comments',
    value: 'todo-comments',
    create: () => new TodoCommentsAspect(),
  },
  {
    id: 'test-coverage',
    name: 'Test Coverage',
    value: 'test-coverage',
    create: () => new TestCoverageAspect(),
  },
  {
    id: 'pipeline',
    name: 'CI/CD Pipeline',
    value: 'pipeline',
    create: () => new PipelineAspect(),
  },
  {
    id: 'ai-readiness',
    name: 'AI Readiness',
    value: 'ai-readiness',
    create: () => new AiReadinessAspect(),
  },
  {
    id: 'secrets',
    name: 'Secrets & Security',
    value: 'secrets',
    create: () => new SecretsAspect(),
  },
  {
    id: 'hardcoded-urls',
    name: 'Hardcoded URLs',
    value: 'hardcoded-urls',
    create: () => new HardcodedUrlAspect(),
  },
  {
    id: 'architecture-analysis',
    name: 'Architecture Analysis (AI)',
    value: 'architecture-analysis',
    create: () => new ArchitectureAspect(),
  },
];

export const getAvailableAspects = (
  aiService?: unknown,
): Array<{
  id: string;
  name: string;
  value: string;
  create: () => AuditAspect;
}> => {
  const aspects = [...availableAspects];

  if (aiService) {
    aspects.push({
      id: 'documentation',
      name: 'Documentation (AI)',
      value: 'documentation',
      create: () => new DocumentationAspect(),
    });
    aspects.push({
      id: 'naming-analysis',
      name: 'Naming Conventions (AI)',
      value: 'naming-analysis',
      create: () => new NamingAnalysisAspect(),
    });
  }

  return aspects;
};
