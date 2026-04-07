/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IndexedDB } from '../../../../base/browser/indexedDB.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IVectorStoreService, IVectorStoreEntry, IVectorSearchResult, IVectorStoreStats } from '../common/vectorStoreService.js';
import type { ICodeChunk } from '../common/codeChunk.js';

const STORE_CHUNKS = 'chunks';
const STORE_META = 'meta';
const DB_VERSION = 1;

/**
 * Stored entry format in IndexedDB
 */
interface IStoredChunkEntry {
	chunk: ICodeChunk;
	/** Stored as plain number array for IndexedDB structured clone */
	vector: number[];
}

interface IStoredFileMeta {
	uri: string;
	contentHash: string;
	chunkCount: number;
	indexedAt: number;
}

/**
 * Vector store backed by IndexedDB.
 * Vectors are stored pre-normalized so search uses dot product only.
 */
export class VectorStoreService implements IVectorStoreService {
	declare readonly _serviceBrand: undefined;

	private _db: IndexedDB | undefined;
	private _workspaceId: string | undefined;

	// In-memory cache for fast similarity search
	private _vectorCache: Map<string, { chunk: ICodeChunk; vector: Float32Array }> | undefined;
	private _cacheValid = false;

	constructor(
		@ILogService private readonly _logService: ILogService,
	) { }

	async initialize(workspaceId: string): Promise<void> {
		if (this._db && this._workspaceId === workspaceId) {
			return;
		}

		this._workspaceId = workspaceId;
		const dbName = `intellistudio-vectors-${workspaceId}`;

		try {
			this._db = await IndexedDB.create(dbName, DB_VERSION, [STORE_CHUNKS, STORE_META]);
			this._logService.info(`[VectorStore] Initialized database: ${dbName}`);
		} catch (err) {
			this._logService.error(`[VectorStore] Failed to initialize database`, err);
			throw err;
		}

		this._cacheValid = false;
		this._vectorCache = undefined;
	}

	async upsert(entries: IVectorStoreEntry[]): Promise<void> {
		if (!this._db || !entries.length) {
			return;
		}

		// Group entries by file URI for meta updates
		const fileChunkCounts = new Map<string, { count: number; hash: string }>();

		for (const entry of entries) {
			const key = this._chunkKey(entry.chunk);
			const stored: IStoredChunkEntry = {
				chunk: entry.chunk,
				vector: Array.from(entry.vector),
			};

			await this._db.runInTransaction(STORE_CHUNKS, 'readwrite', store => store.put(stored, key));

			const existing = fileChunkCounts.get(entry.chunk.uri) ?? { count: 0, hash: entry.chunk.contentHash };
			existing.count++;
			fileChunkCounts.set(entry.chunk.uri, existing);
		}

		// Update file meta
		for (const [uri, info] of fileChunkCounts) {
			const meta: IStoredFileMeta = {
				uri,
				contentHash: info.hash,
				chunkCount: info.count,
				indexedAt: Date.now(),
			};
			await this._db.runInTransaction(STORE_META, 'readwrite', store => store.put(meta, uri));
		}

		this._cacheValid = false;
		this._logService.trace(`[VectorStore] Upserted ${entries.length} entries`);
	}

	async deleteByUri(uri: string): Promise<void> {
		if (!this._db) {
			return;
		}

		// Get all keys for this URI from chunks store
		const allEntries = await this._getAllChunkEntries();
		const keysToDelete: string[] = [];

		for (const [key, entry] of allEntries) {
			if (entry.chunk.uri === uri) {
				keysToDelete.push(key);
			}
		}

		for (const key of keysToDelete) {
			await this._db.runInTransaction(STORE_CHUNKS, 'readwrite', store => store.delete(key));
		}

		// Delete file meta
		await this._db.runInTransaction(STORE_META, 'readwrite', store => store.delete(uri));

		this._cacheValid = false;
		this._logService.trace(`[VectorStore] Deleted ${keysToDelete.length} entries for ${uri}`);
	}

