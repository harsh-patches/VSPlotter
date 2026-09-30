/**
 * Column-selective parse planning for dashboard file loads.
 * Mirrors plot `columnsToInclude` when every consumer of a file declares a
 * known column set; returns undefined (full parse) when any consumer needs all
 * columns or cannot be statically analyzed.
 */
import {
    resolveMatchedSource,
    type CheckWidget,
    type CompareWidget,
    type DashboardDef,
    type DashboardWidget,
    type EventsWidget,
    type GateWidget,
    type GridWidget,
    type KpisWidget,
    type PlotWidget,
    type StatWidget
} from './dashboard';
import { collectCheckWidgets, gateToPlotWidget } from './dashboardEditor';
import {
    collectPhysicalCsvColumnKeysForPlot,
    ROW_NUM_NAME,
    type PlotComputedColumnDef
} from './vsplotter';

/** Extract `col("Name")` / `col('Name')` references from dashboard expressions. */
export function extractColRefsFromExpr(expr: string | undefined): string[] {
    if (!expr || typeof expr !== 'string') {
        return [];
    }
    const out: string[] = [];
    const re = /\bcol\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(expr)) !== null) {
        if (m[1]) {
            out.push(m[1]);
        }
    }
    return out;
}

function widgetAppliesToFile(
    widget: DashboardWidget,
    file: string,
    files: string[]
): boolean {
    const source = 'source' in widget ? widget.source : undefined;
    if (!source) {
        // Overlay/aggregate plots bind every matched file; per-file widgets do too.
        return true;
    }
    const hit = resolveMatchedSource(source, files, file);
    return hit === file || hit === undefined;
}

/**
 * Collect plot series columns plus auxiliary plot fields that need physical CSV
 * columns (`limits`, `sigmaBounds`, `referenceLines`, string `annotations`).
 * Returns true when string annotations exist but have no static `col()` refs
 * (caller must full-parse).
 */
function addPlotColumns(
    cols: Set<string>,
    widget: PlotWidget,
    dashboardX: string | undefined,
    headers?: string[]
): boolean {
    const settings = {
        x: widget.x && widget.x.length ? widget.x : (dashboardX || ROW_NUM_NAME),
        y: Array.isArray(widget.y) ? widget.y : [],
        plotComputedColumns: widget.plotComputedColumns as
            | Record<string, PlotComputedColumnDef>
            | undefined,
        plotComputedColumnPrefix: widget.plotComputedColumnPrefix,
        opts: widget.opts
    };
    const physical = headers
        ? collectPhysicalCsvColumnKeysForPlot(settings, headers)
        : collectPhysicalCsvColumnKeysForPlot(settings, [
              settings.x,
              ...settings.y,
              ...Object.values(settings.plotComputedColumns || {}).flatMap(d => [
                  ...(d.dependsOn || []),
                  ...(d.source ? [d.source] : [])
              ])
          ]);
    for (const c of physical) {
        if (c && c !== ROW_NUM_NAME) {
            cols.add(c);
        }
    }
    if (dashboardX && dashboardX !== ROW_NUM_NAME) {
        cols.add(dashboardX);
    }
    if (widget.limits) {
        const limits = Array.isArray(widget.limits) ? widget.limits : [widget.limits];
        for (const lim of limits) {
            if (lim?.column) {
                cols.add(lim.column);
            }
        }
    }
    if (widget.sigmaBounds) {
        const list = Array.isArray(widget.sigmaBounds)
            ? widget.sigmaBounds
            : [widget.sigmaBounds];
        for (const sb of list) {
            if (sb?.column) {
                cols.add(sb.column);
            }
        }
    }
    if (widget.referenceLines) {
        const list = Array.isArray(widget.referenceLines)
            ? widget.referenceLines
            : [widget.referenceLines];
        for (const rl of list) {
            if (rl?.column) {
                cols.add(rl.column);
            }
        }
    }
    if (typeof widget.annotations === 'string') {
        return addExprStrings(cols, widget.annotations);
    }
    return false;
}

function addExprStrings(cols: Set<string>, ...exprs: Array<string | undefined>): boolean {
    let anyExpr = false;
    let anyRef = false;
    for (const e of exprs) {
        if (!e) {
            continue;
        }
        anyExpr = true;
        const refs = extractColRefsFromExpr(e);
        if (refs.length) {
            anyRef = true;
            for (const r of refs) {
                cols.add(r);
            }
        }
    }
    // Expression present but no static col() refs → cannot project safely.
    return anyExpr && !anyRef;
}

/**
 * Columns to parse for `file` given a dashboard definition, or `undefined` to parse all.
 * Returns undefined when the file is used by a grid without `visibleColumns`, a compare
 * widget, an unscannable expression, HTML/hook-only layout, or no widgets.
 */
