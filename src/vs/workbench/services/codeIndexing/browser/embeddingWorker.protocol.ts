/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IWebWorkerClient, IWebWorkerServer } from '../../../../base/common/worker/webWorker.js';

/**
 * Channel from main thread → embedding worker.
 * Provides configuration (model URLs, etc.) to the worker.
 */
export abstract class EmbeddingWorkerHost {
	public static CHANNEL_NAME = 'embeddingWorkerHost';

	public static getChannel(workerServer: IWebWorkerServer): EmbeddingWorkerHost {
		return workerServer.getChannel<EmbeddingWorkerHost>(EmbeddingWorkerHost.CHANNEL_NAME);
	}

	public static setChannel(workerClient: IWebWorkerClient<unknown>, obj: EmbeddingWorkerHost): void {
		workerClient.setChannel<EmbeddingWorkerHost>(EmbeddingWorkerHost.CHANNEL_NAME, obj);
	}

	/** Returns the model identifier (e.g., 'Xenova/all-MiniLM-L6-v2') */
	abstract $getModelId(): Promise<string>;

	/** Returns the dist directory URI where transformers.js and WASM files reside */
	abstract $getDistDirUri(): Promise<string>;
}

/**
 * Worker-side interface exposed to the main thread.
 */
export interface IEmbeddingWorker {
	/**
	 * Compute embeddings for an array of text strings.
	 * Returns 384-dimensional normalized vectors.
	 */
	$computeEmbeddings(texts: string[]): Promise<number[][]>;

	/** Check if the model has been loaded */
	$isModelLoaded(): Promise<boolean>;
}
