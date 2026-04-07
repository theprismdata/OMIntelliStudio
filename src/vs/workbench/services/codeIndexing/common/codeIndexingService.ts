/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';

export const ICodeIndexingService = createDecorator<ICodeIndexingService>('codeIndexingService');

export interface ICodeIndexingProgress {
	readonly phase: 'scanning' | 'chunking' | 'embedding' | 'storing' | 'complete' | 'error';
	readonly processedFiles: number;
	readonly totalFiles: number;
	readonly message?: string;
}

export interface ICodeIndexingStats {
	readonly totalChunks: number;
	readonly totalFiles: number;
	readonly isReady: boolean;
}

export interface ICodeIndexingService {
	readonly _serviceBrand: undefined;

	readonly onDidChangeProgress: Event<ICodeIndexingProgress>;

	readonly isIndexing: boolean;
	readonly isReady: boolean;

	/** Start or resume indexing the workspace */
	startIndexing(): Promise<void>;

	/** Re-index a single file */
	reindexFile(uri: URI): Promise<void>;

	/** Get indexing statistics */
	getStats(): Promise<ICodeIndexingStats>;
}
