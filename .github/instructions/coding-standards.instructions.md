---
applyTo: '**/*.ts'
---

# Coding Standards for TypeScript Files

**You MUST read and follow the complete coding standards in [`CODING_STANDARDS.md`](../../CODING_STANDARDS.md) at the project root before generating or modifying any code.**

## Critical Rules

- **NO `any` types** — use proper types or `unknown` with type guards
- **Explicit return types** on ALL functions
- **Explicit accessibility modifiers** (`public`, `private`, `protected`) on all class members
- **Array syntax**: `Array<T>` (never `T[]`)
- **Type imports**: `import { type MyType } from './module'`
- **No default exports** — use named exports only
- **No abbreviations** — use `error` not `err`, `index` not `idx`
- **Boolean naming**: prefix with `is`, `has`, `can`, `should`, `will`, `did`, `are`
- **Unused parameters**: prefix with `_`

## Import Organization (4 groups, alphabetically sorted within each)

1. Built-in & External packages
2. Internal project imports
3. Relative imports
4. Type imports

Blank line between groups.

## Formatting (Prettier)

- Single quotes, semicolons, trailing commas everywhere
- 100 character line limit, 2 space indentation

## Verification

Run `npm run lint` and `npm run build` to verify compliance.

For the complete reference, see [`CODING_STANDARDS.md`](../../CODING_STANDARDS.md).
