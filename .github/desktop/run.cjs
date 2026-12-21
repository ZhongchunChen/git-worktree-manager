const { runTests } = require('@vscode/test-electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

async function testWorkspace(temp) {
    console.log('Test directory:', temp);
    try {
        const main = path.join(temp, 'main repo');
        const git = (...args) => execFileSync('git', args, { cwd: main });
        fs.mkdirSync(main);
        git('init', '-q', '-b', 'main');
        fs.writeFileSync(path.join(main, 'README.md'), '# Workspace test\n');
        git('add', 'README.md');
        git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Initial');
        for (const name of ['alpha', 'beta']) {
            git('worktree', 'add', '-q', '-b', 'feat/' + name, path.join(temp, name));
        }
        fs.mkdirSync(path.join(temp, 'notes'));
        const file = path.join(temp, 'main repo.code-workspace');
        fs.writeFileSync(file, JSON.stringify({ folders: [{ path: main }], settings: { 'editor.fontSize': 17 } }));
        const profile = path.join(temp, 'profile');
        fs.mkdirSync(path.join(profile, 'User'), { recursive: true });
        fs.writeFileSync(path.join(profile, 'User', 'settings.json'), JSON.stringify({
            'git-worktree-manager.terminalBranchIndicator': 'both',
            'terminal.integrated.shellIntegration.enabled': true,
            'terminal.integrated.enablePersistentSessions': false,
            'git.detectWorktrees': true,
            'telemetry.telemetryLevel': 'off',
            'chat.disableAIFeatures': true
        }));
        await runTests({
            version: 'stable',
            vscodeExecutablePath: process.env.VSCODE_TEST_EXECUTABLE,
            extensionDevelopmentPath: path.resolve(__dirname, '../..'),
            extensionTestsPath: path.join(__dirname, 'suite.cjs'),
            extensionTestsEnv: { GWM_TEST_DIR: temp },
            launchArgs: [file, '--disable-gpu', '--disable-extensions', '--user-data-dir=' + profile,
                '--extensions-dir=' + path.join(temp, 'extensions')],
        });
        if (!fs.existsSync(path.join(temp, 'passed'))) throw new Error('Extension host did not finish all checks');
    } finally {
        fs.rmSync(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
}
async function main() {
    const createTemp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gwm-'));
    const temp = createTemp();
    await testWorkspace(fs.realpathSync.native(temp));
    // The hosted Windows runner may supply an 8.3 alias for TEMP. Exercise both spellings.
    if (process.platform === 'win32' && /~[0-9]/.test(temp)) {
        await testWorkspace(createTemp());
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
