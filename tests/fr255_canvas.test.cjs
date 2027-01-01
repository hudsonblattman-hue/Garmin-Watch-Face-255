'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'source', 'Watch_FaceView.mc'), 'utf8');
const canvas = source.slice(source.indexOf('class Fr255Canvas {'));

function extractFunction(text, name) {
    const start = text.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, name);
    const open = text.indexOf('{', start);
    let depth = 1;
    let i = open + 1;
    for (; depth; i++) {
        if (text[i] === '{') depth++;
        else if (text[i] === '}') depth--;
        assert.ok(i < text.length, `closed body: ${name}`);
    }
    return text.slice(start, i);
}

function harness() {
    const calls = [];
    const native = {};
    for (const name of ['clear', 'clearClip', 'setColor', 'setPenWidth', 'setClip',
        'drawPoint', 'drawLine', 'drawCircle', 'fillCircle', 'drawArc', 'drawRectangle',
        'fillRectangle', 'fillRoundedRectangle', 'fillPolygon', 'drawBitmap', 'drawText']) {
        native[name] = (...args) => calls.push({ name, args });
    }
    const context = vm.createContext({ _dc: native, Math });
    vm.runInContext('Number.prototype.toNumber = function() { return Math.trunc(this); };', context);
    for (const match of canvas.matchAll(/function (\w+)\(/g)) {
        const fn = extractFunction(canvas, match[1])
            .replace(/ as (?:Dc|Number|Void|Graphics\.BitmapType)/g, '')
            .replace(/points\.size\(\)/g, 'points.length')
            .replace(/scaled\.add\(/g, 'scaled.push(');
        vm.runInContext(fn, context);
    }
    return { dc: context, calls };
}

test('all drawing methods used by the scene have a canvas implementation', () => {
    const scene = source.slice(0, source.indexOf('class Fr255Canvas {'));
    const implemented = new Set([...canvas.matchAll(/function (\w+)\(/g)].map(m => m[1]));
    for (const match of scene.matchAll(/\bdc\.(\w+)\(/g)) assert.ok(implemented.has(match[1]), match[1]);
    assert.match(scene, /function onLayout\(dc as Dc\)/);
    for (const name of ['onUpdate', 'onPartialUpdate']) {
        assert.match(extractFunction(scene, name), /_canvas\.bind\(deviceDc\)/);
    }
    assert.doesNotMatch(scene, /WatchUi\.BitmapResource/);
    assert.match(scene, /Graphics\.BitmapType/);
});

test('screen edges, horizon, circles, bitmap positions and pen widths scale once', () => {
    const { dc, calls } = harness();
    assert.equal(dc.getWidth(), 208);
    assert.equal(dc.getHeight(), 208);
    assert.equal(dc.pixel(208), 260);
    assert.equal(dc.pixel(104), 130);
    assert.equal(dc.pixel(62), 78);
    dc.setPenWidth(4);
    dc.drawArc(104, 104, 104, 1, 90, 84);
    dc.setPenWidth(1);
    const bitmap = { alreadyCompiledWidth: 260, alreadyCompiledHeight: 182 };
    dc.drawBitmap(0, 62, bitmap);
    assert.deepEqual(calls[0], { name: 'setPenWidth', args: [5] });
    assert.deepEqual(calls[1], { name: 'drawArc', args: [130, 130, 130, 1, 90, 84] });
    assert.deepEqual(calls[2], { name: 'setPenWidth', args: [1] });
    assert.deepEqual(calls[3], { name: 'drawBitmap', args: [0, 78, bitmap] });
    assert.equal(78 + bitmap.alreadyCompiledHeight, 260);
});

test('adjacent scaled rectangles cover the full display without gaps', () => {
    const { dc, calls } = harness();
    for (let x = 0; x < 208; x++) dc.fillRectangle(x, 0, 1, 208);
    let edge = 0;
    for (const call of calls) {
        const [x, y, width, height] = call.args;
        assert.equal(x, edge);
        assert.equal(y, 0);
        assert.equal(height, 260);
        assert.ok(width === 1 || width === 2);
        edge += width;
    }
    assert.equal(edge, 260);
});

test('polygons are scaled without mutating their logical coordinates', () => {
    const { dc, calls } = harness();
    const points = [[0, 0], [104, 62], [208, 208]];
    dc.fillPolygon(points);
    assert.deepEqual(points, [[0, 0], [104, 62], [208, 208]]);
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0].args)), [[[0, 0], [130, 78], [260, 260]]]);
});

