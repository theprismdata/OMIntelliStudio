/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IAiEmbeddingVectorService, IAiEmbeddingVectorProvider } from '../../../services/aiEmbeddingVector/common/aiEmbeddingVectorService.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { AppResourcePath, FileAccess, nodeModulesPath } from '../../../../base/common/network.js';
import { IWebWorkerClient } from '../../../../base/common/worker/webWorker.js';
import { WebWorkerDescriptor } from '../../../../platform/webWorker/browser/webWorkerDescriptor.js';
import { IWebWorkerService } from '../../../../platform/webWorker/browser/webWorkerService.js';
import { EmbeddingWorkerHost, IEmbeddingWorker } from './embeddingWorker.protocol.js';

const DEFAULT_MODEL_ID = 'Xenova/all-MiniLM-L6-v2';

export const IEmbeddingService = createDecorator<IEmbeddingService>('embeddingService');

export interface IEmbeddingService {
	readonly _serviceBrand: undefined;
	computeEmbeddings(texts: string[], token: CancellationToken): Promise<number[][]>;
	isReady(): boolean;
}

/**
 * Embedding service that delegates computation to a Web Worker via IWebWorkerService.
 * The worker loads Transformers.js + ONNX Runtime off the main thread.
 */
export class EmbeddingService extends Disposable implements IEmbeddingService, IAiEmbeddingVectorProvider {
	declare readonly _serviceBrand: undefined;

	private _worker: IWebWorkerClient<IEmbeddingWorker> | undefined;
	private _registered = false;
	private _distDirUri: string | undefined;

	constructor(
		@IWebWorkerService private readonly _webWorkerService: IWebWorkerService,
		@IAiEmbeddingVectorService private readonly _embeddingVectorService: IAiEmbeddingVectorService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._registerAsProvider();
	}

	isReady(): boolean {
		return true;
	}

	async computeEmbeddings(texts: string[], token: CancellationToken): Promise<number[][]> {
		if (token.isCancellationRequested) {
			throw new Error('Cancelled');
		}
		if (!texts.length) {
			return [];
		}

		const worker = this._getOrCreateWorker();

		try {
			// Add 60s timeout to prevent infinite hang if Worker stops responding
			const result = await Promise.race([
				worker.proxy.$computeEmbeddings(texts),
				new Promise<never>((_, reject) =>
					setTimeout(() => reject(new Error('Embedding timeout (60s)')), 60_000)
				),
			]);
			return result;
		} catch (err) {
			this._logService.error('[EmbeddingService] Embedding computation failed', err);
			throw err;
		}
	}

	// ─── IAiEmbeddingVectorProvider ─────────────────────────────

	async provideAiEmbeddingVector(strings: string[], token: CancellationToken): Promise<number[][]> {
		return this.computeEmbeddings(strings, token);
	}

	// ─── Worker lifecycle ────────────────────────────────────────

	private _getDistDirUri(): string {
		if (!this._distDirUri) {
			const moduleLocation: AppResourcePath = `${nodeModulesPath}/@huggingface/transformers/dist/transformers.js`;
			const moduleUri = FileAccess.asBrowserUri(moduleLocation).toString(true);
			this._distDirUri = moduleUri.substring(0, moduleUri.lastIndexOf('/') + 1);
		}
		return this._distDirUri;
	}

	private _getOrCreateWorker(): IWebWorkerClient<IEmbeddingWorker> {
		if (!this._worker) {
			this._logService.info('[EmbeddingService] Creating embedding web worker');

			const workerClient = this._register(this._webWorkerService.createWorkerClient<IEmbeddingWorker>(
				new WebWorkerDescriptor({
					esmModuleLocation: FileAccess.asBrowserUri('vs/workbench/services/codeIndexing/browser/embeddingWebWorkerMain.js'),
					label: 'EmbeddingWorker'
				})
			));

			EmbeddingWorkerHost.setChannel(workerClient, {
				$getModelId: async () => DEFAULT_MODEL_ID,
				$getDistDirUri: async () => this._getDistDirUri(),
			});

			this._worker = workerClient;
		}

		return this._worker;
	}

	private _registerAsProvider(): void {
		if (!this._registered) {
			this._register(this._embeddingVectorService.registerAiEmbeddingVectorProvider(DEFAULT_MODEL_ID, this));
			this._registered = true;
			this._logService.info('[EmbeddingService] Registered as embedding vector provider');
		}
	}

	override dispose(): void {
		this._worker?.dispose();
		this._worker = undefined;
		super.dispose();
	}
}

registerSingleton(IEmbeddingService, EmbeddingService, InstantiationType.Delayed);
