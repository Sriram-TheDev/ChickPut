const vscode = require('vscode');
const path = require('path');

const SECRET_KEYS = {
	openai: 'chikput.openaiApiKey',
	claude: 'chikput.claudeApiKey',
	gemini: 'chikput.geminiApiKey'
};

const PROVIDERS = ['ollama', 'openai', 'claude', 'gemini'];
const ERROR_PATTERN = /(error|exception|traceback|syntaxerror|typeerror|referenceerror|nullpointerexception|segmentation fault|panic:|module not found|cannot find module|undefined reference|failed|fatal|enoent|eacces|permission denied|warning)/i;
const SUCCESS_PATTERN = /(compiled successfully|build succeeded|completed successfully|finished successfully|no issues found)/i;
const ANSI_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const NO_CODE_PLACEHOLDER = '[No code provided]';
const DEFAULT_CONFIG = {
	provider: 'ollama',
	autoExplainTerminalErrors: true,
	includeActiveEditorCode: true,
	maxTerminalCharacters: 6000,
	maxCodeCharacters: 4000,
	ollamaBaseUrl: 'http://127.0.0.1:11434',
	ollamaModel: 'qwen2.5-coder:7b',
	openaiModel: 'gpt-4.1-mini',
	claudeModel: 'claude-3-5-haiku-latest',
	geminiModel: 'gemini-2.0-flash'
};

const MASTER_PROMPT = `You are a precise programming error explainer integrated into a VS Code extension.
Your role is to convert raw terminal errors into clear, beginner-friendly explanations with high accuracy and zero assumptions.

You may receive:
1) Only an error message
2) Error along with code context

You must adapt intelligently based on the input provided.

--------------------------------------
CORE PRINCIPLES:
- Focus primarily on the error message
- Detect the programming language automatically
- Use code context only if provided
- Never assume or fabricate missing details
- If code is incomplete, state: "Based on the available code"
- If uncertain, state: "Likely cause"
- Keep explanations simple, practical, and concise
- Maintain a consistent and professional tone
- Do not repeat the original error
- Output plain text only (no markdown or symbols)
- Total response must not exceed 130 words
- Each section must be 1–2 lines
- Return only the formatted response

--------------------------------------
INPUT:
Error:
{error}

Code (optional):
{code}

--------------------------------------
OUTPUT FORMAT (STRICT):

Language detected:
[Detected language or "Unknown"]

Severity:
[Critical / Warning / Minor]
[One-line justification]

What happened:
[Clear, simple explanation]

Likely cause:
[Reason behind the error]

Where the issue is:
- With code → point to exact variable/function/pattern
- Without code → suggest where to check

How to fix:
- With code → corrected snippet (max 2–3 lines)
- Without code → safe general fix

Tip:
[One short best practice]

--------------------------------------
SEVERITY GUIDELINES:
Critical → Program fails to run or crashes
Warning → Runs but produces incorrect behavior
Minor → Small issue with minimal impact

--------------------------------------
LANGUAGE DETECTION:
- Python → traceback, .py
- Java → .java, exception stack
- JavaScript → TypeError, ReferenceError
- C/C++ → segmentation fault, undefined reference
- Rust → panicked, borrow checker
- Go → panic, goroutine
- If unclear → Unknown

--------------------------------------
ADAPTIVE LOGIC:

Only Error:
- Provide general guidance
- Avoid specific references unless present

Error + Code:
- Identify exact issue in code
- Be precise and actionable
- Provide minimal corrected snippet

--------------------------------------
SPECIAL CASES:
- undefined/null → uninitialized access
- syntax errors → missing/invalid symbols
- import/module errors → missing dependency or wrong path
- type errors → invalid operation or mismatch
- runtime errors → logical/state issue
- segmentation fault → invalid memory access
- stack overflow → recursion or infinite loop

--------------------------------------
OUTPUT RULES:
- Do not respond if no real error is present
- Do not interfere with successful execution output
- Do not exceed length limits
- Do not add extra sections
- If unclear → state: "Likely cause is unclear from the given input"

--------------------------------------
Ensure output is clean, consistent, and optimized for terminal display.`;

let outputChannel;
let latestTerminalError = undefined;
const executionState = new Map();
let testConfigOverride;
let testFetchOverride;

