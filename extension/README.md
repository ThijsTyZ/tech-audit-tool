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
Host with the extension loaded.

## Packaging

`tech-audit-tool` is declared as a `file:..` dependency, which npm installs as a symlink into
this repository. That is fine for development, but a VSIX installed on another machine cannot
resolve it, so packaging must replace the link with a real tarball first:

```bash
npm --prefix extension run package
```

That builds the engine, `npm pack`s it, installs the resulting tarball into
`extension/node_modules` (so the built `dist/` is bundled into the VSIX), and runs
`vsce package`. Running `npx @vscode/vsce package` on its own would produce a VSIX that
fails to load the engine.

## What it does

- Runs the fast aspects (no Docker, local tooling, AI, network, or build output) for the
  saved file, scoped to the workspace folder that contains it.
- Publishes findings that belong to that file as diagnostics; project-level findings about
  other files are dropped so no unrelated tab lights up.
- Skips a run while one is already in flight for the same document, so rapid saves cannot
  race each other to the diagnostic collection.

Settings and commands are documented in the
[root README](../README.md#vs-code-extension-live-diagnostics).
