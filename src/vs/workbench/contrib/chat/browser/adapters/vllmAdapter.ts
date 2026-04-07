/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IRequestService, asText } from '../../../../../platform/request/common/request.js';
import { IChatMessage, IChatResponsePart, ILanguageModelChatResponse } from '../../common/languageModels.js';
import { ICustomLMValidationResult, IOpenAITool, messagesToOpenAI, unsanitizeToolName } from './openAIAdapter.js';

export interface IVllmAdapterConfig {
	readonly baseUrl: string;
	readonly apiKey: string | undefined;
	readonly modelId: string;
	/** Defaults to 'v3'. v3 uses /v3/chat/completions; v1 uses /v1/chat/completions. */
	readonly endpointVersion?: 'v1' | 'v3';
}

interface IVllmResponse {
	choices: Array<{
		message: {
			content: string | null;
			reasoning?: string | null;
			tool_calls?: Array<{
				id: string;
				type: 'function';
				function: { name: string; arguments: string };
			}>;
		};
		finish_reason: string;
	}>;
}

/**
 * Some models (e.g. CEN-35B) sometimes emit tool calls as XML in the
 * `reasoning` or `content` field instead of using the `tool_calls` array.
 * This function extracts them as a fallback.
 */
function parseToolCallsFromText(text: string): Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }> {
	const results: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }> = [];

	// Match <tool_call>...<function=NAME>...<parameter=KEY>VALUE</parameter>...</function></tool_call>
	// or JSON-style tool calls in reasoning
	const toolCallRegex = /<tool_call>\s*<function=(\w+)>([\s\S]*?)<\/function>\s*<\/tool_call>/g;
	let match;
	while ((match = toolCallRegex.exec(text)) !== null) {
		const funcName = match[1];
		const body = match[2];
		const params: Record<string, string> = {};

		const paramRegex = /<parameter=(\w+)>\s*([\s\S]*?)\s*<\/parameter>/g;
		let paramMatch;
		while ((paramMatch = paramRegex.exec(body)) !== null) {
			params[paramMatch[1]] = paramMatch[2].trim();
		}

		results.push({
			id: `fallback-${Date.now()}-${results.length}`,
			type: 'function',
			function: {
				name: funcName,
				arguments: JSON.stringify(params),
			},
		});
	}

	return results;
}

function getChatCompletionsPath(endpointVersion: 'v1' | 'v3' | undefined): string {
	return endpointVersion === 'v1' ? '/v1/chat/completions' : '/v3/chat/completions';
}

function getModelsPath(endpointVersion: 'v1' | 'v3' | undefined): string {
	return endpointVersion === 'v1' ? '/v1/models' : '/v3/models';
}