test('moon phases have no uncovered physical rows after scaling to the 255', () => {
    for (const phase of [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]) {
        for (const moonY of [24, 25, 26, 27, 43, 47]) {
            const { dc, calls } = harness();
            dc.Graphics = { COLOR_WHITE: 0xFFFFFF, COLOR_TRANSPARENT: -1 };
            const fn = extractFunction(source, 'drawNightSky')
                .replace(/ as (?:Fr255Canvas|Number|Void)/g, '')
                .replace(/stars\.size\(\)/g, 'stars.length');
            vm.runInContext(fn, dc);
            dc.drawNightSky(dc, 104, moonY, phase);
            let color = null;
            const rows = new Set();
            for (const call of calls) {
                if (call.name === 'setColor') { color = call.args[0]; }
                if (color !== 0xFFFFAA) { continue; }
                assert.notEqual(call.name, 'drawLine', 'moon fill must not use separated one-pixel strokes');
                if (call.name !== 'fillRectangle') { continue; }
                const [x, y, width, height] = call.args;
                assert.ok(width > 0 && height > 0);
                assert.ok(x >= 0 && x + width <= 260);
                for (let row = y; row < y + height; row++) rows.add(row);
            }
            assert.ok(rows.size > 0, `visible phase ${phase}`);
            const first = Math.min(...rows), last = Math.max(...rows);
            assert.equal(rows.size, last - first + 1, `continuous moon at phase ${phase}, y ${moonY}`);
        }
    }
});

test('scenery layers cover the sky before the time and indicators are drawn', () => {
    const update = extractFunction(source, 'onUpdate');
    const ordered = [
        'drawSceneBase(dc,', 'dc.drawBitmap(0, 0, skyBitmap)', 'drawNightSky(',
        'drawWeatherOverlay(dc,', 'drawDailyScene(dc,', 'drawWeatherForeground(dc,',
        'drawPersonalDate(dc,', 'Graphics.FONT_NUMBER_HOT', 'var batteryX', 'drawSecondsRing(dc)'
    ];
    let previous = -1;
    for (const marker of ordered) {
        const index = update.indexOf(marker);
        assert.ok(index > previous, `layer order: ${marker}`);
        previous = index;
    }
});

test('all sixty partial-update clips contain the visible scaled ring stroke', () => {
    const { dc, calls } = harness();
    for (let step = 1; step <= 60; step++) {
        const a = (step - 1) * Math.PI / 30;
        const b = step * Math.PI / 30;
        const x1 = 104 + 104 * Math.sin(a), y1 = 104 - 104 * Math.cos(a);
        const x2 = 104 + 104 * Math.sin(b), y2 = 104 - 104 * Math.cos(b);
        const left = Math.floor(Math.min(x1, x2)) - 3;
        const top = Math.floor(Math.min(y1, y2)) - 3;
        const right = Math.ceil(Math.max(x1, x2)) + 3;
        const bottom = Math.ceil(Math.max(y1, y2)) + 3;
        dc.setClip(left, top, right - left + 1, bottom - top + 1);
        const [px, py, width, height] = calls.at(-1).args;
        assert.ok(px >= 0 && py >= 0 && px + width <= 260 && py + height <= 260);
        for (let part = 0; part <= 20; part++) {
            const angle = a + (b - a) * part / 20;
            for (const radius of [127.5, 130, 132.5]) {
                const x = 130 + radius * Math.sin(angle), y = 130 - radius * Math.cos(angle);
                if (x >= 0 && x < 260 && y >= 0 && y < 260) {
                    assert.ok(x >= px && x <= px + width && y >= py && y <= py + height, `second ${step}`);
                }
            }
        }
    }
});