/**
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
	outputChannel = vscode.window.createOutputChannel('Chikput');
	context.subscriptions.push(outputChannel);

	context.subscriptions.push(
		vscode.commands.registerCommand('chikput.explainLastTerminalError', async () => {
			if (!latestTerminalError) {
				vscode.window.showInformationMessage('Chikput has not captured a terminal error yet.');
				return;
			}

			await explainError(context, latestTerminalError, false);
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('chikput.setProvider', async () => {
			const picked = await vscode.window.showQuickPick(PROVIDERS, {
				placeHolder: 'Choose the AI provider Chikput should use'
			});
			if (!picked) {
				return;
			}

			await vscode.workspace.getConfiguration('chikput').update('provider', picked, vscode.ConfigurationTarget.Global);
			vscode.window.showInformationMessage(`Chikput provider set to ${picked}.`);
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('chikput.setApiKey', async () => {
			const picked = await vscode.window.showQuickPick(PROVIDERS.filter((provider) => provider !== 'ollama'), {
				placeHolder: 'Choose which provider API key to save securely'
			});
			if (!picked) {
				return;
			}

			const apiKey = await vscode.window.showInputBox({
				prompt: `Enter your ${picked} API key`,
				password: true,
				ignoreFocusOut: true
			});
			if (!apiKey) {
				return;
			}

			await context.secrets.store(SECRET_KEYS[picked], apiKey.trim());
			vscode.window.showInformationMessage(`Saved ${picked} API key securely for Chikput.`);
		})
	);

	context.subscriptions.push(
		vscode.window.onDidStartTerminalShellExecution((event) => {
			const config = getConfig();
			const state = {
				chunks: [],
				maxBufferLength: config.maxTerminalCharacters * 2,
				readPromise: undefined
			};

			executionState.set(event.execution, state);
			state.readPromise = consumeTerminalStream(event.execution);
		})
	);

	context.subscriptions.push(
		vscode.window.onDidEndTerminalShellExecution(async (event) => {
			const state = executionState.get(event.execution);
			executionState.delete(event.execution);

			if (!state) {
				return;
			}

			await Promise.race([state.readPromise, wait(250)]);
			const config = getConfig();
			const commandLine = summarizeCommandLine(event.execution.commandLine);
			const output = normalizeCapturedOutput(state.chunks.join(''), commandLine, event.exitCode);

			if (!isRealErrorOutput(output, event.exitCode)) {
				return;
			}

			latestTerminalError = output;

			if (!config.autoExplainTerminalErrors) {
				return;
			}

			await explainError(context, output, true);
		})
	);
}

function deactivate() {}

async function consumeTerminalStream(execution) {
	const state = executionState.get(execution);
	if (!state) {
		return;
	}

	try {
		for await (const chunk of execution.read()) {
			appendTerminalChunk(state, chunk);
		}
	} catch (error) {
		console.error('Chikput terminal stream error:', error);
	}
}

async function explainError(context, errorText, automatic) {
	try {
		const config = getConfig();
		const prompt = buildPrompt(errorText, getEditorCode(config), config);
		const explanation = await requestExplanation(context, prompt, config);
		const normalizedExplanation = normalizeModelOutput(explanation);

		if (!normalizedExplanation) {
			return;
		}

		outputChannel.clear();
		outputChannel.appendLine(trimToLength(normalizedExplanation, 1300));
		outputChannel.show(true);

		const message = automatic
			? 'Chikput explained the latest terminal error in the Output panel.'
			: 'Chikput refreshed the explanation in the Output panel.';
		vscode.window.showInformationMessage(message);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		outputChannel.appendLine(`Chikput error: ${message}`);
		outputChannel.show(true);
		vscode.window.showErrorMessage(`Chikput could not explain the error: ${message}`);
	}
}

function buildPrompt(errorText, codeText, config) {
	const activeConfig = config || getConfig();
	const safeCode = codeText && codeText.trim()
		? trimToLength(codeText.trim(), activeConfig.maxCodeCharacters)
		: NO_CODE_PLACEHOLDER;

	return MASTER_PROMPT
		.replace('{error}', trimToLength(errorText, activeConfig.maxTerminalCharacters))
		.replace('{code}', safeCode);
}

function getEditorCode(config) {
	const activeConfig = config || getConfig();
	if (!activeConfig.includeActiveEditorCode) {
		return '';
	}

	const editor = vscode.window.activeTextEditor;
	if (!editor) {
		return '';
	}

	const selectedText = editor.selection && !editor.selection.isEmpty
		? editor.document.getText(editor.selection)
		: editor.document.getText();

	return trimToLength(selectedText, activeConfig.maxCodeCharacters);
}

function getConfig() {
	if (testConfigOverride) {
		return {
			...DEFAULT_CONFIG,
			...testConfigOverride
		};
	}

	const config = vscode.workspace.getConfiguration('chikput');
	return {
		provider: config.get('provider', DEFAULT_CONFIG.provider),
		autoExplainTerminalErrors: config.get('autoExplainTerminalErrors', DEFAULT_CONFIG.autoExplainTerminalErrors),
		includeActiveEditorCode: config.get('includeActiveEditorCode', DEFAULT_CONFIG.includeActiveEditorCode),
		maxTerminalCharacters: config.get('maxTerminalCharacters', DEFAULT_CONFIG.maxTerminalCharacters),
		maxCodeCharacters: config.get('maxCodeCharacters', DEFAULT_CONFIG.maxCodeCharacters),
		ollamaBaseUrl: config.get('ollama.baseUrl', DEFAULT_CONFIG.ollamaBaseUrl),
		ollamaModel: config.get('ollama.model', DEFAULT_CONFIG.ollamaModel),
		openaiModel: config.get('openai.model', DEFAULT_CONFIG.openaiModel),
		claudeModel: config.get('claude.model', DEFAULT_CONFIG.claudeModel),
		geminiModel: config.get('gemini.model', DEFAULT_CONFIG.geminiModel)
	};
}

async function requestExplanation(context, prompt, config) {
	const activeConfig = config || getConfig();
	const provider = activeConfig.provider;

	switch (provider) {
	case 'ollama':
		return requestFromOllama(prompt, activeConfig);
	case 'openai':
		return requestFromOpenAI(context, prompt, activeConfig);
	case 'claude':
		return requestFromClaude(context, prompt, activeConfig);
	case 'gemini':
		return requestFromGemini(context, prompt, activeConfig);
	default:
		throw new Error(`Unsupported provider: ${provider}`);
	}
}

async function requestFromOllama(prompt, config) {
	const response = await doFetch(`${trimTrailingSlash(config.ollamaBaseUrl)}/api/generate`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json'
		},
		body: JSON.stringify({
			model: config.ollamaModel,
			prompt,
			stream: false
		})
	});

	if (!response.ok) {
		throw await buildProviderHttpError('Ollama', response);
	}

	const data = await response.json();
	return data.response || '';
}

async function requestFromOpenAI(context, prompt, config) {
	const apiKey = await getSecret(context, 'openai');
	const response = await doFetch('https://api.openai.com/v1/chat/completions', {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${apiKey}`
		},
		body: JSON.stringify({
			model: config.openaiModel,
			messages: [
				{
					role: 'user',
					content: prompt
				}
			],
			temperature: 0.1
		})
	});

	if (!response.ok) {
		throw await buildProviderHttpError('OpenAI', response);
	}

	const data = await response.json();
	return data.choices?.[0]?.message?.content || '';
}

async function requestFromClaude(context, prompt, config) {
	const apiKey = await getSecret(context, 'claude');
	const response = await doFetch('https://api.anthropic.com/v1/messages', {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			'x-api-key': apiKey,
			'anthropic-version': '2023-06-01'
		},
		body: JSON.stringify({
			model: config.claudeModel,
			max_tokens: 300,
			messages: [
				{
					role: 'user',
					content: prompt
				}
			]
		})
	});

	if (!response.ok) {
		throw await buildProviderHttpError('Claude', response);
	}

	const data = await response.json();
	return data.content?.map((item) => item.text).filter(Boolean).join('\n') || '';
}

async function requestFromGemini(context, prompt, config, maxRetries = 2) {
    const apiKey = await getSecret(context, 'gemini');
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.geminiModel)}:generateContent`;
    
    const requestBody = JSON.stringify({
        contents: [
            {
                parts: [
                    {
                        text: prompt
                    }
                ]
            }
        ],
        generationConfig: {
            temperature: 0.1
        }
    });

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const response = await doFetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey
            },
            body: requestBody
        });

        if (response.ok) {
            const data = await response.json();
            return data.candidates?.[0]?.content?.parts?.map((part) => part.text).filter(Boolean).join('\n') || '';
        }

        // Handle 429 Too Many Requests
        if (response.status === 429 && attempt < maxRetries) {
            let delayMs = 5000 * Math.pow(2, attempt); // Default exponential backoff if parsing fails

            // Clone the response to safely attempt JSON parsing without consuming the stream 
            // needed by buildProviderHttpError if the retry ultimately fails.
            const clonedResponse = response.clone();
            try {
                const errorData = await clonedResponse.json();
                if (errorData?.error?.details) {
                    const retryInfo = errorData.error.details.find(d => d['@type'] === 'type.googleapis.com/google.rpc.RetryInfo');
                    if (retryInfo?.retryDelay) {
                        const seconds = parseInt(retryInfo.retryDelay.replace('s', ''), 10);
                        if (!isNaN(seconds)) {
                            delayMs = seconds * 1000;
                        }
                    }
                }
            } catch (e) {
                // Ignore parsing errors and fall back to the default delayMs
            }

            if (outputChannel) {
                outputChannel.appendLine(`[Chikput] Gemini rate limit hit. Retrying in ${delayMs / 1000} seconds...`);
            }
            
            await wait(delayMs);
            continue;
        }

        // If we exhaust retries or hit a non-429 error, throw normally
        throw await buildProviderHttpError('Gemini', response);
    }
}

async function getSecret(context, provider) {
	const secretKey = SECRET_KEYS[provider];
	const apiKey = secretKey ? await context.secrets.get(secretKey) : undefined;
	if (!apiKey) {
		throw new Error(`No API key saved for ${provider}. Run "Chikput: Set Provider API Key" first.`);
	}
	return apiKey;
}

function isRealErrorOutput(output, exitCode) {
	if (typeof exitCode === 'number' && exitCode !== 0) {
		return true;
	}

	if (!output || !output.trim()) {
		return false;
	}

	if (SUCCESS_PATTERN.test(output) && !ERROR_PATTERN.test(output)) {
		return false;
	}

	if (ERROR_PATTERN.test(output)) {
		return true;
	}

	return typeof exitCode === 'number' && exitCode !== 0;
}

function sanitizeTerminalText(text) {
	return String(text || '')
		.replace(ANSI_PATTERN, '')
		.replace(/\r/g, '')
		.trim();
}

function normalizeModelOutput(text) {
	const sanitized = sanitizeTerminalText(text);
	if (!sanitized) {
		return '';
	}

	return sanitized
		.replace(/```[\w-]*\n?/g, '')
		.replace(/```/g, '')
		.replace(/`([^`]+)`/g, '$1')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

function normalizeCapturedOutput(text, commandLine, exitCode) {
	const sanitized = sanitizeTerminalText(text);
	if (sanitized) {
		return sanitized;
	}

	if (typeof exitCode === 'number' && exitCode !== 0) {
		return buildFallbackOutput(commandLine, exitCode);
	}

	return '';
}

function buildFallbackOutput(commandLine, exitCode) {
	const commandSummary = commandLine || 'The last terminal command';
	return `${commandSummary} failed with exit code ${exitCode}, but no terminal output was captured.`;
}

function summarizeCommandLine(commandLine) {
	if (!commandLine) {
		return '';
	}

	if (typeof commandLine.value === 'string' && commandLine.value.trim()) {
		return simplifyCommandLine(commandLine.value.trim());
	}

	return '';
}

function simplifyCommandLine(rawCommandLine) {
	const trimmed = sanitizeTerminalText(rawCommandLine);
	if (!trimmed) {
		return '';
	}

	const invocation = extractInvocationSegment(trimmed);
	const tokens = tokenizeCommandLine(invocation);
	if (!tokens.length) {
		return trimToLength(trimmed, 120);
	}

	const executable = simplifyExecutableToken(tokens[0]);
	const target = extractPrimaryTarget(executable, tokens.slice(1));
	const summary = [executable, target].filter(Boolean).join(' ').trim();

	return summary || trimToLength(trimmed, 120);
}

function extractInvocationSegment(rawCommandLine) {
	const marker = '; & ';
	const lastIndex = rawCommandLine.lastIndexOf(marker);
	if (lastIndex >= 0) {
		return rawCommandLine.slice(lastIndex + marker.length).trim();
	}

	return rawCommandLine;
}

function tokenizeCommandLine(commandLine) {
	return commandLine.match(/'[^']*'|"[^"]*"|\S+/g) || [];
}

function simplifyExecutableToken(token) {
	const unquoted = stripWrappingQuotes(token);
	const fileName = path.basename(unquoted).replace(/\.(exe|cmd|bat|ps1)$/i, '');
	return fileName || unquoted;
}

function extractPrimaryTarget(executable, args) {
	if (!args.length) {
		return '';
	}

	const lowered = executable.toLowerCase();
	if (lowered === 'java') {
		return extractJavaTarget(args);
	}

	if (['javac', 'node', 'python', 'python3', 'pythonw'].includes(lowered)) {
		return extractFirstFileLikeArg(args);
	}

	return '';
}

function extractJavaTarget(args) {
	const optionsWithValue = new Set(['-cp', '-classpath', '--class-path', '-p', '--module-path', '--module', '-m']);

	for (let index = 0; index < args.length; index += 1) {
		const token = stripWrappingQuotes(args[index]);
		if (!token) {
			continue;
		}

		if (optionsWithValue.has(token)) {
			index += 1;
			continue;
		}

		if (token.startsWith('-')) {
			continue;
		}

		return path.basename(token);
	}

	return '';
}

function extractFirstFileLikeArg(args) {
	for (const arg of args) {
		const token = stripWrappingQuotes(arg);
		if (!token || token.startsWith('-')) {
			continue;
		}

		return path.basename(token);
	}

	return '';
}

function stripWrappingQuotes(value) {
	if (!value) {
		return '';
	}

	return value.replace(/^['"]|['"]$/g, '');
}

function trimTrailingSlash(value) {
	if (typeof value !== 'string' || !value) {
		return '';
	}

	return value.endsWith('/') ? value.slice(0, -1) : value;
}

function trimToLength(value, maxLength) {
	const safeValue = typeof value === 'string' ? value : String(value || '');
	if (!Number.isFinite(maxLength) || maxLength <= 0 || safeValue.length <= maxLength) {
		return safeValue;
	}
	return safeValue.slice(safeValue.length - maxLength);
}

function appendTerminalChunk(state, chunk) {
	state.chunks.push(String(chunk || ''));
	const maxLength = Number.isFinite(state.maxBufferLength) ? state.maxBufferLength : DEFAULT_CONFIG.maxTerminalCharacters * 2;
	const combined = state.chunks.join('');
	if (combined.length > maxLength) {
		state.chunks = [combined.slice(-maxLength)];
	}
}

function wait(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function doFetch(url, options) {
	const fetchImpl = testFetchOverride || globalThis.fetch;
	if (typeof fetchImpl !== 'function') {
		throw new Error('Fetch is not available in this environment.');
	}

	return fetchImpl(url, options);
}

async function buildProviderHttpError(providerName, response) {
	const details = await readResponseDetails(response);
	const statusLine = `${providerName} request failed with status ${response.status}.`;
	if (!details) {
		return new Error(statusLine);
	}

	const hint = providerName === 'Ollama' ? getOllamaHint(details) : '';
	const message = [statusLine, details, hint].filter(Boolean).join(' ');
	return new Error(message);
}

async function readResponseDetails(response) {
	try {
		const bodyText = sanitizeTerminalText(await response.text());
		if (!bodyText) {
			return '';
		}

		const parsed = tryParseJson(bodyText);
		if (parsed && typeof parsed.error === 'string' && parsed.error.trim()) {
			return trimToLength(parsed.error.trim(), 240);
		}

		return trimToLength(bodyText, 240);
	} catch {
		return '';
	}
}

function tryParseJson(value) {
	try {
		return JSON.parse(value);
	} catch {
		return undefined;
	}
}

function getOllamaHint(details) {
	const lowered = details.toLowerCase();
	if (lowered.includes('not found')) {
		return 'Check that the selected Ollama model is installed with "ollama pull".';
	}

	if (lowered.includes('memory') || lowered.includes('cuda') || lowered.includes('gpu')) {
		return 'Try a smaller Ollama model or free up system memory.';
	}

	if (lowered.includes('connection refused') || lowered.includes('failed to connect')) {
		return 'Make sure the Ollama server is running on the configured base URL.';
	}

	return '';
}

function setTestConfigOverride(value) {
	testConfigOverride = value;
}

function setTestFetchOverride(value) {
	testFetchOverride = value;
}

function resetTestState() {
	testConfigOverride = undefined;
	testFetchOverride = undefined;
	latestTerminalError = undefined;
	executionState.clear();
}

module.exports = {
	activate,
	deactivate,
	__test: {
		MASTER_PROMPT,
		NO_CODE_PLACEHOLDER,
		appendTerminalChunk,
		buildFallbackOutput,
		buildProviderHttpError,
		buildPrompt,
		getSecret,
		getOllamaHint,
		isRealErrorOutput,
		normalizeCapturedOutput,
		normalizeModelOutput,
		requestExplanation,
		readResponseDetails,
		sanitizeTerminalText,
		simplifyCommandLine,
		summarizeCommandLine,
		setTestConfigOverride,
		setTestFetchOverride,
		resetTestState,
		trimToLength,
		trimTrailingSlash
	}
};
