/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import type { ICodeChunk } from './codeChunk.js';

export const IVectorStoreService = createDecorator<IVectorStoreService>('vectorStoreService');

/**
 * An entry to be stored: a code chunk paired with its embedding vector.
 */
export interface IVectorStoreEntry {
	readonly chunk: ICodeChunk;
	/** Pre-normalized 384-dim embedding vector */
	readonly vector: Float32Array;
}

/**
 * A search result with a similarity score.
 */
export interface IVectorSearchResult {
	readonly chunk: ICodeChunk;
	/** Cosine similarity score (0 to 1) */
	readonly score: number;
}

export interface IVectorStoreStats {
	readonly totalChunks: number;
	readonly totalFiles: number;
}

export interface IVectorStoreService {
	readonly _serviceBrand: undefined;

	/** Initialize the store for a given workspace */
	initialize(workspaceId: string): Promise<void>;

	/** Insert or update entries (keyed by uri + startLine) */
	upsert(entries: IVectorStoreEntry[]): Promise<void>;

	/** Delete all entries for a given file URI */
	deleteByUri(uri: string): Promise<void>;

	/** Search for the top-K most similar chunks to the query vector */
	search(queryVector: Float32Array, topK: number): Promise<IVectorSearchResult[]>;

	/** Get contentHash for each indexed file URI (for incremental indexing) */
	getIndexedFileHashes(): Promise<Map<string, string>>;

	/** Get basic statistics */
	getStats(): Promise<IVectorStoreStats>;

	/** Clear all stored data */
	clear(): Promise<void>;
}
