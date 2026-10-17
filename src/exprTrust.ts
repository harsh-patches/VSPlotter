/**
 * Trust gate for host-side expression evaluation.
 *
 * Plot computed-column `expr`s and chart annotation expressions are evaluated with
 * `new Function` in the extension host (full Node reach — not a sandbox), the same
 * way dashboard `expr`/`value` checks are. They must not run from untrusted workspace
 * content in Restricted Mode.
 *
 * This module holds a single gate predicate that defaults to **allowed**, so the CLI
 * (always a trusted workspace) and unit tests are unaffected. The extension wires the
 * gate to `vscode.workspace.isTrusted` at activation via {@link setExpressionTrustGate}.
 */
let allow: () => boolean = () => true;

/** Wire the gate to a predicate (the extension passes `() => vscode.workspace.isTrusted`). */
export function setExpressionTrustGate(predicate: () => boolean): void {
    allow = predicate;
}

/** Reset to the default (allowed). Primarily for tests. */
export function resetExpressionTrustGate(): void {
    allow = () => true;
}

/** True when host-side expression evaluation is permitted in the current workspace. */
export function expressionsAllowed(): boolean {
    try {
        return allow();
    } catch {
        // A throwing predicate must fail closed (restricted), never open.
        return false;
    }
}

/** Throw a clear Restricted-Mode error when expressions are not permitted. */
export function assertExpressionsAllowed(what: string): void {
    if (!expressionsAllowed()) {
        throw new Error(`Workspace is untrusted — ${what} are restricted`);
    }
}
