// What a work dir needs before its rail can open spaces: the CLIs of its
// issue trackers and VCS hosts, logged in, the tools Lasagna itself runs, and
// a trusted mise config in each repo that has one: idow and its helpers run
// in the repo, where an untrusted config stops every tool mise provides.
// A work dir's spaces have no companion pane for now (companion-mode.ts), so
// no companion program is checked. `lasagna setup` checks them once it is done,
// says how to fix each one, and offers to run the logins it can.

import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {MIN_TMUX_VERSION, tmuxVersionTooOld} from '../tmux-version.ts';
import {isRecord} from './answer.ts';

export type CommandResult = {code: number; stdout: string; stderr: string};

export type ReadinessDeps = {
	env: NodeJS.ProcessEnv;
	platform: NodeJS.Platform;
	/** The path of `name` on PATH, or null. */
	which: (name: string) => string | null;
	/** Run a command and capture what it prints. */
	run: (
		command: string,
		args: string[],
		cwd?: string,
	) => Promise<CommandResult>;
	/**
	 * Run a command in the user's terminal. `input` is written to its stdin
	 * instead of the terminal's. Resolves to its exit code.
	 */
	runInTerminal: (
		command: string,
		args: string[],
		input?: string,
		cwd?: string,
	) => Promise<number>;
};

/** One repo's merged config, or the work dir's own, as setup would leave it. */
export type ConfigUse = {
	/** The repo's name, or the work dir's pseudo-repo for its own spaces. */
	repo: string;
	config: Record<string, unknown>;
	/** The repo's origin URL, for the VCS host it is pushed to. */
	originUrl?: string | undefined;
	/** The repo's main checkout, where its own files (a mise config) are. */
	path?: string | undefined;
	/** False for the work dir's own config: it has no checkout of its own. */
	checkout: boolean;
};

type Login = {
	/** What the question names: "Jira", "GitHub (github.com)". */
	service: string;
	command: string;
	args: string[];
	/** Written to the login's stdin, never printed. */
	input?: string;
	/** Where it runs; the current directory when unset. */
	cwd?: string;
	/** The question, when it is not "Log in to <service> now?". */
	question?: string;
	/** What a check that passes after it says: "logged in" when unset. */
	done?: string;
};

export type Check = {
	/** What is checked: "acli (Jira, for api, web)". */
	label: string;
	ok: boolean;
	/** Why it failed. */
	problem?: string;
	/** The command that fixes it, as the user would type it. */
	fix?: string;
	/** A login setup can run for the user. */
	login?: Login;
	/** Run again after a login. */
	recheck: () => Promise<Check>;
};

type Tracker = {provider: string; baseUrl?: string};
type VcsHost = {provider: string; host: string};

const TRACKER_CLI: Record<string, string> = {
	jira: 'acli',
	linear: 'linctl',
	beads: 'bd',
};

const BREW_PACKAGE: Record<string, string> = {
	acli: 'atlassian/homebrew-acli/acli',
	linctl: 'raegislabs/linctl/linctl',
	gh: 'gh',
	glab: 'glab',
	tmux: 'tmux',
	jq: 'jq',
	yq: 'yq',
	gitui: 'gitui',
	lazygit: 'lazygit',
};

function trackerOf(config: Record<string, unknown>): Tracker {
	const tracker = config['issue_tracker'];
	if (!isRecord(tracker)) return {provider: 'linear'};
	const provider =
		typeof tracker['provider'] === 'string' ? tracker['provider'] : 'linear';
	const baseUrl =
		typeof tracker['base_url'] === 'string' ? tracker['base_url'] : undefined;
	return {provider, ...(baseUrl ? {baseUrl} : {})};
}

/** The host of a git remote: `https://host/…` or `git@host:…`. */
export function remoteHost(url: string | undefined): string | undefined {
	if (!url) return undefined;
	const scp = /^[\w.-]+@([^:/]+):/.exec(url);
	if (scp) return scp[1];
	try {
		return new URL(url).hostname || undefined;
	} catch {
		return undefined;
	}
}

function vcsOf(use: ConfigUse): VcsHost {
	const vcs = use.config['vcs_host'];
	const provider =
		isRecord(vcs) && typeof vcs['provider'] === 'string'
			? vcs['provider']
			: 'github';
	const configured =
		isRecord(vcs) && typeof vcs['host'] === 'string' ? vcs['host'] : undefined;
	const fallback = provider === 'gitlab' ? 'gitlab.com' : 'github.com';
	return {
		provider,
		host: configured ?? remoteHost(use.originUrl) ?? fallback,
	};
}

function hostOf(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return url.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
	}
}

function installFix(program: string, platform: NodeJS.Platform): string {
	return platform === 'darwin'
		? `brew install ${BREW_PACKAGE[program] ?? program}`
		: `install ${program} and put it on PATH`;
}

function names(repos: string[]): string {
	return repos.join(', ');
}

function groupBy<T>(
	items: Array<{key: string; value: T; repo: string}>,
): Map<string, {value: T; repos: string[]}> {
	const groups = new Map<string, {value: T; repos: string[]}>();
	for (const {key, value, repo} of items) {
		const group = groups.get(key);
		if (group) {
			if (!group.repos.includes(repo)) group.repos.push(repo);
		} else {
			groups.set(key, {value, repos: [repo]});
		}
	}

	return groups;
}

