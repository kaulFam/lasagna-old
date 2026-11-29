import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test, expect} from 'bun:test';
import {
	checkReadiness,
	formatReadiness,
	offerLogins,
	type ConfigUse,
	type ReadinessDeps,
} from './readiness.ts';

const jira = {provider: 'jira', base_url: 'https://acme.atlassian.net'};

function repo(config: Record<string, unknown> = {}): ConfigUse {
	return {
		repo: 'api',
		config: {issue_tracker: jira, ...config},
		originUrl: 'git@github.com:acme/api.git',
		checkout: true,
	};
}

// A machine with every program on PATH, where `loggedOut` names the CLIs
// whose auth status fails until a login runs.
function machine(
	options: {
		missing?: string[];
		loggedOut?: string[];
		/** Repo checkouts whose mise config is not trusted yet. */
		untrusted?: string[];
		env?: NodeJS.ProcessEnv;
	} = {},
) {
	const loggedOut = new Set(options.loggedOut);
	const untrusted = new Set(options.untrusted);
	const runs: Array<{
		command: string;
		args: string[];
		input?: string;
		cwd?: string;
	}> = [];
	const deps: ReadinessDeps = {
		env: options.env ?? {},
		platform: 'darwin',
		which: name => (options.missing?.includes(name) ? null : `/bin/${name}`),
		async run(command, _args, cwd) {
			if (command === 'mise') {
				const state = untrusted.has(cwd ?? '') ? 'untrusted' : 'trusted';
				return {code: 0, stdout: `${cwd ?? ''}: ${state}\n`, stderr: ''};
			}

			if (command === 'tmux')
				return {code: 0, stdout: 'tmux 3.6a\n', stderr: ''};
			return loggedOut.has(command)
				? {code: 1, stdout: '', stderr: 'unauthorized'}
				: {code: 0, stdout: '', stderr: ''};
		},
		async runInTerminal(command, args, input, cwd) {
			runs.push({
				command,
				args,
				...(input === undefined ? {} : {input}),
				...(cwd === undefined ? {} : {cwd}),
			});
			loggedOut.delete(command);
			if (command === 'mise') untrusted.delete(cwd ?? '');
			return 0;
		},
	};
	return {deps, runs};
}

test('a work dir with everything installed and logged in is ready', async () => {
	const checks = await checkReadiness([repo()], machine().deps);

	expect(checks.every(check => check.ok)).toBe(true);
	expect(formatReadiness(checks)).toStartWith('\nReady: acli, gh, tmux');
});

test('acli not logged in is listed with the login for the configured site', async () => {
	const {deps} = machine({
		loggedOut: ['acli'],
		env: {JIRA_EMAIL: 'me@acme.com'},
	});

	const text = formatReadiness(await checkReadiness([repo()], deps));

	expect(text).toContain('Before you open the rail:');
	expect(text).toContain('✗ acli (jira, for api): not logged in');
	expect(text).toContain(
		'echo "$JIRA_API_TOKEN" | acli jira auth login --site acme.atlassian.net --email me@acme.com --token',
	);
});

test('a missing tool is listed with its install line, and no companion program is checked', async () => {
	const {deps} = machine({missing: ['yq', 'lazygit']});

	const text = formatReadiness(
		await checkReadiness([repo({companion_command: 'lazygit -p .'})], deps),
	);

	expect(text).toContain('✗ yq (used by idow): not installed');
	expect(text).toContain('brew install yq');
	expect(text).not.toContain('lazygit');
});

test('an accepted login runs with the token on stdin, and is checked again', async () => {
	const {deps, runs} = machine({
		loggedOut: ['acli'],
		env: {JIRA_EMAIL: 'me@acme.com', JIRA_API_TOKEN: 'secret'},
	});
	const out: string[] = [];
	const checks = await checkReadiness([repo()], deps);

	const after = await offerLogins(checks, deps, {
		ask: async () => 'y',
		out: text => out.push(text),
	});

	expect(runs).toStrictEqual([
		{
			command: 'acli',
			args: [
				'jira',
				'auth',
				'login',
				'--site',
				'acme.atlassian.net',
				'--email',
				'me@acme.com',
				'--token',
			],
			input: 'secret\n',
		},
	]);
	expect(after.every(check => check.ok)).toBe(true);
	expect(out.join('\n')).toContain('✓ acli (jira, for api): logged in');
	expect(out.join('\n')).not.toContain('secret');
});

function checkoutWithMise(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'readiness-mise-'));
	fs.writeFileSync(path.join(dir, '.mise.toml'), '[tools]\n');
	return dir;
}

test('a repo whose mise config is not trusted is listed with the command that trusts it', async () => {
	const checkout = checkoutWithMise();
	const {deps} = machine({untrusted: [checkout]});

	const text = formatReadiness(
		await checkReadiness([{...repo(), path: checkout}], deps),
	);

	expect(text).toContain('✗ mise config (api): not trusted');
	expect(text).toContain(`cd ${checkout} && mise trust`);
	fs.rmSync(checkout, {recursive: true, force: true});
});

test('an accepted offer trusts the mise config in the repo, and checks it again', async () => {
	const checkout = checkoutWithMise();
	const {deps, runs} = machine({untrusted: [checkout]});
	const questions: string[] = [];
	const out: string[] = [];
	const checks = await checkReadiness([{...repo(), path: checkout}], deps);

	const after = await offerLogins(checks, deps, {
		async ask(question) {
			questions.push(question);
			return 'y';
		},
		out: text => out.push(text),
	});

	expect(questions.join('')).toContain("Trust api's mise config now? [y/N]");
	expect(runs).toStrictEqual([
		{command: 'mise', args: ['trust'], cwd: checkout},
	]);
	expect(after.every(check => check.ok)).toBe(true);
	expect(out.join('\n')).toContain('✓ mise config (api): trusted');
	fs.rmSync(checkout, {recursive: true, force: true});
});
