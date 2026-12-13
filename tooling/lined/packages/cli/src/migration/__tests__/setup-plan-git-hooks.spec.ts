import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  confirm as promptConfirm,
  log as promptLog,
  select as promptSelect,
} from '@lined/prompts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HOOK_STUB_SCRIPT, hookScript } from '../../config/hooks.ts';
import { PackageManager } from '../../types/index.ts';
import type { JsonObject } from '../../utils/json.ts';
import { readJsonFile } from '../../utils/json.ts';
import { log } from '../../utils/terminal.ts';
import { installGitHooks, isViteHooksSetupComplete } from '../migrator.ts';
import type { MigrationSetupPlan } from '../setup-plan.ts';
import { collectMigrationSetupPlan } from '../setup-plan.ts';

vi.mock('@lined/prompts', async (importOriginal) => {
  const mod = await importOriginal<{
    select: typeof promptSelect;
    confirm: typeof promptConfirm;
    log: typeof promptLog;
  }>();
  return {
    ...mod,
    select: vi.fn<typeof mod.select>(),
    confirm: vi.fn<typeof mod.confirm>(),
    log: { ...mod.log, info: vi.fn<typeof mod.log.info>(), warn: vi.fn<typeof mod.log.warn>() },
  };
});

vi.mock(import('../../utils/terminal.ts'), async (importOriginal) => {
  const mod = await importOriginal();
  return { ...mod, log: vi.fn<typeof mod.log>() };
});

const mockSelect = vi.mocked(promptSelect);
const mockConfirm = vi.mocked(promptConfirm);
const mockLog = vi.mocked(log);

const skipMessage = expect.stringContaining('Git hooks already configured, skipping');

