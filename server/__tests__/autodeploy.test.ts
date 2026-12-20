// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);
const deployScript = path.join(repoRoot, 'scripts/mac-auto-deploy.sh');
const installScript = path.join(repoRoot, 'scripts/install-mac-autodeploy.sh');

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runCmd(
  command: string,
  args: string[],
  options?: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
  },
) {
  return spawnSync(command, args, {
    cwd: options?.cwd,
    env: options?.env,
    encoding: 'utf8',
  });
}

function makeFakeDockerScript(logFile: string, infoExitCode = 0): string {
  return `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> ${JSON.stringify(logFile)}
if [ "\${1:-}" = "info" ]; then
  exit ${infoExitCode}
fi
exit 0
`;
}

function makeFakeLaunchctlScript(logFile: string): string {
  return `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> ${JSON.stringify(logFile)}
exit 0
`;
}

async function setupGitFixture() {
  const root = await makeTempDir('bm-autodeploy-git-');
  const bareDir = path.join(root, 'origin.git');
  const seedDir = path.join(root, 'seed');
  const cloneDir = path.join(root, 'repo');

  const initBare = runCmd('git', ['init', '--bare', '-b', 'main', bareDir]);
  expect(initBare.status).toBe(0);

  const cloneSeed = runCmd('git', ['clone', bareDir, seedDir]);
  expect(cloneSeed.status).toBe(0);
  expect(
    runCmd('git', ['config', 'user.name', 'Test User'], { cwd: seedDir }).status,
  ).toBe(0);
  expect(
    runCmd('git', ['config', 'user.email', 'test@example.com'], { cwd: seedDir })
      .status,
  ).toBe(0);

  await fs.writeFile(path.join(seedDir, 'version.txt'), 'v1\n', 'utf8');
  expect(runCmd('git', ['add', 'version.txt'], { cwd: seedDir }).status).toBe(
    0,
  );
  expect(
    runCmd('git', ['commit', '-m', 'initial'], { cwd: seedDir }).status,
  ).toBe(0);
  expect(
    runCmd('git', ['push', '-u', 'origin', 'main'], { cwd: seedDir }).status,
  ).toBe(0);

  const cloneWork = runCmd('git', ['clone', bareDir, cloneDir]);
  expect(cloneWork.status).toBe(0);
  expect(
    runCmd('git', ['config', 'user.name', 'Test User'], { cwd: cloneDir })
      .status,
  ).toBe(0);
  expect(
    runCmd('git', ['config', 'user.email', 'test@example.com'], {
      cwd: cloneDir,
    }).status,
  ).toBe(0);

  const initialSha = runCmd('git', ['rev-parse', 'HEAD'], {
    cwd: cloneDir,
  }).stdout.trim();

  async function pushUpstreamCommit(content: string, message: string) {
    await fs.writeFile(path.join(seedDir, 'version.txt'), content, 'utf8');
    expect(runCmd('git', ['add', 'version.txt'], { cwd: seedDir }).status).toBe(
      0,
    );
    expect(
      runCmd('git', ['commit', '-m', message], { cwd: seedDir }).status,
    ).toBe(0);
    expect(
      runCmd('git', ['push', 'origin', 'main'], { cwd: seedDir }).status,
    ).toBe(0);
    return runCmd('git', ['rev-parse', 'HEAD'], { cwd: seedDir }).stdout.trim();
  }

  return { root, bareDir, seedDir, cloneDir, initialSha, pushUpstreamCommit };
}

