/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Semantic chunk types extracted from source code via Tree-sitter AST.
 */
export const enum CodeChunkType {
	Function = 'function',
	Method = 'method',
	Class = 'class',
	Interface = 'interface',
	Enum = 'enum',
	Module = 'module',
	Import = 'import',
	Export = 'export',
	Block = 'block',
}

/**
 * A semantic code chunk extracted from a source file.
 */
export interface ICodeChunk {
	/** File URI as string */
	readonly uri: string;
	/** VS Code language ID (e.g., 'typescript', 'python') */
	readonly language: string;
	/** Symbol name (e.g., 'calculateTotal', 'MyClass'), empty for blocks */
	readonly symbolName: string;
	/** Chunk type */
	readonly symbolType: CodeChunkType;
	/** 1-based start line */
	readonly startLine: number;
	/** 1-based end line (inclusive) */
	readonly endLine: number;
	/** The actual source text of the chunk */
	readonly content: string;
	/** SHA-256 hex prefix (first 16 chars) for change detection */
	readonly contentHash: string;
}
