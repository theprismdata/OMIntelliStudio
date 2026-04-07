/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Parser, Language, Query } from '@vscode/tree-sitter-wasm';
import { URI } from '../../../../base/common/uri.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ITreeSitterLibraryService } from '../../../../editor/common/services/treeSitter/treeSitterLibraryService.js';
import { ICodeChunkingService } from '../common/codeChunkingService.js';
import { CodeChunkType, ICodeChunk } from '../common/codeChunk.js';

// ---------------------------------------------------------------------------
// VS Code languageId → tree-sitter grammar name mapping
// ---------------------------------------------------------------------------

const LANGUAGE_TO_GRAMMAR: Record<string, string> = {
	'typescript': 'typescript',
	'typescriptreact': 'tsx',
	'javascript': 'javascript',
	'javascriptreact': 'tsx',
	'python': 'python',
	'java': 'java',
	'go': 'go',
	'rust': 'rust',
	'ruby': 'ruby',
	'php': 'php',
	'cpp': 'cpp',
	'c': 'cpp',
	'csharp': 'c-sharp',
	'css': 'css',
	'shellscript': 'bash',
	'bash': 'bash',
	'powershell': 'powershell',
};

// ---------------------------------------------------------------------------
// Per-language tree-sitter queries for semantic chunk extraction
// ---------------------------------------------------------------------------

const CHUNK_QUERIES: Record<string, string> = {
	'typescript': `
		(function_declaration) @chunk
		(class_declaration) @chunk
		(interface_declaration) @chunk
		(enum_declaration) @chunk
		(type_alias_declaration) @chunk
		(method_definition) @chunk
		(export_statement (function_declaration) @chunk)
		(export_statement (class_declaration) @chunk)
		(lexical_declaration (variable_declarator value: (arrow_function)) @chunk)
	`,
	'tsx': `
		(function_declaration) @chunk
		(class_declaration) @chunk
		(interface_declaration) @chunk
		(enum_declaration) @chunk
		(type_alias_declaration) @chunk
		(method_definition) @chunk
		(export_statement (function_declaration) @chunk)
		(export_statement (class_declaration) @chunk)
		(lexical_declaration (variable_declarator value: (arrow_function)) @chunk)
	`,
	'javascript': `
		(function_declaration) @chunk
		(class_declaration) @chunk
		(method_definition) @chunk
		(export_statement (function_declaration) @chunk)
		(export_statement (class_declaration) @chunk)
		(lexical_declaration (variable_declarator value: (arrow_function)) @chunk)
	`,
	'python': `
		(function_definition) @chunk
		(class_definition) @chunk
		(decorated_definition) @chunk
	`,
	'java': `
		(method_declaration) @chunk
		(class_declaration) @chunk
		(interface_declaration) @chunk
		(enum_declaration) @chunk
		(constructor_declaration) @chunk
	`,
	'go': `
		(function_declaration) @chunk
		(method_declaration) @chunk
		(type_declaration) @chunk
	`,
	'rust': `
		(function_item) @chunk
		(impl_item) @chunk
		(struct_item) @chunk
		(enum_item) @chunk
		(trait_item) @chunk
	`,
	'ruby': `
		(method) @chunk
		(class) @chunk
		(module) @chunk
	`,
	'php': `
		(function_definition) @chunk
		(class_declaration) @chunk
		(method_declaration) @chunk
	`,
	'cpp': `
		(function_definition) @chunk
		(class_specifier) @chunk
		(struct_specifier) @chunk
		(namespace_definition) @chunk
	`,
	'c-sharp': `
		(method_declaration) @chunk
		(class_declaration) @chunk
		(interface_declaration) @chunk
		(enum_declaration) @chunk
		(constructor_declaration) @chunk
	`,
	'bash': `
		(function_definition) @chunk
	`,
};

// ---------------------------------------------------------------------------
// Node type → CodeChunkType mapping
// ---------------------------------------------------------------------------