export function collectDashboardColumnsToInclude(
    def: DashboardDef,
    file: string,
    files: string[],
    headers?: string[]
): string[] | undefined {
    const widgets = def.widgets;
    // HTML/hook dashboards (or empty widget lists) often pull arbitrary columns via JS.
    if (!widgets || widgets.length === 0 || def.html || def.hook) {
        return undefined;
    }

    const cols = new Set<string>();
    let needsFull = false;
    let touched = false;

    for (const widget of widgets) {
        if (!widgetAppliesToFile(widget, file, files)) {
            continue;
        }
        touched = true;
        switch (widget.type) {
            case 'markdown':
                break;
            case 'plot':
                if (addPlotColumns(cols, widget as PlotWidget, def.x, headers)) {
                    needsFull = true;
                }
                break;
            case 'gate': {
                const g = widget as GateWidget;
                if (addPlotColumns(cols, gateToPlotWidget(g), def.x, headers)) {
                    needsFull = true;
                }
                for (const c of collectCheckWidgets([g])) {
                    if (c.limits?.column) {
                        cols.add(c.limits.column);
                    }
                    if (c.timing?.column) {
                        cols.add(c.timing.column);
                    }
                    if (c.when) {
                        needsFull = true;
                    }
                    if (
                        addExprStrings(
                            cols,
                            c.value,
                            c.detail,
                            c.detailPass,
                            c.detailFail,
                            c.detailWarn
                        )
                    ) {
                        needsFull = true;
                    }
                }
                if (def.x) {
                    cols.add(def.x);
                }
                break;
            }
            case 'verdict':
            case 'rollup':
                break;
            case 'kpis': {
                const k = widget as KpisWidget;
                for (const item of k.items || []) {
                    if (item.type === 'stat') {
                        if (addExprStrings(cols, item.value)) {
                            needsFull = true;
                        }
                    } else if (item.type === 'check') {
                        if (item.limits?.column) {
                            cols.add(item.limits.column);
                        }
                        if (item.timing?.column) {
                            cols.add(item.timing.column);
                        }
                        if (item.when) {
                            needsFull = true;
                        }
                        if (
                            addExprStrings(
                                cols,
                                item.value,
                                item.detail,
                                item.detailPass,
                                item.detailFail,
                                item.detailWarn
                            )
                        ) {
                            needsFull = true;
                        }
                    }
                }
                if (def.x) {
                    cols.add(def.x);
                }
                break;
            }
            case 'grid': {
                const g = widget as GridWidget;
                const uo = (g.userOptions || {}) as {
                    visibleColumns?: string[];
                    includeHiddenColumns?: boolean;
                };
                if (uo.includeHiddenColumns === true) {
                    needsFull = true;
                    break;
                }
                if (uo.visibleColumns && uo.visibleColumns.length > 0) {
                    for (const c of uo.visibleColumns) {
                        cols.add(c);
                    }
                } else {
                    needsFull = true;
                }
                break;
            }
            case 'stat': {
                const s = widget as StatWidget;
                if (addExprStrings(cols, s.value)) {
                    needsFull = true;
                }
                break;
            }
            case 'events': {
                const e = widget as EventsWidget;
                if (addExprStrings(cols, e.value)) {
                    needsFull = true;
                }
                if (typeof e.x === 'string' && e.x.length) {
                    cols.add(e.x);
                } else if (def.x) {
                    cols.add(def.x);
                }
                break;
            }
            case 'check': {
                const c = widget as CheckWidget;
                if (c.limits?.column) {
                    cols.add(c.limits.column);
                }
                if (c.timing?.column) {
                    cols.add(c.timing.column);
                }
                if (c.when) {
                    // Cross-file window/measure — typically needs full numeric series.
                    needsFull = true;
                }
                if (
                    addExprStrings(
                        cols,
                        c.value,
                        c.detail,
                        c.detailPass,
                        c.detailFail,
                        c.detailWarn
                    )
                ) {
                    needsFull = true;
                }
                if (def.x) {
                    cols.add(def.x);
                }
                break;
            }
            case 'compare': {
                const cmp = widget as CompareWidget;
                for (const col of cmp.columns || []) {
                    if (addExprStrings(cols, col.expr)) {
                        needsFull = true;
                    }
                }
                if (!cmp.columns?.length) {
                    needsFull = true;
                }
                // Compare reads every matched file; keep default X.
                if (def.x) {
                    cols.add(def.x);
                }
                break;
            }
            default:
                needsFull = true;
                break;
        }
        if (needsFull) {
            return undefined;
        }
    }

    if (!touched || needsFull) {
        return undefined;
    }
    // Always keep dashboard default X when set.
    if (def.x && def.x !== ROW_NUM_NAME) {
        cols.add(def.x);
    }
    const list = Array.from(cols).filter(c => c && c !== ROW_NUM_NAME);
    return list.length > 0 ? list : undefined;
}

/**
 * Build a path → columnsToInclude map for all matched files.
 * Missing keys / undefined values mean full parse.
 */
export function buildDashboardColumnPlan(
    def: DashboardDef,
    files: string[]
): Map<string, string[] | undefined> {
    const plan = new Map<string, string[] | undefined>();
    for (const f of files) {
        plan.set(f, collectDashboardColumnsToInclude(def, f, files));
    }
    return plan;
}
