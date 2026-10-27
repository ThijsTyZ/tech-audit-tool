# AI providers

AI is optional. Without a provider every aspect still runs its static analysis; aspects that
need AI are skipped. With a provider, AI-assisted aspects add deeper analysis and you can use
`--review` (AI review of the report) and `--explain-score`.

| Provider          | Flag / key                                             | Environment                                                                          |
| ----------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| Anthropic Claude  | `--anthropic-key`                                      | `ANTHROPIC_API_KEY`                                                                  |
| OpenAI            | `--openai-key --provider openai`                       | `OPENAI_API_KEY`                                                                     |
| xAI Grok          | `--grok-key --provider grok`                           | `XAI_API_KEY`, `XAI_MODEL`                                                           |
| Google Gemini     | `--gemini-key --provider gemini`                       | `GEMINI_API_KEY` (or `GOOGLE_API_KEY`), `GEMINI_MODEL`                               |
| Azure OpenAI      | `--azure-openai-key --provider azure-openai`           | `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_DEPLOYMENT`           |
| OpenAI-compatible | `--openai-compatible-key --provider openai-compatible` | `OPENAI_COMPATIBLE_API_KEY`, `OPENAI_COMPATIBLE_BASE_URL`, `OPENAI_COMPATIBLE_MODEL` |
| Ollama (local)    | `--provider ollama`                                    | `OLLAMA_HOST`, `OLLAMA_MODEL`                                                        |

Force a provider with `--provider` or `AI_PROVIDER` when several keys are configured.

## Examples

```bash
# Anthropic (default when ANTHROPIC_API_KEY is set)
tech-audit . --anthropic-key $ANTHROPIC_API_KEY

# OpenRouter, Mistral, Groq, LiteLLM, LM Studio, …
export OPENAI_COMPATIBLE_BASE_URL=https://openrouter.ai/api/v1
export OPENAI_COMPATIBLE_MODEL=openai/gpt-4o # required for non-OpenRouter endpoints
tech-audit . --openai-compatible-key $OPENAI_COMPATIBLE_API_KEY --provider openai-compatible

# Azure OpenAI — the deployment name is sent as the model id
export AZURE_OPENAI_ENDPOINT=https://my-resource.openai.azure.com
export AZURE_OPENAI_DEPLOYMENT=gpt-4o
tech-audit . --azure-openai-key $AZURE_OPENAI_API_KEY --provider azure-openai

# Local Ollama, no API key — start it first with `ollama serve`
tech-audit . --provider ollama
```

## Local Ollama

With no `--provider` flag and no cloud API key, the tool checks for an Ollama server on
`http://localhost:11434` and uses it when one responds. Set `OLLAMA_HOST` for another address
and `OLLAMA_MODEL` to pick a model; otherwise you choose from the installed models. Code never
leaves your machine in this setup.

## Which aspects use AI

Each [aspect page](../aspects/) lists its AI mode:

- **Required** — the aspect only runs with an AI provider.
- **Optional** — static analysis always runs; AI adds deeper analysis.
- **Not used** — pure static analysis.
