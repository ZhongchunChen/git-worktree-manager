const vscode = require('vscode');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const temp = process.env.GWM_TEST_DIR;
const root = path.join(temp, 'main repo');
const alpha = path.join(temp, 'alpha');
const config = vscode.workspace.getConfiguration('terminal.integrated.shellIntegration');
const folders = () => vscode.workspace.workspaceFolders.map(f => path.basename(f.uri.fsPath));

async function until(label, check) {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
        if (check()) return console.log('PASS', label);
        await wait(150);
    }
    throw new Error('Timeout: ' + label + ' ' + JSON.stringify({
        folders: folders(),
        terminals: vscode.window.terminals.map(t => [t.name, t.shellIntegration?.cwd?.fsPath]),
    }));
}

async function checkTerminal() {
    const shellPath = { win32: 'pwsh.exe', darwin: '/bin/zsh', linux: '/bin/bash' }[process.platform];
    const terminal = vscode.window.createTerminal({ name: 'Build', cwd: alpha, shellPath });
    terminal.show();
    try {
        await until(shellPath + ' shell integration', () => terminal.shellIntegration?.cwd);
        console.log('Workspace folders:', JSON.stringify(vscode.workspace.workspaceFolders.map(f => f.uri.fsPath)));
        console.log('Shell path:', terminal.shellIntegration.cwd.fsPath,
            'resolved root:', vscode.workspace.getWorkspaceFolder(terminal.shellIntegration.cwd)?.uri.fsPath);
        console.log('Registered worktrees:', execFileSync('git', ['worktree','list','--porcelain'], { cwd: root, encoding: 'utf8' }));
        console.log('Common directories:', JSON.stringify([root, alpha].map(cwd =>
            execFileSync('git', ['rev-parse', '--git-common-dir'], {cwd, encoding: 'utf8'}).trim())));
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
        console.log('PASS preserve manual title');
    } finally {
        terminal.dispose();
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

    let terminalFailure;
    try {
        await checkTerminal();
    } catch (error) {
        terminalFailure = error;
        console.error(error);
    }
    const removed = [];
    const listener = vscode.workspace.onDidChangeWorkspaceFolders(e =>
        removed.push(...e.removed.map(f => path.basename(f.uri.fsPath))));
    try {
        for (const name of ['alpha', 'beta']) {
            execFileSync('git', ['worktree', 'remove', path.join(temp, name)], { cwd: root });
        }
        await until('remove non-adjacent roots after CLI deletion', () => removed.length === 2 && folders().length === 2);
        assert.deepEqual(folders(), ['main repo', 'notes']);
        assert.deepEqual(removed.sort(), ['alpha', 'beta']);
        assert.equal(vscode.workspace.getConfiguration('editor').get('fontSize'), 17);
        console.log('PASS unrelated root and workspace settings preserved');
    } finally {
        listener.dispose();
    }
    if (terminalFailure) throw terminalFailure;
    fs.writeFileSync(path.join(temp, 'passed'), 'ok');
};
