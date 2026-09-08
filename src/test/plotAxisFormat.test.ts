import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';

function loadAxisFormat(): {
    formatNumericTick: (v: unknown, incr?: number) => string;
    formatNumericValue: (v: unknown) => string;
    applyNumericAxisFormatters: (opts: Record<string, unknown>) => Record<string, unknown>;
} {
    const file = path.join(__dirname, '..', '..', 'media', 'plot-axis-format.js');
    const src = fs.readFileSync(file, 'utf8');
    const sandbox: { window: Record<string, unknown> } = { window: {} };
    vm.runInNewContext(src, sandbox, { filename: file });
    return sandbox.window.VSPlotterAxisFormat as ReturnType<typeof loadAxisFormat>;
}

suite('plot-axis-format', () => {
    const Axis = loadAxisFormat();

    test('small floats keep significant digits instead of collapsing to 0', () => {
        assert.notStrictEqual(new Intl.NumberFormat('en-US').format(1.23e-5), '1.23e-5');
        assert.ok(/e-/.test(Axis.formatNumericTick(1.23e-5, 1e-6)));
        assert.ok(Axis.formatNumericTick(1.23e-5, 1e-6).indexOf('1.23') !== -1);
        assert.ok(/e-/.test(Axis.formatNumericValue(4.56e-7)));
    });

    test('tick increment keeps neighbouring labels distinct', () => {
        const a = Axis.formatNumericTick(0.0012, 0.0001);
        const b = Axis.formatNumericTick(0.0013, 0.0001);
        assert.strictEqual(a, '0.0012');
        assert.strictEqual(b, '0.0013');
        assert.notStrictEqual(a, b);
    });

    test('ordinary integers stay compact', () => {
        assert.strictEqual(Axis.formatNumericTick(0, 1), '0');
        assert.strictEqual(Axis.formatNumericTick(12, 1), '12');
        assert.strictEqual(Axis.formatNumericTick(-3, 1), '-3');
        assert.strictEqual(Axis.formatNumericValue(null), '');
    });

    test('applyNumericAxisFormatters skips time, enum, and user values', () => {
        const enumFn = () => ['A'];
        const opts: any = {
            scales: { x: { time: true }, numeric: { auto: true } },
            axes: [
                { scale: 'x' },
                { scale: 'numeric' },
                { scale: 'State', values: enumFn },
                { scale: 'y', values: ['custom'] }
            ],
            series: [
                { label: 't' },
                { label: 'Temp' },
                { label: 'State', value: enumFn }
            ]
        };
        Axis.applyNumericAxisFormatters(opts);
        assert.strictEqual(opts.axes[0].values, undefined, 'time X keeps uPlot date ticks');
        assert.strictEqual(typeof opts.axes[1].values, 'function');
        assert.strictEqual(typeof opts.axes[1].size, 'function', 'Y size grows with label width');
        assert.strictEqual(opts.axes[2].values, enumFn);
        assert.deepStrictEqual(opts.axes[3].values, ['custom']);
        assert.strictEqual(opts.series[0].value, undefined, 'time X legend stays a date');
        assert.strictEqual(typeof opts.series[1].value, 'function');
        assert.strictEqual(opts.series[2].value, enumFn);
    });
});