function jiraLogin(baseUrl: string | undefined, env: NodeJS.ProcessEnv) {
	const site = baseUrl ? hostOf(baseUrl) : '<site>.atlassian.net';
	const email = env['JIRA_EMAIL'] ?? env['ATLASSIAN_EMAIL'];
	const tokenSet = Boolean(env['JIRA_API_TOKEN']);
	const fix = `echo "$JIRA_API_TOKEN" | acli jira auth login --site ${site} --email ${email ?? '<your email>'} --token`;
	const login: Login =
		tokenSet && email && baseUrl
			? {
					service: 'Jira',
					command: 'acli',
					args: [
						'jira',
						'auth',
						'login',
						'--site',
						site,
						'--email',
						email,
						'--token',
					],
					input: `${env['JIRA_API_TOKEN']!}\n`,
				}
			: {
					service: 'Jira',
					command: 'acli',
					args: ['jira', 'auth', 'login', '--web'],
				};
	return {fix, login};
}

async function checkTracker(
	tracker: Tracker,
	repos: string[],
	deps: ReadinessDeps,
): Promise<Check> {
	const cli = TRACKER_CLI[tracker.provider] ?? tracker.provider;
	const label = `${cli} (${tracker.provider}, for ${names(repos)})`;
	const recheck = async () => checkTracker(tracker, repos, deps);
	if (!deps.which(cli)) {
		return {
			label,
			ok: false,
			problem: 'not installed',
			fix: installFix(cli, deps.platform),
			recheck,
		};
	}

	if (tracker.provider !== 'jira') return {label, ok: true, recheck};
	const status = await deps.run('acli', ['jira', 'auth', 'status']);
	if (status.code === 0) return {label, ok: true, recheck};
	const {fix, login} = jiraLogin(tracker.baseUrl, deps.env);
	return {label, ok: false, problem: 'not logged in', fix, login, recheck};
}

async function checkVcs(
	vcs: VcsHost,
	repos: string[],
	deps: ReadinessDeps,
): Promise<Check> {
	const cli = vcs.provider === 'gitlab' ? 'glab' : 'gh';
	const label = `${cli} (${vcs.host}, for ${names(repos)})`;
	const recheck = async () => checkVcs(vcs, repos, deps);
	if (!deps.which(cli)) {
		return {
			label,
			ok: false,
			problem: 'not installed',
			fix: installFix(cli, deps.platform),
			recheck,
		};
	}

	const status = await deps.run(cli, [
		'auth',
		'status',
		'--hostname',
		vcs.host,
	]);
	if (status.code === 0) return {label, ok: true, recheck};
	const args = ['auth', 'login', '--hostname', vcs.host];
	return {
		label,
		ok: false,
		problem: 'not logged in',
		fix: `${cli} ${args.join(' ')}`,
		login: {
			service: `${vcs.provider === 'gitlab' ? 'GitLab' : 'GitHub'} (${vcs.host})`,
			command: cli,
			args,
		},
		recheck,
	};
}

async function checkProgram(
	program: string,
	why: string,
	deps: ReadinessDeps,
): Promise<Check> {
	const label = `${program} (${why})`;
	const recheck = async () => checkProgram(program, why, deps);
	if (deps.which(program)) return {label, ok: true, recheck};
	return {
		label,
		ok: false,
		problem: 'not installed',
		fix: installFix(program, deps.platform),
		recheck,
	};
}

/** The files mise reads its config from, in a repo's root. */
const MISE_CONFIG_FILES = [
	'.mise.toml',
	'mise.toml',
	'.tool-versions',
	path.join('.config', 'mise.toml'),
	path.join('mise', 'config.toml'),
];

export function hasMiseConfig(repoPath: string): boolean {
	return MISE_CONFIG_FILES.some(file =>
		fs.existsSync(path.join(repoPath, file)),
	);
}

async function checkMiseTrust(
	repo: string,
	repoPath: string,
	deps: ReadinessDeps,
): Promise<Check> {
	const label = `mise config (${repo})`;
	const recheck = async () => checkMiseTrust(repo, repoPath, deps);
	const {stdout} = await deps.run('mise', ['trust', '--show'], repoPath);
	if (!/:\s*untrusted\s*$/m.test(stdout)) return {label, ok: true, recheck};
	return {
		label,
		ok: false,
		problem: 'not trusted, so no tool mise provides runs in it',
		fix: `cd ${repoPath} && mise trust`,
		login: {
			service: `${repo}'s mise config`,
			command: 'mise',
			args: ['trust'],
			cwd: repoPath,
			question: `Trust ${repo}'s mise config now?`,
			done: 'trusted',
		},
		recheck,
	};
}

