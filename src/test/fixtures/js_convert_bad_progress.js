'use strict';

export default async function convert(ctx) {
    ctx.reportProgress({ message: 'ok', increment: 10 });
    ctx.reportProgress({ increment: NaN });
    ctx.reportProgress({ increment: -5 });
    ctx.reportProgress({ message: 123 });
    ctx.reportProgress({});
    return { headers: ['x'], rows: [{ x: 1 }] };
}
