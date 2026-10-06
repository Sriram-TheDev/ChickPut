# Changelog

All notable changes to the **Chikput** extension will be documented here.

## [0.0.1] — Initial Release

### Added
- Automatic terminal error detection using shell execution events
- AI-powered error explanation via the Chikput output panel
- Support for **4 AI providers**: Ollama (local), OpenAI, Anthropic Claude, Google Gemini
- Command: `Chikput: Explain Last Terminal Error` — re-explain the most recent captured error
- Command: `Chikput: Set AI Provider` — switch provider via quick pick
- Command: `Chikput: Set Provider API Key` — securely store API keys using VS Code secret storage
- Configurable auto-explain toggle, token limits, model selection per provider
- ANSI escape code stripping and terminal output normalization
- Exponential backoff retry for Gemini rate limit (429) responses
- Graceful fallback for commands that fail with no terminal output
