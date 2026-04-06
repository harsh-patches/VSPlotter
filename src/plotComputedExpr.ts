/**
 * Compile-check and static reference extraction for plot computed `expr` and grid `valueGetter` bodies.
 *
 * {@link extractPlotComputedExprReferences} does not capture dot access (e.g. `params.data.A`);
 * use bracket form `params.data["A"]` for auto-dependsOn detection.
 */

export type ExprCompileResult = { ok: boolean; error?: string };

/** Same wrapping as plot evaluation: `return (expr)`. */
export function compilePlotComputedExpr(expr: string): ExprCompileResult {
    const t = expr.trim();
    if (!t) {
        return { ok: false, error: 'Expression is empty' };
    }
    try {
        new Function('params', 'return (' + t + ')');
        return { ok: true };
    } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
}

/** Grid valueGetter: `return ` + expr (no extra parens). */
export function compileGridValueGetterExpr(expr: string): ExprCompileResult {
    const t = expr.trim();
    if (!t) {
        return { ok: false, error: 'Expression is empty' };
    }
    try {
        new Function('params', 'return ' + t);
        return { ok: true };
    } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
}

function decodeSingleQuotedJsString(inner: string): string {
    return inner.replace(/\\(.)/g, (_m, ch: string) => {
        if (ch === "'") {
            return "'";
        }
        if (ch === '\\') {
            return '\\';
        }
        if (ch === 'n') {
            return '\n';
        }
        if (ch === 'r') {
            return '\r';
        }
        if (ch === 't') {
            return '\t';
        }
        return ch;
    });
}

function pushDecodedDoubleQuoted(seen: Set<string>, out: string[], inner: string): void {
    if (!inner) {
        return;
    }
    try {
        const s = JSON.parse('"' + inner + '"') as string;
        if (!s || seen.has(s)) {
            return;
        }
        seen.add(s);
        out.push(s);
    } catch {
        if (!seen.has(inner)) {
            seen.add(inner);
            out.push(inner);
        }
    }
}

/**
 * Deduped column/id keys referenced by static patterns in the expression source.
 * `getValue(...)` matches only when not preceded by `.` so `params.getValue` is not double-counted.
 */
export function extractPlotComputedExprReferences(expr: string): string[] {
    const out: string[] = [];
    const seen = new Set<string>();

    const reDataDq = /params\.data\s*\[\s*"((?:[^"\\]|\\.)*)"\s*\]/g;
    let m: RegExpExecArray | null;
    while ((m = reDataDq.exec(expr)) !== null) {
        pushDecodedDoubleQuoted(seen, out, m[1]);
    }

    const reDataSq = /params\.data\s*\[\s*'((?:[^'\\]|\\.)*)'\s*\]/g;
    while ((m = reDataSq.exec(expr)) !== null) {
        const s = decodeSingleQuotedJsString(m[1]);
        if (s && !seen.has(s)) {
            seen.add(s);
            out.push(s);
        }
    }

    const reDataTpl = /params\.data\s*\[\s*`([^`]*?)`\s*\]/g;
    while ((m = reDataTpl.exec(expr)) !== null) {
        if (m[1].includes('${')) {
            continue;
        }
        if (m[1] && !seen.has(m[1])) {
            seen.add(m[1]);
            out.push(m[1]);
        }
    }

    const reGetDq = /(?<!\.)getValue\s*\(\s*"((?:[^"\\]|\\.)*)"\s*\)/g;
    while ((m = reGetDq.exec(expr)) !== null) {
        pushDecodedDoubleQuoted(seen, out, m[1]);
    }

    const reGetSq = /(?<!\.)getValue\s*\(\s*'((?:[^'\\]|\\.)*)'\s*\)/g;
    while ((m = reGetSq.exec(expr)) !== null) {
        const s = decodeSingleQuotedJsString(m[1]);
        if (s && !seen.has(s)) {
            seen.add(s);
            out.push(s);
        }
    }

    const reParamsGetDq = /\bparams\.getValue\s*\(\s*"((?:[^"\\]|\\.)*)"\s*\)/g;
    while ((m = reParamsGetDq.exec(expr)) !== null) {
        pushDecodedDoubleQuoted(seen, out, m[1]);
    }

    const reParamsGetSq = /\bparams\.getValue\s*\(\s*'((?:[^'\\]|\\.)*)'\s*\)/g;
    while ((m = reParamsGetSq.exec(expr)) !== null) {
        const s = decodeSingleQuotedJsString(m[1]);
        if (s && !seen.has(s)) {
            seen.add(s);
            out.push(s);
        }
    }

    return out;
}

/** Unique stable order: extraction order, minus optional self-id. */
export function buildDependsOnFromExpr(expr: string, editingFullId?: string): string[] {
    const refs = extractPlotComputedExprReferences(expr);
    return refs.filter(r => r !== editingFullId);
}

export type PlotExprBridgeResult = { ok: boolean; error?: string; references: string[] };

export function analyzePlotComputedExprForBridge(expr: string, host: 'chart' | 'grid'): PlotExprBridgeResult {
    const comp = host === 'grid' ? compileGridValueGetterExpr(expr) : compilePlotComputedExpr(expr);
    if (!comp.ok) {
        return { ok: false, error: comp.error, references: [] };
    }
    return { ok: true, references: extractPlotComputedExprReferences(expr) };
}
