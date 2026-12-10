/**
 * Assignment submissions: the pure parts (no Moodle calls, no storage).
 *
 * How a submission travels (src/app.ts does the calls):
 *
 *   1. moodle_prepare_submission checks the assignment, reserves an empty Moodle
 *      draft area and stores a *stage* (30 min) with one upload slot per file.
 *      It returns one single-use upload URL per slot.
 *   2. The agent PUTs each file to its URL (/api/upload/<stage>/<n>?k=<key>).
 *      The worker forwards it to Moodle's upload.php into that draft area: the
 *      owner's private draft space, which teachers cannot see and which Moodle
 *      clears by itself. Nothing is attached to the assignment yet.
 *   3. moodle_submit_assignment turns the finished stage into a pending
 *      approval (src/approvals.ts, kind "submission"): the owner's phone shows
 *      the course, assignment, deadline, every file with its size and a
 *      checksum, what it replaces, and whether it also submits for grading.
 *   4. Only the owner's tap calls mod_assign_save_submission (and, when asked
 *      and the assignment has a draft step, mod_assign_submit_for_grading).
 *
 * The upload key only lets someone fill those draft slots; it can never attach
 * anything to an assignment. The approval key never reaches the model.
 */

/** Largest file one upload slot takes (Workers buffer the body; Merlin allows more). */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
/** Files in one submission. */
export const MAX_SUBMISSION_FILES = 10;
export const STAGE_TTL_MS = 30 * 60_000;

export interface AssignmentFacts {
	id: number;
	cmid?: number;
	name: string;
	course_id?: number;
	course_name?: string;
	duedate?: number;
	cutoffdate?: number;
	files_enabled: boolean;
	max_files: number;
	max_bytes: number;
	/** Accepted extensions (".pdf"), empty when anything goes or when Moodle uses type groups we can't expand. */
	extensions: string[];
	has_drafts: boolean;
	requires_statement: boolean;
	statement?: string;
	/** Submissions open at (epoch s), when set. */
	opens?: number;
}

type Raw = Record<string, unknown>;

/** Reads what matters from one mod_assign_get_assignments entry. */
export function assignmentFacts(a: Raw, course?: Raw): AssignmentFacts {
	const configs = (a.configs as Raw[] | undefined) ?? [];
	const cfg = (plugin: string, name: string) =>
		configs.find((c) => c.subtype === 'assignsubmission' && c.plugin === plugin && c.name === name)?.value as string | undefined;
	const types = (cfg('file', 'filetypeslist') ?? '')
		.split(/[,;\s]+/)
		.map((t) => t.trim().toLowerCase())
		.filter(Boolean);
	// Moodle also accepts type groups ("document", "image"); with any of those we leave the check to Moodle.
	const extensions = types.length > 0 && types.every((t) => /^\.[a-z0-9]+$/.test(t)) ? types : [];
	return {
		id: Number(a.id),
		cmid: a.cmid === undefined ? undefined : Number(a.cmid),
		name: String(a.name ?? `assignment ${a.id}`),
		course_id: course?.id === undefined ? undefined : Number(course.id),
		course_name: course?.fullname === undefined ? undefined : String(course.fullname),
		duedate: Number(a.duedate) || undefined,
		cutoffdate: Number(a.cutoffdate) || undefined,
		files_enabled: cfg('file', 'enabled') === '1',
		max_files: Number(cfg('file', 'maxfilesubmissions') ?? 0) || 0,
		max_bytes: Number(cfg('file', 'maxsubmissionsizebytes') ?? 0) || 0,
		extensions,
		has_drafts: Number(a.submissiondrafts) === 1,
		requires_statement: Number(a.requiresubmissionstatement) === 1,
		statement: typeof a.submissionstatement === 'string' && a.submissionstatement.trim() ? a.submissionstatement : undefined,
		opens: Number(a.allowsubmissionsfromdate) || undefined,
	};
}

/**
 * A file name Moodle will store as is: no path, no control characters, no
 * characters Moodle's clean_param(PARAM_FILE) strips. Throws when nothing usable is left.
 */
