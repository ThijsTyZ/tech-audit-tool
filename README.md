# Tech Audit Tool

An AI-powered command-line tool to perform technical audits on frontend web projects. This tool analyzes your project's codebase, configuration, and dependencies to provide a comprehensive health report and actionable recommendations.

## Features

Currently, the tool checks the following aspects:

- **TypeScript Configuration**: Verifies the presence of `tsconfig.json` and ensures strict mode is enabled.
- **ESLint Configuration**: Checks for proper ESLint setup to ensure code quality.
- **Prettier Configuration**: Checks for Prettier configuration to ensure consistent code formatting.
- **Dependencies & Security**: Analyzes `package.json` for outdated packages and known security vulnerabilities (using `npm audit` and `npm outdated`).

## Installation

To use the tool in your project, you can install it globally or run it via `npx` (once published). For now, you can clone this repository and build it locally.

```bash
git clone <repository-url>
cd tech-audit-tool
npm install
npm run build
```

## Usage

You can run the audit tool using the npm script:

```bash
# Run audit on the current directory
npm run audit
```

Alternatively, you can link the package globally to use the `tech-audit` command anywhere:

```bash
# Link the package
npm link

# Run audit in any project
tech-audit .
```

### PR Review Mode

The tool can be run in "PR Mode" to specifically analyze changed files in a pull request. This uses Git to determine file diffs and provides contextual feedback (like only running linters on changed files and providing diffs to AI aspects).

```bash
# Run against a base branch (e.g., main)
npm run audit -- . --pr-base main

# Optionally specify the head branch (defaults to HEAD)
npm run audit -- . --pr-base main --pr-head my-feature-branch

# Automatically post the results to a GitHub PR
npm run audit -- . --pr-base main --pr-number 123 --github-token $GITHUB_TOKEN
```

_(Note: If you have globally linked the package via `npm link`, you can simply use `tech-audit` instead of `npm run audit --`)_

## Configuration

You can configure the tool by creating a `.techauditrc.json` file in the root of your project.

### License Checks

Customize allowed and high-risk licenses:

```json
{
  "licenses": {
    "allowed": ["BlueOak-1.0.0", "CC-BY-4.0", "Public Domain"],
    "highRisk": ["GPL-3.0"]
  }
}
```

## Development

### Prerequisites

- Node.js (v14 or higher)
- npm

### Setup

1.  Clone the repository.
2.  Install dependencies: `npm install`
3.  Build the project: `npm run build`

### Coding Standards

This project follows **ultra-strict** TypeScript and ESLint standards to ensure maximum code quality and type safety.

📖 **Read the complete coding standards**: [`CODING_STANDARDS.md`](./CODING_STANDARDS.md)

Key highlights:

- ✅ Strict TypeScript with all compiler flags enabled
- ✅ NO `any` types allowed
- ✅ Explicit return types on all functions
- ✅ 200+ ESLint rules enforced
- ✅ Consistent code formatting with Prettier

Before contributing:

```bash
npm run lint        # Check for lint errors
npm run lint:fix    # Auto-fix lint issues
npm run build       # Verify TypeScript compilation
```

### AI Tool Integration

This project includes configuration files for AI coding assistants to ensure generated code follows our strict standards:

- **Cursor IDE**: [`.cursorrules`](./.cursorrules)
- **GitHub Copilot**: [`.github/copilot-instructions.md`](./.github/copilot-instructions.md)
- **Claude/Gemini/ChatGPT**: [`.ai/instructions.md`](./.ai/instructions.md)

All AI tools are configured to reference our coding standards and generate compliant code automatically.

### Git Hooks

This project uses **Husky** and **lint-staged** to enforce coding standards through Git hooks:

**Pre-commit Hook** (runs on staged files):

- ✅ TypeScript type checking
- ✅ Prettier formatting check
- ✅ ESLint validation

**Pre-push Hook** (runs on all files):

- ✅ Complete TypeScript type checking
- ✅ Full Prettier formatting check
- ✅ Complete ESLint validation

Hooks are automatically installed when running `npm install`. All checks must pass before commits and pushes are allowed.

To run checks manually:

```bash
npm run type-check     # TypeScript type checking
npm run format:check   # Prettier formatting check
npm run lint           # ESLint validation
npm run lint:fix       # Auto-fix ESLint issues
```

### Running Tests

(Tests are coming soon!)

## Roadmap

- [ ] AI Integration for architectural analysis
- [ ] Support for more frameworks (React, Vue, Angular specific checks)
- [ ] GitFlow analysis
- [ ] Automated report generation (Markdown/HTML)
- [ ] CI/CD integration (GitHub Actions)
