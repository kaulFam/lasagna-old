// A ticket space's companion: a shell in the ticket folder, and beside it a
// pane for each repo, started in that repo's worktree with that repo's own
// companion command (a git UI by default). They are companion splits like
// any other, so the TUI frames them and `lasagna companion` reaches them
// by name.

import fs from 'node:fs';
import path from 'node:path';
import {
	DEFAULT_COMPANION_COMMAND,
	getCompanionCommand,
	type ResolvedCompanionSplit,
} from './config.ts';
import {PANE_NAME_PATTERN} from './companion-splits.ts';
import type {TicketMember} from './space-scope.ts';

/** The name of a repo's pane: the repo's name, as a pane can be called. */
export function ticketPaneName(repo: string): string {
	const name = repo
		.toLowerCase()
		.replaceAll(/[^a-z\d-]+/g, '-')
		.replace(/^-+/, '');
	return PANE_NAME_PATTERN.test(name) ? name : 'repo';
}

/** One split per repo of the ticket, in the ticket's order. */
export function ticketCompanionSplits(
	members: readonly TicketMember[],
): ResolvedCompanionSplit[] {
	return members.map(member => {
		const load = member.repo.readConfig();
		return {
			name: ticketPaneName(member.repo.name),
			command:
				load.kind === 'valid'
					? getCompanionCommand(load.config)
					: DEFAULT_COMPANION_COMMAND,
			split: 'down',
			cwd: member.worktreePath,
		};
	});
}

/** Whether `dir` is a git checkout or inside one. */
function insideCheckout(dir: string): boolean {
	for (let at = path.resolve(dir); ; at = path.dirname(at)) {
		if (fs.existsSync(path.join(at, '.git'))) return true;
		if (path.dirname(at) === at) return false;
	}
}

/**
 * The companion command for a space whose directory is `dir`. The default
 * git UI has nothing to open outside a checkout, such as a work dir's root
 * that is no repo of its own, so there it is a shell, as in a ticket folder.
 * A command you configured is left as it is.
 */
export function companionCommandIn(
	command: string,
	dir: string | null | undefined,
): string {
	return command === DEFAULT_COMPANION_COMMAND && dir && !insideCheckout(dir)
		? ''
		: command;
}
