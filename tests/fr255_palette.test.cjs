'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const root = path.join(__dirname, '..');

function indexedPng(filename) {
    const data = fs.readFileSync(filename);
    assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    let header, palette, alpha;
    const compressed = [];
    for (let at = 8; at < data.length;) {
        const length = data.readUInt32BE(at);
        const type = data.toString('ascii', at + 4, at + 8);
        const chunk = data.subarray(at + 8, at + 8 + length);
        if (type === 'IHDR') header = chunk;
        else if (type === 'PLTE') palette = chunk;
        else if (type === 'tRNS') alpha = chunk;
        else if (type === 'IDAT') compressed.push(chunk);
        at += length + 12;
    }
    const width = header.readUInt32BE(0), height = header.readUInt32BE(4);
    const depth = header[8];
    assert.equal(header[9], 3, 'indexed PNG');
    assert.equal(header[12], 0, 'non-interlaced');
    assert.ok([1, 2, 4, 8].includes(depth));
    assert.ok(palette);
    const rows = zlib.inflateSync(Buffer.concat(compressed));
    const stride = Math.ceil(width * depth / 8);
    assert.equal(rows.length, (stride + 1) * height);
    let previous = Buffer.alloc(stride);
    const used = new Set();
    function paeth(a, b, c) {
        const p = a + b - c, pa = Math.abs(p-a), pb = Math.abs(p-b), pc = Math.abs(p-c);
        return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    }
    for (let y = 0; y < height; y++) {
        const offset = y * (stride + 1), filter = rows[offset];
        assert.ok(filter <= 4);
        const row = Buffer.alloc(stride);
        for (let i = 0; i < stride; i++) {
            const left = i ? row[i-1] : 0, up = previous[i], diagonal = i ? previous[i-1] : 0;
            const predictor = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up :
                filter === 3 ? Math.floor((left+up)/2) : paeth(left,up,diagonal);
            row[i] = (rows[offset + 1 + i] + predictor) & 255;
        }
        for (let x = 0; x < width; x++) {
            const bit = x * depth;
            const index = (row[Math.floor(bit/8)] >> (8-depth-bit%8)) & ((1 << depth)-1);
            assert.ok(index * 3 + 2 < palette.length);
            if (alpha && index < alpha.length) assert.equal(alpha[index], 255, 'opaque pixels');
            const rgb = [...palette.subarray(index*3,index*3+3)];
            assert.ok(rgb.every(c => [0,85,170,255].includes(c)), 'native RGB cube');
            used.add(Buffer.from(rgb).toString('hex').toUpperCase());
        }
        previous = row;
    }
    return {width,height,used};
}

test('all background pixels fit the native palette and match their resource definitions', () => {
    const xml = fs.readFileSync(path.join(root, 'resources/drawables/drawables.xml'), 'utf8');
    let count = 0;
    const allColors = new Set();
    const ids = new Set();
    for (const match of xml.matchAll(/<bitmap([^>]*filename="([^"]+\.png)"[^>]*)>([\s\S]*?)<\/bitmap>/g)) {
        const attrs = Object.fromEntries([...match[1].matchAll(/(\w+)="([^"]*)"/g)].map(m => [m[1],m[2]]));
        const image = indexedPng(path.join(root, 'resources/drawables', attrs.filename));
        const sky = ['DaySky','SunsetSky','NightSky'].includes(attrs.id);
        assert.equal(image.width, 260);
        assert.equal(image.height, sky ? 78 : 182);
        assert.equal(attrs.scaleX, undefined, 'native PNG needs no compiler scaling');
        assert.equal(attrs.scaleY, undefined, 'native PNG needs no compiler scaling');
        assert.equal(attrs.scaleRelativeTo, undefined);
        assert.match(match[3], /disableTransparency="true"/);
        const declared = [...match[3].matchAll(/<color>([0-9A-F]{6})<\/color>/g)].map(m=>m[1]).sort();
        assert.deepEqual([...image.used].sort(), declared, attrs.filename);
        assert.ok(image.used.size <= 16, 'compact per-texture palette');
        for (const color of image.used) allColors.add(color);
        ids.add(attrs.id); count++;
    }
    assert.equal(count, 66);
    assert.ok(ids.has('NightSky'));
    assert.ok(allColors.size > 8, 'background collection uses the expanded palette');
});

test('night sky is cached and full ground textures remain intact', () => {
    const source = fs.readFileSync(path.join(root, 'source/Watch_FaceView.mc'), 'utf8');
    const sky = source.slice(source.indexOf('    function prepareSky('), source.indexOf('    function onShow('));
    assert.match(sky, /skyPhase == key/);
    assert.match(sky, /Rez\.Drawables\.NightSky/);
    const ground = source.slice(source.indexOf('    function drawSceneBase('), source.indexOf('    function getGroundResource('));
    assert.match(ground, /var index = season \* 3 \+ light/);
    assert.doesNotMatch(ground, /seasonRowThreshold|targetIndex|setClip/);
});


test('launcher SVG is already native size and no bitmap uses compiler scaling', () => {
    const xml = fs.readFileSync(path.join(root, 'resources/drawables/drawables.xml'), 'utf8');
    assert.doesNotMatch(xml, /scale(?:X|Y|RelativeTo)=/);
    const icon = fs.readFileSync(path.join(root, 'resources/drawables/launcher_icon.svg'), 'utf8');
    assert.match(icon, /<svg\s+width="40"\s+height="40"/);
    assert.match(icon, /viewBox="0 0 24 24"/);
});
