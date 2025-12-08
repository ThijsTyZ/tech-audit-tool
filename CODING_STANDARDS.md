# Coding Standards - Tech Audit Tool

This document outlines the coding standards and conventions for the Tech Audit Tool project. These standards are enforced through TypeScript, ESLint, and Prettier configurations.

## Table of Contents

- [TypeScript Configuration](#typescript-configuration)
- [Code Style & Formatting](#code-style--formatting)
- [TypeScript-Specific Rules](#typescript-specific-rules)
- [General JavaScript/TypeScript Rules](#general-javascripttypescript-rules)
- [Import Management](#import-management)
- [Naming Conventions](#naming-conventions)
- [Code Quality Rules](#code-quality-rules)
- [Disabled Rules & Rationale](#disabled-rules--rationale)

---

## TypeScript Configuration

Our `tsconfig.json` enforces strict type safety and modern TypeScript best practices.

### Compiler Options

#### Strictness Flags (All Enabled)

- **`strict: true`** - Enables all strict type checking options
  - Includes: `noImplicitAny`, `strictNullChecks`, `strictFunctionTypes`, `strictBindCallApply`, `strictPropertyInitialization`, `noImplicitThis`, `alwaysStrict`
- **`noUncheckedIndexedAccess: true`** - Array/index access returns `T | undefined` to prevent runtime errors
- **`noImplicitReturns: true`** - All code paths in functions must return a value
- **`noFallthroughCasesInSwitch: true`** - Switch cases must have break/return statements
- **`exactOptionalPropertyTypes: true`** - Distinguishes between `undefined` and missing properties
- **`noImplicitOverride: true`** - Requires explicit `override` keyword when overriding methods
- **`noPropertyAccessFromIndexSignature: true`** - Enforces bracket notation for index signatures

#### Module & Compilation

- **Target**: ES2020
- **Module**: CommonJS
- **Module Resolution**: Node
- **ESM Interop**: Enabled for seamless CommonJS/ESM compatibility
- **Resolve JSON Module**: Enabled for importing JSON files
- **Force Consistent Casing**: Prevents case-sensitivity issues across platforms

---

## Code Style & Formatting

We use **Prettier** for consistent code formatting with the following configuration:

```json
{
  "semi": true, // Always use semicolons
  "trailingComma": "all", // Trailing commas in all multi-line structures
  "singleQuote": true, // Use single quotes for strings
  "printWidth": 100, // Maximum line length of 100 characters
  "tabWidth": 2 // 2 spaces for indentation
}
```

### Key Formatting Rules

- ✅ Use single quotes for strings
- ✅ Always include semicolons
- ✅ Use trailing commas in objects, arrays, and function parameters
- ✅ Maximum line width: 100 characters
- ✅ Indentation: 2 spaces (no tabs)

---

## TypeScript-Specific Rules

### Type Safety (Ultra-Strict)

We enforce the highest level of type safety:

- **No `any` usage** (`@typescript-eslint/no-unsafe-*` rules)
  - `no-unsafe-argument`: Cannot pass `any` typed values as arguments
  - `no-unsafe-assignment`: Cannot assign `any` values to variables
  - `no-unsafe-call`: Cannot call `any` typed values
  - `no-unsafe-member-access`: Cannot access properties on `any` typed values
  - `no-unsafe-return`: Cannot return `any` typed values
  - `no-explicit-any`: Warns against explicit `any` usage

### Function & Type Declarations

- **Explicit Return Types Required**: All functions must declare their return type
  - `explicit-function-return-type`
  - `explicit-module-boundary-types`
- **Explicit Member Accessibility**: All class members must have `public`, `private`, or `protected`
  - `explicit-member-accessibility`

### Type Imports & Exports

- **Consistent Type Imports**: Use inline `type` keyword
  ```typescript
  import { type MyType, myFunction } from './module';
  ```
- **Consistent Type Exports**: Export types consistently
  ```typescript
  export type { MyType };
  ```

### TypeScript Best Practices

- **Array Type Notation**: Use generic syntax `Array<T>` instead of `T[]`
- **Member Ordering**: Enforce consistent class member order
- **Method Signatures**: Use property syntax for methods in interfaces
- **Parameter Properties**: Prefer parameter properties in constructors
- **Prefer Readonly**: Mark properties `readonly` when they don't change
- **Require Array Sort Compare**: Always provide compare function to `.sort()`
- **Switch Exhaustiveness**: Ensure all cases are handled in switch statements
- **Prefer Enum Initializers**: Always initialize enum values
- **Prefer RegExp Exec**: Use `.exec()` instead of `.match()` for regex
- **Prefer Optional Chain**: Use `?.` instead of manual null checks

### Unused Variables

Variables prefixed with `_` are allowed for unused:

```typescript
// ✅ Allowed - intentionally unused
function example(_unusedParam: string): void {
  // ...
}

try {
  // ...
} catch (_error) {
  // Error intentionally ignored
}
```

---

## General JavaScript/TypeScript Rules

### Modern JavaScript Features

- **No `var`**: Always use `const` or `let`
- **Prefer `const`**: Use `const` by default, `let` only when reassignment needed
- **Arrow Functions**: Prefer arrow functions for callbacks
- **Template Literals**: Prefer template strings over concatenation
- **Object/Array Destructuring**: Use destructuring where it improves readability
- **Spread Operator**: Prefer spread over `.apply()` or `.concat()`
- **Object Shorthand**: Use property shorthand in object literals
  ```typescript
  // ✅ Good
  const obj = { name, age };
  // ❌ Bad
  const obj = { name: name, age: age };
  ```

### Control Flow

- **Strict Equality**: Always use `===` and `!==` (never `==` or `!=`)
- **No Else Return**: Remove unnecessary `else` after `return`

  ```typescript
  // ✅ Good
  if (condition) {
    return value;
  }
  return otherValue;

  // ❌ Bad
  if (condition) {
    return value;
  } else {
    return otherValue;
  }
  ```

- **Default Case**: Always include `default` case in switch statements
- **Default Case Last**: Place default case at the end
- **No Nested Ternary**: Avoid nested ternary operators
- **Yoda Conditions**: Forbidden - use natural order (`x === 5`, not `5 === x`)

### Error Handling

- **No Floating Promises**: Always handle promises (await or .catch())
- **Prefer Promise Reject Errors**: Only reject with Error objects
- **Error Handling**: All errors must be caught or handled

### Code Quality

- **No Empty Functions**: Functions must have implementation (or TODO comment)
- **No Unused Expressions**: Expressions must have side effects or be used
- **No Unreachable Code**: Detect and prevent unreachable code
- **No Self Compare**: Detect potential bugs like `x === x`
- **Guard for In**: Use `hasOwnProperty` in `for...in` loops
- **No Param Reassign**: Function parameters are immutable
- **No Eval**: `eval()` and `Function()` constructor are forbidden
- **No Alert**: `alert()`, `confirm()`, `prompt()` are forbidden
- **No Console**: Allowed (CLI tool needs console output)

---

## Import Management

We enforce strict import organization using `eslint-plugin-import`:

### Import Order

Imports must be organized in this order with blank lines between groups:

1. **Built-in & External** (Node.js built-ins and npm packages)
2. **Internal** (Project imports from `src/`)
3. **Parent & Sibling** (Relative imports)
4. **Index, Object, Type** (Index files and type imports)

**Alphabetically sorted within each group** (case-insensitive)

Example:

```typescript
// Group 1: Built-in & External
import chalk from 'chalk';
import { Command } from 'commander';
import path from 'path';

// Group 2: Internal
import { AuditRunner } from '../core/AuditRunner';
import { AnthropicService } from '../services/AnthropicService';

// Group 3: Parent & Sibling
import { type AuditAspect } from '../types';

// Group 4: Index/Type
import type { AuditResult } from './';
```

### Import Rules

- **No Default Exports**: Use named exports only (except for config files)
- **First Position**: Imports must come before other statements
- **Newline After Import**: Blank line required after import block
- **No Duplicates**: Consolidate imports from same module
- **No Cycles**: Circular dependencies are forbidden
- **No Self Import**: Cannot import from same file
- **No Unused Modules**: All imports must be used
- **File Extensions**: Never include `.ts` or `.js` extensions (except for assets)

---

## Naming Conventions

We enforce strict naming conventions using `@typescript-eslint/naming-convention`:

### General Rules

- **Default**: `strictCamelCase` for most identifiers
- **Leading Underscore**: Allowed (for unused variables/parameters)
- **Trailing Underscore**: Forbidden

### Specific Conventions

| Type         | Format                                  | Examples                           |
| ------------ | --------------------------------------- | ---------------------------------- |
| Variables    | `strictCamelCase` or `StrictPascalCase` | `userName`, `FileReader`           |
| Functions    | `strictCamelCase` or `StrictPascalCase` | `getUserName`, `ReadFile`          |
| Classes      | `StrictPascalCase`                      | `AuditRunner`, `FileSystemContext` |
| Interfaces   | `StrictPascalCase`                      | `AuditContext`, `AuditAspect`      |
| Type Aliases | `StrictPascalCase`                      | `Severity`, `AuditResult`          |
| Enums        | `StrictPascalCase`                      | `LogLevel`, `ErrorCode`            |
| Enum Members | `StrictPascalCase`                      | `NotFound`, `InvalidInput`         |

### Boolean Naming

Boolean properties must use specific prefixes:

- ✅ `is`, `should`, `has`, `can`, `did`, `will`, `are`
- Examples: `isValid`, `hasError`, `canExecute`, `shouldRetry`

**Exceptions** (allowed without prefix):

- `enabled`, `disabled`, `required`, `value`, `strict`, `checked`, `absolute`, `dot`, `recursive`, `default`, `overwrite`

### Object Properties

- Object literal properties can use any format (for external APIs)
- Properties requiring quotes (snake_case) are exempt from rules

### File Naming

Files must use either:

- **camelCase**: `auditRunner.ts`
- **PascalCase**: `AuditRunner.ts`

---

## Code Quality Rules

### Unicorn Plugin Rules

We use `eslint-plugin-unicorn` for additional code quality:

- **Prevent Abbreviations**: Avoid cryptic abbreviations
  - Exceptions: `props`, `ref`, `params` (common React/function terms)
- **Custom Error Definition**: Errors must extend Error properly
- **Filename Case**: Use camelCase or PascalCase for files
- **No Unused Properties**: Object properties must be used
- **Numeric Separators**: Use `_` in large numbers (e.g., `1_000_000`)
- **Prefer `.at()`**: Use `.at()` for array access with negative indices
- **Prefer Event Target**: Use EventTarget over custom event emitters
- **Prefer JSON Parse Buffer**: Parse buffers directly with `JSON.parse()`

### Testing Standards

- **Co-location**: Tests must be located next to the file they test (e.g., `src/foo/bar.ts` -> `src/foo/bar.test.ts`).
- **No `__tests__` folders**: Do not use `__tests__` directories.
- **Naming**: Test files must end with `.test.ts` or `.spec.ts`.

---

## Disabled Rules & Rationale

Some rules are intentionally disabled with clear reasoning:

### TypeScript

- **`strict-boolean-expressions`** - Too strict, requires explicit handling of every nullable in conditionals
- **`prefer-nullish-coalescing`** - Would require 31 manual `||` to `??` conversions in existing codebase

### General JavaScript

- **`camelcase`** - External APIs use `snake_case`
- **`class-methods-use-this`** - TypeScript handles this better with proper typing
- **`dot-notation`** - Conflicts with `noPropertyAccessFromIndexSignature`
- **`no-await-in-loop`** - Necessary for sequential API calls
- **`no-console`** - CLI tool needs console output
- **`no-inline-comments`** - Inline comments are useful for clarity
- **`no-negated-condition`** - Sometimes clearer with negation
- **`prefer-destructuring`** - Too strict, sometimes clearer without
- **`prefer-named-capture-group`** - Too strict for complex regex

### Import

- **`import/no-absolute-path`** - Sometimes needed for tooling
- **`import/no-named-as-default`** - Too noisy with some libraries
- **`import/no-unresolved`** - TypeScript handles this

### Unicorn

- **`unicorn/no-nested-ternary`** - Conflicts with native ESLint rule
- **`unicorn/no-null`** - `null` is valid in TypeScript
- **`unicorn/no-useless-undefined`** - Explicit undefined can be clearer

---

## Summary

These coding standards ensure:

✅ **Type Safety**: Ultra-strict TypeScript with no `any` types  
✅ **Consistency**: Automated formatting and naming conventions  
✅ **Maintainability**: Clear imports, explicit types, and organized code  
✅ **Modern Practices**: ES2020+ features, async/await, arrow functions  
✅ **Quality**: No dead code, proper error handling, and defensive programming

All standards are automatically enforced through:

- **TypeScript Compiler**: Type checking and compilation
- **ESLint**: Code quality and style rules
- **Prettier**: Consistent formatting

Run `npm run lint` to check for violations and `npm run lint:fix` to auto-fix issues.
