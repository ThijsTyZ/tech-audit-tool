# Changelog

## [2.0.0](https://github.com/ThijsTyZ/tech-audit-tool/compare/v1.8.2...v2.0.0) (2026-11-19)


### ⚠ BREAKING CHANGES

* gate PRs with the base branch's configuration and keep plugins out of PR reviews ([#353](https://github.com/ThijsTyZ/tech-audit-tool/issues/353))
* review-pr reads the gate configuration, baseline and false positives from the base branch instead of the PR head, and loads plugins only with --allow-plugins. Pass --config-from-head and/or --allow-plugins to keep the old behaviour.

### Bug Fixes

* address Copilot review feedback on depcheck isolation, credential URLs and Yarn 2 ([3dd6ba0](https://github.com/ThijsTyZ/tech-audit-tool/commit/3dd6ba023ce3862ef40a98089139a7e6159b71ff))
* address Copilot review feedback on depcheck output from project configuration ([7d3662d](https://github.com/ThijsTyZ/tech-audit-tool/commit/7d3662da6eab0a741bdeebab5c3cba8f138fadf6))
* address Copilot review feedback on install script and environment hardening ([2aa7c45](https://github.com/ThijsTyZ/tech-audit-tool/commit/2aa7c45d2f6862d1086699b213b4abf1fe113eb5))
* address Copilot review feedback on plugin source and committed symlinks ([aec2e2b](https://github.com/ThijsTyZ/tech-audit-tool/commit/aec2e2ba74ec4b251ae365484cd1b65130449185))
* address Copilot review feedback on reading the gate from the base ([76630c4](https://github.com/ThijsTyZ/tech-audit-tool/commit/76630c4c46fe3556c0e82e727529b021c4f4d9c3))
* gate PRs with the base branch's configuration and keep plugins out of PR reviews ([c6035b8](https://github.com/ThijsTyZ/tech-audit-tool/commit/c6035b8a7b4b3cb961ccee4aa425b1bd781b0c5e)), closes [#331](https://github.com/ThijsTyZ/tech-audit-tool/issues/331)
* gate PRs with the base branch's configuration and keep plugins out of PR reviews ([#353](https://github.com/ThijsTyZ/tech-audit-tool/issues/353)) ([cd7bc5b](https://github.com/ThijsTyZ/tech-audit-tool/commit/cd7bc5bbe3e7257bdb3fab3c2a75f73af9f5bd0c))
* keep secrets and install scripts away from untrusted PR code ([0f3fe44](https://github.com/ThijsTyZ/tech-audit-tool/commit/0f3fe443a4cd4b6d80beb6389f9439427ec23cc0)), closes [#332](https://github.com/ThijsTyZ/tech-audit-tool/issues/332)
* keep secrets and install scripts away from untrusted PR code ([#355](https://github.com/ThijsTyZ/tech-audit-tool/issues/355)) ([b9657e0](https://github.com/ThijsTyZ/tech-audit-tool/commit/b9657e067cc9e0a45da17384355f41dfd7e127a6))

## [1.8.2](https://github.com/ThijsTyZ/tech-audit-tool/compare/v1.8.1...v1.8.2) (2026-11-17)


### Bug Fixes

* address Copilot review feedback on AI cache identity ([5572a98](https://github.com/ThijsTyZ/tech-audit-tool/commit/5572a9886a82088952808f87a51663fb35ab2023))
* address Copilot review feedback on bundled tool runs ([139ab61](https://github.com/ThijsTyZ/tech-audit-tool/commit/139ab610bbec45cecd0a60428f06b0aed07aa01b))
* address Copilot review feedback on commit status without a score ([8d2f4c1](https://github.com/ThijsTyZ/tech-audit-tool/commit/8d2f4c1c2b0912e07af9bde1b9eb13b88d43d556))
* address Copilot review feedback on incomplete audits ([0cbeefe](https://github.com/ThijsTyZ/tech-audit-tool/commit/0cbeefe1266d8daad78e93572b4a504d4641ab31))
* keep failed aspects out of the score and gate on them explicitly ([#349](https://github.com/ThijsTyZ/tech-audit-tool/issues/349)) ([afdd1e2](https://github.com/ThijsTyZ/tech-audit-tool/commit/afdd1e2bdd27d91776a6ba4dd502a4dd7e121ffd))
* run bundled tools from the tool's own install instead of npx ([6b1ad01](https://github.com/ThijsTyZ/tech-audit-tool/commit/6b1ad017bc9d748f673ef945ab2a91cb11bdb881)), closes [#336](https://github.com/ThijsTyZ/tech-audit-tool/issues/336)
* run bundled tools from the tool's own install instead of npx ([#352](https://github.com/ThijsTyZ/tech-audit-tool/issues/352)) ([b94f36b](https://github.com/ThijsTyZ/tech-audit-tool/commit/b94f36ba19b5d0c517141d7f44af23e7ddf5e27e))
* stop the result cache from serving stale results ([270190d](https://github.com/ThijsTyZ/tech-audit-tool/commit/270190df5f24073d79c3580d89d93f8efa6b71db)), closes [#335](https://github.com/ThijsTyZ/tech-audit-tool/issues/335)
* stop the result cache from serving stale results ([#351](https://github.com/ThijsTyZ/tech-audit-tool/issues/351)) ([fbf2caa](https://github.com/ThijsTyZ/tech-audit-tool/commit/fbf2caa88077375292c53e99554e475e69140734))

## [1.8.1](https://github.com/ThijsTyZ/tech-audit-tool/compare/v1.8.0...v1.8.1) (2026-11-14)


### Bug Fixes

* address Copilot review feedback on the clone history ([6b02cba](https://github.com/ThijsTyZ/tech-audit-tool/commit/6b02cba1ab8890090db5b6a6d90336b9e6efa20f))
* address Copilot review feedback on unusable npm responses ([742ed45](https://github.com/ThijsTyZ/tech-audit-tool/commit/742ed455f2fb51db8ea7cbc79e54a73128aa3db7))
* diff pull requests against the merge-base instead of the base tip ([a045592](https://github.com/ThijsTyZ/tech-audit-tool/commit/a045592c288c823d66c848084c15592a4c30f123)), closes [#330](https://github.com/ThijsTyZ/tech-audit-tool/issues/330)
* diff pull requests against the merge-base instead of the base tip ([#348](https://github.com/ThijsTyZ/tech-audit-tool/issues/348)) ([e5d8ffa](https://github.com/ThijsTyZ/tech-audit-tool/commit/e5d8ffa27bba7a2eb7755c158eabb42b7b14a75b))
* report vulnerabilities and outdated packages in the dependencies aspect ([#346](https://github.com/ThijsTyZ/tech-audit-tool/issues/346)) ([41e0044](https://github.com/ThijsTyZ/tech-audit-tool/commit/41e00446bfaf4bf442cb2985b0073eb6210f5db4))

## [1.8.0](https://github.com/ThijsTyZ/tech-audit-tool/compare/v1.7.0...v1.8.0) (2026-11-13)


### Features

* track AI tokens and cost per aspect with a budget limit ([#328](https://github.com/ThijsTyZ/tech-audit-tool/issues/328)) ([7000830](https://github.com/ThijsTyZ/tech-audit-tool/commit/70008304933382117ea30a1c0532bd87e1c4b427))

## [1.7.0](https://github.com/ThijsTyZ/tech-audit-tool/compare/v1.6.0...v1.7.0) (2026-11-11)


### Features

* run aspects concurrently per CPU with a shared parse cache ([c244071](https://github.com/ThijsTyZ/tech-audit-tool/commit/c244071601e4af307099463e1cb74582b1490289)), closes [#273](https://github.com/ThijsTyZ/tech-audit-tool/issues/273)
* run aspects concurrently per CPU with a shared parse cache ([#326](https://github.com/ThijsTyZ/tech-audit-tool/issues/326)) ([260cf68](https://github.com/ThijsTyZ/tech-audit-tool/commit/260cf6891cd4aba7793fb3593fa6cb675d5bb33a))


### Bug Fixes

* address Copilot review feedback by holding slots of timed-out aspects ([187e192](https://github.com/ThijsTyZ/tech-audit-tool/commit/187e1926ad3bf9bef1c0d5789712b8cdb3fdedff))
* export RegisterAspectOptions from the public API ([d9810ab](https://github.com/ThijsTyZ/tech-audit-tool/commit/d9810abd4d7083e9c3433e4044c6b6aadbf13617))

## [1.6.0](https://github.com/ThijsTyZ/tech-audit-tool/compare/v1.5.0...v1.6.0) (2026-11-09)


### Features

* add --profile-timings with per-aspect duration, AI time and peak heap ([#272](https://github.com/ThijsTyZ/tech-audit-tool/issues/272)) ([1109e12](https://github.com/ThijsTyZ/tech-audit-tool/commit/1109e12e6b233e45a22568365d2ab9ef841435d9))
* add --profile-timings with per-aspect duration, AI time and peak heap ([#325](https://github.com/ThijsTyZ/tech-audit-tool/issues/325)) ([f416563](https://github.com/ThijsTyZ/tech-audit-tool/commit/f416563ba4bb4d804d4cce8d963d59285a31d64b))
* skip Docker-based aspects instead of failing when Docker is unavailable ([d369fdd](https://github.com/ThijsTyZ/tech-audit-tool/commit/d369fdd858b692533f95f78333f0b87df018d436)), closes [#271](https://github.com/ThijsTyZ/tech-audit-tool/issues/271)
* skip Docker-based aspects instead of failing when Docker is unavailable ([#323](https://github.com/ThijsTyZ/tech-audit-tool/issues/323)) ([0e60e50](https://github.com/ThijsTyZ/tech-audit-tool/commit/0e60e50e3eb2cdd732f43be5afc7043f8b32d6f9))


### Bug Fixes

* address Copilot review feedback by announcing skipped aspects on inline PR comments ([608740e](https://github.com/ThijsTyZ/tech-audit-tool/commit/608740eba1c5fac28718306cc74c424c71fedf99))
* address Copilot review feedback by counting in-flight AI time on timeout ([5d21248](https://github.com/ThijsTyZ/tech-audit-tool/commit/5d212486d09736154f630d6cbee08c6026cd4a09))
* address second round of Copilot review feedback on skipped aspects ([cb662f5](https://github.com/ThijsTyZ/tech-audit-tool/commit/cb662f5c86d57acac48da08ce5ecb8b35b4568e6))

## [1.5.0](https://github.com/ThijsTyZ/tech-audit-tool/compare/v1.4.0...v1.5.0) (2026-11-03)


### Features

* plugin system for custom aspects ([#319](https://github.com/ThijsTyZ/tech-audit-tool/issues/319)) ([3453f8d](https://github.com/ThijsTyZ/tech-audit-tool/commit/3453f8db8ce34ff52034941e22118ba088a63b0e))


### Bug Fixes

* address Copilot review feedback on plugin aspect isolation ([77463a2](https://github.com/ThijsTyZ/tech-audit-tool/commit/77463a24e4166015c5f70e621b2920da58586d74))

## [1.4.0](https://github.com/ThijsTyZ/tech-audit-tool/compare/v1.3.0...v1.4.0) (2026-11-02)


### Features

* bundled Claude Code skill for an audit-and-fix loop ([3511314](https://github.com/ThijsTyZ/tech-audit-tool/commit/351131419cd4b82aa201b302cf1dd5e905ea648e)), closes [#268](https://github.com/ThijsTyZ/tech-audit-tool/issues/268)
* bundled Claude Code skill for an audit-and-fix loop ([#317](https://github.com/ThijsTyZ/tech-audit-tool/issues/317)) ([d2abbcc](https://github.com/ThijsTyZ/tech-audit-tool/commit/d2abbccdb36dc80915e2d32e87883e857188dee7))


### Bug Fixes

* address Copilot review feedback on the audit-fix-loop skill ([d145beb](https://github.com/ThijsTyZ/tech-audit-tool/commit/d145beb5a59215f6e010f04d2fb2d3504c4e3791))

## [1.3.0](https://github.com/ThijsTyZ/tech-audit-tool/compare/v1.2.0...v1.3.0) (2026-10-30)


### Features

* documentation site generated from the aspect registry ([#313](https://github.com/ThijsTyZ/tech-audit-tool/issues/313)) ([1dd001a](https://github.com/ThijsTyZ/tech-audit-tool/commit/1dd001a3ac3cd19e0405a04b21bfb44ac18df7e4))
* stable programmatic API (runAudit) with typedoc ([706e8de](https://github.com/ThijsTyZ/tech-audit-tool/commit/706e8de0deef1dc7e93e351ec635bf7c45a1f300)), closes [#266](https://github.com/ThijsTyZ/tech-audit-tool/issues/266)
* stable programmatic API (runAudit) with typedoc ([#315](https://github.com/ThijsTyZ/tech-audit-tool/issues/315)) ([7af8671](https://github.com/ThijsTyZ/tech-audit-tool/commit/7af86714423d9ee6f99d5fc4e002ffc7ffde0ac9))


### Bug Fixes

* address Copilot review feedback on runAudit ([158ca41](https://github.com/ThijsTyZ/tech-audit-tool/commit/158ca41bc7257c54cdbe66f0253da204effab134))
* address Copilot review feedback on the docs site ([3b6642e](https://github.com/ThijsTyZ/tech-audit-tool/commit/3b6642e2212443fc3b8f6d83d40c1bab24d4968d))

## [1.2.0](https://github.com/ThijsTyZ/tech-audit-tool/compare/v1.1.0...v1.2.0) (2026-10-27)


### Features

* tech-audit init setup wizard ([#311](https://github.com/ThijsTyZ/tech-audit-tool/issues/311)) ([36881d7](https://github.com/ThijsTyZ/tech-audit-tool/commit/36881d7441762f87cadd14f259c3dc5560267b49))


### Bug Fixes

* address second round of Copilot feedback on the init wizard ([#263](https://github.com/ThijsTyZ/tech-audit-tool/issues/263)) ([9804810](https://github.com/ThijsTyZ/tech-audit-tool/commit/980481086e527dc7754423d1533c75c4af3fb11e))
* address third round of Copilot feedback on the init wizard ([#263](https://github.com/ThijsTyZ/tech-audit-tool/issues/263)) ([4cf74bf](https://github.com/ThijsTyZ/tech-audit-tool/commit/4cf74bf44db7baed232a012ded2fb059951ad780))

## [1.1.0](https://github.com/ThijsTyZ/tech-audit-tool/compare/v1.0.0...v1.1.0) (2026-10-26)


### Features

* automated releases with release-please ([#260](https://github.com/ThijsTyZ/tech-audit-tool/issues/260)) ([c253526](https://github.com/ThijsTyZ/tech-audit-tool/commit/c253526acf33bbc6138d2335e2bd118e317c72ab))
* automated releases with release-please ([#309](https://github.com/ThijsTyZ/tech-audit-tool/issues/309)) ([8b964ac](https://github.com/ThijsTyZ/tech-audit-tool/commit/8b964ac85572e6251a139a1cf68e7e7c8924301b))