const NODE_TYPE_MAP: Record<string, CodeChunkType> = {
	'function_declaration': CodeChunkType.Function,
	'function_definition': CodeChunkType.Function,
	'function_item': CodeChunkType.Function,
	'arrow_function': CodeChunkType.Function,
	'method_definition': CodeChunkType.Method,
	'method_declaration': CodeChunkType.Method,
	'method': CodeChunkType.Method,
	'constructor_declaration': CodeChunkType.Method,
	'class_declaration': CodeChunkType.Class,
	'class_definition': CodeChunkType.Class,
	'class_specifier': CodeChunkType.Class,
	'class': CodeChunkType.Class,
	'interface_declaration': CodeChunkType.Interface,
	'struct_item': CodeChunkType.Class,
	'struct_specifier': CodeChunkType.Class,
	'enum_declaration': CodeChunkType.Enum,
	'enum_item': CodeChunkType.Enum,
	'trait_item': CodeChunkType.Interface,
	'impl_item': CodeChunkType.Class,
	'type_alias_declaration': CodeChunkType.Interface,
	'type_declaration': CodeChunkType.Interface,
	'namespace_definition': CodeChunkType.Module,
	'module': CodeChunkType.Module,
	'decorated_definition': CodeChunkType.Function,
	'export_statement': CodeChunkType.Export,
	'lexical_declaration': CodeChunkType.Function,
};

// Maximum characters per chunk — larger chunks are split
const MAX_CHUNK_SIZE = 2000;

// Fallback: sliding window parameters for unsupported languages
const FALLBACK_WINDOW_LINES = 50;
const FALLBACK_OVERLAP_LINES = 10;

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

export class CodeChunkingService implements ICodeChunkingService {
	declare readonly _serviceBrand: undefined;

	private _parserPromise: Promise<typeof Parser> | undefined;

	constructor(
		@ITreeSitterLibraryService private readonly _treeSitterService: ITreeSitterLibraryService,
		@ILogService private readonly _logService: ILogService,
	) { }

	getSupportedLanguages(): string[] {
		return Object.keys(LANGUAGE_TO_GRAMMAR);
	}

	async chunkFile(uri: URI, content: string, languageId: string): Promise<ICodeChunk[]> {
		if (!content.trim()) {
			return [];
		}

		const grammarId = LANGUAGE_TO_GRAMMAR[languageId];
		if (!grammarId) {
			return this._fallbackChunk(uri, content, languageId);
		}

		try {
			const language = await this._treeSitterService.getLanguagePromise(grammarId);
			if (!language) {
				this._logService.warn(`[CodeChunking] Grammar not available for ${grammarId}, using fallback`);
				return this._fallbackChunk(uri, content, languageId);
			}

			return await this._treeSitterChunk(uri, content, languageId, grammarId, language);
		} catch (err) {
			this._logService.warn(`[CodeChunking] Tree-sitter error for ${grammarId}`, err);
			return this._fallbackChunk(uri, content, languageId);
		}
	}

	// ─── Tree-sitter based chunking ──────────────────────────────

	private async _treeSitterChunk(
		uri: URI,
		content: string,
		languageId: string,
		grammarId: string,
		language: Language,
	): Promise<ICodeChunk[]> {
		const ParserCtor = await this._getParserClass();
		const parser = new ParserCtor();

		try {
			parser.setLanguage(language);
			const tree = parser.parse(content);
			if (!tree) {
				return this._fallbackChunk(uri, content, languageId);
			}

			const querySource = CHUNK_QUERIES[grammarId];
			if (!querySource) {
				// Grammar exists but no chunk query — use fallback
				return this._fallbackChunk(uri, content, languageId);
			}

			let query: Query;
			try {
				query = await this._treeSitterService.createQuery(language, querySource);
			} catch (queryErr) {
				this._logService.warn(`[CodeChunking] Query compilation failed for ${grammarId}`, queryErr);
				return this._fallbackChunk(uri, content, languageId);
			}

			const captures = query.captures(tree.rootNode);
			const uriStr = uri.toString();
			const seen = new Set<string>();
			const chunks: ICodeChunk[] = [];

			for (const capture of captures) {
				const node = capture.node;
				const startLine = node.startPosition.row + 1;
				const endLine = node.endPosition.row + 1;
				const key = `${startLine}:${endLine}`;

				// Deduplicate overlapping captures
				if (seen.has(key)) {
					continue;
				}
				seen.add(key);

				const text = node.text;
				if (!text.trim()) {
					continue;
				}

				const symbolName = this._extractSymbolName(node);
				const symbolType = NODE_TYPE_MAP[node.type] ?? CodeChunkType.Block;
				const hash = await computeHash(text);

				if (text.length > MAX_CHUNK_SIZE) {
					// Split large chunks
					const subChunks = this._splitLargeChunk(uriStr, languageId, symbolName, symbolType, text, startLine, hash);
					chunks.push(...subChunks);
				} else {
					chunks.push({
						uri: uriStr,
						language: languageId,
						symbolName,
						symbolType,
						startLine,
						endLine,
						content: text,
						contentHash: hash,
					});
				}
			}

			// Sort by start line
			chunks.sort((a, b) => a.startLine - b.startLine);

			this._logService.trace(`[CodeChunking] ${uri.fsPath}: ${chunks.length} chunks via tree-sitter (${grammarId})`);
			return chunks;

		} finally {
			parser.delete();
		}
	}

