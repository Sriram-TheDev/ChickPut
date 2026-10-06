# Chikput

**Chikput** is a VS Code extension that automatically detects terminal errors and explains them in plain English using AI — right inside your editor.

No more copy-pasting errors into ChatGPT. Chikput watches your terminal and explains what went wrong the moment it happens.

---

## Features

- **Auto-detection** — monitors every terminal command and fires instantly on errors
- **AI explanations** — structured output: language detected, severity, what happened, likely cause, where to look, and how to fix it
- **4 AI providers** — works with:
  - 🦙 **Ollama** (local, private, free — default)
  - 🤖 **OpenAI** (GPT-4.1-mini)
  - 🧠 **Anthropic Claude** (claude-3-5-haiku)
  - ♊ **Google Gemini** (gemini-2.0-flash)
- **Code context** — optionally sends your active editor code alongside the error for more precise fixes
- **Secure key storage** — API keys are stored in VS Code's encrypted secret storage, never in settings files

---

## Getting Started

### 1. Install the extension

Install from the VS Code Marketplace or from a `.vsix` file:
```
Extensions → ··· → Install from VSIX
```

### 2. Choose a provider

By default Chikput uses **Ollama** (local). Make sure Ollama is running:
```bash
ollama serve
ollama pull qwen2.5-coder:7b
```

To switch to a cloud provider, open the Command Palette (`Ctrl+Shift+P`) and run:
```
Chikput: Set AI Provider
```

### 3. Set your API key (cloud providers only)

```
Chikput: Set Provider API Key
```

Your key is saved securely — it never touches your `settings.json`.

### 4. Run any command that fails

Chikput will automatically detect the error and show an explanation in the **Output** panel (`Chikput` channel).

You can also manually trigger:
```
Chikput: Explain Last Terminal Error
```

---

## Configuration

| Setting | Default | Description |
|---------|---------|-------------|
| `chikput.provider` | `ollama` | AI provider to use |
| `chikput.autoExplainTerminalErrors` | `true` | Auto-explain on error detection |
| `chikput.includeActiveEditorCode` | `true` | Send editor code as context |
| `chikput.maxTerminalCharacters` | `6000` | Max terminal chars sent to AI |
| `chikput.maxCodeCharacters` | `4000` | Max code chars sent to AI |
| `chikput.ollama.baseUrl` | `http://127.0.0.1:11434` | Ollama server URL |
| `chikput.ollama.model` | `qwen2.5-coder:7b` | Ollama model |
| `chikput.openai.model` | `gpt-4.1-mini` | OpenAI model |
| `chikput.claude.model` | `claude-3-5-haiku-latest` | Claude model |
| `chikput.gemini.model` | `gemini-2.0-flash` | Gemini model |

---

## License

MIT