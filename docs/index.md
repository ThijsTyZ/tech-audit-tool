---
layout: home

hero:
  name: Tech Audit Tool
  text: Audit and gate your frontend and Node.js projects
  tagline: Code quality, security, architecture and process checks with AI-assisted analysis, a PR review mode and CI integrations.
  actions:
    - theme: brand
      text: Get started
      link: /guide/getting-started
    - theme: alt
      text: Browse aspects
      link: /aspects/

features:
  - title: One page per aspect
    details: Every audit aspect documents what it checks, when it runs, how it scores and how to configure it — generated from the aspect registry.
  - title: Pull request gatekeeper
    details: Review only the lines a pull request changed, post inline comments and a commit status on GitHub, GitLab, Bitbucket and Azure DevOps.
  - title: AI optional
    details: Anthropic, OpenAI, Grok, Gemini, Azure OpenAI, OpenAI-compatible APIs or a local Ollama server — every aspect degrades gracefully without AI.
  - title: Policy as code
    details: Share org defaults through `extends` and override them per repository with `.techauditrc.json`.
---
