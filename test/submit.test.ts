import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index.js';
import { __resetCaches } from '../src/app.js';
import { Approvals, type KvStorage } from '../src/approvals.js';
import { assignmentFacts, cleanFilename, fileProblems, submissionSummary } from '../src/submit.js';

// Assignment submissions end to end: prepare -> upload -> request -> phone approval.
// Fake Merlin, fake data ("Test Course 101").

const Y = '2026-2027';
const ORIGIN = 'https://merlin-mcp.example';
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

function fakeStorage(): KvStorage {
	const m = new Map<string, unknown>();
	return {
		async get<T>(k: string) {
			return structuredClone(m.get(k)) as T | undefined;
		},
		async put<T>(k: string, v: T) {
			m.set(k, structuredClone(v));
		},
		async delete(k: string) {
			return m.delete(k);
		},
		async list<T>({ prefix }: { prefix: string }) {
			return new Map([...m].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v) as T]));
		},
	};
}

let store: Approvals;
let calls: Array<{ fn: string; params: URLSearchParams }>;
let uploads: Array<{ itemid: string; filename: string; size: number; token: string }>;
let drafts: number;

const ASSIGN = (over: Record<string, unknown> = {}) => ({
	id: 500,
	cmid: 9000,
	name: 'Predaja projekta',
	duedate: 1796425140,
	cutoffdate: 0,
	submissiondrafts: 1,
	requiresubmissionstatement: 0,
	submissionstatement: '',
	configs: [
		{ subtype: 'assignsubmission', plugin: 'file', name: 'enabled', value: '1' },
		{ subtype: 'assignsubmission', plugin: 'file', name: 'maxfilesubmissions', value: '3' },
		{ subtype: 'assignsubmission', plugin: 'file', name: 'maxsubmissionsizebytes', value: '1048576' },
		{ subtype: 'assignsubmission', plugin: 'file', name: 'filetypeslist', value: '.pdf,.zip' },
	],
	...over,
});
let assign: Record<string, unknown>;
let canedit: boolean | undefined;
/** Extra files that "appear" in the draft area (as if uploaded behind the owner's back). */
let extraDraft: Array<{ filename: string; filesize: number }>;
let renameTo: string | undefined;

const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });

function env(extra: Record<string, unknown> = {}) {
	return {
		MOODLE_TOKEN: 'the-moodle-token',
		MCP_BEARER: 'the-bearer',
		API_BEARER: 'the-api',
		RELAY_BEARER: 'the-relay',
		MERLIN_YEARS: Y,
		MERLIN_ENABLE_SUBMIT: '1',
		APPROVALS: { idFromName: () => 'a', get: () => store },
		...extra,
	} as any;
}

beforeEach(() => {
	__resetCaches();
	store = new Approvals(fakeStorage());
	calls = [];
	uploads = [];
	drafts = 0;
	assign = ASSIGN();
	canedit = true;
	extraDraft = [];
	renameTo = undefined;
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string, init?: RequestInit) => {
			const u = new URL(input);
			if (u.pathname.endsWith('/webservice/upload.php')) {
				const form = init!.body as FormData;
				const file = form.get('file_1') as File;
				uploads.push({ itemid: String(form.get('itemid')), filename: file.name, size: file.size, token: String(form.get('token')) });
				return json([{ itemid: Number(form.get('itemid')), filename: renameTo ?? file.name, filearea: 'draft' }]);
			}
			const fn = u.searchParams.get('wsfunction') ?? '';
			const params = new URLSearchParams(u.searchParams);
			if (init?.body instanceof URLSearchParams) for (const [k, v] of init.body) params.set(k, v);
			calls.push({ fn, params });
			switch (fn) {
				case 'core_webservice_get_site_info':
					return json({ userid: 42, fullname: 'Test Student' });
				case 'mod_assign_get_assignments':
					return json({ courses: [{ id: 10, fullname: 'Test Course 101', assignments: [assign] }] });
				case 'mod_assign_get_submission_status':
					return json({
						lastattempt: {
							canedit,
							locked: false,
							submission: {
								status: calls.some((c) => c.fn === 'mod_assign_submit_for_grading') ? 'submitted' : 'draft',
								plugins: [
									{
										type: 'file',
										fileareas: [
											{
												area: 'submission_files',
												files: calls.some((c) => c.fn === 'mod_assign_save_submission') ? [{ filename: 'Projekt.pdf', filesize: 5 }] : [{ filename: 'old.pdf', filesize: 10 }],
											},
										],
									},
								],
							},
						},
					});
				case 'core_files_get_unused_draft_itemid':
					drafts++;
					return json({ component: 'user', contextid: 1, userid: 42, filearea: 'draft', itemid: 777 });
				case 'core_files_get_files':
					return json({
						parents: [],
						files: [...uploads.filter((x) => x.itemid === params.get('itemid')).map((x) => ({ filename: x.filename, filesize: x.size, isdir: false })), ...extraDraft],
					});
				case 'mod_assign_save_submission':
				case 'mod_assign_submit_for_grading':
					return json([]);
				default:
					return json({ exception: 'x', errorcode: 'unknown', message: `unmocked ${fn}` });
			}
		})
	);
});
afterEach(() => vi.unstubAllGlobals());