	// ─── Symbol name extraction ──────────────────────────────────

	private _extractSymbolName(node: { type: string; childForFieldName(name: string): { text: string } | null; firstNamedChild: { text: string; type: string; childForFieldName?(name: string): { text: string } | null } | null }): string {
		// Try 'name' field first (most languages use this)
		const nameNode = node.childForFieldName('name');
		if (nameNode) {
			return nameNode.text;
		}

		// For lexical_declaration with arrow functions: look for the variable name
		if (node.type === 'lexical_declaration') {
			const declarator = node.firstNamedChild;
			if (declarator?.childForFieldName) {
				const varName = declarator.childForFieldName('name');
				if (varName) {
					return varName.text;
				}
			}
		}

		// For decorated definitions (Python): look at the inner definition
		if (node.type === 'decorated_definition') {
			const innerDef = node.firstNamedChild;
			if (innerDef && innerDef.type !== 'decorator' && innerDef.childForFieldName) {
				const inner = innerDef.childForFieldName('name');
				if (inner) {
					return inner.text;
				}
			}
		}

		return '';
	}

	// ─── Split large chunks ──────────────────────────────────────

	private _splitLargeChunk(
		uri: string,
		language: string,
		symbolName: string,
		symbolType: CodeChunkType,
		content: string,
		baseStartLine: number,
		baseHash: string,
	): ICodeChunk[] {
		const lines = content.split('\n');
		const chunks: ICodeChunk[] = [];
		let currentChars = 0;
		let splitStart = 0;

		for (let i = 0; i < lines.length; i++) {
			currentChars += lines[i].length + 1; // +1 for newline

			if (currentChars >= MAX_CHUNK_SIZE || i === lines.length - 1) {
				const chunkLines = lines.slice(splitStart, i + 1);
				const chunkContent = chunkLines.join('\n');

				if (chunkContent.trim()) {
					chunks.push({
						uri,
						language,
						symbolName: chunks.length === 0 ? symbolName : `${symbolName} (part ${chunks.length + 1})`,
						symbolType,
						startLine: baseStartLine + splitStart,
						endLine: baseStartLine + i,
						content: chunkContent,
						contentHash: `${baseHash}-${chunks.length}`,
					});
				}

				splitStart = i + 1;
				currentChars = 0;
			}
		}

		return chunks;
	}

	// ─── Fallback: sliding window chunking ───────────────────────

	private async _fallbackChunk(uri: URI, content: string, languageId: string): Promise<ICodeChunk[]> {
		const lines = content.split('\n');
		const chunks: ICodeChunk[] = [];
		const uriStr = uri.toString();

		for (let start = 0; start < lines.length; start += FALLBACK_WINDOW_LINES - FALLBACK_OVERLAP_LINES) {
			const end = Math.min(start + FALLBACK_WINDOW_LINES, lines.length);
			const chunkLines = lines.slice(start, end);
			const chunkContent = chunkLines.join('\n');

			if (!chunkContent.trim()) {
				continue;
			}

			const hash = await computeHash(chunkContent);

			chunks.push({
				uri: uriStr,
				language: languageId,
				symbolName: '',
				symbolType: CodeChunkType.Block,
				startLine: start + 1,
				endLine: end,
				content: chunkContent,
				contentHash: hash,
			});

			if (end >= lines.length) {
				break;
			}
		}

		this._logService.trace(`[CodeChunking] ${uri.fsPath}: ${chunks.length} chunks via fallback`);
		return chunks;
	}

	// ─── Parser class cache ──────────────────────────────────────

	private _getParserClass(): Promise<typeof Parser> {
		if (!this._parserPromise) {
			this._parserPromise = this._treeSitterService.getParserClass();
		}
		return this._parserPromise;
	}
}

// ---------------------------------------------------------------------------
// Utility: SHA-256 hash (first 16 hex chars)
// ---------------------------------------------------------------------------

async function computeHash(text: string): Promise<string> {
	const data = new TextEncoder().encode(text);
	const hashBuffer = await globalThis.crypto.subtle.digest('SHA-256', data);
	const hashArray = new Uint8Array(hashBuffer);
	let hex = '';
	for (let i = 0; i < 8; i++) {
		hex += hashArray[i].toString(16).padStart(2, '0');
	}
	return hex;
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

registerSingleton(ICodeChunkingService, CodeChunkingService, InstantiationType.Delayed);
