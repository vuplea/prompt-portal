import { afterEach, describe, expect, test } from 'bun:test';

import { CliError } from '../lib/errors';
import { isWindows, parseHubCli, passwordProblem, resolveHubCredentials, usernameProblem } from '../lib/settings';

describe('parseHubCli', () => {
  test('no arguments means no overrides', () => {
    expect(parseHubCli([])).toEqual({});
  });

  test('parses every flag', () => {
    expect(parseHubCli(['--port', '9090', '--host', '0.0.0.0', '--data', 'D:\\hub-data']))
      .toEqual({ port: 9090, host: '0.0.0.0', data: 'D:\\hub-data' });
  });

  test('rejects an unknown argument', () => {
    expect(() => parseHubCli(['--bogus'])).toThrow(CliError);
    expect(() => parseHubCli(['serve'])).toThrow(CliError);
  });

  test('rejects a flag without its value', () => {
    expect(() => parseHubCli(['--data'])).toThrow(CliError);
  });

  test('rejects a port that is not a real port', () => {
    for (const port of ['0', '65536', 'http', '80.5']) {
      expect(() => parseHubCli(['--port', port])).toThrow(CliError);
    }
  });
});

describe('usernameProblem', () => {
  test('accepts an ordinary name', () => {
    expect(usernameProblem('ada.lovelace_1@example-host')).toBeNull();
  });

  test('rejects what a Basic credential cannot carry, and what the allowlist bars', () => {
    for (const name of ['ada:lovelace', 'ada"lovelace', 'ada lovelace', 'ada\\lovelace', '', 'a'.repeat(65)]) {
      expect(usernameProblem(name)).not.toBeNull();
    }
  });

  test('rejects the .env.example placeholder', () => {
    expect(usernameProblem('change-me')).toContain('placeholder');
  });
});

describe('passwordProblem', () => {
  test('rejects the .env.example placeholder', () => {
    expect(passwordProblem('change-me-long-random')).toContain('placeholder');
  });

  test('rejects a short password', () => {
    expect(passwordProblem('short')).toContain('too short');
  });

  test('accepts a long random one', () => {
    expect(passwordProblem('definitely-long-enough-and-random')).toBeNull();
  });
});

describe('resolveHubCredentials', () => {
  const VARS = ['PROMPTPORTAL_WEBACCESS_USERNAME', 'PROMPTPORTAL_WEBACCESS_PASSWORD',
    'PROMPTPORTAL_WORKSTATION_PASSWORD'] as const;
  const saved = VARS.map((name) => [name, process.env[name]] as const);
  afterEach(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  test('takes the username and both passwords from the environment', () => {
    process.env.PROMPTPORTAL_WEBACCESS_USERNAME = 'ada';
    process.env.PROMPTPORTAL_WEBACCESS_PASSWORD = 'web-password-long-enough';
    process.env.PROMPTPORTAL_WORKSTATION_PASSWORD = 'node-password-long-enough';
    expect(resolveHubCredentials()).toEqual({
      username: 'ada',
      webaccess: 'web-password-long-enough',
      workstation: 'node-password-long-enough',
      problems: [],
    });
  });

  test('reports every problem at once, naming the variable', () => {
    process.env.PROMPTPORTAL_WEBACCESS_USERNAME = 'not a username';
    process.env.PROMPTPORTAL_WEBACCESS_PASSWORD = 'change-me-long-random';
    process.env.PROMPTPORTAL_WORKSTATION_PASSWORD = 'short';
    const { problems } = resolveHubCredentials();
    expect(problems).toHaveLength(3);
    expect(problems[0]).toContain('PROMPTPORTAL_WEBACCESS_USERNAME');
    expect(problems[1]).toContain('PROMPTPORTAL_WEBACCESS_PASSWORD');
    expect(problems[2]).toContain('PROMPTPORTAL_WORKSTATION_PASSWORD');
  });

  // On Windows a missing password falls back to Credential Manager, so this
  // only pins the messages on platforms where the environment is the sole
  // source (the store's content on a dev machine is not the test's business).
  test.skipIf(isWindows)('a missing variable is a problem, not a throw', () => {
    for (const name of VARS) delete process.env[name];
    const { problems } = resolveHubCredentials();
    expect(problems).toHaveLength(3);
    expect(problems[0]).toContain('Missing PROMPTPORTAL_WEBACCESS_USERNAME');
  });
});
