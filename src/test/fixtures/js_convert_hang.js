'use strict';

export default async function convert() {
    await new Promise(() => { /* never resolves */ });
}
