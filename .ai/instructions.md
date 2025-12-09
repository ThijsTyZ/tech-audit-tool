# AI Assistant Instructions - Tech Audit Tool

> **For**: Claude, Gemini, ChatGPT, and other AI coding assistants

## Project Context

This is the **Tech Audit Tool** - a TypeScript CLI application that performs comprehensive code quality audits with AI-powered analysis.

## 📋 Coding Standards

**PRIMARY REFERENCE**: [`CODING_STANDARDS.md`](../CODING_STANDARDS.md)

All code generation must strictly follow the coding standards documented in the root-level `CODING_STANDARDS.md` file.

## 🎯 Key Principles

### 1. Ultra-Strict TypeScript

This project uses the **strictest possible TypeScript configuration**:

- All strict compiler flags enabled
- NO `any` types allowed (use proper types or `unknown`)
- Explicit return types required on all functions
- Explicit accessibility modifiers on all class members
- Array generic syntax: `Array<T>` instead of `T[]`

### 2. Code Quality

- **Zero tolerance** for unused variables (except `_` prefixed)
- **Zero tolerance** for unsafe type operations
- **All promises** must be awaited or caught
- **All function parameters** are immutable (no reassignment)

### 3. Modern JavaScript/TypeScript

- Use `const` by default, `let` only when needed, **never `var`**
- Arrow functions for callbacks
- Template literals for strings
- Destructuring where appropriate
- Spread operators over `.apply()`
- **Prettier**: All code must be formatted with Prettier. Run `npm run format` after generating code.

## 🏗️ Project Architecture

```
src/
├── aspects/          # Individual audit aspects (TypeScript, ESLint, etc.)
│   └── *Aspect.ts   # Each aspect implements AuditAspect interface
├── core/            # Core audit engine
│   ├── AuditContext.ts    # File system context
│   ├── AuditRunner.ts     # Orchestrates aspect execution
│   └── ReportGenerator.ts # Markdown report generation
├── services/        # External service integrations
│   ├── AiService.ts       # AI service interface
│   ├── AnthropicService.ts
│   └── OpenAiService.ts
├── types/           # TypeScript type definitions
│   └── index.ts     # Core interfaces (AuditAspect, AuditResult, etc.)
└── bin/             # CLI entry point
    └── cli.ts       # Commander.js CLI application
```

## 📝 Code Generation Guidelines

### Creating a New Aspect

All aspects must implement the `AuditAspect` interface:

```typescript
import { type AuditAspect, type AuditContext, type AspectResult } from '../types';

export class MyNewAspect implements AuditAspect {
  public readonly id = 'my-aspect-id';
  public readonly name = 'My Aspect Name';

  public async run(context: AuditContext): Promise<AspectResult> {
    // Implementation
    return {
      aspectId: this.id,
      aspectName: this.name,
      score: 100,
      summary: 'Summary text',
      details: 'Detailed description',
      issues: [],
    };
  }
}
```

### Import Organization

**Always organize imports in 4 groups** (alphabetically sorted within each):

```typescript
// Group 1: Built-in & External
import chalk from 'chalk';
import { Command } from 'commander';
import path from 'path';

// Group 2: Internal
import { AuditRunner } from '../core/AuditRunner';
import { AnthropicService } from '../services/AnthropicService';

// Group 3: Relative
import { type AuditAspect } from '../types';

// Group 4: Type-only
import type { AuditResult } from './types';
```

### Naming Conventions

| Item          | Convention | Example                             |
| ------------- | ---------- | ----------------------------------- |
| Variables     | camelCase  | `userName`, `fileList`              |
| Functions     | camelCase  | `parseConfig`, `runAudit`           |
| Classes       | PascalCase | `AuditRunner`, `TypeScriptAspect`   |
| Interfaces    | PascalCase | `AuditContext`, `AspectResult`      |
| Types         | PascalCase | `Severity`, `PackageJson`           |
| Booleans      | Prefixed   | `isValid`, `hasError`, `canExecute` |
| Unused vars   | `_` prefix | `_error`, `_unusedParam`            |
| Abbreviations | Forbidden  | Use `index`, `error`, `request`     |

### Error Handling Pattern

```typescript
try {
  const result = await operation();
  return result;
} catch (error) {
  // Proper error handling - log or rethrow
  console.error('Operation failed:', error);
  throw new Error('Descriptive error message');
}

// For intentionally ignored errors:
try {
  await optionalOperation();
} catch (_error) {
  // Explicitly ignored - underscore prefix documents intent
}
```

### Type Safety Pattern

```typescript
// ✅ Good - proper typing
function processData(data: unknown): Array<string> {
  if (!Array.isArray(data)) {
    throw new Error('Data must be an array');
  }
  return data.filter((item): item is string => typeof item === 'string');
}

// ❌ Bad - using any
function processData(data: any): string[] {
  return data.filter((item) => typeof item === 'string');
}
```

## 🚀 Common Tasks

### Running the Project

```bash
npm run build        # Compile TypeScript
npm run lint         # Check for lint errors
npm run lint:fix     # Auto-fix lint issues
npm run lint         # Check for lint errors
npm run lint:fix     # Auto-fix lint issues
npm run format       # Auto-fix Prettier formatting
npm run audit        # Run the audit tool
```

### Before Committing Code

1. ✅ Run `npm run lint` - must pass with **zero errors**
2. ✅ Run `npm run build` - must compile successfully
3. ✅ Test changes with `npm run audit`

## 🔍 AI-Powered Aspects

Some aspects use AI services (Anthropic Claude or OpenAI):

- `ArchitectureAspect` - Analyzes project structure
- `DocumentationAspect` - Evaluates README quality

When creating AI-powered aspects:

- Check for `context.aiService` availability
- Handle AI errors gracefully
- Parse AI responses robustly (extract JSON from markdown)
- Provide fallback behavior when AI is unavailable

## ⚙️ Configuration Files

- `tsconfig.json` - TypeScript compiler settings (strict mode)
- `eslint.config.mjs` - ESLint rules (200+ rules configured)
- `.prettierrc` - Code formatting (single quotes, semicolons, etc.)
- `package.json` - Dependencies and scripts

## 📚 Additional Resources

- **Coding Standards**: [`CODING_STANDARDS.md`](../CODING_STANDARDS.md) - Complete reference
- **Project README**: [`README.md`](../README.md) - Project documentation
- **TypeScript Handbook**: For advanced TypeScript patterns

## ✨ Remember

When generating code for this project:

1. **Check CODING_STANDARDS.md first**
2. Follow existing patterns in similar files
3. Maintain ultra-strict type safety
4. Use proper error handling
5. Organize imports correctly
6. Test with `npm run lint` before suggesting code
