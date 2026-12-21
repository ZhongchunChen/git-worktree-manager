import { watch, watchFile, unwatchFile, type FSWatcher } from 'node:fs';
import logger from '@/core/log/logger';

// A registration directory can disappear and be recreated while the window stays open.
export function watchRegistrations(directory: string, refresh: () => void) {
    let watcher: FSWatcher | undefined;
    let retry: NodeJS.Timeout | undefined;
    let delay = 1000;
    let disposed = false;

    function recover(error: unknown) {
        if (disposed || retry) return;
        console.log('GWM recover',directory, error);logger.error(error);
        watcher?.close();
        watcher = undefined;
        retry = setTimeout(() => {
            retry = undefined;
            connect();
            // Reconcile missed changes, including deletion of the last worktree.
            refresh();
        }, delay);
        delay = Math.min(delay * 2, 30000);
    }

    function connect() {
        try {
            const current = watch(directory, () => {
                if (disposed || watcher !== current) return;
                console.log('GWM change',directory); delay = 1000;
                refresh();
            });
            watcher = current;
            current.on('error', (error) => {
                if (watcher === current) recover(error);
            });
        } catch (error) {
            recover(error);
        }
    }

    // Windows may drop the last change event when Git removes the watched directory itself.
    // Sample only its metadata and re-scan Git on changes, never on every tick.
    const checkDirectory = () => {
        console.log('GWM metadata',directory); if (!disposed) refresh();
    };
    const checkMetadata = process.platform === 'win32';
    if (checkMetadata) watchFile(directory, { persistent: false, interval: 2000 }, checkDirectory);
    connect();
    console.log('GWM connect',directory);
    const diagnostic = setInterval(() => { console.log('GWM listing', directory, require('node:fs').readdirSync(pathForCheck(),{withFileTypes:false})); },3000);
    function pathForCheck(){return require('node:fs').existsSync(directory) ? directory : require('node:path').dirname(directory);}
    return {
        dispose() {
            clearInterval(diagnostic); console.log('GWM dispose',directory);disposed = true;
            clearTimeout(retry);
            if (checkMetadata) unwatchFile(directory, checkDirectory);
            watcher?.close();
            watcher = undefined;
        },
    };
}
