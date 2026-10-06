const assert = require('assert');
const extension = require('../extension');

const helpers = extension.__test;

suite('Chikput logic suite', () => {
	setup(() => {
		helpers.resetTestState();
	});

	teardown(() => {
		helpers.resetTestState();
	});

	test('detects keyword-based terminal errors', () => {
		assert.strictEqual(helpers.isRealErrorOutput('ReferenceError: userName is not defined', 0), true);
		assert.strictEqual(helpers.isRealErrorOutput('warning: deprecated API usage', 0), true);
	});

	test('ignores successful terminal output when exit code is zero', () => {
		assert.strictEqual(helpers.isRealErrorOutput('Build succeeded. compiled successfully.', 0), false);
		assert.strictEqual(helpers.isRealErrorOutput('No issues found.', 0), false);
	});

	test('treats non-zero exit code as an error even with empty output', () => {
		const normalized = helpers.normalizeCapturedOutput('', 'npm test', 1);
		assert.match(normalized, /npm test failed with exit code 1/i);
		assert.strictEqual(helpers.isRealErrorOutput(normalized, 1), true);
	});

	test('sanitizes ANSI escape sequences and carriage returns', () => {
		const sanitized = helpers.sanitizeTerminalText('\u001b[31mError:\u001b[0m bad things\r\n');
		assert.strictEqual(sanitized, 'Error: bad things');
	});

	test('builds prompt with fallback code and trims oversized inputs from the tail', () => {
		helpers.setTestConfigOverride({
			maxTerminalCharacters: 12,
			maxCodeCharacters: 10
		});

		const prompt = helpers.buildPrompt('0123456789ABCDEFGHIJ', '');
		assert.match(prompt, /89ABCDEFGHIJ/);
		assert.match(prompt, /\[No code provided\]/);

		const codePrompt = helpers.buildPrompt('short error', 'abcdefghijklmnopqrstuvwxyz');
		assert.match(codePrompt, /qrstuvwxyz/);
	});

	test('trimToLength is defensive about non-string input', () => {
		assert.strictEqual(helpers.trimToLength(undefined, 5), '');
		assert.strictEqual(helpers.trimToLength(123456, 4), '3456');
		assert.strictEqual(helpers.trimToLength('abc', 0), 'abc');
	});

	test('appendTerminalChunk keeps only the newest buffered output', () => {
		const state = { chunks: [], maxBufferLength: 10 };
		helpers.appendTerminalChunk(state, 'hello');
		helpers.appendTerminalChunk(state, 'world');
		helpers.appendTerminalChunk(state, '!!!');

		assert.deepStrictEqual(state.chunks, ['loworld!!!']);
	});

	test('trimTrailingSlash handles empty values safely', () => {
		assert.strictEqual(helpers.trimTrailingSlash('http://localhost:11434/'), 'http://localhost:11434');
		assert.strictEqual(helpers.trimTrailingSlash(''), '');
		assert.strictEqual(helpers.trimTrailingSlash(undefined), '');
	});

	test('simplifies Java debug launcher command lines', () => {
		const summary = helpers.summarizeCommandLine({
			value: "d:; cd 'd:\\test valur'; & 'C:\\Program Files\\Java\\jdk-24\\bin\\java.exe' '-agentlib:jdwp=transport=dt_socket,server=n,suspend=y,address=localhost:55554' '-XX:+ShowCodeDetailsInExceptionMessages' '-cp' 'C:\\Users\\SriRam.A\\AppData\\Roaming\\Code\\User\\workspaceStorage\\bin' 'StudentGradeCalculator'"
		});

		assert.strictEqual(summary, 'java StudentGradeCalculator');
	});

	test('normalizes markdown drift from model output into plain text', () => {
		const output = helpers.normalizeModelOutput("⚠️ Severity:\nCritical\n\n```java\nScanner scanner = new Scanner(System.in);\n```\nUse `scanner` consistently.");
		assert.ok(!output.includes('```'));
		assert.ok(!output.includes('`scanner`'));
		assert.match(output, /Scanner scanner = new Scanner\(System\.in\);/);
		assert.match(output, /Use scanner consistently\./);
	});

	test('getSecret throws a helpful error when no API key is saved', async () => {
		const context = {
			secrets: {
				get: async () => undefined
			}
		};

		await assert.rejects(
			helpers.getSecret(context, 'openai'),
			/No API key saved for openai/i
		);
	});

	test('requestExplanation routes Ollama requests correctly', async () => {
		const calls = [];
		helpers.setTestConfigOverride({
			provider: 'ollama',
			ollamaBaseUrl: 'http://localhost:11434/',
			ollamaModel: 'test-model'
		});
		helpers.setTestFetchOverride(async (url, options) => {
			calls.push({ url, options });
			return {
				ok: true,
				async json() {
					return { response: 'ollama ok' };
				}
			};
		});

		const result = await helpers.requestExplanation({}, 'prompt text');
		assert.strictEqual(result, 'ollama ok');
		assert.strictEqual(calls[0].url, 'http://localhost:11434/api/generate');

		const body = JSON.parse(calls[0].options.body);
		assert.strictEqual(body.model, 'test-model');
		assert.strictEqual(body.prompt, 'prompt text');
		assert.strictEqual(body.stream, false);
	});

	test('requestExplanation routes OpenAI requests correctly', async () => {
		const calls = [];
		helpers.setTestConfigOverride({
			provider: 'openai',
			openaiModel: 'gpt-test'
		});
		helpers.setTestFetchOverride(async (url, options) => {
			calls.push({ url, options });
			return {
				ok: true,
				async json() {
					return {
						choices: [
							{
								message: {
									content: 'openai ok'
								}
							}
						]
					};
				}
			};
		});

		const context = {
			secrets: {
				get: async () => 'openai-key'
			}
		};

		const result = await helpers.requestExplanation(context, 'prompt text');
		assert.strictEqual(result, 'openai ok');
		assert.strictEqual(calls[0].url, 'https://api.openai.com/v1/chat/completions');
		assert.strictEqual(calls[0].options.headers.Authorization, 'Bearer openai-key');

		const body = JSON.parse(calls[0].options.body);
		assert.strictEqual(body.model, 'gpt-test');
		assert.strictEqual(body.messages[0].content, 'prompt text');
	});

	test('requestExplanation routes Claude requests correctly', async () => {
		const calls = [];
		helpers.setTestConfigOverride({
			provider: 'claude',
			claudeModel: 'claude-test'
		});
		helpers.setTestFetchOverride(async (url, options) => {
			calls.push({ url, options });
			return {
				ok: true,
				async json() {
					return {
						content: [
							{ text: 'claude ok' }
						]
					};
				}
			};
		});

		const context = {
			secrets: {
				get: async () => 'claude-key'
			}
		};

		const result = await helpers.requestExplanation(context, 'prompt text');
		assert.strictEqual(result, 'claude ok');
		assert.strictEqual(calls[0].url, 'https://api.anthropic.com/v1/messages');
		assert.strictEqual(calls[0].options.headers['x-api-key'], 'claude-key');

		const body = JSON.parse(calls[0].options.body);
		assert.strictEqual(body.model, 'claude-test');
		assert.strictEqual(body.messages[0].content, 'prompt text');
	});

	test('requestExplanation routes Gemini requests correctly', async () => {
		const calls = [];
		helpers.setTestConfigOverride({
			provider: 'gemini',
			geminiModel: 'gemini-test'
		});
		helpers.setTestFetchOverride(async (url, options) => {
			calls.push({ url, options });
			return {
				ok: true,
				async json() {
					return {
						candidates: [
							{
								content: {
									parts: [
										{ text: 'gemini ok' }
									]
								}
							}
						]
					};
				}
			};
		});

		const context = {
			secrets: {
				get: async () => 'gemini-key'
			}
		};

		const result = await helpers.requestExplanation(context, 'prompt text');
		assert.strictEqual(result, 'gemini ok');
		assert.match(calls[0].url, /models\/gemini-test:generateContent$/);
		assert.strictEqual(calls[0].options.headers['x-goog-api-key'], 'gemini-key');

		const body = JSON.parse(calls[0].options.body);
		assert.strictEqual(body.contents[0].parts[0].text, 'prompt text');
	});

	test('requestExplanation fails fast for unsupported providers', async () => {
		helpers.setTestConfigOverride({
			provider: 'not-real'
		});

		await assert.rejects(
			helpers.requestExplanation({}, 'prompt text'),
			/Unsupported provider: not-real/
		);
	});

	test('buildProviderHttpError includes parsed response details for Ollama', async () => {
		const error = await helpers.buildProviderHttpError('Ollama', {
			status: 500,
			text: async () => JSON.stringify({ error: 'model "qwen2.5-coder:7b" not found' })
		});

		assert.match(error.message, /Ollama request failed with status 500/i);
		assert.match(error.message, /model "qwen2\.5-coder:7b" not found/i);
		assert.match(error.message, /ollama pull/i);
	});

	test('readResponseDetails falls back to plain text', async () => {
		const details = await helpers.readResponseDetails({
			text: async () => 'internal server error'
		});

		assert.strictEqual(details, 'internal server error');
	});
});