function git(cwd: string, ...args: Array<string>): void {
  const result = spawnSync('git', args, { cwd, stdio: 'pipe' });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr.toString()}`);
  }
}

function writePackageJson(dir: string, pkg: JsonObject): void {
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
}

function readPackageJson(dir: string): { scripts?: Record<string, string> } {
  return readJsonFile(path.join(dir, 'package.json'));
}

/** Simulate what `lined config` leaves behind: dispatcher files and core.hooksPath. */
function installDispatcher(dir: string, hookNames: Array<string>): void {
  const dispatcherDir = path.join(dir, '.lined-hooks', '_');
  fs.mkdirSync(dispatcherDir, { recursive: true });
  function writeScript(name: string, content: string): void {
    const filePath = path.join(dispatcherDir, name);
    fs.writeFileSync(filePath, content, { mode: 0o755 });
    fs.chmodSync(filePath, 0o755);
  }
  writeScript('h', hookScript('.lined-hooks'));
  for (const hookName of hookNames) {
    writeScript(hookName, HOOK_STUB_SCRIPT);
  }
  git(dir, 'config', 'core.hooksPath', '.lined-hooks/_');
}

function expectNoHooksPrompt(): void {
  expect(mockConfirm).not.toHaveBeenCalled();
  expect(mockSelect).not.toHaveBeenCalled();
}

describe('collectMigrationSetupPlan existing Lined hooks', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lined-test-setup-plan-hooks-'));
    writePackageJson(tmpDir, {});
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  function writeProjectHooks(): void {
    fs.mkdirSync(path.join(tmpDir, '.lined-hooks'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, '.lined-hooks', 'commit-msg'), 'echo msg\n');
    fs.writeFileSync(path.join(tmpDir, '.lined-hooks', 'pre-commit'), 'npm test\n');
  }

  function setUpFullyConfiguredHooks(): void {
    git(tmpDir, 'init', '-q');
    writePackageJson(tmpDir, { scripts: { prepare: 'lined config' } });
    writeProjectHooks();
    installDispatcher(tmpDir, ['commit-msg', 'pre-commit']);
  }

  function collect(options: {
    interactive: boolean;
    hooks?: boolean;
  }): Promise<MigrationSetupPlan> {
    return collectMigrationSetupPlan(
      tmpDir,
      PackageManager.pnpm,
      { ...options, agent: false, editor: false },
      [],
      false,
    );
  }

  describe('fully configured hooks', () => {
    beforeEach(setUpFullyConfiguredHooks);

    it('is detected as complete', () => {
      expect(isViteHooksSetupComplete(tmpDir)).toBe(true);
    });

    it.each([true, false])(
      'skips the hooks step without prompting (interactive=%s)',
      async (interactive) => {
        const plan = await collect({ interactive });

        expect(plan.shouldSetupHooks).toBe(false);
        expectNoHooksPrompt();
        expect(mockLog).toHaveBeenCalledWith(skipMessage);
      },
    );

    it('accepts a postinstall script that runs lined config', async () => {
      writePackageJson(tmpDir, { scripts: { postinstall: 'lined config' } });

      expect(isViteHooksSetupComplete(tmpDir)).toBe(true);
      const plan = await collect({ interactive: true });
      expect(plan.shouldSetupHooks).toBe(false);
      expectNoHooksPrompt();
      expect(mockLog).toHaveBeenCalledWith(skipMessage);
    });

    it.each([
      'tsc -b && lined config',
      'lined config --no-hooks --hooks',
      'pnpm exec lined config',
      'lined "config" --hooks-dir="./.lined-hooks"',
      'echo "build; done" && lined config',
    ])('accepts a lifecycle script running %s', (prepare) => {
      writePackageJson(tmpDir, { scripts: { prepare } });

      expect(isViteHooksSetupComplete(tmpDir)).toBe(true);
    });

    it.each([
      'echo lined config',
      'node setup.js lined config',
      'echo "build && lined config && done"',
      'lined config "--no-hooks"',
      'lined config --help',
      'lined config --hooks-dir .custom-hooks',
      'LINED_GIT_HOOKS=0 lined config',
      'cd packages/app && lined config',
    ])('does not count %j as a hook refresh', async (prepare) => {
      writePackageJson(tmpDir, { scripts: { prepare } });

      expect(isViteHooksSetupComplete(tmpDir)).toBe(false);
      expect((await collect({ interactive: true })).shouldSetupHooks).toBe(true);
      expectNoHooksPrompt();
    });

    it.each([true, false])('honors --hooks=%s when setup is complete', async (hooks) => {
      const plan = await collect({ interactive: true, hooks });

      expect(plan.shouldSetupHooks).toBe(hooks);
      expectNoHooksPrompt();
      expect(mockLog).not.toHaveBeenCalledWith(skipMessage);
    });
  });

  describe('partially configured hooks', () => {
    it.each([
      [
        'no prepare script',
        () => {
          git(tmpDir, 'init', '-q');
          writeProjectHooks();
          installDispatcher(tmpDir, ['commit-msg', 'pre-commit']);
        },
      ],
      [
        'core.hooksPath unset',
        () => {
          git(tmpDir, 'init', '-q');
          writePackageJson(tmpDir, { scripts: { prepare: 'lined config' } });
          writeProjectHooks();
        },
      ],
      [
        'dispatcher missing',
        () => {
          setUpFullyConfiguredHooks();
          fs.rmSync(path.join(tmpDir, '.lined-hooks', '_'), { recursive: true });
        },
      ],
      [
        'dispatcher stub missing for a project hook',
        () => {
          setUpFullyConfiguredHooks();
          fs.rmSync(path.join(tmpDir, '.lined-hooks', '_', 'commit-msg'));
        },
      ],
      [
        'the dispatcher is not executable',
        () => {
          setUpFullyConfiguredHooks();
          fs.chmodSync(path.join(tmpDir, '.lined-hooks', '_', 'h'), 0o644);
        },
      ],
      [
        'a dispatcher stub is not executable',
        () => {
          setUpFullyConfiguredHooks();
          fs.chmodSync(path.join(tmpDir, '.lined-hooks', '_', 'pre-commit'), 0o644);
        },
      ],
      [
        'the dispatcher content is stale',
        () => {
          setUpFullyConfiguredHooks();
          fs.writeFileSync(path.join(tmpDir, '.lined-hooks', '_', 'h'), '#!/usr/bin/env sh\n');
        },
      ],
      [
        'a dispatcher stub content is stale',
        () => {
          setUpFullyConfiguredHooks();
          fs.writeFileSync(path.join(tmpDir, '.lined-hooks', '_', 'commit-msg'), 'exit 0\n');
        },
      ],
      [
        'prepare runs lined config --no-hooks',
        () => {
          setUpFullyConfiguredHooks();
          writePackageJson(tmpDir, { scripts: { prepare: 'lined config --no-hooks' } });
        },
      ],
      [
        'postinstall runs lined config --hooks --no-hooks',
        () => {
          setUpFullyConfiguredHooks();
          writePackageJson(tmpDir, {
            scripts: { postinstall: 'tsc -b && lined config --hooks --no-hooks' },
          });
        },
      ],
      [
        'no git repository',
        () => {
          writePackageJson(tmpDir, { scripts: { prepare: 'lined config' } });
          writeProjectHooks();
        },
      ],
    ])('completes setup without prompting when %s', async (testCase, setUp) => {
      if (process.platform === 'win32' && testCase.includes('not executable')) {
        // Windows has no POSIX execute bits, so these cases do not apply.
        return;
      }
      setUp();
      expect(isViteHooksSetupComplete(tmpDir)).toBe(false);

      for (const interactive of [true, false]) {
        const plan = await collect({ interactive });
        expect(plan.shouldSetupHooks).toBe(true);
      }
      expectNoHooksPrompt();
      expect(mockLog).not.toHaveBeenCalledWith(skipMessage);
    });

    it('does not treat hook files alone as fully configured', () => {
      writeProjectHooks();

      expect(isViteHooksSetupComplete(tmpDir)).toBe(false);
    });

    it('preserves existing hook files while completing setup', async () => {
      writeProjectHooks();

      const plan = await collect({ interactive: true });
      expect(plan.shouldSetupHooks).toBe(true);
      expect(installGitHooks(tmpDir, true)).toBe(true);

      expect(fs.readFileSync(path.join(tmpDir, '.lined-hooks', 'pre-commit'), 'utf8')).toBe(
        'npm test\n',
      );
      expect(fs.readFileSync(path.join(tmpDir, '.lined-hooks', 'commit-msg'), 'utf8')).toBe(
        'echo msg\n',
      );
      expect(readPackageJson(tmpDir).scripts?.prepare).toBe('lined config');
      expect(fs.existsSync(path.join(tmpDir, 'vite.config.ts'))).toBe(false);
    });

    it('does not add a redundant prepare script when postinstall runs lined config', async () => {
      writePackageJson(tmpDir, { scripts: { postinstall: 'lined config', prepare: 'tsc -b' } });
      writeProjectHooks();

      const plan = await collect({ interactive: true });
      expect(plan.shouldSetupHooks).toBe(true);
      expect(installGitHooks(tmpDir, true)).toBe(true);

      expect(readPackageJson(tmpDir).scripts).toEqual({
        postinstall: 'lined config',
        prepare: 'tsc -b',
      });
    });

    it('adds a refreshing prepare script when postinstall runs lined config --no-hooks', () => {
      writePackageJson(tmpDir, { scripts: { postinstall: 'lined config --no-hooks' } });
      writeProjectHooks();

      expect(installGitHooks(tmpDir, true)).toBe(true);

      expect(readPackageJson(tmpDir).scripts).toEqual({
        postinstall: 'lined config --no-hooks',
        prepare: 'lined config',
      });
    });

    it.each([
      ['lined config --no-hooks', 'lined config'],
      ['tsc -b && lined config --no-hooks', 'tsc -b && lined config'],
      [
        'echo "你好🦀" && pnpm exec lined config "--no-hooks" && echo "café"',
        'echo "你好🦀" && pnpm exec lined config && echo "café"',
      ],
      [
        'echo "build && --no-hooks" && lined "config" "--no-hooks" && echo --no-hooks',
        'echo "build && --no-hooks" && lined "config" && echo --no-hooks',
      ],
      [
        'lined config --no-hooks --hooks-dir .lined-hooks --no-agent && tsc -b',
        'lined config --hooks-dir .lined-hooks --no-agent && tsc -b',
      ],
    ])('rewrites prepare %j in place to re-enable hooks', (prepare, expected) => {
      writePackageJson(tmpDir, { scripts: { prepare, postinstall: 'node setup.js' } });
      writeProjectHooks();

      expect(installGitHooks(tmpDir, true)).toBe(true);

      expect(readPackageJson(tmpDir).scripts).toEqual({
        prepare: expected,
        postinstall: 'node setup.js',
      });
    });

    it('prepends lined config to an existing prepare script', () => {
      writePackageJson(tmpDir, { scripts: { prepare: 'tsc -b' } });
      writeProjectHooks();

      expect(installGitHooks(tmpDir, true)).toBe(true);

      expect(readPackageJson(tmpDir).scripts?.prepare).toBe('lined config && tsc -b');
    });

    it('still runs the existing preflight checks', async () => {
      git(tmpDir, 'init', '-q');
      writeProjectHooks();
      git(tmpDir, 'config', 'core.hooksPath', '.githooks');

      const plan = await collect({ interactive: true });

      expect(plan.shouldSetupHooks).toBe(false);
      expectNoHooksPrompt();
      expect(promptLog.warn).toHaveBeenCalledWith(
        expect.stringContaining('core.hooksPath is already set to ".githooks"'),
      );
    });

    it('runs preflight when the dispatcher directory is a regular file', async () => {
      setUpFullyConfiguredHooks();
      const dispatcherDir = path.join(tmpDir, '.lined-hooks', '_');
      fs.rmSync(dispatcherDir, { recursive: true });
      fs.writeFileSync(dispatcherDir, 'preserve this file');

      expect(isViteHooksSetupComplete(tmpDir)).toBe(false);
      const plan = await collect({ interactive: true });

      expect(plan.shouldSetupHooks).toBe(false);
      expectNoHooksPrompt();
      expect(promptLog.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          `Git hook dispatcher path "${path.join('.lined-hooks', '_')}" is unsafe`,
        ),
      );
      expect(fs.readFileSync(dispatcherDir, 'utf8')).toBe('preserve this file');
    });

    it.each([
      'echo lined config --no-hooks',
      'node setup.js lined config --no-hooks',
      'echo "build && lined config --no-hooks && done"',
      'cd tools && lined config',
      'LINED_GIT_HOOKS=0 lined config',
      'echo "$BUILD_STATUS"',
    ])('preserves arguments in %j when adding a refresh command', (prepare) => {
      writePackageJson(tmpDir, { scripts: { prepare } });
      writeProjectHooks();

      expect(installGitHooks(tmpDir, true)).toBe(true);
      expect(readPackageJson(tmpDir).scripts?.prepare).toBe(`lined config && ${prepare}`);
      expect(installGitHooks(tmpDir, true)).toBe(true);
      expect(readPackageJson(tmpDir).scripts?.prepare).toBe(`lined config && ${prepare}`);
    });

    it.each([true, false])('respects --hooks=%s', async (hooks) => {
      writeProjectHooks();

      const plan = await collect({ interactive: true, hooks });

      expect(plan.shouldSetupHooks).toBe(hooks);
      expectNoHooksPrompt();
    });
  });

  describe('no existing hooks', () => {
    it('does not treat non-hook files in .lined-hooks/ as existing hooks', async () => {
      fs.mkdirSync(path.join(tmpDir, '.lined-hooks'));
      fs.writeFileSync(path.join(tmpDir, '.lined-hooks', 'README.md'), 'not a hook\n');
      mockConfirm.mockResolvedValueOnce(true);

      const plan = await collect({ interactive: true });

      expect(plan.shouldSetupHooks).toBe(true);
      expect(mockConfirm).toHaveBeenCalledTimes(1);
    });

    it.each([true, false])('asks the original confirm prompt (answer=%s)', async (answer) => {
      mockConfirm.mockResolvedValueOnce(answer);

      const plan = await collect({ interactive: true });

      expect(plan.shouldSetupHooks).toBe(answer);
      expect(mockConfirm).toHaveBeenCalledTimes(1);
      expect(mockSelect).not.toHaveBeenCalled();
    });

    it('sets up hooks by default in non-interactive mode', async () => {
      const plan = await collect({ interactive: false });

      expect(plan.shouldSetupHooks).toBe(true);
      expectNoHooksPrompt();
    });

    it.each([true, false])('respects --hooks=%s without prompting', async (hooks) => {
      const plan = await collect({ interactive: true, hooks });

      expect(plan.shouldSetupHooks).toBe(hooks);
      expectNoHooksPrompt();
    });
  });
});
