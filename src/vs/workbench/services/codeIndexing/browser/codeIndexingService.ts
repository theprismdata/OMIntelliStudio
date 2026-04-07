/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ISearchService, QueryType } from '../../../services/search/common/search.js';
import { ICodeIndexingService, ICodeIndexingProgress, ICodeIndexingStats } from '../common/codeIndexingService.js';
import { ICodeChunkingService } from '../common/codeChunkingService.js';
import { IVectorStoreService, IVectorStoreEntry } from '../common/vectorStoreService.js';
import { IEmbeddingService } from './embeddingService.js';

// File extensions to index (most common code files)
const INDEXABLE_EXTENSIONS = new Set([
	'.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
	'.py', '.java', '.go', '.rs', '.rb', '.php',
	'.c', '.cpp', '.cc', '.h', '.hpp',
	'.cs', '.css', '.sh', '.bash', '.ps1',
]);

// Extensions → languageId mapping
const EXT_TO_LANGUAGE: Record<string, string> = {
	'.ts': 'typescript', '.tsx': 'typescriptreact',
	'.js': 'javascript', '.jsx': 'javascriptreact',
	'.mjs': 'javascript', '.cjs': 'javascript',
	'.py': 'python', '.java': 'java',
	'.go': 'go', '.rs': 'rust',
	'.rb': 'ruby', '.php': 'php',
	'.c': 'c', '.cpp': 'cpp', '.cc': 'cpp',
	'.h': 'cpp', '.hpp': 'cpp',
	'.cs': 'csharp', '.css': 'css',
	'.sh': 'shellscript', '.bash': 'shellscript',
	'.ps1': 'powershell',
};

const FILE_BATCH_SIZE = 10;
const EMBEDDING_BATCH_SIZE = 32;
const MAX_FILE_SIZE = 512 * 1024; // 512KB — skip very large files

// Path segments to skip entirely
const EXCLUDED_DIRS = [
	'/node_modules/',
	'/.git/',
	'/dist/',
	'/build/',
	'/out/',
	'/.build/',
	'/vendor/',
	'/__pycache__/',
	'/.next/',
	'/coverage/',
	'/test/',
	'/tests/',
	'/.vscode-test/',
];