export function cleanFilename(name: string): string {
	const base = name.split(/[\\/]/).pop() ?? '';
	const cleaned = base
		.normalize('NFC')
		.replace(/[\u0000-\u001f\u007f]/g, '')
		.replace(/[:*?"<>|]/g, '_')
		.replace(/\.{2,}/g, '.')
		.trim();
	if (!cleaned || cleaned === '.') throw new Error(`"${name}" is not a usable file name.`);
	// Anything outside letters, digits and a few separators could be stored differently from what the owner approves.
	if (!/^[\p{L}\p{N} ._()+,&'-]+$/u.test(cleaned)) throw new Error(`"${cleaned}" has characters Merlin may change; use letters, digits, spaces and . _ - ( ) only.`);
	if (cleaned.length > 180) throw new Error(`File name "${cleaned.slice(0, 40)}..." is too long (max 180 characters).`);
	return cleaned;
}

/** Why these files can't go to this assignment, or undefined when they can. */
export function fileProblems(facts: AssignmentFacts, names: string[], nowS: number): string | undefined {
	if (!facts.files_enabled) return `"${facts.name}" does not take file submissions.`;
	if (facts.cutoffdate && nowS > facts.cutoffdate) return `"${facts.name}" closed for submissions (cut-off passed).`;
	if (facts.opens && nowS < facts.opens) return `"${facts.name}" does not take submissions yet.`;
	if (names.length === 0) return 'No files given.';
	if (names.length > MAX_SUBMISSION_FILES) return `At most ${MAX_SUBMISSION_FILES} files per submission.`;
	if (facts.max_files && names.length > facts.max_files) return `"${facts.name}" takes at most ${facts.max_files} file(s).`;
	if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) return 'Two files have the same name.';
	if (facts.extensions.length) {
		const bad = names.filter((n) => !facts.extensions.some((e) => n.toLowerCase().endsWith(e)));
		if (bad.length) return `"${facts.name}" only accepts ${facts.extensions.join(', ')}; not ${bad.join(', ')}.`;
	}
	return undefined;
}

/** Upload limit for one file of this assignment. */
export function uploadLimit(facts: AssignmentFacts): number {
	return facts.max_bytes > 0 ? Math.min(facts.max_bytes, MAX_UPLOAD_BYTES) : MAX_UPLOAD_BYTES;
}

export function formatBytes(n: number): string {
	if (n < 1024) return `${n} B`;
	if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
	return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', bytes);
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export interface SummaryInput {
	facts: AssignmentFacts;
	year: string;
	files: Array<{ name: string; size: number; sha256: string }>;
	/** Files Merlin currently holds for this submission (they get replaced). */
	existing: Array<{ name: string; size?: number }>;
	existing_status?: string;
	finalize: boolean;
	due_local?: string;
	/** The due date has passed (still open until the cut-off): the submission will be marked late. */
	late?: boolean;
	statement_text?: string;
}

/** The exact text the owner sees on the phone and the confirm page. */
export function submissionSummary(s: SummaryInput): string {
	const lines: string[] = [];
	lines.push(`Assignment: ${s.facts.name}`);
	lines.push(`Course: ${s.facts.course_name ?? `course ${s.facts.course_id ?? '?'}`} (Merlin ${s.year})`);
	if (s.due_local) lines.push(`Due: ${s.due_local}${s.late ? '  (PASSED: this will be marked LATE)' : ''}`);
	lines.push('');
	lines.push(s.existing.length ? 'New files (they REPLACE everything below):' : 'Files:');
	for (const f of s.files) lines.push(`  ${f.name}  ${formatBytes(f.size)}  sha256 ${f.sha256.slice(0, 12)}`);
	if (s.existing.length) {
		lines.push(`Currently in Merlin${s.existing_status ? ` (${s.existing_status})` : ''}, removed on approval:`);
		for (const f of s.existing) lines.push(`  ${f.name}${f.size !== undefined ? `  ${formatBytes(f.size)}` : ''}`);
	}
	lines.push('');
	if (!s.facts.has_drafts) lines.push('On approval: saved AND submitted (this assignment has no draft step).');
	else if (s.finalize) lines.push('On approval: saved and SUBMITTED FOR GRADING.');
	else lines.push('On approval: saved as a draft only. You still press "submit" yourself.');
	if (s.statement_text && !s.facts.has_drafts) {
		lines.push('');
		lines.push('This assignment requires a submission statement. Merlin may refuse the save from here; then submit it in the browser. Statement:');
		lines.push(s.statement_text.length > 500 ? `${s.statement_text.slice(0, 500)}...` : s.statement_text);
	} else if (s.statement_text) {
		lines.push('');
		lines.push('Approving also accepts the submission statement:');
		lines.push(s.statement_text.length > 500 ? `${s.statement_text.slice(0, 500)}...` : s.statement_text);
	}
	return lines.join('\n');
}
