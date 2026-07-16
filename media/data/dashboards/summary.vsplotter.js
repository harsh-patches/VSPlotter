/*
 * VSPlotter dashboard JS hook (Layer 3).
 *
 * A default-exported async builder that receives { files, api, ui }:
 *   - api.load(path)   -> { path, headers, rows, col(name) }  (host reads disk)
 *   - api.stats        -> { min, max, mean, median, std, sum, count }
 *   - api.events       -> { crossings, firstCross, transitions, pulses, peaks, ... }
 *   - ui.markdown(text)
 *   - ui.stat(label, value, format?)
 *   - ui.check(label, pass, detail?)  (green PASS / red FAIL badge)
 *   - ui.events(title, eventPoints[])
 *   - ui.plot({ x, y, annotations, title, file? })  (file defaults to the last api.load)
 *
 * There is no fs/require/vscode here; only api.load reaches disk (workspace-scoped).
 */
export default async function ({ files, api, ui }) {
    ui.markdown('# Folder summary (JS hook)\nComputed programmatically across ' + files.length + ' runs.');

    // One stat + pass/fail card per file: peak temperature and 100° crossing count.
    for (const f of files) {
        const t = await api.load(f);
        const temp = t.col('Temp');
        const time = t.col('Time');
        const peak = api.stats.max(temp);
        const nCross = api.events.crossings(time, temp, 100).length;
        const base = f.split(/[\\/]/).pop();
        ui.stat(base, peak.toFixed(1) + '°  ·  ' + nCross + ' crossings');
        ui.check(base + ' — ≤ 5 crossings of 100°', nCross <= 5, nCross + ' crossings');
    }

    // Detailed view for the first run: annotated plot + state transitions table.
    const first = await api.load(files[0]);
    ui.plot({
        x: 'Time',
        y: ['Temp', 'Pressure'],
        annotations: 'crossings(col(\'Temp\'), 100)',
        title: 'First run — Temp / Pressure'
    });
    ui.events('First run — state transitions', api.events.transitions(first.col('Time'), first.col('State')));
}
