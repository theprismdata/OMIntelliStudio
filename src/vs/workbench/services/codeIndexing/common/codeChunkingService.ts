/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { URI } from '../../../../base/common/uri.js';
import type { ICodeChunk } from './codeChunk.js';

export const ICodeChunkingService = createDecorator<ICodeChunkingService>('codeChunkingService');

export interface ICodeChunkingService {
	readonly _serviceBrand: undefined;

	/**
	 * Parse a source file into semantic code chunks.
	 * @param uri File URI
	 * @param content File content as string
	 * @param languageId VS Code language ID (e.g., 'typescript', 'python')
	 * @returns Array of code chunks
	 */
	chunkFile(uri: URI, content: string, languageId: string): Promise<ICodeChunk[]>;

	/**
	 * Returns language IDs that have Tree-sitter grammar support.
	 */
	getSupportedLanguages(): string[];
}
