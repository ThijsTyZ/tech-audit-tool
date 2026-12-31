import { ApiContractValidationAspect } from '../aspects/architecture/ApiContractValidationAspect';
import { ArchitectureAspect } from '../aspects/architecture/ArchitectureAspect';
import { ArchitectureBoundariesAspect } from '../aspects/architecture/ArchitectureBoundariesAspect';
import { ConcernSeparationAspect } from '../aspects/architecture/ConcernSeparationAspect';
import { CustomRulesAspect } from '../aspects/architecture/CustomRulesAspect';
import { DependenciesAspect } from '../aspects/architecture/DependenciesAspect';
import { DependencyFreshnessAspect } from '../aspects/architecture/DependencyFreshnessAspect';
import { DependencyHygieneAspect } from '../aspects/architecture/DependencyHygieneAspect';
import { SqlMigrationQualityAspect } from '../aspects/architecture/SqlMigrationQualityAspect';
import { ContainerIacQualityAspect } from '../aspects/devops/ContainerIacQualityAspect';
import { CostRiskAspect } from '../aspects/devops/CostRiskAspect';
import { ErrorMonitoringAspect } from '../aspects/devops/ErrorMonitoringAspect';
import { InfrastructureAspect } from '../aspects/devops/InfrastructureAspect';
import { WebVitalsAspect } from '../aspects/devops/WebVitalsAspect';
import { EslintAspect } from '../aspects/eslint/EslintAspect';
import { EslintOverridesAspect } from '../aspects/eslint/EslintOverridesAspect';
import { LodashEslintAspect } from '../aspects/eslint/LodashEslintAspect';
import { ReactEslintAspect } from '../aspects/eslint/ReactEslintAspect';
import { SonarJsAspect } from '../aspects/eslint/SonarJsAspect';
import { VueEslintAspect } from '../aspects/eslint/VueEslintAspect';
import { ComplianceAspect } from '../aspects/privacy/ComplianceAspect';
import { DataFlowAspect } from '../aspects/privacy/DataFlowAspect';
import { PrivacyPatternsAspect } from '../aspects/privacy/PrivacyPatternsAspect';
import { BranchHygieneAspect } from '../aspects/process/BranchHygieneAspect';
import { CommitMessageQualityAspect } from '../aspects/process/CommitMessageQualityAspect';
import { GateConfigChangesAspect } from '../aspects/process/GateConfigChangesAspect';
import { GeneratedFileEditsAspect } from '../aspects/process/GeneratedFileEditsAspect';
import { GitHooksAspect } from '../aspects/process/GitHooksAspect';
import { PipelineAspect } from '../aspects/process/PipelineAspect';
import { PrDescriptionAspect } from '../aspects/process/PrDescriptionAspect';
import { PrSizeAspect } from '../aspects/process/PrSizeAspect';
import { TestCoverageAspect } from '../aspects/process/TestCoverageAspect';
import { AccessibilityAspect } from '../aspects/quality/AccessibilityAspect';
import { AiReadinessAspect } from '../aspects/quality/AiReadinessAspect';
import { AngularPatternsAspect } from '../aspects/quality/AngularPatternsAspect';
import { AsyncPatternsAspect } from '../aspects/quality/AsyncPatternsAspect';
import { AxeAccessibilityAspect } from '../aspects/quality/AxeAccessibilityAspect';
import { BundleBudgetAspect } from '../aspects/quality/BundleBudgetAspect';
import { BundleSizeAspect } from '../aspects/quality/BundleSizeAspect';
import { CircularDependencyAspect } from '../aspects/quality/CircularDependencyAspect';
import { CodeCompleteAspect } from '../aspects/quality/CodeCompleteAspect';
import { CommentedCodeAspect } from '../aspects/quality/CommentedCodeAspect';
import { ComplexityAspect } from '../aspects/quality/ComplexityAspect';
import { ComponentApiDesignQualityAspect } from '../aspects/quality/ComponentApiDesignQualityAspect';
import { ConsistencyAspect } from '../aspects/quality/ConsistencyAspect';
import { CssStylingQualityAspect } from '../aspects/quality/CssStylingQualityAspect';
import { DeadCodeAspect } from '../aspects/quality/DeadCodeAspect';
import { DocumentationAspect } from '../aspects/quality/DocumentationAspect';
import { DryAnalysisAspect } from '../aspects/quality/DryAnalysisAspect';
import { DuplicationAspect } from '../aspects/quality/DuplicationAspect';
import { ErrorHandlingAspect } from '../aspects/quality/ErrorHandlingAspect';
import { FeatureFlagHygieneAspect } from '../aspects/quality/FeatureFlagHygieneAspect';
import { I18nReadinessAspect } from '../aspects/quality/I18nReadinessAspect';
import { ImageOptimizationAspect } from '../aspects/quality/ImageOptimizationAspect';
import { LocalePitfallsAspect } from '../aspects/quality/LocalePitfallsAspect';
import { MagicValuesAspect } from '../aspects/quality/MagicValuesAspect';
import { MutationTestingAspect } from '../aspects/quality/MutationTestingAspect';
import { NamingAnalysisAspect } from '../aspects/quality/NamingAnalysisAspect';
import { NextjsPatternsAspect } from '../aspects/quality/NextjsPatternsAspect';
import { OnboardingReadinessAspect } from '../aspects/quality/OnboardingReadinessAspect';
import { OrmAntiPatternsAspect } from '../aspects/quality/OrmAntiPatternsAspect';
import { PerformanceAntiPatternAspect } from '../aspects/quality/PerformanceAntiPatternAspect';
import { PrettierAspect } from '../aspects/quality/PrettierAspect';
import { RenderPerformanceAspect } from '../aspects/quality/RenderPerformanceAspect';
import { ResilienceAspect } from '../aspects/quality/ResilienceAspect';
import { ResourceEfficiencyAspect } from '../aspects/quality/ResourceEfficiencyAspect';
import { RiskHotspotAspect } from '../aspects/quality/RiskHotspotAspect';
import { ScalabilityAspect } from '../aspects/quality/ScalabilityAspect';
import { SeoMetadataAspect } from '../aspects/quality/SeoMetadataAspect';
import { StrictEslintAspect } from '../aspects/quality/StrictEslintAspect';
import { StructuredLoggingQualityAspect } from '../aspects/quality/StructuredLoggingQualityAspect';
import { SveltePatternsAspect } from '../aspects/quality/SveltePatternsAspect';
import { TestAdequacyAspect } from '../aspects/quality/TestAdequacyAspect';
import { TestQualityAspect } from '../aspects/quality/TestQualityAspect';
import { TodoCommentsAspect } from '../aspects/quality/TodoCommentsAspect';
import { VariableDeclarationAspect } from '../aspects/quality/VariableDeclarationAspect';
import { ActionsSecurityAspect } from '../aspects/security/ActionsSecurityAspect';
import { AuthSecurityAspect } from '../aspects/security/AuthSecurityAspect';
import { CodeSecurityAspect } from '../aspects/security/CodeSecurityAspect';
import { HardcodedUrlAspect } from '../aspects/security/HardcodedUrlAspect';
import { InputValidationAspect } from '../aspects/security/InputValidationAspect';
import { LicenseAspect } from '../aspects/security/LicenseAspect';
import { LockfileIntegrityAspect } from '../aspects/security/LockfileIntegrityAspect';
import { NpmAuditAspect } from '../aspects/security/NpmAuditAspect';
import { PromptInjectionAspect } from '../aspects/security/PromptInjectionAspect';
import { SbomAspect } from '../aspects/security/SbomAspect';
import { SecretsAspect } from '../aspects/security/SecretsAspect';
import { SecurityHeadersAspect } from '../aspects/security/SecurityHeadersAspect';
import { TransitiveVulnerabilityAspect } from '../aspects/security/TransitiveVulnerabilityAspect';
import { PrimitiveObsessionAspect } from '../aspects/typescript/PrimitiveObsessionAspect';
import { ReadonlyArraySpreadAspect } from '../aspects/typescript/ReadonlyArraySpreadAspect';
import { TypeScriptAspect } from '../aspects/typescript/TypeScriptAspect';
import { TypeScriptCastingAspect } from '../aspects/typescript/TypeScriptCastingAspect';
import { TypeScriptOverridesAspect } from '../aspects/typescript/TypeScriptOverridesAspect';
import { TypeScriptTypesAspect } from '../aspects/typescript/TypeScriptTypesAspect';
import { AiCodePatternsAspect } from '../aspects/vibecheck/AiCodePatternsAspect';
import { AiCodeQualityAspect } from '../aspects/vibecheck/AiCodeQualityAspect';
import { type ProjectProfile } from '../core/ProjectProfileDetector';
import { type AspectId, type AuditAspect, type AuditCategory } from '../types';