const rpc = (method: string, params: unknown = {}) =>
	new Request(`${ORIGIN}/mcp`, {
		method: 'POST',
		headers: { Authorization: 'Bearer the-bearer', 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
		body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
	});

async function callTool(name: string, args: Record<string, unknown>, e = env()) {
	const body = (await (await worker.fetch(rpc('tools/call', { name, arguments: args }), e, ctx)).json()) as any;
	const text: string = body.result?.content?.[0]?.text ?? '';
	let data: any;
	try {
		data = JSON.parse(text);
	} catch {
		data = undefined;
	}
	return { isError: Boolean(body.result?.isError), text, data };
}

const put = (url: string, bytes: string | Uint8Array, e = env()) => worker.fetch(new Request(url, { method: 'PUT', body: bytes }), e, ctx);
const fns = () => calls.map((c) => c.fn);

describe('submission tools are opt-in', () => {
	it('are not listed without MERLIN_ENABLE_SUBMIT=1, and the upload route is a 404', async () => {
		const e = env({ MERLIN_ENABLE_SUBMIT: undefined });
		const body = (await (await worker.fetch(rpc('tools/list'), e, ctx)).json()) as any;
		const names = body.result.tools.map((t: { name: string }) => t.name);
		expect(names).not.toContain('moodle_prepare_submission');
		expect(names).not.toContain('moodle_submit_assignment');
		expect((await put(`${ORIGIN}/api/upload/0123456789abcdef/0?k=x`, 'x', e)).status).toBe(404);
	});

	it('are not listed without a way to approve (no relay, no notifier)', async () => {
		const body = (await (await worker.fetch(rpc('tools/list'), env({ RELAY_BEARER: undefined }), ctx)).json()) as any;
		expect(body.result.tools.map((t: { name: string }) => t.name)).not.toContain('moodle_submit_assignment');
	});
});

describe('prepare -> upload -> request -> approve', () => {
	async function prepared(files = ['Projekt.pdf']) {
		const r = await callTool('moodle_prepare_submission', { assignment_id: 9000, files });
		expect(r.isError, r.text).toBe(false);
		return r.data;
	}

	it('prepare finds the assignment by its page id, reserves a draft and changes nothing', async () => {
		const d = await prepared();
		expect(d.assignment).toMatchObject({ id: 500, name: 'Predaja projekta', course: 'Test Course 101', has_draft_step: true });
		expect(d.currently_submitted.files).toEqual([{ name: 'old.pdf', size: 10 }]);
		expect(d.uploads).toHaveLength(1);
		expect(d.uploads[0].url).toMatch(new RegExp(`^${ORIGIN}/api/upload/[0-9a-f]{16}/0\\?k=[0-9a-f]{48}$`));
		expect(d.uploads[0].curl).toContain("--data-binary @'Projekt.pdf'");
		expect(drafts).toBe(1);
		expect(fns()).not.toContain('mod_assign_save_submission');
	});

	it('refuses wrong file types, too many files, and a locked submission', async () => {
		expect((await callTool('moodle_prepare_submission', { assignment_id: 500, files: ['x.docx'] })).text).toMatch(/only accepts \.pdf, \.zip/);
		expect((await callTool('moodle_prepare_submission', { assignment_id: 500, files: ['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf'] })).text).toMatch(/at most 3/);
		canedit = false;
		expect((await callTool('moodle_prepare_submission', { assignment_id: 500, files: ['a.pdf'] })).text).toMatch(/does not let you change/);
		expect(drafts).toBe(0);
	});

	it('the full flow: nothing is attached until the owner approves', async () => {
		const d = await prepared();
		// Request before the upload: refused.
		expect((await callTool('moodle_submit_assignment', { stage_id: d.stage_id, submit_for_grading: true })).text).toMatch(/Not uploaded yet: Projekt\.pdf/);

		// Wrong key, then the real upload, then a second upload into the same slot.
		expect((await put(d.uploads[0].url.replace(/k=[0-9a-f]+/, 'k=bad'), 'x')).status).toBe(404);
		const up = await put(d.uploads[0].url, 'hello');
		expect(up.status).toBe(200);
		const upBody = (await up.json()) as any;
		expect(upBody).toMatchObject({ ok: true, file: 'Projekt.pdf', size: 5 });
		expect(upBody.sha256).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
		expect(uploads).toEqual([{ itemid: '777', filename: 'Projekt.pdf', size: 5, token: 'the-moodle-token' }]);
		expect((await put(d.uploads[0].url, 'again')).status).toBe(409);
		expect(uploads).toHaveLength(1);
		expect(fns()).not.toContain('mod_assign_save_submission');

		// Request: a pending approval, still nothing attached.
		const r = await callTool('moodle_submit_assignment', { stage_id: d.stage_id, submit_for_grading: true });
		expect(r.isError, r.text).toBe(false);
		expect(r.data).toMatchObject({ status: 'pending_approval', submitted: false, replaces: ['old.pdf'], on_approval: 'saved and submitted for grading' });
		expect(r.text).not.toMatch(/approve\/|k=/);
		const [item] = await store.list();
		expect(item).toMatchObject({ kind: 'submission', status: 'pending', to_name: 'Predaja projekta (Test Course 101)' });
		expect(item.text).toContain('Projekt.pdf  5 B  sha256 2cf24dba5fb0');
		expect(item.text).toContain('old.pdf');
		expect(item.text).toContain('SUBMITTED FOR GRADING');
		expect(fns()).not.toContain('mod_assign_save_submission');

		// The relay sees it like a message.
		const pending = (await (await worker.fetch(new Request(`${ORIGIN}/api/pending`, { headers: { Authorization: 'Bearer the-relay' } }), env(), ctx)).json()) as any[];
		expect(pending[0]).toMatchObject({ kind: 'submission', status: 'pending' });

		// GET shows a confirm page and changes nothing.
		const page = await worker.fetch(new Request(`${ORIGIN}/api/approve/${item.id}?k=${item.key}`), env(), ctx);
		const html = await page.text();
		expect(html).toContain('Submit to this Merlin assignment?');
		expect(html).toContain('Projekt.pdf');
		expect(fns()).not.toContain('mod_assign_save_submission');

		// The tap.
		const res = await worker.fetch(new Request(`${ORIGIN}/api/approve/${item.id}?k=${item.key}`, { method: 'POST' }), env(), ctx);
		expect(res.status).toBe(200);
		expect(await res.text()).toMatch(/^Submitted to Predaja projekta \(Test Course 101\).*submitted; files: Projekt\.pdf/);
		const save = calls.find((c) => c.fn === 'mod_assign_save_submission')!;
		expect(save.params.get('assignmentid')).toBe('500');
		expect(save.params.get('plugindata[files_filemanager]')).toBe('777');
		const submit = calls.find((c) => c.fn === 'mod_assign_submit_for_grading')!;
		expect(submit.params.get('acceptsubmissionstatement')).toBe('0');
		expect((await store.list())[0]).toMatchObject({ status: 'sent', detail: expect.stringMatching(/submitted/) });

		// The draft was checked against what the owner approved.
		const listing = calls.find((c) => c.fn === 'core_files_get_files')!;
		expect(listing.params.get('itemid')).toBe('777');
		expect(listing.params.get('filearea')).toBe('draft');

		// A second tap does nothing.
		expect((await worker.fetch(new Request(`${ORIGIN}/api/approve/${item.id}?k=${item.key}`, { method: 'POST' }), env(), ctx)).status).toBe(409);
		expect(calls.filter((c) => c.fn === 'mod_assign_save_submission')).toHaveLength(1);

		// The history tool reports it without any Moodle call and without the approval key.
		const before = calls.length;
		const h = await callTool('moodle_get_approval_history', { kind: 'submission' });
		expect(h.isError, h.text).toBe(false);
		expect(h.data.items[0]).toMatchObject({ kind: 'submission', status: 'sent', meaning: 'approved and submitted', assignment: 'Predaja projekta (Test Course 101)', files: ['Projekt.pdf (5 B)'] });
		expect(h.data.items[0].decided_local).toBeTruthy();
		expect(h.text).not.toContain(item.key);
		expect(calls.length).toBe(before);
		expect((await callTool('moodle_get_approval_history', { kind: 'message' })).data.items).toEqual([]);
	});

	it('draft only: saves without submitting for grading', async () => {
		const d = await prepared();
		await put(d.uploads[0].url, 'hello');
		await callTool('moodle_submit_assignment', { stage_id: d.stage_id, submit_for_grading: false });
		const [item] = await store.list();
		expect(item.text).toContain('saved as a draft only');
		await worker.fetch(new Request(`${ORIGIN}/api/approve/${item.id}?k=${item.key}`, { method: 'POST' }), env(), ctx);
		expect(fns()).toContain('mod_assign_save_submission');
		expect(fns()).not.toContain('mod_assign_submit_for_grading');
	});

	it('rejecting attaches nothing', async () => {
		const d = await prepared();
		await put(d.uploads[0].url, 'hello');
		await callTool('moodle_submit_assignment', { stage_id: d.stage_id, submit_for_grading: true });
		const [item] = await store.list();
		const res = await worker.fetch(new Request(`${ORIGIN}/api/reject/${item.id}?k=${item.key}`, { method: 'POST' }), env(), ctx);
		expect(await res.text()).toMatch(/Nothing was submitted/);
		expect(fns()).not.toContain('mod_assign_save_submission');
	});

	it('an upload over the limit is refused before it reaches Merlin', async () => {
		const d = await prepared();
		const res = await put(d.uploads[0].url, new Uint8Array(1048577));
		expect(res.status).toBe(413);
		expect(uploads).toEqual([]);
	});

	it('Moodle warnings on save count as a definite failure', async () => {
		const d = await prepared();
		await put(d.uploads[0].url, 'hello');
		await callTool('moodle_submit_assignment', { stage_id: d.stage_id, submit_for_grading: true });
		const [item] = await store.list();
		const orig = globalThis.fetch;
		vi.stubGlobal('fetch', async (input: string, init?: RequestInit) =>
			new URL(input).searchParams.get('wsfunction') === 'mod_assign_save_submission' ? json([{ warningcode: 'x', message: 'Submissions closed' }]) : orig(input, init)
		);
		const res = await worker.fetch(new Request(`${ORIGIN}/api/approve/${item.id}?k=${item.key}`, { method: 'POST' }), env(), ctx);
		expect(res.status).toBe(502);
		expect(await res.text()).toMatch(/Submission failed: .*Submissions closed/);
		expect((await store.list())[0]).toMatchObject({ status: 'failed' });
		expect((await store.list())[0].ambiguous).toBeUndefined();
	});
});

describe('the files can not change after the owner saw them', () => {
	async function requested(files = ['A.pdf', 'B.pdf']) {
		const d = (await callTool('moodle_prepare_submission', { assignment_id: 500, files })).data;
		return d;
	}

	it('no uploads after the request, and only one request per stage', async () => {
		const d = await requested();
		await put(d.uploads[0].url, 'aaa');
		await put(d.uploads[1].url, 'bbb');
		expect((await callTool('moodle_submit_assignment', { stage_id: d.stage_id, submit_for_grading: true })).isError).toBe(false);
		expect((await put(d.uploads[0].url, 'late')).status).toBe(409);
		const again = await callTool('moodle_submit_assignment', { stage_id: d.stage_id, submit_for_grading: false });
		expect(again.text).toMatch(/already turned into an approval request/);
		expect(await store.list()).toHaveLength(1);
	});

	it('a failed upload uses up its slot (no blind retry into the same draft)', async () => {
		const d = await requested(['A.pdf']);
		renameTo = 'A (1).pdf';
		const res = await put(d.uploads[0].url, 'aaa');
		expect(res.status).toBe(502);
		expect(await res.text()).toMatch(/stored it as "A \(1\)\.pdf"/);
		renameTo = undefined;
		expect((await put(d.uploads[0].url, 'aaa')).status).toBe(409);
	});

	it('an extra file in the draft at tap time blocks the submission', async () => {
		const d = await requested(['A.pdf']);
		await put(d.uploads[0].url, 'aaa');
		await callTool('moodle_submit_assignment', { stage_id: d.stage_id, submit_for_grading: true });
		extraDraft = [{ filename: 'sneaky.pdf', filesize: 3 }];
		const [item] = await store.list();
		const res = await worker.fetch(new Request(`${ORIGIN}/api/approve/${item.id}?k=${item.key}`, { method: 'POST' }), env(), ctx);
		expect(res.status).toBe(502);
		expect(await res.text()).toMatch(/no longer holds exactly the approved files/);
		expect(fns()).not.toContain('mod_assign_save_submission');
	});

	it('saved but not submitted for grading is reported as a draft, not a clean failure', async () => {
		const d = await requested(['A.pdf']);
		await put(d.uploads[0].url, 'aaa');
		await callTool('moodle_submit_assignment', { stage_id: d.stage_id, submit_for_grading: true });
		const [item] = await store.list();
		const orig = globalThis.fetch;
		vi.stubGlobal('fetch', async (input: string, init?: RequestInit) =>
			new URL(input).searchParams.get('wsfunction') === 'mod_assign_submit_for_grading' ? json([{ warningcode: 'x', message: 'Statement required' }]) : orig(input, init)
		);
		const res = await worker.fetch(new Request(`${ORIGIN}/api/approve/${item.id}?k=${item.key}`, { method: 'POST' }), env(), ctx);
		expect(await res.text()).toMatch(/Statement required.*saved as a DRAFT/);
	});

	it('a status without an explicit canedit counts as locked', async () => {
		canedit = undefined;
		expect((await callTool('moodle_prepare_submission', { assignment_id: 500, files: ['A.pdf'] })).text).toMatch(/does not let you change/);
	});

	it('a passed due date is flagged as late', async () => {
		assign = ASSIGN({ duedate: 1000 });
		const d = await requested(['A.pdf']);
		await put(d.uploads[0].url, 'aaa');
		await callTool('moodle_submit_assignment', { stage_id: d.stage_id, submit_for_grading: true });
		expect((await store.list())[0].text).toMatch(/LATE/);
	});
});

describe('submit.ts helpers', () => {
	it('cleanFilename drops paths and odd characters', () => {
		expect(cleanFilename('/home/x/../Projekt 1.pdf')).toBe('Projekt 1.pdf');
		expect(cleanFilename('Završni rad (v2).pdf')).toBe('Završni rad (v2).pdf');
		expect(cleanFilename('a..b.pdf')).toBe('a.b.pdf');
		expect(cleanFilename('a:b?.pdf')).toBe('a_b_.pdf');
		expect(() => cleanFilename('a#b.pdf')).toThrow(/characters Merlin may change/);
		expect(() => cleanFilename('x\u202Efdp.exe')).toThrow();
		expect(() => cleanFilename('../')).toThrow();
	});

	it('type groups are left to Moodle', () => {
		const f = assignmentFacts({ ...ASSIGN(), configs: [{ subtype: 'assignsubmission', plugin: 'file', name: 'enabled', value: '1' }, { subtype: 'assignsubmission', plugin: 'file', name: 'filetypeslist', value: 'document,.pdf' }] });
		expect(f.extensions).toEqual([]);
		expect(fileProblems(f, ['x.docx'], 0)).toBeUndefined();
	});

	it('a closed or file-less assignment is refused', () => {
		const f = assignmentFacts(ASSIGN({ cutoffdate: 100 }));
		expect(fileProblems(f, ['a.pdf'], 200)).toMatch(/cut-off/);
		expect(fileProblems(assignmentFacts(ASSIGN({ configs: [] })), ['a.pdf'], 0)).toMatch(/does not take file submissions/);
	});

	it('the summary says when there is no draft step and when the statement is accepted', () => {
		const facts = assignmentFacts(ASSIGN({ submissiondrafts: 0 }), { id: 10, fullname: 'C' });
		const t = submissionSummary({ facts, year: Y, files: [{ name: 'a.pdf', size: 2048, sha256: 'ab'.repeat(32) }], existing: [], finalize: true, statement_text: 'This is my own work.' });
		expect(t).toContain('saved AND submitted (this assignment has no draft step)');
		expect(t).toContain('a.pdf  2.0 KB');
		expect(t).toContain('requires a submission statement. Merlin may refuse');
		expect(t).toContain('This is my own work.');
	});
});
