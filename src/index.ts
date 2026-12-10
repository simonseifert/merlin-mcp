/**
 * Cloudflare Workers entry. All routing and tools live in src/app.ts; this
 * file only adds what is Workers-specific: the Durable Object that holds the
 * one approval store.
 *
 * /mcp is stateless (one MCP server per request, src/app.ts handleMcp), so the
 * old per-session MerlinMCP Durable Object was removed (migration v3 in
 * wrangler.toml).
 */

import { DurableObject } from 'cloudflare:workers';
import { handle, type Env } from './app.js';
import { Approvals, type ApprovalsApi, type CreateInput, type CreateResult, type ClaimResult, type FinishResult, type KvStorage, type PendingSend } from './approvals.js';

export class ApprovalStore extends DurableObject implements ApprovalsApi {
	private readonly logic = new Approvals(this.ctx.storage as unknown as KvStorage);

	create(input: CreateInput): Promise<CreateResult> {
		return this.logic.create(input);
	}
	list(): Promise<PendingSend[]> {
		return this.logic.list();
	}
	claim(id: string, key: string, action: 'approve' | 'reject'): Promise<ClaimResult> {
		return this.logic.claim(id, key, action);
	}
	finish(id: string, result: FinishResult): Promise<void> {
		return this.logic.finish(id, result);
	}
	getNote(key: string): Promise<unknown> {
		return this.logic.getNote(key);
	}
	putNote(key: string, value: unknown, ttlMs: number): Promise<void> {
		return this.logic.putNote(key, value, ttlMs);
	}
	claimNote(key: string, value: unknown, ttlMs: number): Promise<boolean> {
		return this.logic.claimNote(key, value, ttlMs);
	}
}


export default {
	fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		return handle(request, env, ctx);
	},
};