export interface AspectMetadata {
  readonly id: AspectId;
  readonly name: string;
  readonly description: string;
  readonly value: string;
  readonly category: AuditCategory;
  readonly isPullRequestRelevant?: boolean;
  readonly isLocalToolingRequired?: boolean;
  readonly relevance?: (profile: ProjectProfile) => boolean;
  readonly isDockerRequired?: boolean;
  /**
   * Runs code from the audited checkout on the host, outside a Docker sandbox: the project's
   * ESLint configuration and plugins, its TypeScript compiler, a yarn release it pins, the
   * JavaScript configuration files depcheck loads. Skipped
   * for fork PRs unless `--allow-fork-tooling`.
   */
  readonly isProjectCodeExecutedOnHost?: boolean;
  readonly create: () => AuditAspect;
}

const availableAspects: ReadonlyArray<AspectMetadata> = [
  {
    id: 'typescript' as AspectId,
    name: 'TypeScript Configuration',
    description: 'Checks tsconfig.json strictness and compiler options',
    value: 'typescript',
    category: 'typescript',
    relevance: (profile) => profile.hasTypeScript,
    isProjectCodeExecutedOnHost: true,
    create: () => new TypeScriptAspect(),
  },
  {
    id: 'typescript-overrides' as AspectId,
    name: 'TypeScript Overrides',
    description: 'Detects tsconfig overrides that weaken strict settings',
    value: 'typescript-overrides',
    category: 'typescript',
    relevance: (profile) => profile.hasTypeScript,
    create: () => new TypeScriptOverridesAspect(),
  },
  {
    id: 'typescript-casting' as AspectId,
    name: 'TypeScript Casting',
    description: 'Finds type assertions (as X) and non-null assertions (!)',
    value: 'typescript-casting',
    category: 'typescript',
    relevance: (profile) => profile.hasTypeScript,
    create: () => new TypeScriptCastingAspect(),
  },
  {
    id: 'typescript-types' as AspectId,
    name: 'TypeScript Types',
    description: 'Analyzes type coverage and any/unknown usage',
    value: 'typescript-types',
    category: 'typescript',
    relevance: (profile) => profile.hasTypeScript,
    create: () => new TypeScriptTypesAspect(),
  },
  {
    id: 'primitive-obsession' as AspectId,
    name: 'Primitive Obsession Analysis',
    description: 'Detects primitive types used where branded types fit',
    value: 'primitive-obsession',
    category: 'typescript',
    relevance: (profile) => profile.hasTypeScript,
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
    isLocalToolingRequired: true,
    isProjectCodeExecutedOnHost: true,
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
    isDockerRequired: true,
    isLocalToolingRequired: true,
    create: () => new StrictEslintAspect(),
  },
  {
    id: 'sonarjs' as AspectId,
    name: 'SonarJS Analysis',
    description: 'Bug detection and cognitive complexity (Docker)',
    value: 'sonarjs',
    category: 'eslint',
    isPullRequestRelevant: true,
    isDockerRequired: true,
    isLocalToolingRequired: true,
    create: () => new SonarJsAspect(),
  },
  {
    id: 'vue-eslint' as AspectId,
    name: 'Vue ESLint Analysis',
    description: 'Vue-specific linting rules via Docker',
    value: 'vue-eslint',
    category: 'eslint',
    isPullRequestRelevant: true,
    isLocalToolingRequired: true,
    isDockerRequired: true,
    relevance: (profile) => profile.hasVue,
    create: () => new VueEslintAspect(),
  },
  {
    id: 'react-eslint' as AspectId,
    name: 'React ESLint Analysis',
    description: 'React-specific linting rules via Docker',
    value: 'react-eslint',
    category: 'eslint',
    isPullRequestRelevant: true,
    isLocalToolingRequired: true,
    isDockerRequired: true,
    relevance: (profile) => profile.hasReact,
    create: () => new ReactEslintAspect(),
  },
  {
    id: 'lodash-eslint' as AspectId,
    name: 'Lodash ESLint Analysis',
    description: 'Detects inefficient Lodash usage patterns via Docker',
    value: 'lodash-eslint',
    category: 'eslint',
    isPullRequestRelevant: true,
    isDockerRequired: true,
    relevance: (profile) => profile.hasLodash,
    create: () => new LodashEslintAspect(),
  },
  {
    id: 'code-complete' as AspectId,
    name: 'Code Complete Analysis',
    description: 'Checks for TODOs, stubs, and incomplete implementations',
    value: 'code-complete',
    category: 'quality',
    isDockerRequired: true,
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
    isLocalToolingRequired: true,
    create: () => new DependenciesAspect(),
  },
  {
    id: 'dependency-hygiene' as AspectId,
    name: 'Dependency Hygiene',
    description: 'Detects unused dependencies (depcheck) and duplicate resolved package versions',
    value: 'dependency-hygiene',
    category: 'architecture',
    isPullRequestRelevant: true,
    isProjectCodeExecutedOnHost: true,
    create: () => new DependencyHygieneAspect(),
  },
  {
    id: 'dependency-freshness' as AspectId,
    name: 'Dependency Freshness (libyear)',
    description:
      'Measures libyear and major versions behind per direct dependency from npm registry release dates; scored on total libyears',
    value: 'dependency-freshness',
    category: 'architecture',
    create: () => new DependencyFreshnessAspect(),
  },
  {
    id: 'architecture-boundaries' as AspectId,
    name: 'Architecture Boundaries',
    description: 'Checks module boundaries and import restrictions',
    value: 'architecture-boundaries',
    category: 'architecture',
    isDockerRequired: true,
    create: () => new ArchitectureBoundariesAspect(),
  },
  {
    id: 'sql-migration-quality' as AspectId,
    name: 'SQL / Migration Quality',
    description:
      'Flags destructive migrations without a rollback path, foreign keys missing an index, SELECT * queries, and multi-statement writes without a transaction',
    value: 'sql-migration-quality',
    category: 'architecture',
    isPullRequestRelevant: true,
    create: () => new SqlMigrationQualityAspect(),
  },
  {
    id: 'api-contract-validation' as AspectId,
    name: 'API Contract Validation',
    description:
      'Validates OpenAPI/Swagger and GraphQL schema contracts, cross-checks them against implemented routes/resolvers, and flags breaking schema changes in PR mode',
    value: 'api-contract-validation',
    category: 'architecture',
    isPullRequestRelevant: true,
    relevance: (profile) => profile.hasServer,
    create: () => new ApiContractValidationAspect(),
  },
  {
    id: 'custom-rules' as AspectId,
    name: 'Custom Rules',
    description:
      'Checks the declarative rules in the customRules config: forbidden imports, forbidden patterns, required files and file-length limits',
    value: 'custom-rules',
    category: 'architecture',
    isPullRequestRelevant: true,
    create: () => new CustomRulesAspect(),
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
    isDockerRequired: true,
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
    id: 'pr-description' as AspectId,
    name: 'PR Title & Description (AI)',
    description: 'Checks if the PR title and description are descriptive and match the changes',
    value: 'pr-description',
    category: 'process',
    isPullRequestRelevant: true,
    create: () => new PrDescriptionAspect(),
  },
  {
    id: 'generated-file-edits' as AspectId,
    name: 'Generated File Edit Detection',
    description: 'Flags manual edits to generated files and tracked build output',
    value: 'generated-file-edits',
    category: 'process',
    isPullRequestRelevant: true,
    create: () => new GeneratedFileEditsAspect(),
  },
  {
    id: 'gate-config-changes' as AspectId,
    name: 'Gate Configuration Changes',
    description:
      'Flags PRs that change .techauditrc.json, the baseline, the false-positive file or local plugins',
    value: 'gate-config-changes',
    category: 'process',
    isPullRequestRelevant: true,
    create: () => new GateConfigChangesAspect(),
  },
  {
    id: 'pr-size' as AspectId,
    name: 'PR Size & Complexity',
    description: 'Assesses the size/complexity of PR changes, weighted per file type',
    value: 'pr-size',
    category: 'process',
    isPullRequestRelevant: true,
    create: () => new PrSizeAspect(),
  },
  {
    id: 'branch-hygiene' as AspectId,
    name: 'PR & Branch Hygiene',
    description:
      'Flags PRs spanning unrelated domains, mixing refactor with new functionality, or lacking a linked issue',
    value: 'branch-hygiene',
    category: 'process',
    isPullRequestRelevant: true,
    create: () => new BranchHygieneAspect(),
  },
  {
    id: 'commit-message-quality' as AspectId,
    name: 'Commit Message Quality',
    description:
      'Checks commits for Conventional Commits format and non-descriptive messages; judges meaningfulness against the diff with AI when available',
    value: 'commit-message-quality',
    category: 'process',
    isPullRequestRelevant: true,
    create: () => new CommitMessageQualityAspect(),
  },
  {
    id: 'onboarding-readiness' as AspectId,
    name: 'Onboarding Readiness',
    description:
      'Scores newcomer onboarding readiness across five factors: JSDoc/TSDoc coverage of the public API, Architecture Decision Records, setup/run instructions (AI-judged when available), test runnability, and knowledge distribution (git-derived bus factor and single-owner areas)',
    value: 'onboarding-readiness',
    category: 'quality',
    create: () => new OnboardingReadinessAspect(),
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
    id: 'prompt-injection' as AspectId,
    name: 'Prompt Injection Canary',
    description:
      'Flags text that tries to instruct an AI reviewer (PR description, commits, changed lines, docs)',
    value: 'prompt-injection',
    category: 'security',
    isPullRequestRelevant: true,
    create: () => new PromptInjectionAspect(),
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
    isLocalToolingRequired: true,
    isProjectCodeExecutedOnHost: true,
    create: () => new NpmAuditAspect(),
  },
  {
    id: 'lockfile-integrity' as AspectId,
    name: 'Lockfile Integrity & Dependency Pinning',
    description: 'Verifies lockfile presence/sync and flags loose version ranges',
    value: 'lockfile-integrity',
    category: 'security',
    isPullRequestRelevant: true,
    create: () => new LockfileIntegrityAspect(),
  },
  {
    id: 'actions-security' as AspectId,
    name: 'GitHub Actions Security',
    description:
      'Flags GitHub Actions supply-chain and injection risks: actions not pinned to a commit SHA, privileged workflows that check out pull request code, broad token permissions, script injection and leaked secrets',
    value: 'actions-security',
    category: 'security',
    isPullRequestRelevant: true,
    relevance: (profile) => profile.hasCiPipeline,
    create: () => new ActionsSecurityAspect(),
  },
  {
    id: 'security-headers' as AspectId,
    name: 'Security Headers & CSP',
    description:
      'Checks the security headers configured in next.config, vercel.json, netlify.toml, _headers, nginx and helmet: missing CSP, HSTS, X-Frame-Options or Referrer-Policy, and weak CSP (unsafe-inline, unsafe-eval, wildcard sources)',
    value: 'security-headers',
    category: 'security',
    isPullRequestRelevant: true,
    // No relevance gate: a static site with only _headers, vercel.json or nginx config has no
    // detected framework, and the aspect reports clean when it finds no header source.
    create: () => new SecurityHeadersAspect(),
  },
  {
    id: 'license-check' as AspectId,
    name: 'License Compliance Check',
    description: 'Checks dependency licenses for compliance risks',
    value: 'license-check',
    category: 'security',
    isPullRequestRelevant: true,
    isLocalToolingRequired: true,
    create: () => new LicenseAspect(),
  },
  {
    id: 'transitive-vulnerability-depth' as AspectId,
    name: 'Transitive Vulnerability & Supply-Chain Depth',
    description:
      'Flags unusually deep/wide transitive dependency chains, single-maintainer or stale dependencies, and dependency names that closely resemble a well-known package (typosquat heuristic)',
    value: 'transitive-vulnerability-depth',
    category: 'security',
    isPullRequestRelevant: true,
    create: () => new TransitiveVulnerabilityAspect(),
  },
  {
    id: 'sbom' as AspectId,
    name: 'Software Bill of Materials (CycloneDX)',
    description:
      'Generates a CycloneDX SBOM of every lockfile-resolved dependency and reports components without a declared license',
    value: 'sbom',
    category: 'security',
    isPullRequestRelevant: true,
    create: () => new SbomAspect(),
  },
  {
    id: 'bundle-budget' as AspectId,
    name: 'Bundle Budget Enforcement',
    description:
      'Enforces per-route/chunk size budgets against the build output and fails on size regressions versus a recorded baseline',
    value: 'bundle-budget',
    category: 'quality',
    isPullRequestRelevant: true,
    relevance: (profile) => profile.hasUi,
    create: () => new BundleBudgetAspect(),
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
    id: 'test-quality' as AspectId,
    name: 'Test Quality',
    description:
      'Detects test smells: skipped/focused tests, missing or trivial assertions, snapshot rot, and flakiness signals',
    value: 'test-quality',
    category: 'quality',
    isPullRequestRelevant: true,
    relevance: (profile) => profile.hasTestingSetup,
    create: () => new TestQualityAspect(),
  },
  {
    id: 'mutation-testing' as AspectId,
    name: 'Mutation Testing (Stryker)',
    description:
      'Runs Stryker mutation testing via Docker (Jest/Vitest projects) and scores how many mutants the test suite kills, surfacing surviving-mutant hotspots',
    value: 'mutation-testing',
    category: 'quality',
    isDockerRequired: true,
    isLocalToolingRequired: true,
    relevance: (profile) => profile.hasTestingSetup,
    create: () => new MutationTestingAspect(),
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
    id: 'orm-anti-patterns' as AspectId,
    name: 'ORM Anti-Patterns',
    description:
      'Flags N+1 queries and lazy relation access inside loops, and full-entity fetches without field scoping (Prisma/TypeORM/Sequelize)',
    value: 'orm-anti-patterns',
    category: 'quality',
    isPullRequestRelevant: true,
    create: () => new OrmAntiPatternsAspect(),
  },
  {
    id: 'feature-flag-hygiene' as AspectId,
    name: 'Feature-Flag Hygiene',
    description:
      'Flags stale flags hardcoded to always-on/off, flags with no cleanup/expiry metadata, and mismatches between flags referenced in code and flags defined in the flag config',
    value: 'feature-flag-hygiene',
    category: 'quality',
    isPullRequestRelevant: true,
    create: () => new FeatureFlagHygieneAspect(),
  },
  {
    id: 'locale-pitfalls' as AspectId,
    name: 'Locale Pitfalls',
    description:
      'Flags hardcoded date/number/currency formatting that should use Intl instead (currency concatenation, toFixed for money, manual date assembly, hardcoded date format strings, regex thousands separators)',
    value: 'locale-pitfalls',
    category: 'quality',
    isPullRequestRelevant: true,
    create: () => new LocalePitfallsAspect(),
  },
  {
    id: 'i18n-readiness' as AspectId,
    name: 'i18n Readiness',
    description:
      'Flags hardcoded user-facing strings not routed through i18n, translation keys used in code but missing from locale files (and vice versa), and key inconsistencies across locale files',
    value: 'i18n-readiness',
    category: 'quality',
    isPullRequestRelevant: true,
    relevance: (profile) => profile.hasUi,
    create: () => new I18nReadinessAspect(),
  },
  {
    id: 'risk-hotspot-map' as AspectId,
    name: 'Risk Hotspot Map',
    description:
      'Ranks files that are both frequently changed (git churn) and highly complex, pinpointing where bugs are likely to cluster',
    value: 'risk-hotspot-map',
    category: 'quality',
    isPullRequestRelevant: true,
    create: () => new RiskHotspotAspect(),
  },
  {
    id: 'structured-logging-quality' as AspectId,
    name: 'Structured Logging Quality',
    description:
      'Flags console.* left in production code, unstructured logging where a structured logger is available, PII in log calls, and server handlers logging without a correlation/request ID',
    value: 'structured-logging-quality',
    category: 'quality',
    isPullRequestRelevant: true,
    create: () => new StructuredLoggingQualityAspect(),
  },
  {
    id: 'css-styling-quality' as AspectId,
    name: 'CSS / Styling Quality',
    description:
      'Flags !important overuse, inline styles instead of classes/tokens, likely-dead CSS selectors, and raw z-index magic values (sprawl)',
    value: 'css-styling-quality',
    category: 'quality',
    isPullRequestRelevant: true,
    relevance: (profile) => profile.hasUi,
    create: () => new CssStylingQualityAspect(),
  },
  {
    id: 'component-api-design-quality' as AspectId,
    name: 'Component API Design Quality',
    description:
      'Flags components with too many props, boolean-prop explosion (suggest a variant/union prop instead), and props drilled unchanged through several intermediate components',
    value: 'component-api-design-quality',
    category: 'quality',
    isPullRequestRelevant: true,
    relevance: (profile) => profile.hasUi,
    create: () => new ComponentApiDesignQualityAspect(),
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
    isLocalToolingRequired: true,
    relevance: (profile) => profile.hasUi,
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
    relevance: (profile) => profile.hasUi,
    create: () => new AccessibilityAspect(),
  },
  {
    id: 'axe-accessibility' as AspectId,
    name: 'Deep Accessibility (axe-core)',
    description:
      'Runs real axe-core WCAG rule evaluation (Docker) against markup extracted from .html files, Vue <template> blocks, and JSX/TSX return trees, reporting violations with rule IDs and severities',
    value: 'axe-accessibility',
    category: 'quality',
    isPullRequestRelevant: true,
    isDockerRequired: true,
    relevance: (profile) => profile.hasUi,
    create: () => new AxeAccessibilityAspect(),
  },
  {
    id: 'seo-metadata' as AspectId,
    name: 'SEO & Web Metadata',
    description:
      'Checks page title, meta description, html lang, canonical URL, Open Graph and Twitter tags (HTML entry points and Next.js/Nuxt metadata APIs), robots.txt and sitemap',
    value: 'seo-metadata',
    category: 'quality',
    relevance: (profile) => profile.hasUi,
    create: () => new SeoMetadataAspect(),
  },
  {
    id: 'image-optimization' as AspectId,
    name: 'Image / Asset Optimization',
    description:
      'Flags large raster image assets, <img> tags without a loading attribute, and projects that offer no modern image formats (WebP/AVIF)',
    value: 'image-optimization',
    category: 'quality',
    isPullRequestRelevant: true,
    relevance: (profile) => profile.hasUi,
    create: () => new ImageOptimizationAspect(),
  },
  {
    id: 'resource-efficiency' as AspectId,
    name: 'Resource Efficiency',
    description:
      'Flags wasteful patterns that cost money and energy: short polling, effects and components that refetch on every render, servers without response compression, and heavy static assets (TTF/OTF fonts without WOFF2, large uncompressed text assets)',
    value: 'resource-efficiency',
    category: 'quality',
    isPullRequestRelevant: true,
    create: () => new ResourceEfficiencyAspect(),
  },
  {
    id: 'readonly-array-spread' as AspectId,
    name: 'ReadonlyArray Spread Detection',
    description: 'Finds ReadonlyArray-to-mutable-Array conversions',
    value: 'readonly-array-spread',
    category: 'typescript',
    relevance: (profile) => profile.hasTypeScript,
    create: () => new ReadonlyArraySpreadAspect(),
  },
  // Security
  {
    id: 'auth-security' as AspectId,
    name: 'Authentication & Authorization Security',
    description: 'Checks JWT handling, CORS, rate limiting, and security headers',
    value: 'auth-security',
    category: 'security',
    isPullRequestRelevant: true,
    relevance: (profile) => profile.hasServer,
    create: () => new AuthSecurityAspect(),
  },
  {
    id: 'input-validation' as AspectId,
    name: 'Input Validation',
    description: 'Detects unvalidated request input and missing validation libraries',
    value: 'input-validation',
    category: 'security',
    isPullRequestRelevant: true,
    relevance: (profile) => profile.hasServer,
    create: () => new InputValidationAspect(),
  },
  // Privacy
  {
    id: 'privacy-patterns' as AspectId,
    name: 'Privacy & Data Protection Patterns',
    description: 'Detects PII in logs, sensitive data storage, tracking consent issues',
    value: 'privacy-patterns',
    category: 'privacy',
    isPullRequestRelevant: true,
    create: () => new PrivacyPatternsAspect(),
  },
  {
    id: 'data-flow' as AspectId,
    name: 'Data Flow Analysis',
    description: 'Analyzes data flow patterns, tenant scoping, and deletion endpoints',
    value: 'data-flow',
    category: 'privacy',
    create: () => new DataFlowAspect(),
  },
  {
    id: 'compliance' as AspectId,
    name: 'Compliance & Legal',
    description: 'Checks privacy policy, cookie consent, tracking inventory, audit logging',
    value: 'compliance',
    category: 'privacy',
    create: () => new ComplianceAspect(),
  },
  // Architecture
  {
    id: 'concern-separation' as AspectId,
    name: 'Concern Separation',
    description: 'Detects API calls in components, global state, mixed state management',
    value: 'concern-separation',
    category: 'architecture',
    isPullRequestRelevant: true,
    relevance: (profile) => profile.hasUi,
    create: () => new ConcernSeparationAspect(),
  },
  // Quality
  {
    id: 'magic-values' as AspectId,
    name: 'Magic Values Detection',
    description: 'Finds magic numbers and repeated string literals',
    value: 'magic-values',
    category: 'quality',
    isPullRequestRelevant: true,
    create: () => new MagicValuesAspect(),
  },
  {
    id: 'scalability' as AspectId,
    name: 'Scalability Analysis',
    description: 'Checks caching strategy, AI API optimization, background job processing',
    value: 'scalability',
    category: 'quality',
    relevance: (profile) => profile.hasServer || profile.hasAiSdk,
    create: () => new ScalabilityAspect(),
  },
  {
    id: 'render-performance' as AspectId,
    name: 'Render Performance',
    description: 'Detects React re-render risks from inline objects, functions, and arrays',
    value: 'render-performance',
    category: 'quality',
    isPullRequestRelevant: true,
    relevance: (profile) => profile.hasReact,
    create: () => new RenderPerformanceAspect(),
  },
  {
    id: 'nextjs-patterns' as AspectId,
    name: 'Next.js Patterns',
    description:
      'Flags Next.js pitfalls: misplaced "use client" directives, client components that export metadata, are async, import server-only modules or read server environment variables, <img> instead of next/image, server fetch calls without a caching strategy and dynamic routes without generateMetadata',
    value: 'nextjs-patterns',
    category: 'quality',
    isPullRequestRelevant: true,
    relevance: (profile) => profile.hasNextJs,
    create: () => new NextjsPatternsAspect(),
  },
  {
    id: 'angular-patterns' as AspectId,
    name: 'Angular Patterns',
    description:
      'Flags Angular pitfalls: subscribe() calls a component or directive never ends, large components on the default change detection strategy, component methods called in template bindings and *ngFor without trackBy',
    value: 'angular-patterns',
    category: 'quality',
    isPullRequestRelevant: true,
    relevance: (profile) => profile.hasAngular,
    create: () => new AngularPatternsAspect(),
  },
  {
    id: 'svelte-patterns' as AspectId,
    name: 'Svelte Patterns',
    description:
      'Flags Svelte pitfalls: $: reactive statements without a reactive dependency, $effect blocks that only derive state, store subscriptions that are never unsubscribed and Svelte click handlers without keyboard access',
    value: 'svelte-patterns',
    category: 'quality',
    isPullRequestRelevant: true,
    relevance: (profile) => profile.hasSvelte,
    create: () => new SveltePatternsAspect(),
  },
  {
    id: 'resilience' as AspectId,
    name: 'Resilience & Error Recovery',
    description: 'Checks error boundaries, monitoring, and loading/error states',
    value: 'resilience',
    category: 'quality',
    create: () => new ResilienceAspect(),
  },
  // DevOps
  {
    id: 'infrastructure' as AspectId,
    name: 'Infrastructure & Deployment',
    description: 'Checks Dockerfile quality, health endpoints, monitoring, environment config',
    value: 'infrastructure',
    category: 'devops',
    relevance: (profile) => profile.hasDocker || profile.hasServer,
    create: () => new InfrastructureAspect(),
  },
  {
    id: 'container-iac-quality' as AspectId,
    name: 'Container & IaC Quality',
    description:
      'Checks Dockerfiles (unpinned base images, secrets in ENV/ARG, root final stage, missing HEALTHCHECK or .dockerignore), Kubernetes workloads (missing resource limits, privileged containers, unpinned images) and Terraform (hardcoded secrets, security groups open to the internet)',
    value: 'container-iac-quality',
    category: 'devops',
    isPullRequestRelevant: true,
    // No relevance gate: Kubernetes and Terraform files are not in the project profile, and
    // the aspect reports clean when it finds no Dockerfile, manifest or Terraform file.
    create: () => new ContainerIacQualityAspect(),
  },
  {
    id: 'error-monitoring' as AspectId,
    name: 'Error Monitoring Integration',
    description: 'Checks for an error monitoring SDK, its initialization and error boundary wiring',
    value: 'error-monitoring',
    category: 'devops',
    relevance: (profile) => profile.hasUi || profile.hasServer,
    create: () => new ErrorMonitoringAspect(),
  },
  {
    id: 'web-vitals' as AspectId,
    name: 'Web Vitals / RUM Instrumentation',
    description:
      'Checks for web-vitals or RUM instrumentation and that collected metrics are reported to an endpoint or analytics',
    value: 'web-vitals',
    category: 'devops',
    relevance: (profile) => profile.hasUi,
    create: () => new WebVitalsAspect(),
  },
  {
    id: 'cost-risk' as AspectId,
    name: 'Cost & Operational Risk',
    description: 'Detects paid APIs, vendor lock-in, missing usage limits',
    value: 'cost-risk',
    category: 'devops',
    create: () => new CostRiskAspect(),
  },
  // Vibe Check
  {
    id: 'ai-code-patterns' as AspectId,
    name: 'AI Code Patterns (Vibe Check)',
    description: 'Detects hallucinated imports, placeholders, fake auth, low test ratio',
    value: 'ai-code-patterns',
    category: 'vibecheck',
    isPullRequestRelevant: true,
    create: () => new AiCodePatternsAspect(),
  },
  {
    id: 'ai-code-quality' as AspectId,
    name: 'AI Code Quality (Vibe Check)',
    description: 'Detects prompt injection, unsanitized AI output, copy-paste patterns',
    value: 'ai-code-quality',
    category: 'vibecheck',
    create: () => new AiCodeQualityAspect(),
  },
];

export const getAvailableAspects = (aiService?: unknown): Array<AspectMetadata> => {
  const aspects = [
    ...availableAspects,
    {
      id: 'documentation' as AspectId,
      name: 'Documentation',
      description: 'Documentation quality analysis (AI-enhanced when available)',
      value: 'documentation',
      category: 'quality' as AuditCategory,
      create: (): AuditAspect => new DocumentationAspect(),
    },
  ];

  // Documentation now supports static-only mode, but is enhanced with AI

  if (aiService) {
    aspects.push({
      id: 'naming-analysis' as AspectId,
      name: 'Naming Conventions (AI)',
      description: 'AI-powered analysis of naming patterns and consistency',
      value: 'naming-analysis',
      category: 'quality',
      isPullRequestRelevant: true,
      create: () => new NamingAnalysisAspect(),
    });
  }

  return aspects;
};
