import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';

export type LocalStaticServer = {
    /** URL of index.html (http://127.0.0.1:<port>/index.html). */
    baseUrl: string;
    port: number;
    close: () => Promise<void>;
};

const CONTENT_TYPES: Record<string, string> = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.csv': 'text/csv'
};

function isPathInsideRoot(root: string, candidate: string): boolean {
    const rel = path.relative(root, candidate);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Serve a directory on 127.0.0.1 with an ephemeral port.
 * Prefer HTTP over file:// so relative dashboard assets resolve.
 */
export function serveStaticDir(dir: string): Promise<LocalStaticServer> {
    const root = path.resolve(dir);
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
        return Promise.reject(new Error(`Static dir not found: ${root}`));
    }

    return new Promise((resolve, reject) => {
        const server = http.createServer((req, res) => {
            const rel = decodeURIComponent((req.url || '/').split('?')[0]);
            const filePath = path.resolve(
                root,
                rel === '/' ? 'index.html' : rel.replace(/^\//, '')
            );
            if (
                !isPathInsideRoot(root, filePath) ||
                !fs.existsSync(filePath) ||
                fs.statSync(filePath).isDirectory()
            ) {
                res.writeHead(404);
                res.end('missing');
                return;
            }
            const ext = path.extname(filePath);
            res.writeHead(200, { 'Content-Type': CONTENT_TYPES[ext] || 'application/octet-stream' });
            fs.createReadStream(filePath).pipe(res);
        });

        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            if (!addr || typeof addr === 'string') {
                reject(new Error('Failed to bind local static server'));
                return;
            }
            const port = addr.port;
            resolve({
                baseUrl: `http://127.0.0.1:${port}/index.html`,
                port,
                close: () =>
                    new Promise((resClose, rejClose) => {
                        // Drop keep-alive sockets from headless Chrome so close() cannot hang.
                        const anyServer = server as http.Server & {
                            closeAllConnections?: () => void;
                        };
                        if (typeof anyServer.closeAllConnections === 'function') {
                            anyServer.closeAllConnections();
                        }
                        server.close(err => (err ? rejClose(err) : resClose()));
                    })
            });
        });
    });
}
