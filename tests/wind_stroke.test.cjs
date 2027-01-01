'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('direct wind segments preserve the original curl in both directions', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'source', 'Watch_FaceView.mc'), 'utf8');
    const start = source.indexOf('function drawWindStroke(');
    const end = source.indexOf('function weatherAnimationTick()', start);
    const fn = source.slice(start, end).trim();
    assert.ok(start >= 0 && end > start);
    assert.doesNotMatch(fn, /\[/, 'avoid constant coordinate arrays at the compiler crash site');
    const context = vm.createContext({});
    vm.runInContext(fn.replace(/ as (?:Fr255Canvas|Number|Void)/g, ''), context);
    const points = [[0, 0], [3, 1], [5, 4], [4, 7], [1, 8], [-2, 6]];
    for (const d of [-1, 1]) {
        context._windDirection = d;
        for (const x of [-30, 0, 93.25, 208]) {
            for (const y of [12, 39.5, 61]) {
                for (const length of [4, 17, 42]) {
                    for (const bend of [-1, 1]) {
                        const actual = [];
                        context.drawWindStroke({ drawLine: (...args) => actual.push(args) }, x, y, length, bend);
                        const expected = [[x, y, x + d * length, y]];
                        for (let n = 0; n < points.length - 1; n++) {
                            expected.push([
                                x + d * (length + points[n][0]), y + bend * points[n][1],
                                x + d * (length + points[n + 1][0]), y + bend * points[n + 1][1]
                            ]);
                        }
                        assert.deepEqual(actual, expected);
                    }
                }
            }
        }
    }
});
