import * as assert from 'assert';
import { computePlotDecor } from '../plotDecor';

suite('plotDecor annotation expressions', () => {
    test('compares enumerated columns as labels and keeps series on the bundle', () => {
        const x = [0, 1, 2, 3, 4];
        // Dense codes: FAIL=0, NO_TEST=1, PASS=2
        const enumTest = [2, 2, 0, 0, 1];
        const bundle = computePlotDecor(
            {
                annotations:
                    'withColor(regions(col("EnumTest"), v => v === "FAIL"), "red")' +
                    '.map(e => Object.assign(e, { series: "EnumTest" }))'
            },
            [
                { name: 'X', values: x },
                { name: 'EnumTest', values: enumTest }
            ],
            x,
            {
                xName: 'X',
                enumLabels: { EnumTest: ['FAIL', 'NO_TEST', 'PASS'] }
            }
        );
        assert.ok(bundle?.annotations?.length, 'expected FAIL region annotation');
        const fail = bundle!.annotations!.find(a => a.color === 'red');
        assert.ok(fail, 'expected red FAIL band');
        assert.strictEqual(fail!.x, 2);
        assert.strictEqual(fail!.xEnd, 3);
        assert.strictEqual(fail!.series, 'EnumTest');
    });
});