export class CodeIndexingService extends Disposable implements ICodeIndexingService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeProgress = this._register(new Emitter<ICodeIndexingProgress>());
	readonly onDidChangeProgress: Event<ICodeIndexingProgress> = this._onDidChangeProgress.event;

	private _isIndexing = false;
	private _isReady = false;
	private _cancellation: CancellationTokenSource | undefined;

	get isIndexing(): boolean { return this._isIndexing; }
	get isReady(): boolean { return this._isReady; }

	constructor(
		@ICodeChunkingService private readonly _chunkingService: ICodeChunkingService,
		@IEmbeddingService private readonly _embeddingService: IEmbeddingService,
		@IVectorStoreService private readonly _vectorStore: IVectorStoreService,
		@IFileService private readonly _fileService: IFileService,
		@ISearchService private readonly _searchService: ISearchService,
		@IWorkspaceContextService private readonly _workspaceService: IWorkspaceContextService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._registerFileWatcher();
	}

	async startIndexing(): Promise<void> {
		if (this._isIndexing) {
			this._logService.info('[CodeIndexing] Already indexing, skipping');
			return;
		}

		const folders = this._workspaceService.getWorkspace().folders;
		if (folders.length === 0) {
			this._logService.info('[CodeIndexing] No workspace folders, skipping');
			return;
		}

		this._isIndexing = true;
		this._cancellation = new CancellationTokenSource();
		const token = this._cancellation.token;

		try {
			// Initialize vector store with workspace ID
			const workspaceId = this._workspaceService.getWorkspace().id;
			await this._vectorStore.initialize(workspaceId);

			// Phase 1: Scan workspace files
			this._emitProgress('scanning', 0, 0, 'Scanning workspace files...');
			const filesToIndex = await this._scanWorkspace();
			this._logService.info(`[CodeIndexing] Found ${filesToIndex.length} indexable files`);

			if (token.isCancellationRequested) { return; }

			// Phase 2: Determine which files need (re-)indexing
			const existingHashes = await this._vectorStore.getIndexedFileHashes();
			const filesToProcess: URI[] = [];
			const filesToRemove: string[] = [];

			// Find new or changed files
			for (const fileUri of filesToIndex) {
				const uriStr = fileUri.toString();
				// We'll check content hash after reading the file
				// For now, re-index if not in the store
				if (!existingHashes.has(uriStr)) {
					filesToProcess.push(fileUri);
				}
				existingHashes.delete(uriStr); // Mark as still present
			}

			// Remaining entries in existingHashes are deleted files
			for (const deletedUri of existingHashes.keys()) {
				filesToRemove.push(deletedUri);
			}

			// Remove stale entries
			for (const uri of filesToRemove) {
				await this._vectorStore.deleteByUri(uri);
			}

			if (filesToProcess.length === 0) {
				this._logService.info('[CodeIndexing] All files up to date');
				this._emitProgress('complete', filesToIndex.length, filesToIndex.length, 'Index is up to date');
				this._isReady = true;
				return;
			}

			this._logService.info(`[CodeIndexing] Need to index ${filesToProcess.length} files (${filesToRemove.length} stale removed)`);

			// Phase 3: Process files in batches
			let processedCount = 0;
			const totalFiles = filesToProcess.length;

			for (let i = 0; i < filesToProcess.length; i += FILE_BATCH_SIZE) {
				if (token.isCancellationRequested) { return; }

				const batch = filesToProcess.slice(i, i + FILE_BATCH_SIZE);
				try {
					await this._processFileBatch(batch, token);
				} catch (err) {
					this._logService.warn(`[CodeIndexing] Batch ${i / FILE_BATCH_SIZE} failed, skipping`, err);
				}

				processedCount += batch.length;
				if (processedCount % 100 === 0 || processedCount === totalFiles) {
					this._logService.info(`[CodeIndexing] Progress: ${processedCount}/${totalFiles} files`);
				}
				this._emitProgress('embedding', processedCount, totalFiles,
					`Indexing files: ${processedCount}/${totalFiles}`);

				// Yield between batches
				await this._idle();
			}

			this._emitProgress('complete', totalFiles, totalFiles,
				`Indexing complete: ${totalFiles} files`);
			this._isReady = true;

			const stats = await this._vectorStore.getStats();
			this._logService.info(`[CodeIndexing] Complete: ${stats.totalFiles} files, ${stats.totalChunks} chunks`);

		} catch (err) {
			this._logService.error('[CodeIndexing] Indexing failed', err);
			this._emitProgress('error', 0, 0, `Indexing error: ${err}`);
		} finally {
			this._isIndexing = false;
			this._cancellation?.dispose();
			this._cancellation = undefined;
		}
	}

	async reindexFile(uri: URI): Promise<void> {
		if (!this._isReady) {
			return; // Don't do incremental updates before initial indexing is done
		}

		try {
			const ext = this._getExtension(uri);
			if (!INDEXABLE_EXTENSIONS.has(ext)) {
				return;
			}

			const languageId = EXT_TO_LANGUAGE[ext];
			if (!languageId) {
				return;
			}

			this._logService.trace(`[CodeIndexing] Re-indexing file: ${uri.fsPath}`);

			// Delete existing entries for this file
			await this._vectorStore.deleteByUri(uri.toString());

			// Read, chunk, embed, store
			const cts = new CancellationTokenSource();
			try {
				await this._processFileBatch([uri], cts.token);
			} finally {
				cts.dispose();
			}
		} catch (err) {
			this._logService.warn(`[CodeIndexing] Failed to re-index ${uri.fsPath}`, err);
		}
	}

	async getStats(): Promise<ICodeIndexingStats> {
		const stats = await this._vectorStore.getStats();
		return {
			...stats,
			isReady: this._isReady,
		};
	}

	// ─── File scanning ───────────────────────────────────────────

	private async _scanWorkspace(): Promise<URI[]> {
		const folders = this._workspaceService.getWorkspace().folders;
		const allFiles: URI[] = [];

		for (const folder of folders) {
			const result = await this._searchService.fileSearch({
				type: QueryType.File,
				folderQueries: [{ folder: folder.uri }],
				maxResults: 100_000,
			});

			for (const match of result.results) {
				const ext = this._getExtension(match.resource);
				if (!INDEXABLE_EXTENSIONS.has(ext)) {
					continue;
				}
				// Skip excluded directories
				const path = match.resource.path;
				if (EXCLUDED_DIRS.some(dir => path.includes(dir))) {
					continue;
				}
				allFiles.push(match.resource);
			}
		}

		return allFiles;
	}

	// ─── Batch processing ────────────────────────────────────────

	private async _processFileBatch(files: URI[], token: import('../../../../base/common/cancellation.js').CancellationToken): Promise<void> {
		const allEntries: IVectorStoreEntry[] = [];

		// Step 1: Read and chunk all files
		const allChunks: { content: string; chunk: import('../common/codeChunk.js').ICodeChunk }[] = [];

		for (const fileUri of files) {
			if (token.isCancellationRequested) { return; }

			try {
				const ext = this._getExtension(fileUri);
				const languageId = EXT_TO_LANGUAGE[ext];
				if (!languageId) { continue; }

				const stat = await this._fileService.stat(fileUri);
				if (stat.size > MAX_FILE_SIZE) {
					this._logService.trace(`[CodeIndexing] Skipping large file: ${fileUri.fsPath} (${stat.size} bytes)`);
					continue;
				}

				const content = (await this._fileService.readFile(fileUri)).value.toString();
				if (!content.trim()) { continue; }

				const chunks = await this._chunkingService.chunkFile(fileUri, content, languageId);
				for (const chunk of chunks) {
					allChunks.push({ content: chunk.content, chunk });
				}
			} catch (err) {
				this._logService.warn(`[CodeIndexing] Failed to process ${fileUri.fsPath}`, err);
			}
		}

		if (allChunks.length === 0) {
			return;
		}

		// Step 2: Generate embeddings in batches
		for (let i = 0; i < allChunks.length; i += EMBEDDING_BATCH_SIZE) {
			if (token.isCancellationRequested) { return; }

			const batch = allChunks.slice(i, i + EMBEDDING_BATCH_SIZE);
			const texts = batch.map(c => c.content);

			try {
				const vectors = await this._embeddingService.computeEmbeddings(texts, token);

				for (let j = 0; j < batch.length; j++) {
					const vector = new Float32Array(vectors[j]);
					// Normalize the vector (L2 norm)
					normalize(vector);
					allEntries.push({ chunk: batch[j].chunk, vector });
				}
			} catch (err) {
				this._logService.warn(`[CodeIndexing] Embedding batch failed`, err);
			}
		}

		// Step 3: Store in vector DB
		if (allEntries.length > 0) {
			try {
				await this._vectorStore.upsert(allEntries);
			} catch (err) {
				this._logService.warn(`[CodeIndexing] Vector store upsert failed for ${allEntries.length} entries`, err);
			}
		}
	}

	// ─── File watcher ────────────────────────────────────────────

	private _registerFileWatcher(): void {
		this._register(this._fileService.onDidFilesChange(e => {
			for (const change of e.rawAdded ?? []) {
				this.reindexFile(change);
			}
			for (const change of e.rawUpdated ?? []) {
				this.reindexFile(change);
			}
			for (const change of e.rawDeleted ?? []) {
				this._vectorStore.deleteByUri(change.toString());
			}
		}));
	}

	// ─── Helpers ─────────────────────────────────────────────────

	private _getExtension(uri: URI): string {
		const path = uri.path;
		const lastDot = path.lastIndexOf('.');
		return lastDot >= 0 ? path.substring(lastDot).toLowerCase() : '';
	}

	private _emitProgress(phase: ICodeIndexingProgress['phase'], processedFiles: number, totalFiles: number, message?: string): void {
		this._onDidChangeProgress.fire({ phase, processedFiles, totalFiles, message });
	}

	private _idle(): Promise<void> {
		return new Promise(resolve => {
			if (typeof requestIdleCallback === 'function') {
				requestIdleCallback(() => resolve());
			} else {
				setTimeout(resolve, 16);
			}
		});
	}
}

// ─── Vector normalization ────────────────────────────────────────

function normalize(vector: Float32Array): void {
	let norm = 0;
	for (let i = 0; i < vector.length; i++) {
		norm += vector[i] * vector[i];
	}
	norm = Math.sqrt(norm);
	if (norm > 0) {
		for (let i = 0; i < vector.length; i++) {
			vector[i] /= norm;
		}
	}
}

// ─── Registration ────────────────────────────────────────────────

registerSingleton(ICodeIndexingService, CodeIndexingService, InstantiationType.Delayed);
