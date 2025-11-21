# Tech Audit Tool

An AI-powered command-line tool to perform technical audits on frontend web projects. This tool analyzes your project's codebase, configuration, and dependencies to provide a comprehensive health report and actionable recommendations.

## Features

Currently, the tool checks the following aspects:

-   **TypeScript Configuration**: Verifies the presence of `tsconfig.json` and ensures strict mode is enabled.
-   **ESLint Configuration**: Checks for proper ESLint setup to ensure code quality.
-   **Prettier Configuration**: Checks for Prettier configuration to ensure consistent code formatting.
-   **Dependencies & Security**: Analyzes `package.json` for outdated packages and known security vulnerabilities (using `npm audit` and `npm outdated`).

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

## Development

### Prerequisites

-   Node.js (v14 or higher)
-   npm

### Setup

1.  Clone the repository.
2.  Install dependencies: `npm install`
3.  Build the project: `npm run build`

### Running Tests

(Tests are coming soon!)

## Roadmap

-   [ ] AI Integration for architectural analysis
-   [ ] Support for more frameworks (React, Vue, Angular specific checks)
-   [ ] GitFlow analysis
-   [ ] Automated report generation (Markdown/HTML)
-   [ ] CI/CD integration (GitHub Actions)
