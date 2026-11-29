import {test, expect} from 'bun:test';
import {teardown} from '../test/helpers/teardown.ts';
import {runCompanionCommand} from './companion-command.ts';
import {
	COMPANION_OFF_MESSAGE,
	NO_COMPANION_ENV,
	companionEnabled,
	turnCompanionOff,
} from './companion-mode.ts';
import {buildSessionEnvArgs, buildSpawnEnv} from './spawn-env.ts';

test('the companion is on unless the environment says it is off', () => {
	expect(companionEnabled({})).toBe(true);
	expect(companionEnabled({[NO_COMPANION_ENV]: '1'})).toBe(false);
});

// Turning it off lasts for the rest of the process, so this runs last.
test('once a work dir turns it off, idow, the sessions and the CLI all go without', async () => {
	const saved = process.env[NO_COMPANION_ENV];
	teardown(() => {
		if (saved === undefined)
			Reflect.deleteProperty(process.env, NO_COMPANION_ENV);
		else process.env[NO_COMPANION_ENV] = saved;
	});
	turnCompanionOff();

	expect(companionEnabled({})).toBe(false);
	// A repo's own env, read before it was turned off, still gets it.
	expect(
		buildSpawnEnv('/work/api', {registerSpace: true, env: {}})[
			NO_COMPANION_ENV
		],
	).toBe('1');
	expect(buildSessionEnvArgs('API-1', 'api')).toContain(
		`${NO_COMPANION_ENV}=1`,
	);

	const err: string[] = [];
	const exit = await runCompanionCommand(['read'], {
		resolveSpace() {
			throw new Error('no space should be looked up');
		},
		daos() {
			throw new Error('no store should be opened');
		},
		err: text => err.push(text),
	});
	expect(exit).toBe(1);
	expect(err).toStrictEqual([COMPANION_OFF_MESSAGE]);
});
