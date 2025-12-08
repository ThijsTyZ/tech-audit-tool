# GitHub Copilot Instructions - Tech Audit Tool

## Project Overview

TypeScript-based CLI tool for comprehensive code quality audits with ultra-strict type safety.

## Coding Standards

**IMPORTANT**: Read and follow `CODING_STANDARDS.md` in the project root for complete standards.

## Quick Reference

### TypeScript Requirements

- ✅ Explicit return types on ALL functions
- ✅ Explicit accessibility modifiers (`public`, `private`, `protected`)
- ✅ Array syntax: `Array<T>` (never `T[]`)
- ✅ Inline type imports: `import { type MyType } from './module'`
- ❌ NO `any` types - use proper types or `unknown` with type guards
- ❌ NO implicit types

### Code Style (Prettier)

- Single quotes for strings
- Semicolons required
- Trailing commas everywhere
- 100 character line limit
- 2 space indentation

### Naming

- **Variables/Functions**: `camelCase` or `PascalCase`
- **Classes/Interfaces**: `PascalCase`
- **Booleans**: Prefix with `is`, `has`, `can`, `should`, `will`, `did`, `are`
- **Unused parameters**: Prefix with `_`

### Import Organization

Group imports in this order (alphabetically sorted within groups):

1. Built-in & External packages
2. Internal project imports
3. Relative imports
4. Type imports

Add blank line between groups. **No default exports**.

### Best Practices

- Prefer `const` over `let`, never use `var`
- Use strict equality (`===`, not `==`)
- Always handle promises (await or .catch)
- No empty functions
- No parameter reassignment
- No nested ternary operators

### Example: Well-Formed Function

```typescript
import { type AuditContext } from '../types';

export async function analyzeCode(context: AuditContext): Promise<Array<string>> {
  const results: Array<string> = [];

  try {
    const files = await context.readFiles();
    return files.filter((file) => file.endsWith('.ts'));
  } catch (error) {
    throw new Error('Analysis failed');
  }
}
```

## Verification

- Run `npm run lint` before committing
- Run `npm run build` to verify compilation
- Check `CODING_STANDARDS.md` for detailed rules