	async search(queryVector: Float32Array, topK: number): Promise<IVectorSearchResult[]> {
		await this._ensureCache();

		if (!this._vectorCache || this._vectorCache.size === 0) {
			return [];
		}

		// Brute-force dot product search (vectors are pre-normalized)
		const results: IVectorSearchResult[] = [];

		// Min-heap for top-K (keep track of minimum score in results)
		let minScore = -Infinity;

		for (const entry of this._vectorCache.values()) {
			const score = dotProduct(queryVector, entry.vector);

			if (results.length < topK) {
				results.push({ chunk: entry.chunk, score });
				if (results.length === topK) {
					// Find actual minimum
					minScore = Math.min(...results.map(r => r.score));
				}
			} else if (score > minScore) {
				// Replace the entry with the lowest score
				let minIdx = 0;
				for (let i = 1; i < results.length; i++) {
					if (results[i].score < results[minIdx].score) {
						minIdx = i;
					}
				}
				results[minIdx] = { chunk: entry.chunk, score };
				minScore = Math.min(...results.map(r => r.score));
			}
		}

		// Sort by score descending
		results.sort((a, b) => b.score - a.score);

		return results;
	}

	async getIndexedFileHashes(): Promise<Map<string, string>> {
		if (!this._db) {
			return new Map();
		}

		const metaEntries = await this._db.getKeyValues<IStoredFileMeta>(STORE_META, isStoredFileMeta);
		const result = new Map<string, string>();

		for (const [uri, meta] of metaEntries) {
			result.set(uri, meta.contentHash);
		}

		return result;
	}

	async getStats(): Promise<IVectorStoreStats> {
		if (!this._db) {
			return { totalChunks: 0, totalFiles: 0 };
		}

		const metaEntries = await this._db.getKeyValues<IStoredFileMeta>(STORE_META, isStoredFileMeta);
		let totalChunks = 0;

		for (const meta of metaEntries.values()) {
			totalChunks += meta.chunkCount;
		}

		return { totalChunks, totalFiles: metaEntries.size };
	}

	async clear(): Promise<void> {
		if (!this._db) {
			return;
		}

		await this._db.runInTransaction(STORE_CHUNKS, 'readwrite', store => store.clear());
		await this._db.runInTransaction(STORE_META, 'readwrite', store => store.clear());

		this._vectorCache = undefined;
		this._cacheValid = false;
		this._logService.info('[VectorStore] Cleared all data');
	}

	// ─── Internal helpers ────────────────────────────────────────

	private _chunkKey(chunk: ICodeChunk): string {
		return `${chunk.uri}#${chunk.startLine}`;
	}

	private async _getAllChunkEntries(): Promise<Map<string, IStoredChunkEntry>> {
		if (!this._db) {
			return new Map();
		}
		return this._db.getKeyValues<IStoredChunkEntry>(STORE_CHUNKS, isStoredChunkEntry);
	}

	private async _ensureCache(): Promise<void> {
		if (this._cacheValid && this._vectorCache) {
			return;
		}

		const entries = await this._getAllChunkEntries();
		this._vectorCache = new Map();

		for (const [key, entry] of entries) {
			this._vectorCache.set(key, {
				chunk: entry.chunk,
				vector: new Float32Array(entry.vector),
			});
		}

		this._cacheValid = true;
		this._logService.trace(`[VectorStore] Loaded ${this._vectorCache.size} vectors into cache`);
	}
}

// ─── Utility functions ───────────────────────────────────────────

function dotProduct(a: Float32Array, b: Float32Array): number {
	let sum = 0;
	for (let i = 0; i < a.length; i++) {
		sum += a[i] * b[i];
	}
	return sum;
}

function isStoredChunkEntry(value: unknown): value is IStoredChunkEntry {
	return typeof value === 'object' && value !== null && 'chunk' in value && 'vector' in value;
}

function isStoredFileMeta(value: unknown): value is IStoredFileMeta {
	return typeof value === 'object' && value !== null && 'uri' in value && 'contentHash' in value;
}

// ─── Registration ────────────────────────────────────────────────

registerSingleton(IVectorStoreService, VectorStoreService, InstantiationType.Delayed);