async function checkTmux(deps: ReadinessDeps): Promise<Check> {
	const floor = `${MIN_TMUX_VERSION.major}.${MIN_TMUX_VERSION.minor}`;
	const label = `tmux ${floor} or newer`;
	const recheck = async () => checkTmux(deps);
	const fix = installFix('tmux', deps.platform);
	if (!deps.which('tmux'))
		return {label, ok: false, problem: 'not installed', fix, recheck};
	const {stdout} = await deps.run('tmux', ['-V']);
	const version = stdout.trim().replace(/^tmux\s+/, '');
	if (version && tmuxVersionTooOld(version))
		return {label, ok: false, problem: `found ${version}`, fix, recheck};
	return {label, ok: true, recheck};
}

/**
 * Check what the configs need. Repos that share a tracker or a VCS host are
 * checked once, and named together.
 */
export async function checkReadiness(
	uses: ConfigUse[],
	deps: ReadinessDeps,
): Promise<Check[]> {
	const trackers = groupBy(
		uses.map(use => {
			const tracker = trackerOf(use.config);
			return {
				key: `${tracker.provider} ${tracker.baseUrl ?? ''}`,
				value: tracker,
				repo: use.repo,
			};
		}),
	);
	const hosts = groupBy(
		uses
			.filter(use => use.checkout)
			.map(use => {
				const vcs = vcsOf(use);
				return {key: `${vcs.provider} ${vcs.host}`, value: vcs, repo: use.repo};
			}),
	);
	return Promise.all([
		...[...trackers.values()].map(async ({value, repos}) =>
			checkTracker(value, repos, deps),
		),
		...[...hosts.values()].map(async ({value, repos}) =>
			checkVcs(value, repos, deps),
		),
		...(deps.which('mise')
			? uses
					.filter(use => use.checkout && use.path && hasMiseConfig(use.path))
					.map(async use => checkMiseTrust(use.repo, use.path!, deps))
			: []),
		checkTmux(deps),
		checkProgram('jq', 'used by idow', deps),
		checkProgram('yq', 'used by idow', deps),
	]);
}

export function formatReadiness(checks: Check[]): string {
	const failed = checks.filter(check => !check.ok);
	if (failed.length === 0) {
		const ready = new Set(
			checks.map(check => check.label.replace(/ \(.*$/, '')),
		);
		return `\nReady: ${[...ready].join(', ')}.`;
	}

	return [
		'',
		'Before you open the rail:',
		...failed.flatMap(check => [
			`  ✗ ${check.label}: ${check.problem ?? 'failed'}`,
			...(check.fix ? [`      ${check.fix}`] : []),
		]),
		...(failed.some(check => check.fix?.includes('$JIRA_API_TOKEN'))
			? [
					'  (acli reads the API token on stdin; make one at https://id.atlassian.com/manage-profile/security/api-tokens)',
				]
			: []),
	].join('\n');
}

/**
 * Offer each login setup can run, run the ones accepted in the user's
 * terminal, and check again. Returns the checks as they stand after.
 */
export async function offerLogins(
	checks: Check[],
	deps: ReadinessDeps,
	io: {ask: (question: string) => Promise<string>; out: (text: string) => void},
): Promise<Check[]> {
	const after: Check[] = [];
	for (const check of checks) {
		if (check.ok || !check.login) {
			after.push(check);
			continue;
		}

		const {login} = check;
		const reply = await io.ask(
			`\n${login.question ?? `Log in to ${login.service} now?`} [y/N] `,
		);
		if (reply.trim().toLowerCase() !== 'y') {
			after.push(check);
			continue;
		}

		await deps.runInTerminal(login.command, login.args, login.input, login.cwd);
		const again = await check.recheck();
		io.out(
			again.ok
				? `  ✓ ${again.label}: ${login.done ?? 'logged in'}`
				: `  ✗ ${again.label}: still ${again.problem ?? 'failing'}`,
		);
		after.push(again);
	}

	return after;
}

export function defaultReadinessDeps(env: NodeJS.ProcessEnv): ReadinessDeps {
	const which = (name: string) => Bun.which(name, {PATH: env['PATH'] ?? ''});
	return {
		env,
		platform: process.platform,
		which,
		async run(command, args, cwd) {
			return new Promise(resolve => {
				const child = spawn(command, args, {
					env,
					...(cwd ? {cwd} : {}),
					stdio: ['ignore', 'pipe', 'pipe'],
				});
				let stdout = '';
				let stderr = '';
				child.stdout.on('data', (chunk: Uint8Array) => {
					stdout += String(chunk);
				});
				child.stderr.on('data', (chunk: Uint8Array) => {
					stderr += String(chunk);
				});
				child.on('error', error => {
					resolve({code: 127, stdout, stderr: error.message});
				});
				child.on('close', code => {
					resolve({code: code ?? 1, stdout, stderr});
				});
			});
		},
		async runInTerminal(command, args, input, cwd) {
			return new Promise(resolve => {
				const child = spawn(command, args, {
					env,
					...(cwd ? {cwd} : {}),
					stdio: [
						input === undefined ? 'inherit' : 'pipe',
						'inherit',
						'inherit',
					],
				});
				if (input !== undefined) child.stdin?.end(input);
				child.on('error', () => {
					resolve(127);
				});
				child.on('close', code => {
					resolve(code ?? 1);
				});
			});
		},
	};
}
