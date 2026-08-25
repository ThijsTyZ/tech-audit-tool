#!/usr/bin/env node

'use strict';

const { JSDOM, VirtualConsole } = require('jsdom');
const axeCore = require('axe-core');

const fragmentsJson = process.env.AXE_FRAGMENTS_JSON || '[]';

const disabledRules = {
  // Need real layout/paint (contrast, target size, focus geometry) — jsdom
  // has no rendering engine, so these can't be evaluated meaningfully.
  'color-contrast': { enabled: false },
  'color-contrast-enhanced': { enabled: false },
  'target-size': { enabled: false },
  'focus-order-semantics': { enabled: false },
  'scrollable-region-focusable': { enabled: false },
  // Whole-page rules. Each fragment here is a component/template snippet
  // wrapped in a synthetic one-off document, not a real page — it will never
  // have a meaningful <title>, a real <html lang>, or its content organized
  // into page landmarks/headings, so these would fire on every single
  // fragment regardless of the fragment's own accessibility quality.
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

let fragments = [];
try {
  fragments = JSON.parse(fragmentsJson);
} catch (error) {
  console.error(
    JSON.stringify({
      error: true,
      message: `Failed to parse AXE_FRAGMENTS_JSON: ${error.message}`,
    }),
  );
  process.exit(1);
}

function runAxeOnFragment(fragment) {
  return new Promise((resolve) => {
    // A silent virtual console: jsdom's own diagnostics (e.g. CSS parse
    // warnings from markup extracted out of context) must never reach
    // stdout, since stdout carries exactly one JSON payload back to the host.
    const virtualConsole = new VirtualConsole();
    let dom;

    try {
      dom = new JSDOM(`<!DOCTYPE html><html><body>${fragment.html}</body></html>`, {
        runScripts: 'outside-only',
        virtualConsole,
      });
    } catch (error) {
      resolve({ id: fragment.id, error: error.message, violations: [] });
      return;
    }

    try {
      dom.window.eval(axeCore.source);
      // Scope to <body>, not the whole document: axe-core would otherwise
      // also evaluate <html>/<head> against whole-page rules regardless of
      // the disabled-rules list above.
      dom.window.axe.run(dom.window.document.body, { rules: disabledRules }, (error, results) => {
        dom.window.close();
        if (error) {
          resolve({ id: fragment.id, error: error.message, violations: [] });
        } else {
          resolve({ id: fragment.id, violations: results.violations });
        }
      });
    } catch (error) {
      dom.window.close();
      resolve({ id: fragment.id, error: error.message, violations: [] });
    }
  });
}

async function main() {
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
  process.exit(1);
});