function getDeadPid(): number {
  const child = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
  expect(child.pid).toBeTypeOf('number');
  const pid = child.pid!;
  expect(() => process.kill(pid, 0)).toThrow();
  return pid;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('Mac mini Colima auto-deploy scripts', () => {
  it('are executable, pass bash -n syntax checks, and stay compatible with macOS bash 3.2', async () => {
    for (const scriptPath of [deployScript, installScript]) {
      const stat = await fs.stat(scriptPath);
      expect(stat.mode & 0o111).toBeGreaterThan(0);

      const syntax = runCmd('bash', ['-n', scriptPath]);
      expect(syntax.status, syntax.stderr).toBe(0);

      const source = await fs.readFile(scriptPath, 'utf8');
      expect(source.startsWith('#!/usr/bin/env bash\n')).toBe(true);
      expect(source).toContain('set -euo pipefail');
      // Guard against bash 4+ syntax unsupported by macOS system /bin/bash (3.2).
      expect(source).not.toMatch(/\bdeclare\s+-A\b/);
      expect(source).not.toMatch(/\bmapfile\b|\breadarray\b/);
      expect(source).not.toMatch(/\$\{[A-Za-z_][A-Za-z0-9_]*,,\}/);
      expect(source).not.toMatch(/\$\{[A-Za-z_][A-Za-z0-9_]*\^\^\}/);
      expect(source).not.toMatch(/\|&/);
    }

    const deploySource = await fs.readFile(deployScript, 'utf8');
    expect(deploySource).toContain(
      'export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"',
    );
  });

  it('exits 0 gracefully when repo is missing, .git is missing, or docker info fails', async () => {
    const sandbox = await makeTempDir('bm-autodeploy-graceful-');
    const fakeDockerLog = path.join(sandbox, 'docker.log');
    const fakeDockerDown = path.join(sandbox, 'docker-down');
    await fs.writeFile(fakeDockerDown, makeFakeDockerScript(fakeDockerLog, 1), {
      mode: 0o755,
    });
    const fakeDockerUp = path.join(sandbox, 'docker-up');
    await fs.writeFile(fakeDockerUp, makeFakeDockerScript(fakeDockerLog, 0), {
      mode: 0o755,
    });
    const lockDir = path.join(sandbox, 'deploy.lock');

    // Missing repo directory
    const missingRepo = runCmd('bash', [deployScript], {
      env: {
        ...process.env,
        BOXING_MATE_REPO_DIR: path.join(sandbox, 'does-not-exist'),
        BOXING_MATE_LOCK_DIR: lockDir,
        BOXING_MATE_DOCKER_BIN: fakeDockerUp,
      },
    });
    expect(missingRepo.status).toBe(0);
    await expect(fs.access(fakeDockerLog)).rejects.toThrow();

    // Directory exists without .git
    const nonGitDir = path.join(sandbox, 'not-a-git-repo');
    await fs.mkdir(nonGitDir, { recursive: true });
    const missingGit = runCmd('bash', [deployScript], {
      env: {
        ...process.env,
        BOXING_MATE_REPO_DIR: nonGitDir,
        BOXING_MATE_LOCK_DIR: lockDir,
        BOXING_MATE_DOCKER_BIN: fakeDockerUp,
      },
    });
    expect(missingGit.status).toBe(0);

    // Valid repo, but docker info fails (e.g. Colima booting)
    const { cloneDir } = await setupGitFixture();
    const dockerNotReady = runCmd('bash', [deployScript], {
      env: {
        ...process.env,
        BOXING_MATE_REPO_DIR: cloneDir,
        BOXING_MATE_LOCK_DIR: lockDir,
        BOXING_MATE_DOCKER_BIN: fakeDockerDown,
      },
    });
    expect(dockerNotReady.status).toBe(0);
    const loggedCalls = await fs.readFile(fakeDockerLog, 'utf8');
    expect(loggedCalls.trim().split('\n')).toEqual(['info']);
    await expect(fs.access(lockDir)).rejects.toThrow();
  });

  it('strictly rejects empty, flag-like, refspec-injection, and malformed branch names without touching local refs, and handles transient git fetch failures gracefully', async () => {
    const fixture = await setupGitFixture();
    const dockerLog = path.join(fixture.root, 'docker.log');
    const fakeDocker = path.join(fixture.root, 'docker');
    await fs.writeFile(fakeDocker, makeFakeDockerScript(dockerLog, 0), {
      mode: 0o755,
    });
    const lockDir = path.join(fixture.root, 'deploy.lock');

    // Create a local branch `target` at initialSha and advance origin/main so refspec injection would overwrite it.
    expect(
      runCmd('git', ['branch', 'target', fixture.initialSha], {
        cwd: fixture.cloneDir,
      }).status,
    ).toBe(0);
    await fixture.pushUpstreamCommit('v2\n', 'advance to v2');

    for (const invalidBranch of [
      '',
      '   ',
      '--upload-pack=evil',
      '-q',
      '+main:refs/heads/target',
      'main:refs/heads/hijack',
      'refs/heads/main',
      'main;id',
      'main..HEAD',
      '/main',
      'main/',
    ]) {
      const res = runCmd('bash', [deployScript], {
        env: {
          ...process.env,
          BOXING_MATE_REPO_DIR: fixture.cloneDir,
          BOXING_MATE_BRANCH: invalidBranch,
          BOXING_MATE_LOCK_DIR: lockDir,
          BOXING_MATE_DOCKER_BIN: fakeDocker,
        },
      });
      expect(res.status, `branch=${JSON.stringify(invalidBranch)}`).toBe(1);
      expect(res.stdout).toContain('Error: invalid BOXING_MATE_BRANCH');
    }

    // Confirm local `target` was untouched and `hijack` was never created.
    expect(
      runCmd('git', ['rev-parse', 'refs/heads/target'], {
        cwd: fixture.cloneDir,
      }).stdout.trim(),
    ).toBe(fixture.initialSha);
    expect(
      runCmd('git', ['rev-parse', '--verify', 'refs/heads/hijack'], {
        cwd: fixture.cloneDir,
      }).status,
    ).not.toBe(0);
    await expect(fs.access(dockerLog)).rejects.toThrow();

    // Point origin at a nonexistent path to simulate transient fetch failure
    expect(
      runCmd(
        'git',
        ['remote', 'set-url', 'origin', path.join(fixture.root, 'missing.git')],
        { cwd: fixture.cloneDir },
      ).status,
    ).toBe(0);
    const fetchFail = runCmd('bash', [deployScript], {
      env: {
        ...process.env,
        BOXING_MATE_REPO_DIR: fixture.cloneDir,
        BOXING_MATE_LOCK_DIR: lockDir,
        BOXING_MATE_DOCKER_BIN: fakeDocker,
      },
    });
    expect(fetchFail.status).toBe(0);
    expect(fetchFail.stdout).toContain('Warning: git fetch origin main failed');
    await expect(fs.access(lockDir)).rejects.toThrow();
  });

  it('cleans up the lock and exits immediately with 143 on SIGTERM and 130 on SIGINT instead of continuing deploy', async () => {
    const fixture = await setupGitFixture();
    await fixture.pushUpstreamCommit('v2\n', 'advance to v2');
    const dockerLog = path.join(fixture.root, 'docker.log');
    const lockDir = path.join(fixture.root, 'deploy.lock');

    const termDuringInfo = path.join(fixture.root, 'docker-term-info');
    await fs.writeFile(
      termDuringInfo,
      `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> ${JSON.stringify(dockerLog)}
if [ "\${1:-}" = "info" ]; then
  kill -TERM "$PPID"
  exit 0
fi
exit 0
`,
      { mode: 0o755 },
    );

    const termInfoRes = runCmd('bash', [deployScript], {
      env: {
        ...process.env,
        BOXING_MATE_REPO_DIR: fixture.cloneDir,
        BOXING_MATE_LOCK_DIR: lockDir,
        BOXING_MATE_DOCKER_BIN: termDuringInfo,
      },
    });
    expect(termInfoRes.status).toBe(143);
    expect(termInfoRes.stdout).not.toContain('Deploy complete');
    expect((await fs.readFile(dockerLog, 'utf8')).trim().split('\n')).toEqual([
      'info',
    ]);
    await expect(fs.access(lockDir)).rejects.toThrow();

    // SIGTERM during compose: removes lock, skips "Deploy complete", exits 143
    await fs.rm(dockerLog, { force: true });
    const termDuringCompose = path.join(fixture.root, 'docker-term-compose');
    await fs.writeFile(
      termDuringCompose,
      `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> ${JSON.stringify(dockerLog)}
if [ "\${1:-}" = "compose" ]; then
  kill -TERM "$PPID"
  exit 0
fi
exit 0
`,
      { mode: 0o755 },
    );

    const termComposeRes = runCmd('bash', [deployScript], {
      env: {
        ...process.env,
        BOXING_MATE_REPO_DIR: fixture.cloneDir,
        BOXING_MATE_LOCK_DIR: lockDir,
        BOXING_MATE_DOCKER_BIN: termDuringCompose,
      },
    });
    expect(termComposeRes.status).toBe(143);
    expect(termComposeRes.stdout).not.toContain('Deploy complete');
    await expect(fs.access(lockDir)).rejects.toThrow();

    // SIGINT during info: exits 130 cleanly
    const intDuringInfo = path.join(fixture.root, 'docker-int-info');
    await fs.writeFile(
      intDuringInfo,
      `#!/usr/bin/env bash
set -euo pipefail
if [ "\${1:-}" = "info" ]; then
  kill -INT "$PPID"
  exit 0
fi
exit 0
`,
      { mode: 0o755 },
    );
    const intRes = runCmd('bash', [deployScript], {
      env: {
        ...process.env,
        BOXING_MATE_REPO_DIR: fixture.cloneDir,
        BOXING_MATE_LOCK_DIR: lockDir,
        BOXING_MATE_DOCKER_BIN: intDuringInfo,
      },
    });
    expect(intRes.status).toBe(130);
    await expect(fs.access(lockDir)).rejects.toThrow();
  });

  it('canonicalizes relative BOXING_MATE_LOCK_DIR before cd so lock cleanup never leaks in caller CWD', async () => {
    const fixture = await setupGitFixture();
    const callerCwd = await makeTempDir('bm-autodeploy-caller-');
    const newSha = await fixture.pushUpstreamCommit('v2\n', 'advance to v2');
    const dockerLog = path.join(fixture.root, 'docker.log');
    const fakeDocker = path.join(fixture.root, 'docker');
    await fs.writeFile(fakeDocker, makeFakeDockerScript(dockerLog, 0), {
      mode: 0o755,
    });

    const env = {
      ...process.env,
      BOXING_MATE_REPO_DIR: fixture.cloneDir,
      BOXING_MATE_BRANCH: 'main',
      BOXING_MATE_LOCK_DIR: 'rel.lock',
      BOXING_MATE_DOCKER_BIN: fakeDocker,
    };

    const deployRes = runCmd('bash', [deployScript], { cwd: callerCwd, env });
    expect(deployRes.status, deployRes.stderr).toBe(0);
    expect(deployRes.stdout).toContain(`Deploy complete: ${newSha}`);
    await expect(fs.access(path.join(callerCwd, 'rel.lock'))).rejects.toThrow();
    await expect(
      fs.access(path.join(fixture.cloneDir, 'rel.lock')),
    ).rejects.toThrow();
  });

  it('is a quiet no-op when HEAD equals origin/main, then pulls and runs docker compose when origin/main advances', async () => {
    const fixture = await setupGitFixture();
    const dockerLog = path.join(fixture.root, 'docker.log');
    const fakeDocker = path.join(fixture.root, 'docker');
    await fs.writeFile(fakeDocker, makeFakeDockerScript(dockerLog, 0), {
      mode: 0o755,
    });
    const lockDir = path.join(fixture.root, 'deploy.lock');

    const env = {
      ...process.env,
      BOXING_MATE_REPO_DIR: fixture.cloneDir,
      BOXING_MATE_BRANCH: 'main',
      BOXING_MATE_LOCK_DIR: lockDir,
      BOXING_MATE_DOCKER_BIN: fakeDocker,
    };

    // 1. No-op when up to date
    const noopRun = runCmd('bash', [deployScript], { env });
    expect(noopRun.status, noopRun.stderr).toBe(0);
    expect(noopRun.stdout.trim()).toBe('');
    expect((await fs.readFile(dockerLog, 'utf8')).trim().split('\n')).toEqual([
      'info',
    ]);
    await expect(fs.access(lockDir)).rejects.toThrow();

    // 2. Advance origin/main and deploy
    const newSha = await fixture.pushUpstreamCommit('v2\n', 'advance to v2');
    const deployRun = runCmd('bash', [deployScript], { env });
    expect(deployRun.status, deployRun.stderr).toBe(0);
    expect(deployRun.stdout).toMatch(
      /\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\] \[boxing-mate-autodeploy\] Update detected on main:/,
    );
    expect(deployRun.stdout).toContain(`${fixture.initialSha} -> ${newSha}`);
    expect(deployRun.stdout).toContain(`Deploy complete: ${newSha}`);

    expect(
      runCmd('git', ['rev-parse', 'HEAD'], { cwd: fixture.cloneDir }).stdout.trim(),
    ).toBe(newSha);
    expect(
      await fs.readFile(path.join(fixture.cloneDir, 'version.txt'), 'utf8'),
    ).toBe('v2\n');
    expect((await fs.readFile(dockerLog, 'utf8')).trim().split('\n')).toEqual([
      'info',
      'info',
      'compose up -d --build --force-recreate',
    ]);
    await expect(fs.access(lockDir)).rejects.toThrow();
  });

  it('skips cleanly on active lock contention and recovers stale locks from dead PIDs', async () => {
    const fixture = await setupGitFixture();
    const newSha = await fixture.pushUpstreamCommit('v2\n', 'advance to v2');
    const dockerLog = path.join(fixture.root, 'docker.log');
    const fakeDocker = path.join(fixture.root, 'docker');
    await fs.writeFile(fakeDocker, makeFakeDockerScript(dockerLog, 0), {
      mode: 0o755,
    });
    const lockDir = path.join(fixture.root, 'deploy.lock');
    await fs.mkdir(lockDir, { recursive: true });
    await fs.writeFile(path.join(lockDir, 'pid'), `${process.pid}\n`, 'utf8');

    const env = {
      ...process.env,
      BOXING_MATE_REPO_DIR: fixture.cloneDir,
      BOXING_MATE_BRANCH: 'main',
      BOXING_MATE_LOCK_DIR: lockDir,
      BOXING_MATE_DOCKER_BIN: fakeDocker,
    };

    // Active lock held by current live PID: skip without pulling or rebuilding
    const blocked = runCmd('bash', [deployScript], { env });
    expect(blocked.status, blocked.stderr).toBe(0);
    expect(
      runCmd('git', ['rev-parse', 'HEAD'], { cwd: fixture.cloneDir }).stdout.trim(),
    ).toBe(fixture.initialSha);
    expect((await fs.readFile(dockerLog, 'utf8')).trim().split('\n')).toEqual([
      'info',
    ]);
    // Lock remains intact for the active holder
    expect(
      (await fs.readFile(path.join(lockDir, 'pid'), 'utf8')).trim(),
    ).toBe(String(process.pid));

    // Stale lock from dead PID: recover, pull, rebuild, and clean up lock
    const deadPid = getDeadPid();
    await fs.writeFile(path.join(lockDir, 'pid'), `${deadPid}\n`, 'utf8');

    const recovered = runCmd('bash', [deployScript], { env });
    expect(recovered.status, recovered.stderr).toBe(0);
    expect(recovered.stdout).toContain(
      `Recovering stale lock from dead PID ${deadPid}`,
    );
    expect(recovered.stdout).toContain(`Deploy complete: ${newSha}`);
    expect(
      runCmd('git', ['rev-parse', 'HEAD'], { cwd: fixture.cloneDir }).stdout.trim(),
    ).toBe(newSha);
    expect((await fs.readFile(dockerLog, 'utf8')).trim().split('\n')).toEqual([
      'info',
      'info',
      'compose up -d --build --force-recreate',
    ]);
    await expect(fs.access(lockDir)).rejects.toThrow();
  });

  it('installs idempotently with valid XML-escaped LaunchAgent plist, rejects invalid args, and uninstalls cleanly', async () => {
    const sandbox = await makeTempDir('bm-autodeploy-install-');
    const fakeHome = path.join(sandbox, 'home');
    const fakeRepo = path.join(fakeHome, 'projects', 'boxing-mate');
    const fakeBin = path.join(sandbox, 'bin');
    const launchctlLog = path.join(sandbox, 'launchctl.log');
    const fakeDeployScript = path.join(fakeRepo, 'scripts', 'mac-auto-deploy.sh');

    await fs.mkdir(path.dirname(fakeDeployScript), { recursive: true });
    await fs.mkdir(fakeBin, { recursive: true });
    await fs.writeFile(path.join(fakeBin, 'launchctl'), makeFakeLaunchctlScript(launchctlLog), {
      mode: 0o755,
    });
    await fs.writeFile(fakeDeployScript, '#!/usr/bin/env bash\nexit 0\n', {
      mode: 0o755,
    });

    const uid = String(process.getuid!());
    const plistPath = path.join(
      fakeHome,
      'Library',
      'LaunchAgents',
      'com.boxing-mate.autodeploy.plist',
    );
    const logPath = path.join(
      fakeHome,
      'Library',
      'Logs',
      'boxing-mate-autodeploy.log',
    );
    const env = {
      ...process.env,
      HOME: fakeHome,
      PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
    };

    // Unknown flag rejected
    const badFlag = runCmd('bash', [installScript, '--invalid-flag'], { env });
    expect(badFlag.status).toBe(1);
    expect(badFlag.stderr).toContain('Usage:');

    // Extra arg rejected
    const extraArg = runCmd('bash', [installScript, '--uninstall', 'extra'], {
      env,
    });
    expect(extraArg.status).toBe(1);
    expect(extraArg.stderr).toContain('Usage:');

    // Missing deploy script fails cleanly
    const missingDeploy = runCmd('bash', [installScript], {
      env: {
        ...env,
        BOXING_MATE_REPO_DIR: path.join(sandbox, 'missing-repo'),
      },
    });
    expect(missingDeploy.status).toBe(1);
    expect(missingDeploy.stderr).toContain('deploy script not found');

    // First install + second idempotent install
    const install1 = runCmd('bash', [installScript], { env });
    expect(install1.status, install1.stderr).toBe(0);
    const install2 = runCmd('bash', [installScript], { env });
    expect(install2.status, install2.stderr).toBe(0);

    const plist = await fs.readFile(plistPath, 'utf8');
    expect(plist).toContain('<key>Label</key>');
    expect(plist).toContain('<string>com.boxing-mate.autodeploy</string>');
    expect(plist).toContain('<string>/bin/bash</string>');
    expect(plist).toContain(`<string>${fakeDeployScript}</string>`);
    expect(plist).toContain(`<key>WorkingDirectory</key>\n  <string>${fakeRepo}</string>`);
    expect(plist).toContain(`<key>BOXING_MATE_REPO_DIR</key>\n    <string>${fakeRepo}</string>`);
    expect(plist).toContain('<key>RunAtLoad</key>\n  <true/>');
    expect(plist).toContain('<key>StartInterval</key>\n  <integer>60</integer>');
    expect(plist).toContain(`<key>StandardOutPath</key>\n  <string>${logPath}</string>`);
    expect(plist).toContain(`<key>StandardErrorPath</key>\n  <string>${logPath}</string>`);
    expect(
      (await fs.stat(path.dirname(logPath))).isDirectory(),
    ).toBe(true);

    // Verify bootout + bootstrap ordering on both installs
    expect((await fs.readFile(launchctlLog, 'utf8')).trim().split('\n')).toEqual([
      `bootout gui/${uid} ${plistPath}`,
      `bootstrap gui/${uid} ${plistPath}`,
      `bootout gui/${uid} ${plistPath}`,
      `bootstrap gui/${uid} ${plistPath}`,
    ]);

    // XML escaping safety check with special characters in HOME / REPO_DIR
    const specialHome = path.join(sandbox, "a&b<c>d'e");
    const specialRepo = path.join(specialHome, 'projects', 'boxing-mate');
    const specialScript = path.join(specialRepo, 'scripts', 'mac-auto-deploy.sh');
    await fs.mkdir(path.dirname(specialScript), { recursive: true });
    await fs.writeFile(specialScript, '#!/usr/bin/env bash\nexit 0\n', {
      mode: 0o755,
    });
    const specialInstall = runCmd('bash', [installScript], {
      env: { ...env, HOME: specialHome },
    });
    expect(specialInstall.status, specialInstall.stderr).toBe(0);
    const specialPlist = await fs.readFile(
      path.join(
        specialHome,
        'Library',
        'LaunchAgents',
        'com.boxing-mate.autodeploy.plist',
      ),
      'utf8',
    );
    expect(specialPlist).toContain('a&amp;b&lt;c&gt;d&apos;e');
    expect(specialPlist).not.toContain("a&b<c>d'e");

    // Relative BOXING_MATE_REPO_DIR is canonicalized to an absolute path in the plist
    const realFakeRepo = await fs.realpath(fakeRepo);
    const relInstall = runCmd('bash', [installScript], {
      cwd: fakeHome,
      env: {
        ...env,
        BOXING_MATE_REPO_DIR: 'projects/boxing-mate',
      },
    });
    expect(relInstall.status, relInstall.stderr).toBe(0);
    const relPlist = await fs.readFile(plistPath, 'utf8');
    expect(relPlist).toContain(
      `<string>${path.join(realFakeRepo, 'scripts', 'mac-auto-deploy.sh')}</string>`,
    );
    expect(relPlist).toContain(
      `<key>WorkingDirectory</key>\n  <string>${realFakeRepo}</string>`,
    );
    expect(relPlist).toContain(
      `<key>BOXING_MATE_REPO_DIR</key>\n    <string>${realFakeRepo}</string>`,
    );
    expect(relPlist).not.toContain('<string>projects/boxing-mate</string>');

    // Uninstall removes plist and calls launchctl bootout
    const uninstall = runCmd('bash', [installScript, '--uninstall'], { env });
    expect(uninstall.status, uninstall.stderr).toBe(0);
    expect(uninstall.stdout).toContain('Uninstalled com.boxing-mate.autodeploy');
    await expect(fs.access(plistPath)).rejects.toThrow();

    const allLaunchctlCalls = (await fs.readFile(launchctlLog, 'utf8'))
      .trim()
      .split('\n');
    expect(allLaunchctlCalls[allLaunchctlCalls.length - 1]).toBe(
      `bootout gui/${uid} ${plistPath}`,
    );
  });
});
