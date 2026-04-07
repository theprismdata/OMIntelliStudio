/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { IWorkbenchContribution, WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import { ICodeIndexingService } from '../common/codeIndexingService.js';
import { IVectorStoreService } from '../common/vectorStoreService.js';
import { ILogService } from '../../../../platform/log/common/log.js';

declare const globalThis: any;

/**
 * Workbench contribution that triggers code indexing after workspace startup.
 * Delays 5 seconds to avoid competing with workspace restoration.
 */
class CodeIndexingContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.codeIndexing';

	constructor(
		@ICodeIndexingService private readonly _codeIndexingService: ICodeIndexingService,
		@IVectorStoreService private readonly _vectorStore: IVectorStoreService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();

		// Delay indexing to not interfere with workspace startup
		const timer = setTimeout(() => {
			this._logService.info('[CodeIndexing] Starting workspace code indexing...');
			this._codeIndexingService.startIndexing();
		}, 5000);

		this._register({
			dispose: () => clearTimeout(timer),
		});

		// Log progress events
		this._register(this._codeIndexingService.onDidChangeProgress(progress => {
			if (progress.phase === 'complete') {
				this._logService.info(`[CodeIndexing] ${progress.message}`);
			} else if (progress.phase === 'error') {
				this._logService.error(`[CodeIndexing] ${progress.message}`);
			}
		}));

		// Expose global debug functions for console access
		this._registerDebugGlobals();
	}

	private _registerDebugGlobals(): void {
		const indexingService = this._codeIndexingService;
		const vectorStore = this._vectorStore;

		globalThis._codeIndexing = {
			/** Get current indexing status */
			status: async () => {
				const stats = await indexingService.getStats();
				console.log(`[CodeIndexing] Files: ${stats.totalFiles}, Chunks: ${stats.totalChunks}, Ready: ${stats.isReady}, Indexing: ${indexingService.isIndexing}`);
				return stats;
			},
			/** Get vector store stats */
			dbStats: async () => {
				const stats = await vectorStore.getStats();
				console.log(`[VectorStore] Files: ${stats.totalFiles}, Chunks: ${stats.totalChunks}`);
				return stats;
			},
			/** Restart indexing */
			reindex: () => indexingService.startIndexing(),
		};

		this._logService.info('[CodeIndexing] Debug: use _codeIndexing.status() / _codeIndexing.dbStats() in console');
	}
}

registerWorkbenchContribution2(
	CodeIndexingContribution.ID,
	CodeIndexingContribution,
	WorkbenchPhase.Eventually,
);
