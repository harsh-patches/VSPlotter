/**
 * Rewrite `href="./…"` / `src="./…"` so a VS Code webview can load media files.
 * CLI offline HTML keeps the relative paths (files sit next to index.html).
 */
export function rewriteWebviewMediaRelativeUrls(html: string, mediaUri: string): string {
    const base = mediaUri.replace(/\/$/, '');
    return html.replace(/(href|src)="\.\/([^"]+)"/g, (_m, attr: string, rel: string) => {
        return `${attr}="${base}/${rel}"`;
    });
}
