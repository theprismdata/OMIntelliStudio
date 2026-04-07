/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IWebWorkerServerRequestHandler, IWebWorkerServer } from '../../../../base/common/worker/webWorker.js';
import { EmbeddingWorkerHost, IEmbeddingWorker } from './embeddingWorker.protocol.js';

const MAX_BATCH_SIZE = 32;

export function create(workerServer: IWebWorkerServer): IWebWorkerServerRequestHandler {
	return new EmbeddingWebWorker(workerServer);
}

class EmbeddingWebWorker implements IEmbeddingWorker {
	_requestHandlerBrand: void = undefined;

	private readonly _host: EmbeddingWorkerHost;
	private _pipeline: any | undefined;
	private _loadFailed = false;
	private _loadPromise: Promise<any> | undefined;

	constructor(workerServer: IWebWorkerServer) {
		this._host = EmbeddingWorkerHost.getChannel(workerServer);
	}

	async $isModelLoaded(): Promise<boolean> {
		return !!this._pipeline;
	}

	async $computeEmbeddings(texts: string[]): Promise<number[][]> {
		if (this._loadFailed) {
			throw new Error('Embedding model failed to load');
		}
		if (!texts.length) {
			return [];
		}

		const pipe = await this._getPipeline();
		const allResults: number[][] = [];

		for (let i = 0; i < texts.length; i += MAX_BATCH_SIZE) {
			const batch = texts.slice(i, i + MAX_BATCH_SIZE);
			const output = await pipe(batch, { pooling: 'mean', normalize: true });

			const data: Float32Array = output.data;
			const dims = output.dims;
			const embeddingDim = dims[dims.length - 1];

			for (let j = 0; j < batch.length; j++) {
				const start = j * embeddingDim;
				const vector = Array.from(data.slice(start, start + embeddingDim));
				allResults.push(vector);
			}
		}

		return allResults;
	}

	private async _getPipeline(): Promise<any> {
		if (this._pipeline) {
			return this._pipeline;
		}
		if (this._loadPromise) {
			return this._loadPromise;
		}

		this._loadPromise = this._loadPipeline();
		try {
			this._pipeline = await this._loadPromise;
			return this._pipeline;
		} catch (err) {
			this._loadFailed = true;
			throw err;
		} finally {
			this._loadPromise = undefined;
		}
	}

	private async _loadPipeline(): Promise<any> {
		const modelId = await this._host.$getModelId();
		const distDirUri = await this._host.$getDistDirUri();

		console.log('[EmbeddingWorker] Starting pipeline load, distDir:', distDirUri);

		// Fetch the webpack bundle and patch paths for this worker context
		const response = await fetch(distDirUri + 'transformers.js');
		if (!response.ok) {
			throw new Error(`Failed to fetch transformers.js: ${response.status}`);
		}

		console.log('[EmbeddingWorker] Fetched transformers.js, patching paths...');
		let text = await response.text();

		// Patch webpack publicPath from blob URL to the actual dist directory
		text = text.replace(
			'__webpack_require__.p = scriptUrl;',
			`__webpack_require__.p = "${distDirUri}";`
		);

		// Patch ONNX Runtime WASM path from CDN to local dist
		text = text.replace(
			/ONNX_ENV\.wasm\.wasmPaths\s*=\s*`https:\/\/cdn\.jsdelivr\.net[^`]*`;/,
			`ONNX_ENV.wasm.wasmPaths = "${distDirUri}";`
		);

		const blob = new Blob([text], { type: 'application/javascript' });
		const blobUrl = URL.createObjectURL(blob);

		console.log('[EmbeddingWorker] Importing blob URL module...');
		let mod: any;
		try {
			mod = await import(/* @vite-ignore */ blobUrl);
		} catch (err) {
			console.error('[EmbeddingWorker] Blob import failed:', err);
			throw err;
		} finally {
			URL.revokeObjectURL(blobUrl);
		}

		if (!mod?.pipeline) {
			console.error('[EmbeddingWorker] Module keys:', Object.keys(mod || {}));
			throw new Error('pipeline function not found');
		}

		console.log('[EmbeddingWorker] Module loaded, configuring env...');

		// Configure for local model files
		if (mod.env) {
			mod.env.allowLocalModels = true;
			mod.env.allowRemoteModels = false;
			mod.env.localModelPath = distDirUri + 'models/';
			console.log('[EmbeddingWorker] localModelPath:', mod.env.localModelPath);
		}

		console.log('[EmbeddingWorker] Creating pipeline for model:', modelId);
		try {
			const pipe = await mod.pipeline('feature-extraction', modelId, {
				dtype: 'fp32',
				device: 'wasm',
			});
			console.log('[EmbeddingWorker] Pipeline created successfully!');
			return pipe;
		} catch (err) {
			console.error('[EmbeddingWorker] Pipeline creation failed:', err);
			throw err;
		}
	}
}