export async function sendVllmChatRequest(
	config: IVllmAdapterConfig,
	messages: IChatMessage[],
	requestService: IRequestService,
	token: CancellationToken,
	tools?: IOpenAITool[],
): Promise<ILanguageModelChatResponse> {

	const path = getChatCompletionsPath(config.endpointVersion);
	const url = config.baseUrl.replace(/\/$/, '') + path;
	const headers: Record<string, string> = {
		'Content-Type': 'application/json',
	};
	if (config.apiKey) {
		headers['Authorization'] = `Bearer ${config.apiKey}`;
	}

	const requestBody: Record<string, unknown> = {
		model: config.modelId,
		messages: messagesToOpenAI(messages),
		stream: false,
	};
	if (tools && tools.length > 0) {
		requestBody['tools'] = tools;
	}

	console.log(`[vLLM] POST ${url} — model: ${config.modelId}, messages: ${messages.length}, tools: ${tools?.length ?? 0}`);

	const responseText = await requestService.request({
		type: 'POST',
		url,
		headers,
		data: JSON.stringify(requestBody),
		callSite: 'vllmAdapter',
	}, token).then(asText);

	if (!responseText) {
		throw new Error('Empty response from vLLM endpoint');
	}

	console.log(`[vLLM] Raw response (first 500 chars):`, responseText.slice(0, 500));

	// Detect HTML error pages returned by a proxy (e.g. nginx 413/502) before attempting JSON.parse.
	const trimmed = responseText.trimStart();
	if (trimmed.startsWith('<!') || trimmed.startsWith('<html') || trimmed.startsWith('<HTML')) {
		// Try to extract a meaningful HTTP status hint from common patterns.
		const statusMatch = trimmed.match(/<title[^>]*>([^<]{1,120})<\/title>/i);
		const hint = statusMatch ? ` (${statusMatch[1].trim()})` : '';
		throw new Error(
			`vLLM endpoint returned an HTML error page instead of JSON${hint}. ` +
			`This usually means the request was rejected by a proxy (e.g. 413 Request Entity Too Large, 502 Bad Gateway). ` +
			`Check the server logs or reduce the conversation history size.`
		);
	}

	const parsed = JSON.parse(responseText) as IVllmResponse;
	const choice = parsed.choices?.[0];
	const content = choice?.message?.content ?? '';
	const reasoning = choice?.message?.reasoning ?? '';
	let toolCalls = choice?.message?.tool_calls;

	// Fallback: some models emit tool calls as XML in reasoning/content instead of tool_calls
	const hasNativeToolCalls = toolCalls && toolCalls.length > 0;
	if (!hasNativeToolCalls && (reasoning || content)) {
		const fallback = parseToolCallsFromText(reasoning + '\n' + content);
		if (fallback.length > 0) {
			toolCalls = fallback;
			console.log(`[vLLM] Recovered ${fallback.length} tool call(s) from reasoning/content text`);
		}
	}

	// Strip <tool_call> XML blocks from display text so they are never shown to the user.
	const stripToolCallXml = (text: string) => text.replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '').trim();
	const displayContent = stripToolCallXml(content);
	const displayReasoning = stripToolCallXml(reasoning);

	const hasAnyToolCalls = toolCalls && toolCalls.length > 0;

	console.log(`[vLLM] Parsed — content length: ${content.length}, reasoning length: ${reasoning.length}, toolCalls: ${toolCalls?.length ?? 0}, finish_reason: ${choice?.finish_reason}`);

	const parts: IChatResponsePart[] = [];

	// tool_use parts are placed BEFORE text so that chatSetupProviders can detect them
	// before deciding whether to stream the text to the UI immediately.
	if (hasAnyToolCalls) {
		for (const tc of toolCalls!) {
			let parameters: Record<string, unknown> = {};
			try {
				parameters = JSON.parse(tc.function.arguments);
			} catch {
				// malformed JSON from model
			}
			parts.push({
				type: 'tool_use',
				name: unsanitizeToolName(tc.function.name),
				toolCallId: tc.id,
				parameters,
			});
		}
	}

	// Determine display text:
	// - If both content and reasoning exist → reasoning is internal thinking, content is the answer.
	// - If only content → show as text.
	// - If only reasoning AND no tool calls → show as text (reasoning-only model final response).
	// - If only reasoning WITH tool calls → suppress (intermediate thinking, not for the user).
	if (displayContent && displayReasoning) {
		parts.push({ type: 'thinking', value: displayReasoning });
		parts.push({ type: 'text', value: displayContent });
	} else if (displayContent) {
		parts.push({ type: 'text', value: displayContent });
	} else if (displayReasoning && !hasAnyToolCalls) {
		parts.push({ type: 'text', value: displayReasoning });
	}

	const stream = (async function* () {
		yield parts;
	})();

	return {
		stream,
		result: Promise.resolve(null),
	};
}

/**
 * Validates connectivity to a vLLM endpoint by calling GET /v3/models (or /v1/models).
 */
export async function validateVllmConfiguration(
	baseUrl: string,
	apiKey: string | undefined,
	endpointVersion: 'v1' | 'v3' | undefined,
	requestService: IRequestService,
	token: CancellationToken
): Promise<ICustomLMValidationResult> {

	const path = getModelsPath(endpointVersion);
	const url = baseUrl.replace(/\/$/, '') + path;
	const headers: Record<string, string> = {};
	if (apiKey) {
		headers['Authorization'] = `Bearer ${apiKey}`;
	}

	console.log(`[vLLM] Validating configuration: ${url} (timeout: 30s)`);
	const startTime = Date.now();

	try {
		const ctx = await requestService.request({
			type: 'GET',
			url,
			headers,
			timeout: 30000,
			callSite: 'vllmAdapter.validate',
		}, token);

		const elapsed = Date.now() - startTime;
		const statusCode = ctx.res.statusCode ?? 0;

		console.log(`[vLLM] Validation response: HTTP ${statusCode} (elapsed: ${elapsed}ms)`);

		if (statusCode === 401 || statusCode === 403) {
			console.error(`[vLLM] Authentication failed: HTTP ${statusCode}`);
			return { ok: false, error: 'auth', message: `Authentication failed (HTTP ${statusCode})` };
		}
		if (statusCode === 404) {
			console.error(`[vLLM] Endpoint not found: ${url}`);
			return { ok: false, error: 'notFound', message: `Endpoint not found (HTTP 404): ${url}` };
		}
		if (statusCode >= 200 && statusCode < 300) {
			console.log(`[vLLM] Validation successful (elapsed: ${elapsed}ms)`);
			return { ok: true };
		}

		const text = await asText(ctx);
		console.error(`[vLLM] Unexpected response: HTTP ${statusCode}, body: ${text?.slice(0, 100)}`);
		return { ok: false, error: 'invalidResponse', message: `Unexpected HTTP ${statusCode}: ${text?.slice(0, 200)}` };

	} catch (err) {
		const elapsed = Date.now() - startTime;
		const msg = err instanceof Error ? err.message : String(err);
		console.error(`[vLLM] Validation error (elapsed: ${elapsed}ms):`, msg);
		if (msg.toLowerCase().includes('timeout')) {
			console.error(`[vLLM] Timeout after ${elapsed}ms - server may be slow or unreachable`);
			return { ok: false, error: 'timeout', message: msg };
		}
		return { ok: false, error: 'networkError', message: msg };
	}
}
