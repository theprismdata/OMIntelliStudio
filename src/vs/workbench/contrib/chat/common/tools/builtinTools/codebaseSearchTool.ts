/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { IAiEmbeddingVectorService } from '../../../../../services/aiEmbeddingVector/common/aiEmbeddingVectorService.js';
import { IVectorStoreService } from '../../../../../services/codeIndexing/common/vectorStoreService.js';
import { ICodeIndexingService } from '../../../../../services/codeIndexing/common/codeIndexingService.js';
import { CountTokensCallback, IToolData, IToolImpl, IToolInvocation, IToolResult, ToolDataSource, ToolProgress } from '../languageModelToolsService.js';

export const CodebaseSearchToolId = 'intellistudio_codebaseSearch';

export const CodebaseSearchToolData: IToolData = {
	id: CodebaseSearchToolId,
	source: ToolDataSource.Internal,
	displayName: 'Codebase Search',
	modelDescription: 'Search the indexed codebase using semantic similarity. Returns the most relevant code snippets (functions, classes, methods) matching a natural language query. Use this tool when you need to find code related to a concept, feature, function name, or implementation detail in the workspace.',
	canBeReferencedInPrompt: true,
	toolReferenceName: 'codebase',
	inputSchema: {
		type: 'object',
		required: ['query'],
		properties: {
			query: {
				type: 'string',
				description: 'Natural language query describing what code you are looking for. Be specific about the functionality, class name, or concept.',
			},
			topK: {
				type: 'number',
				description: 'Number of results to return. Default: 5, Max: 20.',
			},
		},
	},
};

export class CodebaseSearchTool implements IToolImpl {

	constructor(
		@IAiEmbeddingVectorService private readonly _embeddingService: IAiEmbeddingVectorService,
		@IVectorStoreService private readonly _vectorStore: IVectorStoreService,
		@ICodeIndexingService private readonly _indexingService: ICodeIndexingService,
	) { }

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		const params = invocation.parameters as { query?: string; topK?: number };
		const query = params.query;

		if (!query || typeof query !== 'string') {
			return {
				content: [{ kind: 'text', value: 'Error: A "query" parameter is required.' }],
				toolResultError: true,
			};
		}

		// Check if indexing is ready
		if (!this._indexingService.isReady) {
			return {
				content: [{ kind: 'text', value: 'Codebase indexing is not ready yet. Please wait for the initial indexing to complete.' }],
				toolResultError: true,
			};
		}

		// Check if embedding service is available
		if (!this._embeddingService.isEnabled()) {
			return {
				content: [{ kind: 'text', value: 'Embedding service is not available. The codebase search requires an embedding model to be loaded.' }],
				toolResultError: true,
			};
		}

		const topK = Math.min(Math.max(params.topK ?? 5, 1), 20);

		try {
			// 1. Embed the query
			const queryVector = await this._embeddingService.getEmbeddingVector(query, token) as number[];

			// 2. Normalize the query vector
			const qVec = new Float32Array(queryVector);
			normalize(qVec);

			// 3. Search the vector store
			const results = await this._vectorStore.search(qVec, topK);

			if (results.length === 0) {
				return {
					content: [{ kind: 'text', value: `No relevant code found for query: "${query}"` }],
				};
			}

			// 4. Format results
			const formatted = results.map((r, i) => {
				const uri = r.chunk.uri;
				// Extract relative path from URI
				const pathMatch = uri.match(/file:\/\/(.+)/);
				const displayPath = pathMatch ? decodeURIComponent(pathMatch[1]) : uri;

				return [
					`### Result ${i + 1} (similarity: ${r.score.toFixed(3)})`,
					`**File:** ${displayPath}`,
					`**Lines:** ${r.chunk.startLine}-${r.chunk.endLine}`,
					r.chunk.symbolName ? `**Symbol:** ${r.chunk.symbolName} (${r.chunk.symbolType})` : '',
					'```' + r.chunk.language,
					r.chunk.content,
					'```',
				].filter(Boolean).join('\n');
			}).join('\n\n');

			const stats = await this._indexingService.getStats();
			const header = `Found ${results.length} results from ${stats.totalFiles} indexed files (${stats.totalChunks} chunks):\n\n`;

			return {
				content: [{ kind: 'text', value: header + formatted }],
			};

		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			return {
				content: [{ kind: 'text', value: `Codebase search error: ${msg}` }],
				toolResultError: true,
			};
		}
	}
}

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
