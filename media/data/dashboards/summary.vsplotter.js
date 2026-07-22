/*
 * VSPlotter dashboard JS hook (Layer 3).
 *
 * Default-exported async builder that receives { files, api, ui, params }:
 *   - Math, JSON, Array, Object, Date, Map, Set, Promise, … are available (curated stdlib)
 *   - api.load(path)  -> { path, headers, rows, col(name) }  (host reads disk)
 *   - api.src(name)   -> src()-style handle (async; loads if needed)
 *   - api.params / params — toolbar parameter map
 *   - api.stats       -> full scalar helpers (min, max, percentile, rolling, linfit, …)
 *   - api.events      -> full-arity detectors (x, y, …)
 *   - api.exprEvents  -> expression-arity detectors (X pre-bound from dashboard x)
 *   - ui.markdown / ui.stat / ui.check / ui.events / ui.plot / ui.grid
 *
 * There is no fs/require/vscode/document/fetch here; only api.load / api.src reach disk.
 */
export default async function ({ files, api, ui, params }) {
    const nFiles = files.length;
    const limitHint = (params && params.tempLimit != null) ? params.tempLimit : 125;
    ui.markdown(
        '# Folder summary (JS hook)\n' +
        'Computed across ' + nFiles + ' runs with Math / api.stats / api.events.\n\n' +
        'Suggested peak gate: ' + limitHint + '° (from params.tempLimit when set).'
    );

    // Rank runs by peak temperature (stdlib Math + Array).
    const ranked = [];
    for (const f of files) {
        const t = await api.load(f);
        const temp = t.col('Temp');
        const time = t.col('Time');
        const peak = api.stats.max(temp);
        const nCross = api.events.crossings(time, temp, 100).length;
        const base = f.split(/[\\/]/).pop();
        ranked.push({ base: base, peak: peak, nCross: nCross, file: f });
        ui.stat(base, peak.toFixed(1) + '°  ·  ' + nCross + ' crossings');
        ui.check(base + ' — ≤ 5 crossings of 100°', nCross <= 5, nCross + ' crossings');
    }

    ranked.sort(function (a, b) {
        return (b.peak - a.peak) || String(a.base).localeCompare(String(b.base));
    });
    if (ranked.length) {
        const hottest = ranked[0];
        const coolest = ranked[ranked.length - 1];
        ui.markdown(
            '## Ranking\n' +
            '- Hottest peak: `' + hottest.base + '` @ ' + hottest.peak.toFixed(1) + '°\n' +
            '- Coolest peak: `' + coolest.base + '` @ ' + coolest.peak.toFixed(1) + '°\n' +
            '- Spread: ' + Math.abs(hottest.peak - coolest.peak).toFixed(1) + '°'
        );
        await ui.check(
            'Hottest peak ≤ ' + limitHint + '°',
            { column: 'Temp', max: Number(limitHint), file: hottest.file },
            'peak ' + hottest.peak.toFixed(1) + '°'
        );
    }

    const first = await api.load(files[0]);
    ui.plot({
        span: 4,
        x: 'Time',
        y: ['Temp', 'Pressure'],
        annotations: 'crossings(col(\'Temp\'), 100)',
        title: 'First run — Temp / Pressure'
    });
    ui.events(
        'First run — state transitions',
        api.events.transitions(first.col('Time'), first.col('State'))
    );
}
