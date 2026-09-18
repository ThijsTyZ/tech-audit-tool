# Tech Audit — VS Code extension

Live diagnostics from [tech-audit-tool](../README.md) while you edit: the same fast aspect
subset the pre-commit hook uses, run per file and shown as native VS Code diagnostics.

## Build and run

The extension consumes the engine through its programmatic API (`tech-audit-tool`), so the
engine must be built first:

```bash
npm run build                   # in the repository root — produces dist/
npm --prefix extension install  # links tech-audit-tool and installs the VS Code types
npm --prefix extension run compile
```

From the repository root, `npm run extension:compile` does the last two steps in one go.

Open the `extension/` folder in VS Code and press `F5` to launch an Extension Development
Host with the extension loaded, or package it with `npx vsce package`.

## What it does

- Runs the fast aspects (no Docker, local tooling, AI, network, or build output) for the
  saved file, scoped to the workspace folder that contains it.
- Publishes findings that belong to that file as diagnostics; project-level findings about
  other files are dropped so no unrelated tab lights up.
- Skips a run while one is already in flight for the same document, so rapid saves cannot
  race each other to the diagnostic collection.

Settings and commands are documented in the
[root README](../README.md#vs-code-extension-live-diagnostics).
