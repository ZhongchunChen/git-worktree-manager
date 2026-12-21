const vscode = require('vscode');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync, execFile } = require('node:child_process');
const run = require('node:util').promisify(execFile);
const { setTimeout: wait } = require('node:timers/promises');
const temp = process.env.GWM_TEST_DIR;
const root = path.join(temp, 'main repo');
const alpha = path.join(temp, 'alpha');
const config = vscode.workspace.getConfiguration('terminal.integrated.shellIntegration');
const folders = () => vscode.workspace.workspaceFolders.map(f => path.basename(f.uri.fsPath));

async function until(label, check) {
    const deadline = Date.now() + 18000;
    while (Date.now() < deadline) {
        if (check()) return console.log('PASS', label);
        await wait(150);
    }
    throw new Error('Timeout: ' + label + ' ' + JSON.stringify({
        folders: folders(),
        terminals: vscode.window.terminals.map(t => [t.name, t.shellIntegration?.cwd?.fsPath]),
    }));
}

function shells() {
    if (process.platform !== 'win32') {
        return [{ label: process.platform === 'darwin' ? 'Zsh' : 'Bash', shellPath: process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash' }];
    }
    return [
        { label: 'PowerShell 7', shellPath: 'pwsh.exe' },
        { label: 'Git Bash', shellPath: path.join(process.env.ProgramFiles, 'Git', 'bin', 'bash.exe'), shellArgs: ['--login', '-i'] },
        { label: 'Windows PowerShell 5.1', shellPath: 'powershell.exe', optionalIntegration: true },
        { label: 'CMD', shellPath: 'cmd.exe', optionalIntegration: true },
    ];
}

async function checkTerminal({ label, shellPath, shellArgs, optionalIntegration }) {
    console.log('Testing shell:', label);
    const terminal = vscode.window.createTerminal({ name: 'Build', cwd: alpha, shellPath, shellArgs });
    terminal.show();
    try {
        assert.ok(await terminal.processId, 'Shell failed to launch: ' + label);
        if (optionalIntegration) {
            // Prove that an unsupported shell actually ran and changed directories.
            if (label === 'Windows PowerShell 5.1') terminal.sendText("Write-Output 'ready'");
            for (let i = 0; i < 80 && !terminal.shellIntegration?.cwd; i++) await wait(150);
            if (!terminal.shellIntegration?.cwd) {
                assert.equal(terminal.name, 'Build');
                const marker = label === 'CMD' ? 'cmd-path' : 'ps-path';
                terminal.sendText(label === 'CMD'
                    ? 'cd /d "..\\main repo" && cd > "..\\cmd-path"'
                    : "cd '../main repo'; (Get-Location).Path | Out-File '../ps-path' -Encoding ascii");
                await until(label + ' changed directory', () => {
                    const file = path.join(temp, marker);
                    return fs.existsSync(file) && path.basename(fs.readFileSync(file, 'utf8').trim()) === 'main repo';
                });
                await wait(600);
                assert.equal(terminal.shellIntegration?.cwd, undefined);
                assert.equal(terminal.name, 'Build');
                console.log('PASS', label, 'no live cwd; title unchanged before and after cd');
                return;
            }
        }
        await until(label + ' shell integration', () => terminal.shellIntegration?.cwd);
        console.log('Shell path:', terminal.shellIntegration.cwd.fsPath,
            'workspace root:', vscode.workspace.getWorkspaceFolder(terminal.shellIntegration.cwd)?.uri.fsPath);
        await until('prefix existing title', () => terminal.name === 'feat/alpha · Build');
        terminal.sendText("cd '../main repo'");
        await until('follow cd to main', () => terminal.name === 'main · Build');
        await config.update('enabled', false, vscode.ConfigurationTarget.Global);
        await until('restore title when integration is disabled', () => terminal.name === 'Build');
        await config.update('enabled', true, vscode.ConfigurationTarget.Global);
        await until('resume when enabled', () => terminal.name === 'main · Build');
        await vscode.commands.executeCommand('workbench.action.terminal.renameWithArg', { name: 'My task' });
        await until('manual title applied', () => terminal.name === 'My task');
        terminal.sendText("cd '../alpha'");
        await until('shell returned to alpha', () => path.basename(terminal.shellIntegration?.cwd?.fsPath || '') === 'alpha');
        await wait(600);
        assert.equal(terminal.name, 'My task');
        // Windows holds a directory open while a process uses it as its cwd.
        terminal.sendText("cd '../main repo'");
        await until('release worktree cwd', () => path.basename(terminal.shellIntegration?.cwd?.fsPath || '') === 'main repo');
        console.log('PASS', label, 'tracked cd, restored original title, respected manual title');
    } finally {
        terminal.dispose();
        await until(label + ' closed', () => !vscode.window.terminals.includes(terminal));
        await config.update('enabled', true, vscode.ConfigurationTarget.Global);
    }
}

exports.run = async () => {
    console.log('VS Code', vscode.version, process.platform, process.arch);
    await vscode.extensions.getExtension('jackiotyu.git-worktree-manager').activate();
    assert.deepEqual(folders(), ['main repo']);
    for (const name of ['alpha', 'notes', 'beta']) {
        const fsPath = path.join(temp, name);
        let added = false;
        const event = vscode.workspace.onDidChangeWorkspaceFolders(e => {
            if (e.added.some(f => path.basename(f.uri.fsPath) === name)) added = true;
        });
        try {
            assert.equal(await vscode.commands.executeCommand('git-worktree-manager.addToWorkspace', { fsPath }), true);
            await until('add ' + name, () => added && folders().includes(name));
        } finally {
            event.dispose();
        }
    }
    const api = (await vscode.extensions.getExtension('vscode.git').activate()).getAPI(1);
    const repo = () => api.getRepository(vscode.Uri.file(alpha));
    await until('Git detects linked worktree', () => repo()?.state.HEAD?.name === 'feat/alpha');
    const readme = path.join(alpha, 'README.md');
    const original = fs.readFileSync(readme);
    fs.appendFileSync(readme, 'modified\n');
    await repo().status();
    await until('Source Control tracks linked changes', () => repo().state.workingTreeChanges.length === 1);
    assert.equal(api.getRepository(vscode.Uri.file(root)).state.workingTreeChanges.length, 0);
    fs.writeFileSync(readme, original);

    console.log('Workspace folders:', JSON.stringify(vscode.workspace.workspaceFolders.map(f => f.uri.fsPath)));
    console.log('Registered worktrees:', execFileSync('git', ['worktree','list','--porcelain'], { cwd: root, encoding: 'utf8' }));
    const failures = [];
    for (const shell of (/~[0-9]/.test(temp) ? shells().slice(0, 1) : shells())) {
        try {
            await checkTerminal(shell);
        } catch (error) {
            failures.push(shell.label);
            console.error(shell.label, error);
        }
    }
    const removed = [];
    const listener = vscode.workspace.onDidChangeWorkspaceFolders(e =>
        removed.push(...e.removed.map(f => path.basename(f.uri.fsPath))));
    try {
        for (const name of ['alpha', 'beta']) {
            await run('git', ['worktree', 'remove', path.join(temp, name)], { cwd: root });
        }
        console.log('After removal:', execFileSync('git', ['worktree','list','--porcelain'], { cwd: root, encoding: 'utf8' }));
        console.log('Removed directories still present:', ['alpha','beta'].filter(name => fs.existsSync(path.join(temp,name))));
        await until('remove non-adjacent roots after CLI deletion', () => removed.length === 2 && folders().length === 2);
        assert.deepEqual(folders(), ['main repo', 'notes']);
        assert.deepEqual(removed.sort(), ['alpha', 'beta']);
        assert.equal(vscode.workspace.getConfiguration('editor').get('fontSize'), 17);
        console.log('PASS unrelated root and workspace settings preserved');
    } finally {
        listener.dispose();
    }
    assert.deepEqual(failures, [], 'Failed shell checks: ' + failures.join(', '));
    fs.writeFileSync(path.join(temp, 'passed'), 'ok');
};
