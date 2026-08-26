#!/usr/bin/env node

'use strict';

const { JSDOM, VirtualConsole } = require('jsdom');
const axeCore = require('axe-core');

// Layout/paint-dependent rules (contrast, target size, focus geometry) can't
// be evaluated meaningfully in jsdom, which has no rendering engine — these
// are disabled for every input, document or fragment alike.
const layoutDependentRules = {
  'color-contrast': { enabled: false },
  'color-contrast-enhanced': { enabled: false },
  'target-size': { enabled: false },
  'focus-order-semantics': { enabled: false },
  'scrollable-region-focusable': { enabled: false },
};

// Whole-page rules. A component/template fragment is wrapped in a synthetic
// one-off document, not a real page — it will never have a meaningful
// <title>, a real <html lang>, or its content organized into page
// landmarks/headings, so these would fire on every single fragment
// regardless of the fragment's own accessibility quality. A genuine .html
// document is a real page, so these stay enabled for it.
const pageLevelRules = {
  'document-title': { enabled: false },
  'html-has-lang': { enabled: false },
  'html-lang-valid': { enabled: false },
  'html-xml-lang-mismatch': { enabled: false },
  region: { enabled: false },
  'landmark-one-main': { enabled: false },
  'landmark-unique': { enabled: false },
  'landmark-banner-is-top-level': { enabled: false },
  'landmark-complementary-is-top-level': { enabled: false },
  'landmark-contentinfo-is-top-level': { enabled: false },
  'landmark-main-is-top-level': { enabled: false },
  'landmark-no-duplicate-banner': { enabled: false },
  'landmark-no-duplicate-contentinfo': { enabled: false },
  'landmark-no-duplicate-main': { enabled: false },
  'page-has-heading-one': { enabled: false },
  bypass: { enabled: false },
  'skip-link': { enabled: false },
  'meta-viewport': { enabled: false },
  'meta-viewport-large': { enabled: false },
};

function rulesFor(isFullDocument) {
  return isFullDocument ? layoutDependentRules : { ...layoutDependentRules, ...pageLevelRules };
}

function readStdin() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', reject);
  });
}

function runAxeOnFragment(fragment) {
  return new Promise((resolve) => {
    // A silent virtual console: jsdom's own diagnostics (e.g. CSS parse
    // warnings from markup extracted out of context) must never reach
    // stdout, since stdout carries exactly one JSON payload back to the host.
    const virtualConsole = new VirtualConsole();
    let dom;

    try {
      // A genuine .html file is passed through as-is so jsdom parses it as
      // the real document it is (real <title>/<html lang>/landmarks, if
      // any); a component/template fragment is wrapped in a synthetic
      // document since it's only ever a snippet, not a full page.
      const documentHtml = fragment.isFullDocument
        ? fragment.html
        : `<!DOCTYPE html><html><body>${fragment.html}</body></html>`;
      dom = new JSDOM(documentHtml, { runScripts: 'outside-only', virtualConsole });
    } catch (error) {
      resolve({ id: fragment.id, error: error.message, violations: [] });
      return;
    }

    try {
      dom.window.eval(axeCore.source);
      // A real document is evaluated whole; a fragment is scoped to <body>
      // so axe-core doesn't also evaluate the synthetic <html>/<head> against
      // whole-page rules regardless of the disabled-rules list above.
      const runTarget = fragment.isFullDocument ? dom.window.document : dom.window.document.body;
      dom.window.axe.run(
        runTarget,
        { rules: rulesFor(fragment.isFullDocument) },
        (error, results) => {
          dom.window.close();
          if (error) {
            resolve({ id: fragment.id, error: error.message, violations: [] });
          } else {
            resolve({ id: fragment.id, violations: results.violations });
          }
        },
      );
    } catch (error) {
      dom.window.close();
      resolve({ id: fragment.id, error: error.message, violations: [] });
    }
  });
}

async function main() {
  const fragmentsJson = await readStdin();
  let fragments = [];
  try {
    fragments = JSON.parse(fragmentsJson || '[]');
  } catch (error) {
    console.error(
      JSON.stringify({
        error: true,
        message: `Failed to parse fragments payload from stdin: ${error.message}`,
      }),
    );
    process.exitCode = 1;
    return;
  }

  const results = [];
  for (const fragment of fragments) {
    // eslint-disable-next-line no-await-in-loop -- axe-core/jsdom hold real
    // OS resources per run; sequential execution bounds peak memory.
    results.push(await runAxeOnFragment(fragment));
  }
  process.stdout.write(JSON.stringify(results));
}

main().catch((error) => {
  console.error(JSON.stringify({ error: true, message: error.message }));
  process.exitCode = 1;
});
