// HeXie Model Workbench for Blockbench 5.2+ (desktop). MIT.
// Keep this file self-contained. Only Blockbench's bundled, permission-free Node modules are used.
(() => {
    'use strict';
    const {Buffer} = require('buffer');
    const {createHash} = require('crypto');
    const {gzipSync} = require('zlib');
    const ID = 'hexie_assembly';
    const ZERO = [0, 0, 0];
    const FACINGS = ['north', 'east', 'south', 'west'];
    const AXES = ['+x', '-x', '+y', '-y', '+z', '-z'];
    const ROLES = ['static', 'door', 'coupler'];
    const MOTIONS = ['plug', 'sliding', 'folding'];
    const LAYERS = ['auto', 'opaque', 'cutout', 'glass'];
    const LAMPS = ['off', 'always', 'headlight', 'taillight'];
    const MAX_COLLIDERS = 32;
    const MAX_KEYFRAMES = 64;
    const COUPLER_PRESETS = [
        {id:'hexie:knuckle', name:'詹氏/通用'},
        {id:'hexie:crh2_auto', name:'CRH2A密接'},
        {id:'hexie:scharfenberg', name:'夏芬伯格'}
    ];
    const customCouplers = new Map();
    function couplerEntries() {
        const out = [...COUPLER_PRESETS];
        for (const [id, name] of customCouplers) {
            if (!out.some(e => e.id === id)) out.push({id, name});
        }
        return out;
    }
    function registerCouplerId(id) {
        const cleanId = String(id || '').trim().toLowerCase();
        if (!cleanId || COUPLER_PRESETS.some(e => e.id === cleanId)) return;
        customCouplers.set(cleanId, cleanId);
    }
    function couplerLabel(id) {
        const cleanId = String(id || 'hexie:knuckle').trim().toLowerCase();
        return couplerEntries().find(e => e.id === cleanId)?.name || cleanId;
    }
    function nextCouplerId(id) {
        const list = couplerEntries();
        const cleanId = String(id || '').trim().toLowerCase();
        const idx = list.findIndex(e => e.id === cleanId);
        return list[(idx + 1) % list.length].id;
    }
    const FACING_LABELS = {north:'北', east:'东', south:'南', west:'西'};
    const LAYER_LABELS = {auto:'默认', opaque:'不透明', cutout:'透明', glass:'玻璃'};
    const LAMP_LABELS = {off:'关', always:'常亮', headlight:'前灯', taillight:'尾灯'};
    const defaults = {
        allowRotate:true, allowFlip:true, half: 'bottom', role: 'static', collision: 'none', low: ZERO, high: [1, 1, 1],
        colliders: null,
        layer: 'auto', opacity: 0.6, lamp: 'off', intensity: 1.6,
        motion: 'sliding', direction: '+x', outward: '-z', travel: 0.85,
        angle: 90, ticks: 20, pivot: ZERO, open: false, keyframes: null,
        profile: 'hexie:knuckle', joint: [0, 0.5, 0], contact: [0, 0.5, -0.75], reach: 0.5
    };
    const add = (a, b) => a.map((v, i) => v + b[i]);
    const sub = (a, b) => a.map((v, i) => v - b[i]);
    const mul = (a, s) => a.map(v => v * s);
    const hash = bytes => createHash('sha256').update(bytes).digest('hex');
    const rotate = ([x, y, z], q) => [[x,y,z], [-z,y,x], [-x,y,-z], [z,y,-x]][q];
    const clean = n => Math.abs(n) < 1e-8 ? 0 : n;
    function axisVec(key) {
        const k = ordinal(AXES, key);
        return ZERO.map((_, i) => i === (k >> 1) ? (k % 2 ? -1 : 1) : 0);
    }
    function shortId(prefix) {
        return prefix + Math.random().toString(36).slice(2, 10);
    }
    function check(ok, message) {
        if (!ok) throw new Error(message);
    }
    function ordinal(list, key) {
        const n = list.indexOf(key);
        check(n >= 0, '未知的随心导选项 ' + key);
        return n;
    }
    function range(value, min, max, label) {
        check(Number.isFinite(value) && value >= min && value <= max, label + ' 应在 ' + min + ' 到 ' + max + ' 之间');
        return value;
    }
    function vector(v, label, min = -16, max = 16) {
        check(Array.isArray(v) && v.length === 3, label + ' 需要三个坐标');
        return v.map(n => range(n, min, max, label));
    }
    function grid(v, label) {
        check(vector(v, label, -2147483648, 2147483647).every(Number.isInteger), label + ' 必须对齐到整格（16 个模型单位）');
        return v;
    }
    function normalizeCollider(entry, index = 0) {
        check(entry && typeof entry === 'object', '碰撞箱数据无效');
        const low = vector(entry.low, '碰撞箱最小角', -12, 13);
        const high = vector(entry.high, '碰撞箱最大角', -12, 13);
        validateBox([...low, ...high]);
        const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim().slice(0, 192) : ('cb_' + (index + 1));
        const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim().slice(0, 512) : ('碰撞箱_' + (index + 1));
        return {id, name, low, high, enabled: entry.enabled !== false};
    }
    function normalizeKeyframe(frame) {
        check(Array.isArray(frame) && frame.length === 7, '关键帧需要 7 个数值（时间、位置、旋转）');
        const t = range(frame[0], 0, 1, '关键帧时间');
        const pos = [1, 2, 3].map(i => range(frame[i], -16, 16, '关键帧位置'));
        const rot = [4, 5, 6].map(i => range(frame[i], -720, 720, '关键帧旋转'));
        return [clean(t), ...pos.map(clean), ...rot.map(clean)];
    }
    function sortKeyframes(frames) {
        return frames.map((f, i) => ({f, i}))
            .sort((a, b) => a.f[0] - b.f[0] || a.i - b.i)
            .map(e => e.f);
    }
    function buildPresetFrames(s, startFrame = null) {
        const base = startFrame ? [0, ...startFrame.slice(1)] : [0, ...ZERO, ...ZERO];
        const move = axisVec(s.direction);
        const out = axisVec(s.outward);
        if (s.motion === 'plug') {
            const plug = mul(out, 1 / 16);
            const mid = [0.25, ...add(base.slice(1, 4), plug).map(clean), ...base.slice(4)];
            const end = [1, ...add(add(base.slice(1, 4), plug), mul(move, s.travel)).map(clean), ...base.slice(4)];
            return [base, mid, end];
        }
        if (s.motion === 'folding') {
            const end = [1, ...base.slice(1, 4), ...add(base.slice(4), mul(move, s.angle)).map(clean)];
            return [base, end];
        }
        const end = [1, ...add(base.slice(1, 4), mul(move, s.travel)).map(clean), ...base.slice(4)];
        return [base, end];
    }
    function activeKeyframes(s) {
        return Array.isArray(s.keyframes) && s.keyframes.length >= 2 ? s.keyframes : buildPresetFrames(s);
    }
    function extractTravel(s, frames) {
        if (!Array.isArray(frames) || frames.length < 2) return s.travel || 0.85;
        const ref = (s.motion === 'plug' && frames.length >= 3) ? frames[1] : frames[0];
        const end = frames[frames.length - 1];
        const len = Math.hypot(end[1] - ref[1], end[2] - ref[2], end[3] - ref[3]);
        return len >= 0.05 ? +Math.min(16, Math.max(0.01, len)).toFixed(6) : (s.travel || 0.85);
    }
    function extractAngle(s, frames) {
        if (!Array.isArray(frames) || frames.length < 2) return s.angle || 90;
        const a = frames[0], b = frames[frames.length - 1];
        const max = Math.max(Math.abs(b[4] - a[4]), Math.abs(b[5] - a[5]), Math.abs(b[6] - a[6]));
        return max >= 1 ? +Math.min(360, Math.max(1, max)).toFixed(4) : (s.angle || 90);
    }
    function inferCouplerFacing(joint, contact, fallback = 0) {
        const dx = contact[0] - joint[0], dz = contact[2] - joint[2];
        if (Math.hypot(dx, dz) <= 0.05) return fallback;
        return Math.abs(dz) >= Math.abs(dx) ? (dz < 0 ? 0 : 2) : (dx < 0 ? 3 : 1);
    }
    function alignCouplerFacing(s, targetFacingIdx) {
        const cur = inferCouplerFacing(s.joint, s.contact, 0);
        const steps = ((targetFacingIdx - cur) % 4 + 4) % 4;
        if (steps === 0) return s;
        const arm = sub(s.contact, s.joint);
        const rot = rotate([arm[0], 0, arm[2]], steps);
        const contact = [clean(+(s.joint[0] + rot[0]).toFixed(6)), s.contact[1], clean(+(s.joint[2] + rot[2]).toFixed(6))];
        return {...s, contact};
    }
    function readSubRaw(node) {
        if (!node?.hexie_surface) return null;
        try {
            const raw = JSON.parse(node.hexie_surface);
            return raw && typeof raw === 'object' ? raw : null;
        } catch { return null; }
    }
    function readSurface(node) {
        const raw = readSubRaw(node);
        if (!raw) return null;
        const out = {};
        if (LAYERS.includes(raw.layer)) out.layer = raw.layer;
        if (Number.isFinite(raw.opacity)) out.opacity = Math.max(0.05, Math.min(1, raw.opacity));
        if (LAMPS.includes(raw.lamp)) out.lamp = raw.lamp;
        if (Number.isFinite(raw.intensity)) out.intensity = Math.max(1, Math.min(2.5, raw.intensity));
        return Object.keys(out).length ? out : null;
    }
    function isIndependentSubRoot(node) {
        if (!(node instanceof Group)) return false;
        const raw = readSubRaw(node);
        if (!raw) return false;
        return raw.role === 'door' || raw.role === 'coupler' || (Array.isArray(raw.colliders) && raw.colliders.length > 0);
    }
    function readSubSpec(node, rootGroup, rootSettings) {
        const eff = effectiveSurface(node, rootGroup, rootSettings);
        const raw = readSubRaw(node) || {};
        const merged = {
            ...defaults,
            half: rootSettings.half,
            layer: eff.layer,
            opacity: eff.opacity,
            lamp: eff.lamp,
            intensity: eff.intensity,
            ...raw,
            half: rootSettings.half
        };
        if (!Array.isArray(raw.colliders)) {
            merged.colliders = null;
            merged.collision = 'none';
        } else {
            merged.collision = raw.colliders.length ? 'custom' : 'none';
        }
        return settings(merged);
    }
    function rebaseSubRaw(raw, delta) {
        const out = {...raw};
        for (const k of ['pivot','joint','contact','low','high']) {
            if (Array.isArray(out[k]) && out[k].length === 3) out[k] = sub(out[k], delta).map(clean);
        }
        if (Array.isArray(out.colliders)) {
            out.colliders = out.colliders.map(c => ({
                ...c,
                low: sub(c.low, delta).map(clean),
                high: sub(c.high, delta).map(clean)
            }));
        }
        return out;
    }
    function effectiveSurface(node, rootGroup, rootSettings) {
        const chain = [];
        let cur = node;
        while (cur && cur !== rootGroup && cur !== 'root') {
            chain.unshift(cur);
            cur = cur.parent;
        }
        const surf = {
            layer: rootSettings.layer, opacity: rootSettings.opacity,
            lamp: rootSettings.lamp, intensity: rootSettings.intensity,
            inherited: true
        };
        for (const item of chain) {
            const ov = readSurface(item);
            if (!ov) continue;
            if (ov.layer !== undefined) { surf.layer = ov.layer; surf.inherited = false; }
            if (ov.opacity !== undefined) { surf.opacity = ov.opacity; surf.inherited = false; }
            if (ov.lamp !== undefined) { surf.lamp = ov.lamp; surf.inherited = false; }
            if (ov.intensity !== undefined) { surf.intensity = ov.intensity; surf.inherited = false; }
        }
        return surf;
    }
    function surfaceKey(surf) {
        return [
            surf.layer,
            surf.layer === 'glass' ? +surf.opacity.toFixed(4) : 0.6,
            surf.lamp,
            surf.lamp !== 'off' ? +surf.intensity.toFixed(4) : 1.6
        ].join('|');
    }
    function settings(data) {
        const s = {...defaults, ...data};
        ordinal(ROLES, s.role);
        ordinal(LAYERS, s.layer);
        ordinal(LAMPS, s.lamp);
        ordinal(['bottom', 'top'], s.half);
        ordinal(['none', 'cell', 'bounds', 'custom'], s.collision);
        range(s.opacity, 0.05, 1, '玻璃不透明度');
        range(s.intensity, 1, 2.5, '亮度');
        if (Array.isArray(s.colliders)) {
            check(s.colliders.length <= MAX_COLLIDERS, '单件碰撞箱不能超过 ' + MAX_COLLIDERS + ' 个');
            s.colliders = s.colliders.map((c, i) => normalizeCollider(c, i));
        } else {
            s.colliders = null;
            if (s.collision === 'custom') validateBox([...s.low, ...s.high]);
        }
        if (s.role === 'door') {
            ordinal(MOTIONS, s.motion);
            const d = ordinal(AXES, s.direction);
            const out = ordinal(AXES, s.outward);
            if (s.motion === 'plug') check((d >> 1) !== (out >> 1), '塞拉门的推出方向与滑动方向必须垂直');
            range(s.travel, 0.01, 16, '门行程');
            range(s.angle, 1, 360, '开门角度');
            range(s.ticks, 2, 200, '开门时长');
            check(Number.isInteger(s.ticks), '请填写整数游戏刻');
            vector(s.pivot, '门轴');
            if (Array.isArray(s.keyframes)) {
                check(s.keyframes.length >= 2 && s.keyframes.length <= MAX_KEYFRAMES, '车门关键帧数量应在 2 到 ' + MAX_KEYFRAMES + ' 之间');
                s.keyframes = sortKeyframes(s.keyframes.map(normalizeKeyframe));
            } else {
                s.keyframes = null;
            }
        }
        if (s.role === 'coupler') {
            check(typeof s.profile === 'string' && /^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(s.profile)
                && s.profile.length <= 128, '请填写有效的车钩型号 ID');
            registerCouplerId(s.profile);
            vector(s.joint, '车钩支点');
            vector(s.contact, '车钩接触点');
            range(s.reach, 0, 4, '车钩最大伸长');
        }
        return s;
    }

    // All CRH 3.1 and CellPayload strings use a signed 32-bit byte length. Only
    // the ASCII hashes inside HXMB use DataOutputStream.writeUTF (16-bit length).
    class Writer {
        constructor() { this.buf = Buffer.alloc(1024); this.size = 0; }
        reserve(n) {
            const start = this.size;
            this.size += n;
            if (this.size > this.buf.length) {
                const buf = Buffer.alloc(Math.max(this.buf.length * 2, this.size));
                this.buf.copy(buf);
                this.buf = buf;
            }
            return start;
        }
        raw(bytes) { const i = this.reserve(bytes.length); bytes.copy(this.buf, i); }
        u8(v) { const i = this.reserve(1); this.buf.writeUInt8(Number(v), i); }
        i32(v) { const i = this.reserve(4); this.buf.writeInt32BE(v, i); }
        f32(...values) {
            for (const n of values) {
                check(Number.isFinite(Math.fround(n)), '模型中有无效数值');
                const i = this.reserve(4);
                this.buf.writeFloatBE(n, i);
            }
        }
        f64(v) { const i = this.reserve(8); this.buf.writeDoubleBE(v, i); }
        utf(s, limit) {
            const b = Buffer.from(s, 'utf8');
            check(b.length <= limit, '文本超过 ' + limit + ' 字节上限，需缩短「' + s.slice(0, 24) + '」');
            this.i32(b.length);
            this.raw(b);
        }
        cell(xyz) { for (const n of xyz) this.i32(n); }
        bytes() { return this.buf.subarray(0, this.size); }
    }
    function crc32(bytes) {
        let crc = -1;
        for (const byte of bytes) {
            crc ^= byte;
            for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
        }
        return ~crc;
    }
    class Assets {
        entries = new Map();
        textures = new Map();
        add(kind, bytes) {
            check(bytes.length && bytes.length <= 16 * 1024 * 1024, kind + ' 资源为空或超过 16 MiB');
            const key = hash(bytes);
            if (!this.entries.has(key)) this.entries.set(key, {kind, bytes});
            return key;
        }
        material(face) {
            const tex = face.getTexture();
            if (!tex) {
                check(!face.texture, '有贴图未找到，请重新关联贴图');
                return {key: '', translucent: false};
            }
            if (this.textures.has(tex)) return this.textures.get(tex);
            check(!tex.error && tex.canvas?.width && tex.canvas.height, '贴图未就绪或缺失 · ' + tex.name);
            const png = Buffer.from(tex.canvas.toDataURL('image/png').split(',')[1], 'base64');
            const key = this.add('WORKBENCH_PNG', png);
            const pixels = tex.canvas.getContext('2d').getImageData(0, 0, tex.canvas.width, tex.canvas.height).data;
            let translucent = false;
            for (let i = 3; i < pixels.length; i += 4) {
                if (pixels[i] > 0 && pixels[i] < 255) { translucent = true; break; }
            }
            const mat = {key, translucent};
            this.textures.set(tex, mat);
            return mat;
        }
    }

    // WorkbenchMeshData v2. Bake the contents of each part in its own coordinate
    // system, keeping the instance's translation and yaw out of the mesh hash.
    class PartMesh {
        materials = new Map();
        triangles = new Writer();
        count = 0;
        min = [Infinity, Infinity, Infinity];
        max = [-Infinity, -Infinity, -Infinity];
        triangle(mat, vertices) {
            check(++this.count <= 120000, '单件超过 120000 个三角面，请拆分零件');
            if (!this.materials.has(mat.key)) {
                check(this.materials.size < 1024, '单件材质超过 1024 个');
                this.materials.set(mat.key, {...mat, index: this.materials.size});
            }
            const index = this.materials.get(mat.key).index;
            this.triangles.u8(index >>> 8);
            this.triangles.u8(index & 255);
            for (const vertex of vertices) {
                this.triangles.f32(...vertex);
                for (let a = 0; a < 3; a++) {
                    this.min[a] = Math.min(this.min[a], vertex[a]);
                    this.max[a] = Math.max(this.max[a], vertex[a]);
                }
            }
        }
        finish(assets) {
            check(this.count > 0, '零件没有可导出的三角面');
            const w = new Writer();
            w.i32(0x48584d42); w.i32(2); w.i32(this.materials.size);
            for (const {key, translucent} of this.materials.values()) {
                check(!key || assets.entries.get(key)?.kind === 'WORKBENCH_PNG', '模型引用了缺失的贴图');
                w.u8(0); w.u8(key.length); w.raw(Buffer.from(key)); w.i32(-1); w.u8(translucent);
            }
            w.i32(this.count); w.raw(this.triangles.bytes());
            return {mesh: assets.add('WORKBENCH_MESH', gzipSync(w.bytes())), min: this.min, max: this.max};
        }
    }
    function collectMesh(group, assets, rootSettings = null) {
        // With no asset sink this is a bounds query. It visits the same exported
        // triangles without encoding textures or allocating a mesh asset.
        const resolvedRoot = rootSettings || (group.hexie_part ? read(group) : defaults);
        const totalBounds = new THREE.Box3();
        function emitElement(el, bucketMap, boxSink) {
            check(el instanceof Cube || el instanceof Mesh, '不支持「' + el.name + '」，请转换为网格或关闭其导出');
            // Use the same indexed triangles, normals and rotated UVs as the viewport.
            const geo = el.mesh.geometry;
            const {position, normal, uv} = geo.attributes;
            const matrix = el.mesh.matrix.clone();
            let parent = el.mesh.parent;
            while (parent && parent !== group.mesh) {
                matrix.premultiply(parent.matrix);
                parent = parent.parent;
            }
            check(parent === group.mesh && geo.index && uv && normal, '模型层级或网格未就绪 · ' + el.name);
            const normalMatrix = new THREE.Matrix3().getNormalMatrix(matrix);
            const pos = new THREE.Vector3(), n = new THREE.Vector3();
            const cube = el instanceof Cube;
            const faces = cube ? geo.faces.map(k => el.faces[k]) : Object.values(el.faces);
            let part = null;
            if (bucketMap) {
                const surf = effectiveSurface(el, group, resolvedRoot);
                const key = surfaceKey(surf);
                if (!bucketMap.has(key)) bucketMap.set(key, {surf, part: new PartMesh()});
                part = bucketMap.get(key).part;
            }
            let start = 0;
            for (const face of faces) {
                const length = cube ? 4 : face.vertices.length;
                if (length < 3) continue;
                check(length <= 4, '请先将多边形三角化 · ' + el.name);
                const end = start + (length - 2) * 3;
                if (face.texture === null) { start = end; continue; }
                const mat = assets?.material(face);
                for (; start < end; start += 3) {
                    const vertices = [];
                    for (let j = 0; j < 3; j++) {
                        const k = geo.index.getX(start + j);
                        pos.fromBufferAttribute(position, k).applyMatrix4(matrix).multiplyScalar(1/16);
                        boxSink.expandByPoint(pos);
                        totalBounds.expandByPoint(pos);
                        if (!assets) continue;
                        n.fromBufferAttribute(normal, k).applyMatrix3(normalMatrix).normalize();
                        vertices.push([pos.x, pos.y, pos.z, n.x, n.y, n.z, uv.getX(k), 1 - uv.getY(k)].map(clean));
                    }
                    if (assets) part.triangle(mat, vertices);
                }
            }
            check(start === geo.index.count, '面的次序与视口不匹配 · ' + el.name);
        }
        function collectScope(ownerGroup, ownerSettings, stopSet) {
            const buckets = assets ? new Map() : null;
            const scopeBounds = new THREE.Box3();
            function visit(el) {
                if (el.export === false) return;
                if (el instanceof Group) {
                    check(!el.hexie_part, '零件不能嵌套，请把「' + el.name + '」移到大纲顶层');
                    if (stopSet && stopSet.has(el)) return;
                    el.children.forEach(visit);
                    return;
                }
                emitElement(el, buckets, scopeBounds);
            }
            ownerGroup.children.forEach(visit);
            if (!assets) return scopeBounds.isEmpty() ? null : {min:scopeBounds.min.toArray(), max:scopeBounds.max.toArray()};
            const entries = [...buckets.entries()].filter(([, b]) => b.part.count > 0);
            if (!entries.length) return null;
            const ownerKey = surfaceKey(ownerSettings);
            if (entries.length === 1 && entries[0][0] === ownerKey) {
                return entries[0][1].part.finish(assets);
            }
            const subMeshes = entries.map(([, {surf, part}], idx) => {
                const done = part.finish(assets);
                return {
                    id: 'mdl_part' + (idx ? '_' + idx : ''),
                    mesh: done.mesh,
                    layer: surf.layer, opacity: surf.opacity,
                    lamp: surf.lamp, intensity: surf.intensity
                };
            });
            return {
                mesh: subMeshes[0].mesh,
                min: scopeBounds.min.toArray(),
                max: scopeBounds.max.toArray(),
                subMeshes
            };
        }
        group.mesh.updateMatrixWorld(true);
        if (!assets) {
            const b = collectScope(group, resolvedRoot, null);
            check(b, '模型没有可见面');
            return b;
        }
        // Discover sub-directories carrying their own door/coupler role or colliders.
        const subRoots = [];
        function findSubRoots(el) {
            if (el.export === false) return;
            if (el instanceof Group) {
                check(!el.hexie_part, '零件不能嵌套，请把「' + el.name + '」移到大纲顶层');
                if (isIndependentSubRoot(el)) subRoots.push(el);
                el.children.forEach(findSubRoots);
            }
        }
        group.children.forEach(findSubRoots);
        if (!subRoots.length) {
            const single = collectScope(group, resolvedRoot, null);
            check(single, '零件没有可导出的三角面');
            return single;
        }
        const stopSet = new Set(subRoots);
        const rootNodes = [];
        const mainData = collectScope(group, resolvedRoot, stopSet);
        const mainHasColliders = Array.isArray(resolvedRoot.colliders)
            ? resolvedRoot.colliders.some(c => c.enabled !== false)
            : resolvedRoot.collision !== 'none';
        if (mainData || mainHasColliders || resolvedRoot.role !== 'static') {
            rootNodes.push({
                id: 'grp_part',
                name: labelOf(group),
                s: resolvedRoot,
                ...(mainData || {mesh: '', min: [0,0,0], max: [0,0,0], subMeshes: []})
            });
        }
        subRoots.forEach((subGroup, idx) => {
            const subSettings = readSubSpec(subGroup, group, resolvedRoot);
            const subData = collectScope(subGroup, subSettings, stopSet);
            const subHasColliders = Array.isArray(subSettings.colliders) && subSettings.colliders.some(c => c.enabled !== false);
            if (!subData && !subHasColliders && subSettings.role === 'static') return;
            const rawId = (subGroup.uuid || ('sub_' + idx)).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
            rootNodes.push({
                id: 'grp_' + rawId,
                name: subGroup.name || ('子目录_' + (idx + 1)),
                s: subSettings,
                ...(subData || {mesh: '', min: [0,0,0], max: [0,0,0], subMeshes: []})
            });
        });
        check(rootNodes.length > 0 && rootNodes.length <= 128, '单件随心导根节点数量需在 1 到 128 之间');
        check(!totalBounds.isEmpty(), '零件没有可导出的三角面');
        const firstMeshNode = rootNodes.find(n => n.mesh || n.subMeshes?.length);
        return {
            mesh: firstMeshNode?.mesh || firstMeshNode?.subMeshes?.[0]?.mesh || '',
            min: totalBounds.min.toArray(),
            max: totalBounds.max.toArray(),
            rootNodes
        };
    }
    function collectSubsetBounds(group, targets) {
        const box = new THREE.Box3(), p = new THREE.Vector3();
        group.mesh.updateMatrixWorld(true);
        const inv = group.mesh.matrixWorld.clone().invert();
        function visit(el) {
            if (!el || el.export === false) return;
            if (el instanceof Group) { el.children.forEach(visit); return; }
            if (!(el instanceof Cube || el instanceof Mesh) || !el.mesh?.geometry) return;
            const geo = el.mesh.geometry, position = geo.attributes?.position;
            if (!position) return;
            const matrix = inv.clone().multiply(el.mesh.matrixWorld);
            const count = geo.index ? geo.index.count : position.count;
            for (let i = 0; i < count; i++) {
                const k = geo.index ? geo.index.getX(i) : i;
                box.expandByPoint(p.fromBufferAttribute(position, k).applyMatrix4(matrix).multiplyScalar(1/16));
            }
        }
        for (const t of targets) visit(t);
        if (box.isEmpty()) return null;
        return {min: box.min.toArray(), max: box.max.toArray()};
    }

    // Exact 3x3 ZYX Euler conjugation matching WorkbenchPose.rotateFrame & vertical half flip.
    function conjugateZyxEuler(rx, ry, rz, q, flipY) {
        let ax = flipY ? -rx : rx, ay = ry, az = flipY ? -rz : rz;
        if (!q || (!ax && !ay && !az)) return [clean(ax), clean(ay), clean(az)];
        const d2r = Math.PI / 180;
        const cx = Math.cos(ax * d2r), sx = Math.sin(ax * d2r);
        const cy = Math.cos(ay * d2r), sy = Math.sin(ay * d2r);
        const cz = Math.cos(az * d2r), sz = Math.sin(az * d2r);
        // R = Rz * Ry * Rx
        const r = [
            [cz*cy, cz*sy*sx - sz*cx, cz*sy*cx + sz*sx],
            [sz*cy, sz*sy*sx + cz*cx, sz*sy*cx - cz*sx],
            [-sy,   cy*sx,            cy*cx]
        ];
        // Q rotates CW around Y by q*90 deg: (x,y,z) -> (-z,y,x) per step
        const ang = -q * Math.PI / 2;
        const cq = Math.round(Math.cos(ang)), sq = Math.round(Math.sin(ang));
        const Q = [[cq, 0, sq], [0, 1, 0], [-sq, 0, cq]];
        const mul3 = (A, B) => [0,1,2].map(i => [0,1,2].map(j => A[i][0]*B[0][j] + A[i][1]*B[1][j] + A[i][2]*B[2][j]));
        const Qt = [0,1,2].map(i => [0,1,2].map(j => Q[j][i]));
        const M = mul3(mul3(Q, r), Qt);
        const m20 = Math.max(-1, Math.min(1, M[2][0]));
        const ryOut = Math.asin(-m20);
        let rxOut, rzOut;
        if (Math.abs(m20) < 1 - 1e-10) {
            rxOut = Math.atan2(M[2][1], M[2][2]);
            rzOut = Math.atan2(M[1][0], M[0][0]);
        } else {
            rzOut = 0;
            rxOut = Math.atan2(-M[1][2], M[1][1]);
        }
        return [rxOut, ryOut, rzOut].map(a => clean(+(a * 180 / Math.PI).toFixed(5)));
    }
    // Workbench node space starts at the bottom center. Collision boxes instead
    // use the lower corner. Mirror/rotate settings in the same way as setPlacedBy.
    function oriented(s, q) {
        const top = s.half === 'top';
        const point = ([x,y,z]) => rotate([x, top ? 1-y : y, z], q);
        function axis(key, axial = false) {
            const k = ordinal(AXES, key);
            let v = ZERO.map((_, i) => i === (k >> 1) ? (k % 2 ? -1 : 1) : 0);
            if (top) v = axial ? [-v[0], v[1], -v[2]] : [v[0], -v[1], v[2]];
            return rotate(v, q);
        }
        const folding = s.motion === 'folding';
        const move = axis(s.direction, folding), out = axis(s.outward);
        let frames = [];
        if (s.role === 'door') {
            const raw = activeKeyframes(s);
            frames = raw.map(f => {
                const pos = rotate([f[1], top ? -f[2] : f[2], f[3]], q).map(clean);
                const rot = conjugateZyxEuler(f[4], f[5], f[6], q, top);
                return [f[0], ...pos, ...rot];
            });
        }
        const hasRot = frames.some(f => f[4] || f[5] || f[6]);
        const axisCode = v => v.findIndex(n => n !== 0) * 2 + (v.includes(-1) ? 1 : 0);
        const joint = point(s.joint), contact = point(s.contact);
        const facing = inferCouplerFacing(joint, contact, q);
        return {frames, move: axisCode(move), out: axisCode(out), joint, contact, facing,
            pivot: s.role === 'door' && (folding || hasRot) ? point(s.pivot) : ZERO};
    }
    function validateBox(box) {
        check(box.length === 6 && box.every(n => Number.isFinite(n) && n >= -12 && n <= 13)
            && box.slice(0,3).every((n,i) => box[i+3] - n >= 1/32 - 1e-7),
            '碰撞盒坐标需在 −12 到 13 之间，且每边至少 1/32 格。可改用自定义碰撞盒');
        return box;
    }
    function transformBox(box, fn) {
        const points = [];
        for (let bits = 0; bits < 8; bits++) {
            const p = ZERO.map((_, i) => box[i + (bits & (1 << i) ? 3 : 0)]);
            points.push(add(fn(sub(p, [0.5,0,0.5])), [0.5,0,0.5]));
        }
        return [Math.min, Math.max].flatMap(f => ZERO.map((_, i) => Math.fround(f(...points.map(p => p[i])))));
    }
    function collisionBox(part) {
        const {s, q, min, max} = part;
        if (Array.isArray(s.colliders)) {
            const first = s.colliders.find(c => c.enabled !== false);
            return first ? transformBox([...first.low, ...first.high], ([x,y,z]) => rotate([x, s.half === 'top' ? 1-y : y, z], q)) : null;
        }
        if (s.collision === 'none') return null;
        if (s.collision === 'cell') return [0,0,0,1,1,1];
        if (s.collision === 'custom') {
            return transformBox([...s.low, ...s.high], ([x,y,z]) => rotate([x, s.half === 'top' ? 1-y : y, z], q));
        }
        // Geometry already includes the vertical flip shown in Blockbench.
        const lo = add(min, [0.5,0,0.5]);
        const hi = add(max, [0.5,0,0.5]).map((v,i) => Math.max(v, lo[i] + 1/32));
        return validateBox(transformBox([...lo,...hi], p => rotate(p, q)));
    }
    function collisionBoxes(part) {
        const {s, q} = part;
        if (Array.isArray(s.colliders)) {
            const out = [];
            for (const c of s.colliders) {
                if (c.enabled === false) continue;
                const box = validateBox(transformBox([...c.low, ...c.high], ([x,y,z]) => rotate([x, s.half === 'top' ? 1-y : y, z], q)));
                out.push({id: c.id, name: c.name, box});
            }
            return out;
        }
        const single = collisionBox(part);
        return single ? [{id: 'box_part', name: '碰撞盒', box: single}] : [];
    }
    // WorkbenchModels.Keyframe.sample, shared by the live preview and the CRH collider planner.
    function sampleDoor(frames, t) {
        if (!frames.length || t <= frames[0][0]) return frames[0] || [0,...ZERO,...ZERO];
        const last = frames[frames.length - 1];
        if (t >= last[0]) return last;
        const i = frames.findIndex(f => f[0] >= t);
        const a = frames[i-1], b = frames[i];
        const span = b[0] - a[0];
        const u = span <= 1e-6 ? 1 : (t - a[0]) / span;
        const sm = u * u * (3 - 2 * u);
        return a.map((v,k) => k === 0 ? t : v + (b[k]-v) * sm);
    }
    function animatedBox(box, pose, t) {
        const {frames, pivot} = pose;
        const frame = sampleDoor(frames,t);
        return transformBox(box, p => {
            const v = sub(p, pivot);
            for (let axis = 0; axis < 3; axis++) {
                const angle = frame[axis+4] * Math.PI / 180;
                const x = (axis+1)%3, y = (axis+2)%3;
                const c = Math.cos(angle), sn = Math.sin(angle);
                [v[x], v[y]] = [v[x]*c-v[y]*sn, v[x]*sn+v[y]*c];
            }
            return add(add(v, pivot), frame.slice(1,4));
        });
    }
    // WorkbenchColliderPlanner clips closed boxes, and reserves additional empty
    // proxies for cells reached by a moving door at quarter-progress & keyframe samples.
    function proxies(boxesOrBox, pose) {
        const result = new Map();
        if (!boxesOrBox) return [];
        const rawList = Array.isArray(boxesOrBox) && typeof boxesOrBox[0] === 'number'
            ? [boxesOrBox]
            : Array.isArray(boxesOrBox)
                ? boxesOrBox.map(b => Array.isArray(b) ? b : b.box).filter(Boolean)
                : [];
        if (!rawList.length) return [];
        function slice(b, closed) {
            for (let x = Math.floor(b[0]); x < b[3]; x++)
            for (let y = Math.floor(b[1]); y < b[4]; y++)
            for (let z = Math.floor(b[2]); z < b[5]; z++) {
                if (!x && !y && !z) continue;
                const delta = [x,y,z], key = delta.join(',');
                const clipped = b.map((v,i) => Math.max(0, Math.min(1, v-delta[i%3])));
                if (delta.some((v,i) => clipped[i+3]-clipped[i] <= 1e-4)) continue;
                check(delta.every(v => Math.abs(v) <= 12), '碰撞或门动画超出随心导的 ±12 格范围');
                let entry = result.get(key);
                if (!entry) {
                    entry = {delta, boxes: []};
                    result.set(key, entry);
                    check(result.size <= 4096, '单件碰撞代理超过 4096 格');
                }
                if (closed) {
                    check(entry.boxes.length < 256, '单格碰撞代理盒数量超过 256 上限');
                    entry.boxes.push(clipped);
                }
            }
        }
        for (const b of rawList) slice(b, true);
        if (pose.frames.length) {
            const times = new Set([0.25, 0.5, 0.75, 1]);
            for (const f of pose.frames) if (f[0] > 0) times.add(f[0]);
            for (const b of rawList) for (const t of times) slice(animatedBox(b, pose, t), false);
        }
        return [...result.values()];
    }
    function plan(parts, assets) {
        check(parts.length, '请先定义至少一个随心导零件');
        const cells = new Map();
        function insert(cell) {
            const key = grid(cell.xyz, cell.name).join(',');
            const other = cells.get(key);
            if (other) throw new Error('格 (' + key + ') 重叠 · ' + other.name + ' 和 ' + cell.name + '。请调整基准格或碰撞盒');
            cells.set(key, cell);
        }
        for (const part of parts) {
            try {
                const s = settings(part.s);
                range(part.q, 0, 3, '朝向');
                check(Number.isInteger(part.q), '零件朝向无效');
                const rawNodes = Array.isArray(part.rootNodes) && part.rootNodes.length
                    ? part.rootNodes
                    : [{
                        id: 'grp_part', name: part.name, s,
                        mesh: part.mesh, min: part.min, max: part.max,
                        subMeshes: Array.isArray(part.subMeshes) && part.subMeshes.length ? part.subMeshes : null
                    }];
                const resolvedNodes = [];
                const combinedExternal = new Map();
                for (const rawNode of rawNodes) {
                    const ns = settings(rawNode.s);
                    const subMeshes = Array.isArray(rawNode.subMeshes) && rawNode.subMeshes.length ? rawNode.subMeshes : null;
                    if (subMeshes) {
                        check(subMeshes.every(m => assets.entries.get(m.mesh)?.kind === 'WORKBENCH_MESH'), '零件网格无效');
                    } else if (rawNode.mesh) {
                        check(assets.entries.get(rawNode.mesh)?.kind === 'WORKBENCH_MESH', '零件网格无效');
                    }
                    const pose = oriented(ns, part.q);
                    const boxes = collisionBoxes({...rawNode, s: ns, q: part.q});
                    const nodeExternal = proxies(boxes, pose);
                    const isDoor = ns.role === 'door';
                    for (const {delta, boxes: clippedBoxes} of nodeExternal) {
                        const key = delta.join(',');
                        let entry = combinedExternal.get(key);
                        if (!entry) {
                            entry = {delta, staticBoxes: [], doorBoxes: []};
                            combinedExternal.set(key, entry);
                            check(combinedExternal.size <= 4096, '单件碰撞代理超过 4096 格');
                        }
                        const dest = isDoor ? entry.doorBoxes : entry.staticBoxes;
                        for (const b of clippedBoxes) {
                            check(dest.length < 256, '单格碰撞代理盒数量超过 256 上限');
                            dest.push(b);
                        }
                    }
                    resolvedNodes.push({
                        ...rawNode, q: part.q, s: ns, pose, boxes, box: boxes[0]?.box || null, subMeshes
                    });
                }
                const first = resolvedNodes[0];
                const external = [...combinedExternal.values()];
                const open = resolvedNodes.some(n => n.s.role === 'door' && !!n.s.open) || (s.role === 'door' && !!s.open);
                insert({
                    ...part, s, pose: first.pose, boxes: first.boxes, box: first.box, subMeshes: first.subMeshes,
                    rootNodes: resolvedNodes, open, external
                });
                for (const {delta, staticBoxes, doorBoxes} of external) {
                    insert({
                        name: part.name + '（碰撞代理）', xyz: add(part.xyz, delta), delta,
                        staticBoxes, doorBoxes, open
                    });
                }
            } catch (err) { throw new Error(part.name + ' · ' + err.message); }
        }
        return [...cells.values()];
    }

    // CellPayloadBinaryCodec.writeWorkbenchNode, wire v5. Keep the role on a
    // visible root group and the imported mesh(es) on its child(ren), like the game editor.
    function writeNode(w, part, root, sub = null) {
        const {name, mesh, pose, q, boxes, subMeshes} = part;
        const s = root
            ? (subMeshes ? {...part.s, layer:'auto', opacity:0.6, lamp:'off', intensity:1.6} : part.s)
            : (sub ? {...defaults, layer: sub.layer, opacity: sub.opacity, lamp: sub.lamp, intensity: sub.intensity} : defaults);
        w.utf(root ? (part.id || 'grp_part') : (sub?.id || 'mdl_part'), 192);
        w.utf(name, 1024);
        w.u8(root); w.u8(true); w.u8(false);
        w.f32(...mul(pose.pivot, root ? 1 : -1), 0, root ? 0 : -90*q, 0, 1,1,1, 0,0,0);
        w.utf(root ? '' : (sub?.mesh || mesh), 128); w.utf('', 128); w.utf(root ? '' : 'bbmodel', 64);
        w.u8(ordinal(ROLES, s.role)); w.i32(s.ticks);
        w.i32(root ? pose.frames.length : 0);
        if (root) for (const frame of pose.frames) w.f32(...frame);
        const nodeBoxes = root ? (boxes || (part.box ? [{id:'box_part',name:'碰撞盒',box:part.box}] : [])) : [];
        w.i32(nodeBoxes.length);
        for (const b of nodeBoxes) {
            w.utf(b.id || 'box_part', 192); w.utf(b.name || '碰撞盒', 512); w.f32(...b.box); w.u8(true);
        }
        w.i32(0); // legacy door interaction boxes
        w.u8(s.role === 'door');
        if (s.role === 'door') { w.u8(ordinal(MOTIONS, s.motion)); w.u8(pose.move); w.u8(pose.out); }
        w.u8(ordinal(LAYERS, s.layer)); w.f32(s.opacity);
        w.u8(ordinal(LAMPS, s.lamp)); w.f32(s.intensity);
        w.u8(s.role === 'coupler');
        if (s.role === 'coupler') {
            w.utf(s.profile, 192); w.u8([2,5,3,4][pose.facing]); // Face ordinal
            w.f32(...pose.joint, ...pose.contact, s.reach);
        }
        if (root) {
            const children = subMeshes && subMeshes.length ? subMeshes : (mesh ? [null] : []);
            w.i32(children.length);
            for (const child of children) writeNode(w, part, false, child);
        } else {
            w.i32(0);
        }
    }
    function encodeState(cell) {
        const w = new Writer();
        const proxy = !!cell.delta;
        w.utf(proxy ? 'hexie:model_workbench_collider' : 'hexie:model_workbench', 256);
        const props = {open: String(cell.open)};
        if (!proxy) Object.assign(props, {powered:'false', facing:FACINGS[cell.q], half:cell.s.half});
        w.i32(Object.keys(props).length);
        for (const [k,v] of Object.entries(props)) { w.utf(k,128); w.utf(v,256); }
        w.u8(true);
        if (proxy) {
            w.u8(0x0b); w.u8(true); w.cell(mul(cell.delta, -1));
            const fallback = Array.isArray(cell.boxes) ? cell.boxes : (cell.box ? [cell.box] : []);
            const staticList = Array.isArray(cell.staticBoxes) ? cell.staticBoxes : (cell.door ? [] : fallback);
            const doorList = Array.isArray(cell.doorBoxes) ? cell.doorBoxes : (cell.door ? fallback : []);
            for (const items of [staticList, doorList]) {
                w.i32(items.length);
                for (const b of items) b.forEach(n => w.f64(n));
            }
        } else {
            const nodes = Array.isArray(cell.rootNodes) && cell.rootNodes.length ? cell.rootNodes : [cell];
            w.u8(0x0a); w.i32(5); w.u8(cell.open); w.i32(nodes.length);
            for (const node of nodes) writeNode(w, node, true);
            w.i32(cell.external.length);
            for (const entry of cell.external) w.cell(entry.delta);
        }
        return w.bytes();
    }
    function encodeMap(cells) {
        const palette = new Map(), indices = new Writer();
        indices.i32(cells.length);
        for (const cell of cells) {
            const state = encodeState(cell), key = hash(state);
            if (!palette.has(key)) palette.set(key, {index: palette.size, state});
            indices.cell(cell.xyz);
            indices.i32(palette.get(key).index);
        }
        const w = new Writer();
        w.i32(palette.size);
        for (const entry of palette.values()) w.raw(entry.state);
        w.raw(indices.bytes());
        return w.bytes();
    }
    function archive(parts, assets, {title, author = '', height = 20, created = Date.now()}) {
        check(title.trim(), '请填写装配体名称');
        check(Number.isInteger(height) && height >= 10 && height <= 30, '地板高度需为 10 到 30 的整数');
        const cells = plan(parts, assets);
        const min = [...cells[0].xyz], max = [...min];
        for (const cell of cells) cell.xyz.forEach((n,i) => {
            min[i] = Math.min(min[i], n); max[i] = Math.max(max[i], n);
        });
        const size = sub(max,min).map(v => v+1);
        grid(size, '装配体范围');
        const w = new Writer();
        w.u8(1); w.utf(title.trim(),256); w.utf(author.trim(),128);
        const time = Buffer.alloc(8); time.writeBigInt64BE(BigInt(created)); w.raw(time);
        w.utf('1.2.2-ayane-beta',64); w.i32(height); w.i32(1);
        w.cell(size); w.f64(size[2]/2); w.f64(size[2]/2);
        w.u8(false); w.i32(height);
        const blocks = encodeMap(cells);
        w.raw(blocks);
        w.i32(0); // no standalone bogeys
        // Same summary snapshots as CarriageAssemblyBench. Deployment resolves
        // the precise contact point from the typed workbench root at each pivot.
        const couplers = [];
        for (const cell of cells) {
            if (cell.delta) continue;
            const nodes = Array.isArray(cell.rootNodes) && cell.rootNodes.length ? cell.rootNodes : [cell];
            for (const n of nodes) {
                if (n.s?.role === 'coupler') couplers.push({xyz: cell.xyz, pose: n.pose, s: n.s});
            }
        }
        w.i32(couplers.length);
        for (const {xyz,pose,s} of couplers) {
            w.utf(FACINGS[pose.facing].toUpperCase(),32);
            for (const n of xyz) w.f64(n + 0.5);
            const [x,,z] = rotate(pose.joint, (4-pose.facing)%4);
            w.f64(x); w.f64(z); w.utf('RIGID',64); w.f64(s.reach); w.utf(s.profile,256);
        }
        w.i32(1); w.utf('hexie:custom',128); w.raw(blocks); w.i32(0);
        w.i32(assets.entries.size);
        for (const key of assets.entries.keys()) w.utf(key,64);
        w.i32(0); // links between carriages
        w.i32(assets.entries.size);
        for (const [key,{kind,bytes}] of assets.entries) {
            w.utf(key,64); w.utf(kind,64); w.i32(bytes.length); w.raw(bytes);
        }
        const compressed = gzipSync(w.bytes());
        const frame = new Writer();
        frame.raw(Buffer.from('CRH3')); frame.u8(3); frame.u8(7);
        frame.i32(compressed.length); frame.raw(compressed); frame.i32(crc32(frame.bytes()));
        return {bytes: frame.bytes(), size, proxies: cells.length-parts.length};
    }

    // Blockbench integration. A free project is a carriage, each marked top-level
    // group is a workbench instance. Its native pivot is the actual anchor.
    function cellOf(group) {
        const v = mul(group.origin, 1/16);
        return grid(v.map(n => Math.abs(n-Math.round(n)) < 1e-6 ? Math.round(n) : n), group.name);
    }
    function yawOf(group) {
        const [x,y,z] = group.rotation;
        check(!x && !z && Number.isInteger(y/90), group.name + ' 的外层组只支持水平 90° 旋转，其他角度请旋转内部模型');
        return ((-y/90 % 4) + 4) % 4;
    }
    function read(group) {
        return settings(JSON.parse(group.hexie_part));
    }
    function isPart(el) {
        return el instanceof Group && !!el.hexie_part;
    }
    function parts() {
        return Outliner.root.filter(isPart);
    }
    function topLevel(el) {
        while (el?.parent instanceof Group) el = el.parent;
        return el;
    }
    function selectedRoot() {
        const root = topLevel(Group.first_selected || Outliner.selected[0]);
        return isPart(root) ? root : null;
    }
    function walk(node, visit) {
        visit(node);
        if (node instanceof Group) node.children.forEach(c => walk(c, visit));
    }
    // Each native group is a placed block. The definition key decides which
    // placements share editable content, with one root part and zero or more
    // read-only reused instances (`reused: true`).
    const metaOf = g => JSON.parse(g.hexie_part);
    function definition(g) {
        try { return metaOf(g).definition || g.uuid; } catch { return g.uuid; }
    }
    function labelOf(g) {
        try { return metaOf(g).label || g.name; } catch { return g.name; }
    }
    function family(group) {
        const id = definition(group);
        return parts().filter(g => definition(g) === id);
    }
    function isExplicitReused(g) {
        try { return metaOf(g).reused === true; } catch { return false; }
    }
    function rootOf(group) {
        if (!group) return null;
        const members = family(group);
        return members.find(m => !isExplicitReused(m)) || members[0] || group;
    }
    function isReused(group) {
        if (!group) return false;
        if (isExplicitReused(group)) return true;
        const root = rootOf(group);
        return !!root && root !== group;
    }
    function reusedOf(group) {
        const root = rootOf(group);
        return root ? family(root).filter(m => m !== root) : [];
    }
    function setLocked(group, locked) {
        walk(group, el => {
            if (el !== group) el.locked = locked;
        });
    }
    function syncLocks() {
        for (const g of parts()) {
            if (isReused(g)) setLocked(g, true);
        }
    }
    // 0.1/0.2 examples stored a different coordinate suffix on every group.
    // Collapse visually identical legacy entries only in the list. Linking is
    // explicit and undoable, and an existing definition always wins.
    let legacyRows = new WeakMap();
    function rowIdentity(group, fresh = false) {
        const id = definition(group), fallback = {key:id,name:labelOf(group)};
        let data;
        try { data = metaOf(group); } catch { return fallback; }
        if (data.definition || !group.children.length) return fallback;
        const name = group.name.replace(/[ _]*\(\s*-?\d+\s*,\s*-?\d+\s*,\s*-?\d+\s*\)\s*$/,'').trim();
        if (!name || name === group.name) return fallback;
        const previous = legacyRows.get(group);
        if (!fresh && previous?.name === name && previous.raw === group.hexie_part) return previous;
        function local(node) {
            if (node instanceof Group) {
                return [node.name,sub(node.origin,group.origin),node.rotation,node.export,node.children.map(local)];
            }
            checkModel(node);
            const copy = {...node.getSaveCopy()};
            delete copy.uuid;
            delete copy.locked;
            for (const k of ['origin','from','to']) {
                if (copy[k]) copy[k] = sub(copy[k],group.origin).map(n=>+n.toFixed(6));
            }
            return copy;
        }
        try {
            delete data.open;
            const bytes = Buffer.from(JSON.stringify([name,data,group.children.map(local)]));
            const row = {key:'legacy-'+hash(bytes),name,raw:group.hexie_part,legacy:true};
            legacyRows.set(group,row);
            return row;
        } catch { return fallback; }
    }
    function linkLegacy() {
        const group = activePart();
        check(group,'请选择要关联的零件');
        const row = rowIdentity(group,true);
        const members = parts().filter(g=>rowIdentity(g,true).key===row.key);
        check(row.legacy && members.length>1,'没有找到相同的旧版零件');
        const definition = guid();
        editProperties('关联旧版零件',members,()=>{
            members.forEach((g,i) => {
                write(g,{...read(g),definition,label:row.name,reused:i>0});
                if (i>0) setLocked(g,true);
            });
        });
        Blockbench.showQuickMessage('已关联 '+members.length+' 件「'+row.name+'」（1 根零件 + '+(members.length-1)+' 复用件）· Ctrl+Z 可撤销');
    }
    function write(group, s) {
        group.hexie_part = JSON.stringify(s);
    }
    function identify(group, s = defaults) {
        write(group,{...s, definition:guid(), label:group.name, reused:false});
    }
    function instanceName(group, index) {
        const label = labelOf(group);
        group.name = index ? label + ' · ' + (index+1) : label;
        group.createUniqueName?.();
    }
    function localDelta(delta, group, inverse = false) {
        const q = yawOf(group);
        const result = rotate(delta, inverse ? (4-q)%4 : q);
        if (read(group).half === 'top') result[1] *= -1;
        return result.map(clean);
    }
    function rebase(s, delta) {
        const out = {...s, base:add(s.base || ZERO,delta)};
        // Authored points stay fixed relative to the geometry, including when
        // the instance is rotated or installed upside down.
        for (const k of ['pivot','joint','contact','low','high']) out[k] = sub(s[k],delta);
        if (Array.isArray(s.colliders)) {
            out.colliders = s.colliders.map(c => ({...c, low:sub(c.low,delta), high:sub(c.high,delta)}));
        }
        return settings(out);
    }
    function anchorChanges(source, xyz) {
        grid(xyz,'基准格');
        const delta = localDelta(sub(xyz,cellOf(source)),source,true);
        return family(source).map(group => ({
            group, xyz:add(cellOf(group),localDelta(delta,group)),
            q:yawOf(group), s:rebase(read(group),delta), delta
        }));
    }
    function validateTargets(entries) {
        const moving = new Set(entries.map(e => e.group));
        const occupied = new Map();
        for (const g of parts()) {
            if (!moving.has(g)) occupied.set(cellOf(g).join(','),labelOf(g));
        }
        for (const entry of entries) {
            const key = grid(entry.xyz,'基准格').join(',');
            check(!occupied.has(key),'基准格 ('+key+') 已被「'+occupied.get(key)+'」占用');
            occupied.set(key,entry.group ? labelOf(entry.group) : '新实例');
        }
    }
    function setAnchor(group, xyz) {
        check(!isReused(group),'复用零件不可调整基准，请在下栏选择对应根零件');
        const entries = anchorChanges(group,xyz);
        validateTargets(entries);
        change('调整随心导基准格',entries.map(e=>e.group),() => {
            for (const e of entries) {
                e.group.transferOrigin(mul(e.xyz,16));
                write(e.group,e.s);
                walk(e.group, child => {
                    if (child === e.group || !(child instanceof Group) || !child.hexie_surface) return;
                    const raw = readSubRaw(child);
                    if (raw) child.hexie_surface = JSON.stringify(rebaseSubRaw(raw, e.delta));
                });
            }
            return group;
        });
    }
    function checkPose(g,q,half) {
        const s = read(g);
        check(Number.isInteger(q) && q >= 0 && q <= 3,'朝向无效');
        ordinal(['bottom','top'],half);
        check(s.allowRotate !== false || q === yawOf(g),'此零件已禁止旋转');
        check(s.allowFlip !== false || half === s.half,'此零件已禁止翻转');
    }
    function transform(group, xyz, q, half, open) {
        const s = read(group), offset = sub(mul(xyz,16),group.origin);
        walk(group, el => shift(el,offset));
        group.rotation = [0,-90*q,0];
        if (half !== s.half) flipHeight(group);
        write(group,{...s,half,open:!!open});
    }
    function setPose(group,xyz,q,half,open) {
        validateTargets([{group,xyz}]);
        checkPose(group,q,half);
        change('设置随心导实例',[group],() => {
            transform(group,xyz,q,half,open);
            return group;
        });
    }
    function uniqueTextures(group, textures) {
        const ids = new Map();
        walk(group,node => {
            for (const face of Object.values(node.faces || {})) {
                if (!face.texture) continue;
                const key = face.texture;
                if (!ids.has(key)) {
                    const tex = face.getTexture();
                    check(tex && !tex.error && tex.canvas?.width,'请先加载完整贴图再创建副本');
                    const copy = tex.getSaveCopy(true);
                    for (const k of ['uuid','path','relative_path','group','id']) delete copy[k];
                    copy.name = tex.name.replace(/(\.png)?$/i,'_副本$1');
                    const fresh = new Texture(copy);
                    fresh.convertToInternal(tex.getDataURL());
                    fresh.load().add(false);
                    textures.push(fresh);
                    ids.set(key,fresh.uuid);
                }
                face.texture = ids.get(key);
            }
        });
    }
    function separate(group, textures) {
        const name = labelOf(group)+' 副本';
        identify(group,{...read(group),reused:false});
        group.name = name;
        group.createUniqueName?.();
        write(group,{...read(group),label:group.name,reused:false});
        uniqueTextures(group,textures);
        setLocked(group,false);
    }
    function detach(group) {
        check(isReused(group),'当前已是注册根零件');
        change('使复用实例独立为根零件',[group],(_,textures) => {
            separate(group,textures);
            return group;
        });
    }
    function placeCopies(source,targets,q,half,independent = false) {
        const root = rootOf(source);
        checkPose(root,q,half);
        validateTargets(targets.map(xyz => ({xyz})));
        const id = definition(root), label = labelOf(root);
        const firstIndex = family(root).length;
        const touched = source === root ? [root] : [root,source];
        change(independent ? '创建独立根零件副本' : '放置复用实例',touched,(remember,textures) => {
            let group;
            // Persist the key and root marker even when placing a legacy part.
            write(root,{...read(root),definition:id,label,reused:false});
            for (const [index,xyz] of targets.entries()) {
                group = source.duplicate();
                walk(group,remember);
                write(group,{...read(source),definition:id,label,reused:!independent});
                transform(group,xyz,q,half,read(source).open);
                if (independent) separate(group,textures);
                else {
                    instanceName(group,firstIndex+index);
                    setLocked(group,true);
                }
            }
            return group;
        });
    }
    function editProperties(label,groups,fn) {
        ownEdit = true;
        try {
            Undo.initEdit({groups});
            fn();
            Undo.finishEdit(label);
        } catch (err) {
            Undo.cancelEdit(true);
            throw err;
        } finally { ownEdit = false; }
    }
    function saveDefinition(group, values) {
        check(!isReused(group),'复用零件不可修改共享属性，请在下栏选择对应根零件');
        const name = values.name.trim();
        check(name,'请填写零件名');
        const root = rootOf(group);
        const members = [root,...reusedOf(root)];
        const data = {...values};
        delete data.name;
        const shared = settings({...read(root), ...data, label:name, definition:definition(root)});
        const rename = name !== labelOf(root);
        editProperties('修改共享零件属性',members,() => {
            members.forEach((g,i) => {
                const {half,open} = read(g);
                write(g,{...shared,half,open,reused:g!==root});
                if (rename) instanceName(g,i);
            });
        });
    }
    // Save both sides of linked native edits in the *same* Blockbench history
    // entry. This also handles added/deleted children, UV-only edits and undo.
    function contents(group) {
        function snapshot(el) {
            if (el instanceof Group) return [el.name,el.origin,el.rotation,el.export,el.hexie_surface||'',el.children.map(snapshot)];
            return [el.hexie_surface||'',el.getSaveCopy()];
        }
        return JSON.stringify(group.children.map(snapshot));
    }
    function cloneChildren(source, target) {
        const offset = sub(target.origin,source.origin);
        const lock = isReused(target);
        function copyInto(el,parent) {
            const node = el instanceof Group ? el.getChildlessCopy(false) : new el.constructor(el);
            shift(node,offset);
            node.locked = lock;
            if (el.hexie_surface) node.hexie_surface = el.hexie_surface;
            node.addTo(parent).init();
            if (el instanceof Group) {
                node.createUniqueName?.();
                for (const child of el.children) copyInto(child,node);
            }
        }
        for (const child of source.children) copyInto(child,target);
        if (source.children.length && read(source).half !== read(target).half) flipHeight(target,target.children.slice(-source.children.length));
    }
    function mirrorEdits(pending, aspects) {
        if (!pending.linked.size || !Undo.current_save) return;
        const current = parts();
        const changed = new Map();
        const reverted = new Set();
        for (const [group,before] of pending.linked) {
            if (!current.includes(group) || contents(group) === before) continue;
            if (isReused(group)) { reverted.add(group); continue; }
            const id = definition(group);
            if (!changed.has(id) || group === pending.group) changed.set(id,group);
        }
        if (!changed.size && !reverted.size) return;
        const save = Undo.current_save;
        const targetSet = new Set(current.filter(g => changed.has(definition(g)) && changed.get(definition(g)) !== g));
        for (const g of reverted) {
            const root = rootOf(g);
            if (root && root !== g && current.includes(root)) targetSet.add(g);
        }
        const targets = [...targetSet];
        if (!targets.length) return;
        for (const g of changed.values()) walk(g,checkModel);
        if (!save.outliner) save.outliner = Outliner.toJSON();
        aspects.outliner = true;
        save.groups ||= save._groups || [];
        const old = new Set();
        for (const g of targets) for (const child of g.children) walk(child,n => old.add(n));
        const oldIds = new Set([...old].map(n=>n.uuid));
        for (const n of old) {
            if (n instanceof Group && !save.groups.some(x=>x.uuid===n.uuid)) save.groups.push(n.getChildlessCopy(true));
        }
        save.addElements([...old].filter(n => !(n instanceof Group) && !save.elements?.[n.uuid]));
        const groups = [...(aspects.groups || (aspects.group ? [aspects.group] : aspects._groups || []))];
        delete save._groups;
        aspects.groups = groups.filter(n => !oldIds.has(n.uuid));
        aspects.elements = [...(aspects.elements || [])].filter(n => !oldIds.has(n.uuid));
        // A new linked mesh needs a complete post snapshot even for UV tools.
        delete aspects.uv_only;
        for (const target of targets) {
            const source = changed.get(definition(target)) || rootOf(target);
            const previous = [...target.children];
            try { cloneChildren(source,target); }
            catch (err) {
                for (const node of target.children.slice(previous.length)) node.remove(false);
                throw err;
            }
            for (const child of previous) child.remove(false);
            for (const child of target.children) walk(child,n => {
                (n instanceof Group ? aspects.groups : aspects.elements).push(n);
            });
        }
        Canvas.updateAll();
        if (reverted.size && !changed.size) {
            Blockbench.showQuickMessage('复用零件不可修改，已还原 · 请在下栏编辑对应的根零件', 4500);
        }
    }
    function checkModel(node) {
        check(node instanceof Group || node instanceof Mesh || node instanceof Cube,
            '「' + node.name + '」需要先转换为网格或移出零件');
    }
    function shift(node, offset) {
        node.origin = add(node.origin, offset);
        if (node instanceof Cube) {
            node.from = add(node.from, offset);
            node.to = add(node.to, offset);
        }
    }
    function flipHeight(group, children = group.children) {
        const center = group.origin[1]+8;
        for (const child of children) walk(child, el => {
            if (el instanceof Group) {
                el.rotation[0] *= -1;
                el.rotation[2] *= -1;
            } else {
                const y = el.origin[1];
                el.flip(1, center);
                el.origin[1] = y;
            }
            el.origin[1] = 2*center-el.origin[1];
        });
    }
    let ownEdit = false;
    function change(label, existing, fn) {
        cancelDraft();
        const groups = [], elements = [], textures = [];
        function remember(node) {
            (node instanceof Group ? groups : elements).push(node);
        }
        for (const node of existing) walk(node, remember);
        ownEdit = true;
        try {
            Undo.initEdit({outliner:true, groups, elements, textures, bitmap:true, selection:true});
            const group = fn(remember,textures);
            Canvas.updateAll();
            if (group !== activePart()) focusPart(group);
            Undo.finishEdit(label);
        } catch (err) {
            Undo.cancelEdit(true);
            throw err;
        } finally { ownEdit = false; }
    }
    function guarded(fn) {
        return function(...args) {
            try { return fn.apply(this, args); }
            catch (err) {
                console.error('[HeXie]', err);
                Blockbench.showQuickMessage(err.message || String(err), 6500);
                return false;
            }
        };
    }
    const select = (label, options, value, condition) => ({label, type:'select', options, value, condition});
    const vec = (label, value, condition) => ({label, type:'vector', value:[...value], dimensions:3, condition});
    const num = (label, value, min, max, step, condition) => ({label, type:'number', value, min, max, step, condition});
    const directions = Object.fromEntries(AXES.map(key => [key,key.toUpperCase()]));
    const halves = {bottom:'下半格 · 正装', top:'上半格 · 上下翻转'};
    function ask(id, title, form, submit) {
        new Dialog({id: ID+'_'+id, title, width:540, form, onConfirm:guarded(submit)}).show();
    }
    function worldBoundsOfNodes(nodes) {
        if (!nodes?.length) return null;
        const box = new THREE.Box3(), p = new THREE.Vector3();
        function visit(el) {
            if (!el || el.export === false) return;
            if (el instanceof Group) {
                el.children.forEach(visit);
                return;
            }
            if (el.mesh?.geometry?.attributes?.position) {
                el.mesh.updateWorldMatrix?.(true, false);
                const geo = el.mesh.geometry, pos = geo.attributes.position;
                const count = geo.index ? geo.index.count : pos.count;
                for (let i = 0; i < count; i++) {
                    const k = geo.index ? geo.index.getX(i) : i;
                    p.fromBufferAttribute(pos, k);
                    if (el.mesh.matrixWorld) p.applyMatrix4(el.mesh.matrixWorld);
                    box.expandByPoint(p);
                }
                return;
            }
            if (el instanceof Cube && Array.isArray(el.from) && Array.isArray(el.to)) {
                box.expandByPoint(p.fromArray(el.from));
                box.expandByPoint(p.fromArray(el.to));
            } else if (el instanceof Mesh && el.vertices) {
                const org = el.origin || ZERO;
                for (const v of Object.values(el.vertices)) {
                    if (Array.isArray(v) && v.length === 3) box.expandByPoint(p.fromArray(add(org, v)));
                }
            }
        }
        for (const n of nodes) visit(n);
        if (box.isEmpty()) return null;
        return {min: box.min.toArray(), max: box.max.toArray()};
    }
    function nearestFreeCell(ideal, ignoreGroup = null, validator = null) {
        const used = new Set(parts().filter(g => g !== ignoreGroup).map(g => cellOf(g).join(',')));
        const ok = xyz => {
            if (used.has(xyz.join(','))) return false;
            if (validator) {
                try { validator(xyz); } catch { return false; }
            }
            return true;
        };
        if (ok(ideal)) return [...ideal];
        let best = null, bestDist = Infinity;
        for (let r = 1; r <= 24; r++) {
            for (const dy of [0, 1, -1]) {
                for (let dx = -r; dx <= r; dx++) {
                    for (let dz = -r; dz <= r; dz++) {
                        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
                        const cand = [ideal[0] + dx, ideal[1] + dy, ideal[2] + dz];
                        if (!ok(cand)) continue;
                        const dist = dx*dx + dz*dz + dy*dy * 4;
                        if (dist < bestDist) { bestDist = dist; best = cand; }
                    }
                }
            }
            if (best) return best;
        }
        let z = ideal[2];
        while (!ok([ideal[0], ideal[1], z])) z++;
        return [ideal[0], ideal[1], z];
    }
    function suggestCell(nodes, ignoreGroup = null) {
        const wb = worldBoundsOfNodes(nodes);
        if (wb) {
            const cx = (wb.min[0] + wb.max[0]) / 2;
            const cz = (wb.min[2] + wb.max[2]) / 2;
            const ideal = [Math.round(cx / 16), Math.floor((wb.min[1] + 0.5) / 16), Math.round(cz / 16)];
            if (ideal.every(Number.isFinite)) return nearestFreeCell(ideal, ignoreGroup);
        }
        const first = nodes?.find?.(n => Array.isArray(n?.origin) && n.origin.length === 3);
        if (first) {
            const ideal = first.origin.map(n => Math.round(n / 16));
            if (ideal.every(Number.isFinite)) return nearestFreeCell(ideal, ignoreGroup);
        }
        return nextCell(ignoreGroup);
    }
    function nextCell(ignoreGroup = null) {
        const sel = typeof Outliner !== 'undefined' ? [...(Group.multi_selected || []), ...(Outliner.selected || [])] : [];
        if (sel.length) {
            const wb = worldBoundsOfNodes(sel);
            if (wb) {
                const ideal = [Math.round((wb.min[0] + wb.max[0]) / 32), Math.floor((wb.min[1] + 0.5) / 16), Math.round((wb.min[2] + wb.max[2]) / 32)];
                if (ideal.every(Number.isFinite)) return nearestFreeCell(ideal, ignoreGroup);
            }
        }
        const cur = typeof activePart === 'function' ? activePart() : null;
        if (cur && cur !== ignoreGroup) {
            return nearestFreeCell(cellOf(cur), ignoreGroup);
        }
        const target = typeof Preview !== 'undefined' ? Preview.selected?.controls?.target : null;
        if (target && Number.isFinite(target.x) && Number.isFinite(target.y) && Number.isFinite(target.z)) {
            return nearestFreeCell([Math.round(target.x / 16), Math.floor((target.y + 0.5) / 16), Math.round(target.z / 16)], ignoreGroup);
        }
        return nearestFreeCell([0, 0, 0], ignoreGroup);
    }
    function snapAnchorToModel(root) {
        check(root && isPart(root) && !isReused(root), '请先选择一个注册根零件');
        const wb = worldBoundsOfNodes(root.children);
        check(wb, '该零件暂无模型几何，无法吸附基准方块');
        const ideal = [Math.round((wb.min[0] + wb.max[0]) / 32), Math.floor((wb.min[1] + 0.5) / 16), Math.round((wb.min[2] + wb.max[2]) / 32)];
        const target = nearestFreeCell(ideal, root, cand => validateTargets(anchorChanges(root, cand)));
        if (target.join(',') === cellOf(root).join(',')) {
            Blockbench.showQuickMessage('基准方块已在模型最近的空闲格');
            return;
        }
        setAnchor(root, target);
        Blockbench.showQuickMessage('基准方块已吸附到模型附近 (' + target.join(', ') + ')');
    }
    function resetAnchorToInitial(root) {
        check(root && isPart(root) && !isReused(root), '请先选择一个注册根零件');
        const target = sub(cellOf(root), localDelta(read(root).base || ZERO, root));
        if (target.join(',') === cellOf(root).join(',')) {
            Blockbench.showQuickMessage('基准方块已处于初始位置');
            return;
        }
        setAnchor(root, target);
    }
    function computeHingeNearModel(root, s, target = root) {
        const b = visualBoundsFor(root, target);
        if (!b) return null;
        const lo = s.half === 'top' ? [b.min[0], 1 - b.max[1], b.min[2]] : b.min;
        const hi = s.half === 'top' ? [b.max[0], 1 - b.min[1], b.max[2]] : b.max;
        const cx = (lo[0] + hi[0]) / 2, cz = (lo[2] + hi[2]) / 2;
        const axisIdx = ordinal(AXES, s.direction) >> 1;
        let hx = cx, hz = cz;
        if (axisIdx === 1) {
            if ((hi[0] - lo[0]) >= (hi[2] - lo[2])) hx = lo[0];
            else hz = lo[2];
        }
        return [clean(+hx.toFixed(4)), clean(+lo[1].toFixed(4)), clean(+hz.toFixed(4))];
    }
    function computeCouplerNearModel(root, s, target = root) {
        const b = visualBoundsFor(root, target);
        if (!b) return null;
        const lo = s.half === 'top' ? [b.min[0], 1 - b.max[1], b.min[2]] : b.min;
        const hi = s.half === 'top' ? [b.max[0], 1 - b.min[1], b.max[2]] : b.max;
        const cx = (lo[0] + hi[0]) / 2, cy = (lo[1] + hi[1]) / 2, cz = (lo[2] + hi[2]) / 2;
        let j, c;
        if (Math.abs(cz) >= Math.abs(cx)) {
            if (cz <= 0) { j = [cx, cy, hi[2]]; c = [cx, cy, hi[2] - lo[2] < 0.1 ? hi[2] - 0.5 : lo[2]]; }
            else { j = [cx, cy, lo[2]]; c = [cx, cy, hi[2] - lo[2] < 0.1 ? lo[2] + 0.5 : hi[2]]; }
        } else {
            if (cx >= 0) { j = [lo[0], cy, cz]; c = [hi[0] - lo[0] < 0.1 ? lo[0] + 0.5 : hi[0], cy, cz]; }
            else { j = [hi[0], cy, cz]; c = [hi[0] - lo[0] < 0.1 ? hi[0] - 0.5 : lo[0], cy, cz]; }
        }
        return {joint: j.map(n => clean(+n.toFixed(4))), contact: c.map(n => clean(+n.toFixed(4)))};
    }
    function checkFree(targets, ignore) {
        const used = new Set(parts().filter(g => g !== ignore).map(g => cellOf(g).join(',')));
        for (const xyz of targets) {
            const key = grid(xyz, '基准格').join(',');
            check(!used.has(key), '基准格 (' + key + ') 已占用');
            used.add(key);
        }
    }
    function newPart() {
        ask('blank','新建随心导零件',{
            name:{label:'零件名',type:'text',value:'零件 '+(parts().length+1)},
            xyz:vec('基准格 XYZ',nextCell())
        }, ({name,xyz}) => {
            check(name.trim(),'请填写零件名');
            checkFree([xyz]);
            setLeftTab('hexie');
            change('新建随心导零件',[],remember => {
                view().mode = 'edit';
                const group = new Group({name:name.trim(),origin:mul(xyz,16)}).init();
                identify(group);
                remember(group);
                return group;
            });
        });
    }
    // The panel lives in the left sidebar with a top tab bar switching between
    // Blockbench's native UV/Texture panels and HeXie's split outliners.
    // Right native Outliner, Project.outliner, Project.textures and Three.js stay intact.
    const views = new WeakMap();
    let partPanel, partStyle, reusedHideStyle, leftNav, leftBarEl, leftTab = 'hexie';
    let inspectorPanel, rightDock;
    let displayedProject, isolatedTextures = false, editing, changingView = false;
    const inWorkspace = () => !!Project && Format.id === 'free' && (Modes.edit || Modes.paint);
    function view() {
        if (!views.has(Project)) {
            views.set(Project,{
                id:undefined, mode:'edit', allTextures:false,
                unselectedOpacity:1, showGrid:false, showColliders:false, previewSurface:false,
                carriagePreview:false,
                onlyActiveRootReused:false, dockCollapsed:false, dockWidth:228,
                subKind:'', subId:'', subTargetId:'', kfIndex:-1, doorProgress:0, doorPlaying:false,
                clipboard:null
            });
        }
        return views.get(Project);
    }
    function activePart() {
        if (!inWorkspace()) return null;
        const id = view().id;
        return id && Outliner.root.find(g => g.uuid === id && isPart(g)) || null;
    }
    function clearSubSelection() {
        const st = view();
        st.subKind = '';
        st.subId = '';
        st.subTargetId = '';
        st.kfIndex = -1;
    }
    function resolveTargetGroup(root, targetId = view().subTargetId) {
        if (!root) return null;
        if (targetId && targetId !== root.uuid) {
            const node = findNodeById(targetId);
            if (node instanceof Group && node !== root && topLevel(node) === root) return node;
        }
        return root;
    }
    function readTargetSettings(root, target = root) {
        if (!target || target === root) return read(root);
        return readSubSpec(target, root, read(root));
    }
    function visualBoundsFor(root, target = root) {
        if (!target || target === root) return visualBounds(root);
        return collectSubsetBounds(root, [target]);
    }
    function buildSubPatchFromSettings(next, prevRaw = {}) {
        const out = {};
        for (const k of ['layer','opacity','lamp','intensity']) {
            if (prevRaw[k] !== undefined) out[k] = prevRaw[k];
        }
        if (next.role === 'door') {
            out.role = 'door';
            out.motion = next.motion;
            out.direction = next.direction;
            out.outward = next.outward;
            out.travel = next.travel;
            out.angle = next.angle;
            out.ticks = next.ticks;
            out.pivot = [...next.pivot];
            out.keyframes = activeKeyframes(next).map(f => [...f]);
        } else if (next.role === 'coupler') {
            out.role = 'coupler';
            out.profile = next.profile;
            out.joint = [...next.joint];
            out.contact = [...next.contact];
            out.reach = next.reach;
        }
        if (Array.isArray(next.colliders) && next.colliders.length) {
            out.collision = 'custom';
            out.colliders = next.colliders.map(c => ({...c, low:[...c.low], high:[...c.high]}));
        }
        return out;
    }
    function syncTargetSettings(root, target, label, mutate) {
        if (!target || target === root) return syncRootSettings(root, label, mutate);
        check(root && isPart(root) && !isReused(root), '复用零件不可修改子目录属性，请编辑对应根零件');
        check(target instanceof Group && target !== root && topLevel(target) === root, '未找到对应的子目录');
        const prevRaw = readSubRaw(target) || {};
        const current = readSubSpec(target, root, read(root));
        const updated = settings(mutate(JSON.parse(JSON.stringify(current)), target));
        const patch = buildSubPatchFromSettings(updated, prevRaw);
        const nextJson = Object.keys(patch).length ? JSON.stringify(patch) : '';
        const siblings = reusedOf(root);
        const st = view();
        const savedSub = {subKind:st.subKind, subId:st.subId, subTargetId:st.subTargetId, kfIndex:st.kfIndex};
        change(label, [root, ...siblings, target], remember => {
            target.hexie_surface = nextJson;
            for (const sib of siblings) {
                const previous = [...sib.children];
                cloneChildren(root, sib);
                for (const old of previous) old.remove(false);
                for (const c of sib.children) walk(c, remember);
            }
            return root;
        });
        st.subKind = savedSub.subKind;
        st.subId = savedSub.subId;
        st.subTargetId = savedSub.subTargetId;
        st.kfIndex = savedSub.kfIndex;
        return updated;
    }
    function syncRootSettings(root, label, mutate) {
        check(root && isPart(root) && !isReused(root), '复用零件不可修改共享属性，请编辑对应根零件');
        const members = [root, ...reusedOf(root)];
        const current = read(root);
        const updated = settings(mutate(JSON.parse(JSON.stringify(current)), root));
        const rename = updated.label && updated.label !== labelOf(root);
        editProperties(label, members, () => {
            members.forEach((g, i) => {
                const {half, open} = read(g);
                write(g, {...updated, half, open, definition:definition(root), label:updated.label || labelOf(root), reused:g !== root});
                if (rename) instanceName(g, i);
            });
        });
        return updated;
    }
    function materializeColliders(group, s, target = group) {
        if (target && target !== group) {
            return Array.isArray(s.colliders) ? s.colliders.map(c => ({...c, low:[...c.low], high:[...c.high]})) : [];
        }
        if (Array.isArray(s.colliders)) return s.colliders.map(c => ({...c, low:[...c.low], high:[...c.high]}));
        if (s.collision === 'none') return [];
        if (s.collision === 'cell') return [{id:shortId('cb_'), name:'基准格碰撞箱', low:[0,0,0], high:[1,1,1], enabled:true}];
        if (s.collision === 'custom') return [{id:shortId('cb_'), name:'碰撞箱_1', low:[...s.low], high:[...s.high], enabled:true}];
        const b = visualBounds(group);
        if (!b) return [{id:shortId('cb_'), name:'碰撞箱_1', low:[0,0,0], high:[1,1,1], enabled:true}];
        const raw = collisionBox({s:{...s, colliders:null, collision:'bounds'}, q:0, min:b.min, max:b.max});
        const local = s.half === 'top' ? transformBox(raw, ([x,y,z]) => [x,1-y,z]) : raw;
        return [{id:shortId('cb_'), name:'外框碰撞箱', low:local.slice(0,3), high:local.slice(3), enabled:true}];
    }
    function displayColliders(group, s, target = group) {
        if (target && target !== group) return Array.isArray(s.colliders) ? s.colliders : [];
        if (Array.isArray(s.colliders)) return s.colliders;
        if (s.collision === 'none') return [];
        if (s.collision === 'cell') return [{id:'legacy_cell', name:'基准格碰撞箱', low:[0,0,0], high:[1,1,1], enabled:true, legacy:true}];
        if (s.collision === 'custom') return [{id:'legacy_custom', name:'碰撞箱_1', low:[...s.low], high:[...s.high], enabled:true, legacy:true}];
        return [{id:'legacy_bounds', name:'自动贴合外框', low:[0,0,0], high:[1,1,1], enabled:true, legacy:true}];
    }
    function localBoundsInPartFrame(group, targets = null) {
        const b = targets?.length ? collectSubsetBounds(group, targets) : visualBounds(group);
        if (!b) return null;
        const s = read(group);
        const raw = collisionBox({s:{...s, colliders:null, collision:'bounds'}, q:0, min:b.min, max:b.max});
        return s.half === 'top' ? transformBox(raw, ([x,y,z]) => [x,1-y,z]) : raw;
    }
    function addColliderToRoot(root, autoFit = false, targets = null, target = root) {
        check(root && isPart(root) && !isReused(root), '请先在下栏选择一个注册根零件');
        const tgt = target && target !== root ? target : root;
        const isSub = tgt !== root;
        const cur = readTargetSettings(root, tgt);
        const list = materializeColliders(root, cur, tgt);
        check(list.length < MAX_COLLIDERS, '单件碰撞箱已达 ' + MAX_COLLIDERS + ' 个上限');
        let low = [0, 0, 0], high = [1, 1, 1];
        let name = '碰撞箱_' + (list.length + 1);
        const selectedInside = targets || (isSub ? [tgt] : pruneTopNodes([...(Group.multi_selected || []), ...(Outliner.selected || [])])
            .filter(n => n !== root && topLevel(n) === root));
        const fit = localBoundsInPartFrame(root, selectedInside.length ? selectedInside : null);
        if (autoFit && fit) {
            low = fit.slice(0, 3);
            high = fit.slice(3);
            name = (selectedInside.length === 1 && selectedInside[0].name ? selectedInside[0].name : (isSub ? tgt.name : labelOf(root))) + '_碰撞箱';
        } else if (fit) {
            // Spawn 1x1x1 collider right at the model's real bottom-center instead of world origin.
            const snap16 = v => clean(+(Math.round(v * 16) / 16).toFixed(6));
            const cx = (fit[0] + fit[3]) / 2, cz = (fit[2] + fit[5]) / 2;
            const lx = clamp(snap16(cx - 0.5), -12, 12);
            const ly = clamp(snap16(fit[1]), -12, 12);
            const lz = clamp(snap16(cz - 0.5), -12, 12);
            low = [lx, ly, lz];
            high = [clean(+(lx + 1).toFixed(6)), clean(+(ly + 1).toFixed(6)), clean(+(lz + 1).toFixed(6))];
        }
        const created = normalizeCollider({id:shortId('cb_'), name, low, high, enabled:true}, list.length);
        list.push(created);
        syncTargetSettings(root, tgt, autoFit ? '自动贴合生成碰撞箱' : '添加碰撞箱', s => ({...s, collision:'custom', colliders:list}));
        selectSubItem(root, 'collider', created.id, -1, isSub ? tgt.uuid : '');
        const vm = partPanel?.inside_vue;
        if (vm) vm.$set ? vm.$set(vm.expanded, root.uuid, true) : (vm.expanded[root.uuid] = true);
        Blockbench.showQuickMessage(autoFit ? '已按包围盒自动生成碰撞箱' : '已在模型附近生成 1×1 碰撞箱（可用 3D 箭头与面心调整）');
    }
    function fitColliderFromSelection(root, boxId = null, target = root) {
        check(root && isPart(root) && !isReused(root), '请先选择一个注册根零件');
        const tgt = target && target !== root ? target : root;
        const isSub = tgt !== root;
        const inside = isSub ? [tgt] : pruneTopNodes([...Group.multi_selected, ...Outliner.selected])
            .filter(n => n !== root && topLevel(n) === root);
        if (!boxId) return addColliderToRoot(root, true, inside.length ? inside : null, tgt);
        const fit = localBoundsInPartFrame(root, inside.length ? inside : null);
        check(fit, '模型没有可贴合的可见面');
        updateCollider(root, boxId, c => ({...c, low:fit.slice(0,3), high:fit.slice(3)}), '重新贴合碰撞箱', tgt);
        Blockbench.showQuickMessage('已重新贴合碰撞箱');
    }
    function updateCollider(root, boxId, fn, label = '修改碰撞箱', target = root) {
        const tgt = target && target !== root ? target : root;
        const isSub = tgt !== root;
        const wasSelected = view().subKind === 'collider' && view().subId === boxId
            && (view().subTargetId || '') === (isSub ? tgt.uuid : '');
        let resultingId = boxId;
        syncTargetSettings(root, tgt, label, s => {
            const list = materializeColliders(root, s, tgt);
            const idx = boxId.startsWith('legacy_') ? 0 : list.findIndex(c => c.id === boxId);
            check(idx >= 0, '未找到对应碰撞箱');
            const next = fn({...list[idx], low:[...list[idx].low], high:[...list[idx].high]});
            if (next === null) {
                list.splice(idx, 1);
                resultingId = '';
            } else {
                list[idx] = normalizeCollider(next, idx);
                resultingId = list[idx].id;
            }
            return {...s, collision:list.length ? 'custom' : 'none', colliders:list};
        });
        if (wasSelected) {
            if (resultingId) {
                view().subKind = 'collider';
                view().subId = resultingId;
                view().subTargetId = isSub ? tgt.uuid : '';
            } else if (isSub) {
                view().subKind = 'child';
                view().subId = tgt.uuid;
                view().subTargetId = tgt.uuid;
            } else {
                clearSubSelection();
            }
            refreshParts();
        }
        return resultingId;
    }
    function toggleColliderEnabled(root, boxId, target = root) {
        updateCollider(root, boxId, c => ({...c, enabled: !c.enabled}), '切换碰撞箱启用', target);
    }
    function duplicateCollider(root, boxId, target = root) {
        const tgt = target && target !== root ? target : root;
        const isSub = tgt !== root;
        let copyId = '';
        syncTargetSettings(root, tgt, '复制碰撞箱', s => {
            const list = materializeColliders(root, s, tgt);
            check(list.length < MAX_COLLIDERS, '单件碰撞箱已达 ' + MAX_COLLIDERS + ' 个上限');
            const idx = boxId.startsWith('legacy_') ? 0 : list.findIndex(c => c.id === boxId);
            check(idx >= 0, '未找到对应碰撞箱');
            const src = list[idx];
            copyId = shortId('cb_');
            list.splice(idx + 1, 0, normalizeCollider({...src, id:copyId, name:src.name + ' 副本'}, idx + 1));
            return {...s, collision:'custom', colliders:list};
        });
        if (copyId) selectSubItem(root, 'collider', copyId, -1, isSub ? tgt.uuid : '');
    }
    function deleteCollider(root, boxId, target = root) {
        const tgt = target && target !== root ? target : root;
        const isSub = tgt !== root;
        updateCollider(root, boxId, () => null, '删除碰撞箱', tgt);
        if (view().subKind === 'collider' && view().subId === boxId) {
            if (isSub) { view().subKind = 'child'; view().subId = tgt.uuid; view().subTargetId = tgt.uuid; }
            else clearSubSelection();
        }
        refreshParts();
    }
    function moveColliderToRoot(fromRootId, boxId, toRootId) {
        if (fromRootId === toRootId) return;
        const src = parts().find(g => g.uuid === fromRootId && !isReused(g));
        const dst = parts().find(g => g.uuid === toRootId && !isReused(g));
        check(src && dst, '只能将碰撞箱移动到下栏的注册根零件');
        const srcList = materializeColliders(src, read(src));
        const idx = boxId.startsWith('legacy_') ? 0 : srcList.findIndex(c => c.id === boxId);
        check(idx >= 0, '未找到要移动的碰撞箱');
        const dstList = materializeColliders(dst, read(dst));
        check(dstList.length < MAX_COLLIDERS, '目标根零件碰撞箱数量已达上限');
        const moved = {...srcList[idx]};
        srcList.splice(idx, 1);
        dstList.push(moved);
        const members = [...family(src), ...family(dst)];
        editProperties('移动碰撞箱到「' + labelOf(dst) + '」', members, () => {
            const srcS = settings({...read(src), collision:srcList.length ? 'custom' : 'none', colliders:srcList});
            const dstS = settings({...read(dst), collision:'custom', colliders:dstList});
            family(src).forEach(g => {
                const {half, open} = read(g);
                write(g, {...srcS, half, open, definition:definition(src), label:labelOf(src), reused:g !== src});
            });
            family(dst).forEach(g => {
                const {half, open} = read(g);
                write(g, {...dstS, half, open, definition:definition(dst), label:labelOf(dst), reused:g !== dst});
            });
        });
        const vm = partPanel?.inside_vue;
        if (vm) vm.$set ? vm.$set(vm.expanded, dst.uuid, true) : (vm.expanded[dst.uuid] = true);
        selectSubItem(dst, 'collider', moved.id);
        Blockbench.showQuickMessage('已将碰撞箱移动到「' + labelOf(dst) + '」');
    }
    function setChildSurface(root, node, patch, clear = false) {
        check(root && isPart(root) && !isReused(root), '复用零件不可修改子部件外观');
        check(node && node !== root && topLevel(node) === root, '未找到对应的子部件');
        const siblings = reusedOf(root);
        const existingRaw = readSubRaw(node) || {};
        let nextObj;
        if (clear) {
            nextObj = {...existingRaw};
            delete nextObj.layer;
            delete nextObj.opacity;
            delete nextObj.lamp;
            delete nextObj.intensity;
        } else {
            nextObj = {...existingRaw, ...patch};
        }
        const nextJson = Object.keys(nextObj).length ? JSON.stringify(nextObj) : '';
        if ((node.hexie_surface || '') === nextJson) return;
        const label = clear ? '恢复子部件继承外观' : '修改子部件外观';
        const existing = [root, ...siblings, node];
        change(label, existing, remember => {
            node.hexie_surface = nextJson;
            for (const target of siblings) {
                const previous = [...target.children];
                cloneChildren(root, target);
                for (const old of previous) old.remove(false);
                for (const c of target.children) walk(c, remember);
            }
            return root;
        });
        view().subKind = 'child';
        view().subId = node.uuid;
        view().subTargetId = node instanceof Group ? node.uuid : '';
        refreshParts();
    }
    function setPartRole(root, nextRole, target = root) {
        const tgt = target && target !== root ? target : root;
        const isSub = tgt !== root;
        const cur = readTargetSettings(root, tgt);
        if (cur.role === nextRole) return;
        syncTargetSettings(root, tgt, isSub ? '切换子目录类型' : '切换零件类型', s => {
            s.role = nextRole;
            if (nextRole === 'door') {
                s.keyframes = activeKeyframes(s);
                if (s.motion === 'folding') {
                    const snap = computeHingeNearModel(root, s, tgt);
                    if (snap) s.pivot = snap;
                }
            } else if (nextRole === 'coupler') {
                const isDef = JSON.stringify(s.joint) === JSON.stringify(defaults.joint)
                    && JSON.stringify(s.contact) === JSON.stringify(defaults.contact);
                if (isDef) {
                    const snap = computeCouplerNearModel(root, s, tgt);
                    if (snap) { s.joint = snap.joint; s.contact = snap.contact; }
                }
            }
            return s;
        });
        const st = view();
        const resetToOwner = () => {
            if (isSub) { st.subKind = 'child'; st.subId = tgt.uuid; st.subTargetId = tgt.uuid; st.kfIndex = -1; }
            else clearSubSelection();
        };
        if (nextRole !== 'door' && (st.subKind === 'hinge' || st.subKind === 'keyframe')) resetToOwner();
        if (nextRole !== 'coupler' && (st.subKind === 'coupler_pivot' || st.subKind === 'coupler_contact')) resetToOwner();
        const vm = partPanel?.inside_vue;
        if (vm && nextRole !== 'static') vm.$set ? vm.$set(vm.expanded, root.uuid, true) : (vm.expanded[root.uuid] = true);
        if (nextRole === 'coupler') Blockbench.showQuickMessage('已切换为车钩（已自动定位车钩轴与接触面）');
        refreshParts();
    }
    function setDoorPresetProp(root, patch, target = root) {
        const tgt = target && target !== root ? target : root;
        const isSub = tgt !== root;
        syncTargetSettings(root, tgt, '修改车门预设', s => {
            const oldFrames = activeKeyframes(s);
            const travel = extractTravel(s, oldFrames);
            const angle = extractAngle(s, oldFrames);
            const start = oldFrames[0];
            const prevMotion = s.motion;
            Object.assign(s, patch);
            if (patch.motion && patch.motion !== prevMotion) {
                if (patch.motion === 'folding' && s.direction[1] !== 'y') s.direction = '+y';
                else if (prevMotion === 'folding' && s.direction[1] === 'y') { s.direction = '+x'; s.outward = '-z'; }
            }
            if (s.motion === 'plug' && s.outward[1] === s.direction[1]) {
                if (patch.outward) s.direction = s.outward[1] === 'x' ? '+z' : '+x';
                else s.outward = s.direction[1] === 'z' ? '+x' : '-z';
            }
            s.travel = travel;
            s.angle = angle;
            s.keyframes = buildPresetFrames(s, start);
            if (s.motion === 'folding' && prevMotion !== 'folding') {
                const b = visualBoundsFor(root, tgt);
                if (b) {
                    const lo = s.half === 'top' ? [b.min[0], 1 - b.max[1], b.min[2]] : b.min;
                    const hi = s.half === 'top' ? [b.max[0], 1 - b.min[1], b.max[2]] : b.max;
                    const p = s.pivot;
                    const atOrigin = p[0]*p[0] + p[1]*p[1] + p[2]*p[2] < 1e-8;
                    const outside = p[0] < lo[0]-0.5 || p[0] > hi[0]+0.5 || p[1] < lo[1]-0.5 || p[1] > hi[1]+0.5 || p[2] < lo[2]-0.5 || p[2] > hi[2]+0.5;
                    if (atOrigin || outside) {
                        const snap = computeHingeNearModel(root, s, tgt);
                        if (snap) s.pivot = snap;
                    }
                }
            }
            return s;
        });
        const updated = readTargetSettings(root, tgt);
        if (updated.motion !== 'folding' && view().subKind === 'hinge') {
            if (isSub) { view().subKind = 'child'; view().subId = tgt.uuid; view().subTargetId = tgt.uuid; }
            else clearSubSelection();
        }
        if (view().subKind === 'keyframe' && view().kfIndex >= activeKeyframes(updated).length) {
            view().kfIndex = activeKeyframes(updated).length - 1;
        }
        if (updated.motion === 'folding') {
            const vm = partPanel?.inside_vue;
            if (vm) vm.$set ? vm.$set(vm.expanded, root.uuid, true) : (vm.expanded[root.uuid] = true);
        }
        refreshParts();
    }
    function addDoorKeyframeToRoot(root, target = root) {
        const tgt = target && target !== root ? target : root;
        const isSub = tgt !== root;
        let newIdx = -1;
        syncTargetSettings(root, tgt, '添加车门关键帧', s => {
            const list = activeKeyframes(s).map(f => [...f]);
            check(list.length < MAX_KEYFRAMES, '每扇车门最多 ' + MAX_KEYFRAMES + ' 个关键帧');
            let t = view().doorProgress;
            if (list.some(f => Math.abs(f[0] - t) < 0.02)) {
                t = Math.min(0.95, Math.max(0.05, t + 0.25));
                if (t >= 0.95) t = 0.5;
            }
            const sampled = sampleDoor(list, t);
            sampled[0] = clean(+t.toFixed(4));
            list.push(sampled);
            const sorted = sortKeyframes(list);
            newIdx = sorted.indexOf(sampled);
            s.keyframes = sorted;
            return s;
        });
        if (newIdx >= 0) selectSubItem(root, 'keyframe', '', newIdx, isSub ? tgt.uuid : '');
    }
    function deleteDoorKeyframeFromRoot(root, idx, target = root) {
        const tgt = target && target !== root ? target : root;
        let nextLen = 2;
        syncTargetSettings(root, tgt, '删除车门关键帧', s => {
            const list = activeKeyframes(s).map(f => [...f]);
            check(list.length > 2, '车门至少需要保留 2 个关键帧');
            const targetIdx = idx >= 0 && idx < list.length ? idx : list.length - 1;
            list.splice(targetIdx, 1);
            nextLen = list.length;
            s.keyframes = list;
            s.travel = extractTravel(s, list);
            s.angle = extractAngle(s, list);
            return s;
        });
        if (view().subKind === 'keyframe') {
            view().kfIndex = Math.min(view().kfIndex, nextLen - 1);
        }
        refreshParts();
    }
    function updateDoorKeyframe(root, idx, nextFrame, label = '编辑车门关键帧', target = root) {
        const tgt = target && target !== root ? target : root;
        let targetIdx = idx;
        syncTargetSettings(root, tgt, label, s => {
            const list = activeKeyframes(s).map(f => [...f]);
            check(idx >= 0 && idx < list.length, '关键帧索引无效');
            const cleanFrame = normalizeKeyframe(nextFrame);
            list[idx] = cleanFrame;
            if (idx === 0 && list.length === 3 && s.motion === 'plug') {
                const out = axisVec(s.outward);
                list[1] = [
                    list[1][0],
                    clean(cleanFrame[1] + out[0] / 16),
                    clean(cleanFrame[2] + out[1] / 16),
                    clean(cleanFrame[3] + out[2] / 16),
                    cleanFrame[4], cleanFrame[5], cleanFrame[6]
                ];
            }
            const sorted = sortKeyframes(list);
            targetIdx = sorted.indexOf(cleanFrame);
            s.keyframes = sorted;
            s.travel = extractTravel(s, sorted);
            s.angle = extractAngle(s, sorted);
            return s;
        });
        if (view().subKind === 'keyframe') {
            view().kfIndex = targetIdx;
            view().doorProgress = activeKeyframes(readTargetSettings(root, tgt))[targetIdx][0];
        }
        refreshParts();
    }
    function selectSubItem(group, kind, subId = '', kfIndex = -1, targetId = '') {
        if (!group || !Modes.edit) return;
        const root = rootOf(group);
        if (isReused(group)) { focusPart(group); return; }
        const st = view();
        if (activePart() !== root) focusPart(root);
        let resolvedTargetId = targetId || '';
        if (!resolvedTargetId && kind === 'child') {
            const cn = findNodeById(subId);
            if (cn instanceof Group && cn !== root && topLevel(cn) === root) resolvedTargetId = cn.uuid;
        }
        const prevTargetId = st.subTargetId || '';
        st.mode = 'edit';
        st.subKind = kind || '';
        st.subId = subId || '';
        st.subTargetId = resolvedTargetId;
        st.kfIndex = kind === 'keyframe' ? kfIndex : -1;
        if (prevTargetId !== resolvedTargetId) {
            st.doorPlaying = false;
            st.doorProgress = 0;
        }
        if (kind === 'child') {
            const node = findNodeById(subId);
            if (node && typeof node.select === 'function') {
                changingView = true;
                try {
                    unselectAllElements();
                    node.select();
                    updateSelection();
                } finally { changingView = false; }
            }
        } else if (kind) {
            // Clear native selection so Blockbench's native gizmo never fights HeXie's 3D gizmo.
            changingView = true;
            try {
                unselectAllElements();
                updateSelection();
            } finally { changingView = false; }
            if (kind === 'keyframe') {
                st.doorPlaying = false;
                const tgt = resolveTargetGroup(root, resolvedTargetId);
                const frames = activeKeyframes(readTargetSettings(root, tgt));
                if (kfIndex >= 0 && kfIndex < frames.length) st.doorProgress = frames[kfIndex][0];
            } else if (kind === 'hinge') {
                st.doorPlaying = false;
                st.doorProgress = 0;
            }
        }
        st.dockCollapsed = false;
        refreshParts();
        setRightTab('hexie');
    }
    function renameRootInline(root, nextName) {
        const cleanName = String(nextName || '').trim();
        if (!cleanName || cleanName === labelOf(root)) return;
        saveDefinition(root, {...read(root), name: cleanName});
    }
    function renameColliderInline(root, boxId, nextName, target = root) {
        const cleanName = String(nextName || '').trim();
        if (!cleanName) return;
        updateCollider(root, boxId, c => ({...c, name: cleanName}), '重命名碰撞箱', target);
    }
    function getLeftBar() {
        if (typeof document === 'undefined') return null;
        return document.getElementById('left_bar')
            || Panels.uv?.node?.closest?.('.sidebar')
            || Panels.textures?.node?.closest?.('.sidebar')
            || null;
    }
    function setLeftTab(tab) {
        leftTab = tab === 'native' ? 'native' : 'hexie';
        syncLeftSidebar();
    }
    function syncLeftSidebar() {
        const bar = getLeftBar();
        if (leftBarEl && leftBarEl !== bar) {
            leftBarEl.classList.remove('hx-left-native','hx-left-hexie');
        }
        leftBarEl = bar;
        const active = inWorkspace();
        if (leftNav) {
            leftNav.visible = active;
            leftNav.tab = leftTab;
        }
        if (!bar) return;
        if (!active) {
            const had = bar.classList.contains('hx-left-native') || bar.classList.contains('hx-left-hexie');
            bar.classList.remove('hx-left-native','hx-left-hexie');
            if (had && typeof updateInterfacePanels === 'function') updateInterfacePanels();
            return;
        }
        if (leftNav && bar.firstElementChild !== leftNav.$el) bar.prepend(leftNav.$el);
        let migrated = false;
        if (partPanel && (partPanel.slot !== 'left_bar' || partPanel.position_data?.slot !== 'left_bar')) {
            if (typeof partPanel.moveTo === 'function') partPanel.moveTo('left_bar');
            if (partPanel.position_data) {
                partPanel.position_data.slot = 'left_bar';
                partPanel.position_data.fixed_height = false;
            }
            migrated = true;
        }
        const wantHexie = leftTab === 'hexie';
        if (wantHexie && partPanel?.position_data?.folded) {
            partPanel.position_data.folded = false;
            partPanel.node?.closest?.('.panel_container')?.classList.remove('folded');
            migrated = true;
        }
        const prev = bar.classList.contains('hx-left-hexie') ? 'hexie'
            : bar.classList.contains('hx-left-native') ? 'native' : '';
        const next = wantHexie ? 'hexie' : 'native';
        if (prev !== next || migrated) {
            bar.classList.toggle('hx-left-hexie',wantHexie);
            bar.classList.toggle('hx-left-native',!wantHexie);
            if (typeof updateInterfacePanels === 'function') updateInterfacePanels();
        }
    }
    function installLeftNav() {
        if (typeof document === 'undefined' || leftNav) return;
        leftNav = new Vue({
            data:{visible:false,tab:leftTab,reusedCount:0,rootCount:0},
            methods:{
                choose(tab) { setLeftTab(tab); }
            },
            template:`<div class="hx-left-nav" v-show="visible" @mousedown.stop @dblclick.stop>
                <button :class="{'hx-current':tab==='native'}" @click="choose('native')" title="切换到 Blockbench 原有左侧控件（UV / 纹理）">
                    <i class="material-icons">texture</i><span>UV · 纹理</span>
                </button>
                <button :class="{'hx-current':tab==='hexie'}" @click="choose('hexie')" title="切换到随心导大纲（上：复用零件 / 下：注册零件）">
                    <i class="material-icons">view_module</i><span>随心导</span><small>{{ reusedCount }}/{{ rootCount }}</small>
                </button>
            </div>`
        }).$mount();
        const bar = getLeftBar();
        if (bar) bar.prepend(leftNav.$el);
    }
    function syncHiddenReusedOutliner(reusedGroups = null) {
        if (typeof document === 'undefined' || !document.head) return;
        if (!inWorkspace()) {
            if (reusedHideStyle) reusedHideStyle.textContent = '';
            return;
        }
        const ids = (reusedGroups || parts().filter(isReused)).map(g => g.uuid).filter(Boolean);
        if (!ids.length) {
            if (reusedHideStyle) reusedHideStyle.textContent = '';
            return;
        }
        if (!reusedHideStyle) {
            reusedHideStyle = document.createElement('style');
            reusedHideStyle.id = 'hx-hide-reused-outliner';
            document.head.appendChild(reusedHideStyle);
        }
        const esc = id => String(id).replace(/["\\]/g, '\\$&');
        reusedHideStyle.textContent = ids.map(id => `#cubes_list li.outliner_node[id="${esc(id)}"]`).join(',\n')
            + ' { display:none !important; }';
    }
    function removeHiddenReusedOutliner() {
        if (reusedHideStyle) {
            reusedHideStyle.remove();
            reusedHideStyle = null;
        }
    }
    function removeLeftNav() {
        if (leftBarEl) {
            leftBarEl.classList.remove('hx-left-native','hx-left-hexie');
            leftBarEl = null;
        }
        if (!leftNav) return;
        leftNav.$destroy();
        leftNav.$el.remove();
        leftNav = null;
    }
    function rightHostPanel() {
        if (!inspectorPanel) return Panels.transform || null;
        return (typeof inspectorPanel.getHostPanel === 'function' && inspectorPanel.getHostPanel())
            || Panels.transform || null;
    }
    function ensureInspectorAttached() {
        if (!inspectorPanel || !Panels.transform) return;
        if (!inspectorPanel.attached_to && typeof Panels.transform.attachPanel === 'function') {
            Panels.transform.attachPanel(inspectorPanel, 0);
        }
    }
    function setRightTab(tab) {
        if (!inspectorPanel) return;
        ensureInspectorAttached();
        const host = rightHostPanel();
        if (!host || typeof host.selectTab !== 'function') return;
        if (tab === 'hexie' && inWorkspace() && Modes.edit && activePart()) {
            if (host.folded && typeof host.fold === 'function') host.fold(false);
            host.selectTab(inspectorPanel);
        } else if (tab === 'native') {
            if (host.open_attached_panel === inspectorPanel) host.selectTab(host);
        }
    }
    function syncRightHost() {
        if (!rightDock) return;
        const active = inWorkspace() && Modes.edit && !!activePart();
        rightDock.visible = active;
        if (!active) {
            const host = rightHostPanel();
            if (host && host.open_attached_panel === inspectorPanel && typeof host.selectTab === 'function') {
                host.selectTab(host);
            }
        }
    }
    function removeRightDock() {
        if (!inspectorPanel) return;
        const host = rightHostPanel();
        if (host && host.open_attached_panel === inspectorPanel && typeof host.selectTab === 'function') {
            host.selectTab(host);
        }
        inspectorPanel.inside_vue?.$destroy();
        inspectorPanel.delete();
        if (host && typeof host.update === 'function') host.update();
        inspectorPanel = null;
        rightDock = null;
    }
    function restoreTexturesOnly() {
        if (isolatedTextures) {
            Panels.textures.inside_vue.textures = Project.textures;
            Panels.textures.inside_vue.texture_groups = Project.texture_groups;
            isolatedTextures = false;
        }
    }
    function restorePanels() {
        if (displayedProject && displayedProject === Project) restoreTexturesOnly();
        displayedProject = null;
    }
    function showTextures(group, selectTexture) {
        const panel = Panels.textures.inside_vue;
        let textures = Project.textures, groups = Project.texture_groups;
        if (!view().allTextures) {
            const used = new Set();
            walk(group, node => {
                for (const face of Object.values(node.faces || {})) {
                    if (face.texture) used.add(face.texture);
                }
            });
            const related = textures.filter(t => used.has(t.uuid));
            if (related.length) {
                // Keep PBR maps belonging to the same native material together.
                const ids = new Set(related.map(t => t.group).filter(Boolean));
                textures = textures.filter(t => used.has(t.uuid) || ids.has(t.group));
                groups = groups.filter(g => ids.has(g.uuid));
            }
        }
        panel.textures = textures;
        panel.texture_groups = groups;
        if (selectTexture && textures.length && !textures.includes(Texture.selected)) {
            textures[0].select();
        }
    }
    function findNodeById(id) {
        if (!id) return null;
        if (typeof OutlinerNode !== 'undefined' && OutlinerNode.uuids?.[id]) return OutlinerNode.uuids[id];
        let found = null;
        for (const root of Outliner.root) {
            walk(root, n => { if (!found && n.uuid === id) found = n; });
            if (found) break;
        }
        return found;
    }
    function pruneTopNodes(list) {
        const set = new Set(list.filter(Boolean));
        return [...set].filter(node => {
            let p = node.parent;
            while (p instanceof Group) {
                if (set.has(p)) return false;
                p = p.parent;
            }
            return true;
        });
    }
    function countElements(node) {
        let total = 0;
        walk(node, n => { if (!(n instanceof Group)) total++; });
        return total;
    }
    function moveNodeWithCompensation(node, targetRoot, container, remember) {
        const rotatedAncestors = [];
        let p = node.parent;
        while (p instanceof Group && p !== targetRoot) {
            if (p.rotation?.some(r => Math.abs(r) > 1e-6)) rotatedAncestors.unshift(p);
            p = p.parent;
        }
        let dest = container;
        for (const anc of rotatedAncestors) {
            const shell = new Group({name:anc.name,origin:[...anc.origin],rotation:[...anc.rotation]}).init();
            shell.addTo(dest);
            remember(shell);
            dest = shell;
        }
        node.locked = false;
        node.addTo(dest);
        walk(node, n => { n.locked = false; remember(n); });
    }
    function adoptNodesIntoPart(rawNodes, targetRoot) {
        check(targetRoot && isPart(targetRoot) && !isReused(targetRoot),'只能将模型拖入下栏的注册根零件');
        const nodes = pruneTopNodes(rawNodes).filter(n => n && n !== targetRoot);
        check(nodes.length,'没有可加入的模型');
        for (const node of nodes) {
            checkModel(node);
            walk(node, sub => {
                check(!isPart(sub),'不能将已有随心导零件「'+sub.name+'」嵌套进另一个零件');
                check(sub !== targetRoot,'不能将父组拖入自身的子零件中');
            });
        }
        const moving = nodes.filter(n => n.parent !== targetRoot);
        if (!moving.length) {
            Blockbench.showQuickMessage('所选模型已在「'+labelOf(targetRoot)+'」中');
            return;
        }
        const siblings = reusedOf(targetRoot);
        const existing = [targetRoot,...siblings,...moving];
        for (const n of moving) {
            if (n.parent instanceof Group && !existing.includes(n.parent)) existing.push(n.parent);
        }
        const wasEmpty = targetRoot.children.length === 0 && !siblings.length;
        const autoAnchor = wasEmpty ? suggestCell(moving, targetRoot) : null;
        change('将模型加入「'+labelOf(targetRoot)+'」',existing,remember => {
            if (autoAnchor && autoAnchor.join(',') !== cellOf(targetRoot).join(',')) {
                targetRoot.origin = mul(autoAnchor, 16);
            }
            const q = yawOf(targetRoot);
            let container = targetRoot;
            if (q !== 0) {
                const comp = new Group({name:'变换补偿',origin:[...targetRoot.origin],rotation:[0,90*q,0]}).init();
                comp.addTo(targetRoot);
                remember(comp);
                container = comp;
            }
            for (const node of moving) moveNodeWithCompensation(node,targetRoot,container,remember);
            for (const target of siblings) {
                const previous = [...target.children];
                cloneChildren(targetRoot,target);
                for (const child of previous) child.remove(false);
                for (const child of target.children) walk(child,remember);
            }
            return targetRoot;
        });
        const vm = partPanel?.inside_vue;
        if (vm) vm.$set ? vm.$set(vm.expanded,targetRoot.uuid,true) : (vm.expanded[targetRoot.uuid] = true);
        const syncMsg = siblings.length ? '（已同步 '+siblings.length+' 个复用件）' : '';
        Blockbench.showQuickMessage('已将 '+moving.length+' 项加入「'+labelOf(targetRoot)+'」'+syncMsg,3500);
    }
    function ejectChildFromRoot(rootId, childId) {
        const root = parts().find(g => g.uuid === rootId && !isReused(g));
        check(root,'未找到对应的注册根零件');
        const child = root.children.find(c => c.uuid === childId);
        check(child,'未找到要移出的子模型');
        const siblings = reusedOf(root);
        change('从「'+labelOf(root)+'」移出模型',[root,...siblings,child],remember => {
            if (typeof child.addTo === 'function') child.addTo();
            if (child.parent instanceof Group) {
                const idx = child.parent.children.indexOf(child);
                if (idx >= 0) child.parent.children.splice(idx,1);
                child.parent = 'root';
            }
            if (!Outliner.root.includes(child)) Outliner.root.push(child);
            for (const target of siblings) {
                const previous = [...target.children];
                cloneChildren(root,target);
                for (const old of previous) old.remove(false);
                for (const c of target.children) walk(c,remember);
            }
            return root;
        });
        Blockbench.showQuickMessage('已将「'+child.name+'」移回右侧大纲顶层');
    }
    function selectNodesRaw() {
        return pruneTopNodes([...Group.multi_selected,...Outliner.selected]).filter(n => {
            const top = topLevel(n);
            return !isPart(top);
        });
    }
    function adoptSelectedToRoot(targetRoot) {
        const nodes = selectNodesRaw();
        check(nodes.length,'请先在右侧大纲选中尚未归入零件的模型或组');
        adoptNodesIntoPart(nodes,targetRoot);
    }
    function createPartFromNodes(rawNodes) {
        const nodes = pruneTopNodes(rawNodes);
        check(nodes.length,'请先选中要定义为零件的模型或组');
        for (const node of nodes) {
            checkModel(node);
            walk(node,sub => check(!isPart(sub),'不能将已有随心导零件「'+sub.name+'」定义为新零件'));
        }
        ask('edit','将模型定义为随心导注册零件',{
            name:{label:'零件名',type:'text',value:nodes[0].name || '零件'},
            xyz:vec('基准格 XYZ（不移动模型）',suggestCell(nodes)),
            ...definitionFields(defaults)
        }, ({name,xyz,...values}) => {
            checkFree([xyz]);
            check(name.trim(),'请填写零件名');
            const data = settings(values);
            setLeftTab('hexie');
            const existing = [...nodes];
            for (const n of nodes) {
                if (n.parent instanceof Group && !existing.includes(n.parent)) existing.push(n.parent);
            }
            let created;
            change('定义随心导零件',existing,remember => {
                const group = new Group({name:name.trim(),origin:mul(xyz,16)}).init();
                remember(group);
                for (const node of nodes) moveNodeWithCompensation(node,group,group,remember);
                identify(group,data);
                created = group;
                return group;
            });
            const vm = partPanel?.inside_vue;
            if (created && vm) vm.$set ? vm.$set(vm.expanded,created.uuid,true) : (vm.expanded[created.uuid] = true);
        });
    }
    function refreshParts(selectTexture = false) {
        if (!inWorkspace()) {
            restoreCarriagePreview();
            syncHiddenReusedOutliner([]);
            clearViewport();
            restorePanels();
            syncLeftSidebar();
            return;
        }
        syncLocks();
        const all = parts(), state = view(), vm = partPanel.inside_vue;
        const projectChanged = displayedProject !== Project;
        if (projectChanged) {
            vm.reusedQuery = '';
            vm.rootQuery = '';
            vm.expanded = {};
            vm.reusedCollapsed = {};
            vm.renaming = null;
        }
        if (state.id !== null && all.length && !all.some(g => g.uuid === state.id)) {
            const initial = selectedRoot() || (all.length === Outliner.root.length ? all.find(g => !isReused(g)) || all[0] : null);
            state.id = initial?.uuid || null;
        }
        const group = activePart();
        const groupReused = !!group && isReused(group);
        if (groupReused) {
            state.mode = 'assembly';
            clearSubSelection();
        }
        const switched = projectChanged || vm.active !== (group?.uuid || '');
        if (switched) {
            if (!group || groupReused) clearSubSelection();
            else if (state.subKind && state.subKind !== 'child') clearSubSelection();
            state.doorPlaying = false;
            state.doorProgress = 0;
        }
        if (!group) restorePanels();
        if (!all.length) state.id = undefined;
        // Validate active sub-selection still exists after undo/delete.
        if (group && !groupReused && state.subKind) {
            if (state.subTargetId) {
                const tn = findNodeById(state.subTargetId);
                if (!(tn instanceof Group) || tn === group || topLevel(tn) !== group) clearSubSelection();
            }
            if (state.subKind) {
                const tgt = resolveTargetGroup(group);
                const gs = readTargetSettings(group, tgt);
                if (state.subKind === 'child') {
                    const cn = findNodeById(state.subId);
                    if (!cn || cn === group || topLevel(cn) !== group) clearSubSelection();
                } else if (state.subKind === 'collider') {
                    const list = displayColliders(group, gs, tgt);
                    if (!list.some(c => c.id === state.subId)) clearSubSelection();
                } else if (state.subKind === 'hinge') {
                    if (gs.role !== 'door' || gs.motion !== 'folding') clearSubSelection();
                } else if (state.subKind === 'coupler_pivot' || state.subKind === 'coupler_contact') {
                    if (gs.role !== 'coupler') clearSubSelection();
                } else if (state.subKind === 'keyframe') {
                    if (gs.role !== 'door' || state.kfIndex < 0 || state.kfIndex >= activeKeyframes(gs).length) clearSubSelection();
                }
            }
        }
        vm.readOnly = !Modes.edit;
        vm.active = group?.uuid || '';
        vm.activeReused = groupReused;
        vm.activeRootId = group ? rootOf(group).uuid : '';
        vm.activeName = group ? (groupReused ? group.name : labelOf(group)) : '';
        vm.activeRootName = group ? labelOf(rootOf(group)) : '';
        vm.allTextures = state.allTextures;
        vm.onlyActiveRootReused = state.onlyActiveRootReused;
        vm.carriagePreview = state.carriagePreview;
        vm.subKind = state.subKind;
        vm.subId = state.subId;
        vm.subTargetId = state.subTargetId || '';
        vm.kfIndex = state.kfIndex;
        vm.doorPlaying = state.doorPlaying;
        const legacyCounts = new Map();
        for (const g of all) {
            const info = rowIdentity(g);
            if (info.legacy) legacyCounts.set(info.key,(legacyCounts.get(info.key) || 0)+1);
        }
        function buildChildTree(node, rootGroup, rootSettings, depth) {
            const out = [];
            for (const c of node.children) {
                const ov = readSurface(c);
                const layerBadge = ov?.layer && ov.layer !== 'auto' ? LAYER_LABELS[ov.layer] : '';
                const lampBadge = ov?.lamp && ov.lamp !== 'off' ? '灯' : '';
                const isGroup = c instanceof Group;
                let subSpec = null, subRole = 'static';
                if (isGroup && c.hexie_surface) {
                    try { subSpec = readSubSpec(c, rootGroup, rootSettings); subRole = subSpec.role; } catch {}
                }
                const icon = isGroup
                    ? ({door:'meeting_room', coupler:'link'}[subRole] || 'folder')
                    : c instanceof Mesh ? 'change_history' : 'check_box_outline_blank';
                out.push({
                    itemKind: 'node',
                    key: c.uuid,
                    id: c.uuid,
                    isGroup,
                    role: subRole,
                    roleBadge: subRole === 'door' ? '门' : subRole === 'coupler' ? '钩' : '',
                    name: c.name || (isGroup ? '组' : '模型'),
                    icon,
                    depth,
                    direct: depth === 0,
                    count: isGroup ? countElements(c) : 0,
                    layerBadge,
                    layerKind: ov?.layer || '',
                    lampBadge
                });
                if (isGroup && subSpec) {
                    if (subRole === 'door' && subSpec.motion === 'folding') {
                        out.push({
                            itemKind: 'handle', key: c.uuid + ':hinge', targetId: c.uuid,
                            kind: 'hinge', label: '门轴', icon: 'sync', color: 'door', depth: depth + 1
                        });
                    }
                    if (subRole === 'coupler') {
                        out.push({
                            itemKind: 'handle', key: c.uuid + ':coupler_pivot', targetId: c.uuid,
                            kind: 'coupler_pivot', label: '车钩轴', icon: 'radio_button_checked', color: 'pivot', depth: depth + 1
                        });
                        out.push({
                            itemKind: 'handle', key: c.uuid + ':coupler_contact', targetId: c.uuid,
                            kind: 'coupler_contact', label: '接触面', icon: 'center_focus_strong', color: 'contact', depth: depth + 1
                        });
                    }
                    if (subRole === 'door') {
                        activeKeyframes(subSpec).forEach((f, idx, arr) => {
                            out.push({
                                itemKind: 'keyframe', key: c.uuid + ':kf:' + idx, targetId: c.uuid,
                                index: idx, pct: Math.round(f[0] * 100),
                                label: idx === 0 ? '起始帧' : idx === arr.length - 1 ? '结束帧' : '中间帧',
                                deletable: arr.length > 2, depth: depth + 1
                            });
                        });
                    }
                    if (Array.isArray(subSpec.colliders) && subSpec.colliders.length) {
                        for (const cb of subSpec.colliders) {
                            out.push({
                                itemKind: 'collider', key: c.uuid + ':cb:' + cb.id, targetId: c.uuid,
                                id: cb.id, name: cb.name, enabled: cb.enabled !== false,
                                door: subRole === 'door', depth: depth + 1
                            });
                        }
                    }
                }
                if (isGroup && c.children.length && depth < 4) {
                    out.push(...buildChildTree(c, rootGroup, rootSettings, depth + 1));
                }
            }
            return out;
        }
        const reusedRows = [], rootRows = [];
        for (const g of all) {
            let role = 'invalid', s = null;
            try { s = read(g); role = s.role; } catch { role = 'invalid'; }
            const icon = {static:'view_in_ar',door:'meeting_room',coupler:'link'}[role] || 'warning';
            const position = g.origin.map(n => +(n/16).toFixed(3)).join(', ');
            if (isReused(g)) {
                const root = rootOf(g);
                reusedRows.push({
                    id:g.uuid, rootId:root.uuid, name:g.name, rootName:labelOf(root),
                    icon, disabled:g.export === false, position
                });
            } else {
                const info = rowIdentity(g);
                const legacyCount = info.legacy ? (legacyCounts.get(info.key) || 1) : 1;
                const children = s ? buildChildTree(g, g, s, 0) : [];
                const colliders = s ? displayColliders(g, s).map(c => ({
                    id: c.id, name: c.name, enabled: c.enabled !== false,
                    door: role === 'door', legacy: !!c.legacy
                })) : [];
                const handles = [];
                if (s && role === 'door' && s.motion === 'folding') {
                    handles.push({kind:'hinge', label:'门轴', icon:'sync', color:'door'});
                }
                if (s && role === 'coupler') {
                    handles.push({kind:'coupler_pivot', label:'车钩轴', icon:'radio_button_checked', color:'pivot'});
                    handles.push({kind:'coupler_contact', label:'接触面', icon:'center_focus_strong', color:'contact'});
                }
                const keyframes = (s && role === 'door') ? activeKeyframes(s).map((f, idx, arr) => ({
                    index: idx,
                    pct: Math.round(f[0] * 100),
                    label: idx === 0 ? '起始帧' : idx === arr.length - 1 ? '结束帧' : '中间帧',
                    deletable: arr.length > 2
                })) : [];
                rootRows.push({
                    id:g.uuid, key:g.uuid, name:labelOf(g), icon, role,
                    disabled:g.export === false, position,
                    reusedCount:reusedOf(g).length,
                    childCount:countElements(g),
                    layerBadge: s && s.layer !== 'auto' ? LAYER_LABELS[s.layer] : '',
                    layerKind: s?.layer || '',
                    lampBadge: s && s.lamp !== 'off' ? '灯' : '',
                    handles,
                    keyframes,
                    children,
                    colliders,
                    legacy:info.legacy && legacyCount > 1, legacyCount
                });
            }
        }
        vm.reusedRows = reusedRows;
        vm.rootRows = rootRows;
        vm.count = all.length;
        vm.affected = group ? family(group).length : 1;
        vm.mode = state.mode;
        if (leftNav) {
            leftNav.reusedCount = reusedRows.length;
            leftNav.rootCount = rootRows.length;
        }
        const title = partPanel.handle?.querySelector('span');
        if (title) title.textContent = '随心导 · 零件';
        // Never isolate the right native Outliner; only filter Textures when editing a root part.
        if (group && !groupReused) {
            showTextures(group, selectTexture === true || switched);
            isolatedTextures = true;
        } else if (groupReused) {
            restoreTexturesOnly();
        }
        displayedProject = Project;
        syncLeftSidebar();
        syncHiddenReusedOutliner();
        refreshViewport();
        syncCarriagePreview();
    }
    function focusPart(group, fromViewport = false) {
        if (!inWorkspace() || changingView) return;
        changingView = true;
        try {
            const reused = !!group && isReused(group);
            if (reused) unselectAllElements();
            cancelDraft();
            const state = view();
            const changed = state.id !== (group?.uuid || null);
            state.id = group?.uuid || null;
            if (changed || !group || reused) clearSubSelection();
            if (!group) state.mode = 'edit';
            else if (reused) state.mode = 'assembly';
            else if (!fromViewport || state.mode === 'anchor') state.mode = 'edit';
            state.allTextures = false;
            Panels.textures.inside_vue.search_term = '';
            refreshParts(true);
            if (!group) setRightTab('native');
            else if (!fromViewport) setRightTab('hexie');
            if (reused) updateSelection();
            const vm = partPanel.inside_vue;
            if (group) {
                if (reused) {
                    const rid = rootOf(group).uuid;
                    if (vm.reusedCollapsed[rid]) {
                        if (vm.$set) vm.$set(vm.reusedCollapsed, rid, false);
                        else vm.reusedCollapsed = {...vm.reusedCollapsed, [rid]: false};
                    }
                    if (vm.reusedQuery && !vm.filteredReused.some(r => r.id === group.uuid)) vm.reusedQuery = '';
                }
                if (!reused && vm.rootQuery && !vm.filteredRoots.some(r => r.id === group.uuid)) vm.rootQuery = '';
            }
            vm.$nextTick(() => {
                vm.$el.querySelector('.hx-row.hx-current')?.scrollIntoView({block:'nearest'});
            });
        } finally { changingView = false; }
    }
    function followSelection() {
        if (ownEdit || changingView || !inWorkspace() || (editing && Undo.current_save)) return;
        const selectedNodes = [...Group.multi_selected, ...Outliner.selected];
        if (!selectedNodes.length) {
            if (view().subKind === 'child') {
                clearSubSelection();
                refreshParts();
            }
            return;
        }
        const roots = new Set(selectedNodes.map(topLevel));
        // Selecting loose/non-part elements in the right Outliner switches the top-right slot back to native Transform.
        if (roots.size !== 1) { setRightTab('native'); return; }
        const group = selectedRoot();
        if (!group) { setRightTab('native'); return; }
        if (isReused(group)) {
            focusPart(group,false);
            return;
        }
        if (view().mode !== 'edit') {
            cancelDraft();
            view().mode = 'edit';
        }
        if (group !== activePart()) {
            focusPart(group,true);
        }
        const primary = Outliner.selected[0] || Group.first_selected;
        if (primary && primary !== group && topLevel(primary) === group) {
            if (view().subKind !== 'child' || view().subId !== primary.uuid) {
                view().subKind = 'child';
                view().subId = primary.uuid;
                view().subTargetId = primary instanceof Group ? primary.uuid : '';
                view().kfIndex = -1;
                refreshParts();
            }
            setRightTab('native');
        } else if (view().subKind === 'child') {
            clearSubSelection();
            refreshParts();
            setRightTab('native');
        } else {
            setRightTab('native');
        }
    }
    function beginTreeEdit({aspects}) {
        editing = null;
        if (ownEdit || !inWorkspace() || !aspects) return;
        const group = activePart();
        const roots = new Set([group, ...[...(aspects.elements || []),...(aspects.groups || []),aspects.group].map(topLevel)]);
        const linked = new Map();
        if (aspects.outliner || aspects.elements || aspects.groups || aspects.group) {
            for (const g of roots) {
                if (g && isPart(g) && (family(g).length > 1 || isReused(g))) linked.set(g,contents(g));
            }
        }
        for (const g of roots) if (g) legacyRows.delete(g);
        editing = {project:Project, group, linked};
    }
    function finishTreeEdit({aspects}) {
        const pending = editing;
        editing = null;
        if (!pending || pending.project !== Project || ownEdit) return;
        mirrorEdits(pending,aspects);
    }
    function resetView() {
        editing = null;
        cancelDraft();
        refreshParts();
    }
    const viewEvents = {
        init_edit:guarded(beginTreeEdit), finish_edit:guarded(finishTreeEdit), finished_edit:resetView,
        load_undo_save() { legacyRows = new WeakMap(); resetView(); },
        undo:resetView, redo:resetView, select_project:resetView, select_mode:resetView,
        update_selection:followSelection,
        unselect_project() { editing = null; displayedProject = null; isolatedTextures = false; restoreCarriagePreview(); syncHiddenReusedOutliner([]); clearViewport(); syncLeftSidebar(); syncRightHost(); },
        add_texture() {
            if (!ownEdit && activePart() && !isReused(activePart()) && !(editing && Undo.current_save)) {
                view().allTextures = true;
                refreshParts();
            }
        }
    };
    function closeInspector() {
        if (inWorkspace()) {
            clearSubSelection();
            setRightTab('native');
        }
        if (ghost && !draft) cancelDraft();
        refreshViewport();
    }
    function openInspector(group, tab = 'part') {
        if (!group || !Modes.edit) return;
        setLeftTab('hexie');
        if (activePart() !== group) focusPart(group);
        setRightTab('hexie');
        if (tab === 'instance' && !isReused(group)) setMode('assembly');
        else if (tab === 'part' && !isReused(group)) {
            if (view().mode !== 'edit') setMode('edit');
            else refreshViewport();
        } else {
            refreshViewport();
        }
    }
    function previewPosition(xyz, group = activePart()) {
        if (!strip || draft || !group) return '';
        let problem = '';
        try {
            validateTargets([{group, xyz}]);
        } catch (err) { problem = err.message; }
        previewInstance(group, {kind:'move', xyz, q:yawOf(group), half:read(group).half});
        if (gizmo) {
            gizmo.root.position.fromArray(add(mul(xyz, 16), [0, 8, 0]));
            gizmo.edges.material.color.setHex(problem ? 0xff4343 : 0x13d9df);
        }
        return problem;
    }
    function abortPosition() {
        if (!draft) {
            cancelDraft();
            refreshViewport();
        }
    }
    function copyInstance() {
        const g = activePart();
        check(g,'请选择零件');
        view().clipboard = g.uuid;
        Blockbench.showQuickMessage('已复制「'+labelOf(g)+'」，粘贴将在上方放置复用实例');
    }
    function pasteInstance() {
        const g = parts().find(g=>g.uuid===view().clipboard);
        check(g,'请先在当前装配体中复制零件');
        focusPart(g);
        startPlacement(false);
    }
    function reuseRoot(id) {
        const g = id ? parts().find(m=>m.uuid===id) : activePart();
        check(g,'请选择要复用的注册根零件');
        const root = rootOf(g);
        setLeftTab('hexie');
        focusPart(root);
        startPlacement(false);
    }
    function editRootPart(id) {
        const g = id ? parts().find(m=>m.uuid===id) : activePart();
        check(g,'未找到对应的根零件');
        const root = rootOf(g);
        setLeftTab('hexie');
        focusPart(root);
    }
    function deleteInstance() {
        const g = activePart();
        check(g,'请选择实例');
        if (!isReused(g)) {
            const copies = reusedOf(g);
            check(!copies.length,'该根零件仍有 '+copies.length+' 个复用实例，请先删除或独立上方的复用零件');
        }
        const other = isReused(g) ? (reusedOf(g).find(m=>m!==g) || rootOf(g)) : null;
        cancelDraft();
        if (isReused(g)) setLocked(g,false);
        g.remove(true);
        focusPart(other || null);
    }
    function partMenu(event,id) {
        const g = parts().find(g=>g.uuid===id);
        if (!g || !Modes.edit) return;
        if (g!==activePart()) focusPart(g);
        const item = (name,icon,click) => ({name,icon,click:guarded(click)});
        const reused = isReused(g);
        const actions = reused ? [
            item('实例位置与朝向','place',()=>openInspector(g,'instance')),
            item('前往编辑根零件','edit',()=>editRootPart(g.uuid)),
            '_',
            item('再复用一件','add',()=>reuseRoot(g.uuid)),
            item('复制实例   Ctrl+C','content_copy',copyInstance),
            ...(view().clipboard ? [item('粘贴复用实例   Ctrl+V','content_paste',pasteInstance)] : []),
            item('独立为新根零件','link_off',()=>detach(g)),
            item('放置 / 阵列…','view_module',place),
            '_',item('删除复用实例','delete',deleteInstance)
        ] : [
            item('将右侧已选模型加入此零件','move_to_inbox',()=>adoptSelectedToRoot(g)),
            item('添加 1×1 碰撞箱','add_box',()=>addColliderToRoot(g,false)),
            item('按模型自动贴合碰撞箱','fit_screen',()=>fitColliderFromSelection(g)),
            '_',
            item('打开随心导属性栏','tune',()=>openInspector(g,'part')),
            item('选中基准方块','my_location',()=>{
                const vm = partPanel?.inside_vue;
                if (vm) vm.$set ? vm.$set(vm.expanded, g.uuid, true) : (vm.expanded[g.uuid] = true);
                selectSubItem(g,'anchor');
            }),
            item('重命名零件','drive_file_rename_outline',()=>partPanel?.inside_vue?.startRename('root',g.uuid,labelOf(g))),
            '_',
            item('在上方复用此零件','add',()=>reuseRoot(g.uuid)),
            item('放置 / 阵列复用…','view_module',place),
            item('复制实例   Ctrl+C','content_copy',copyInstance),
            ...(view().clipboard ? [item('粘贴复用实例   Ctrl+V','content_paste',pasteInstance)] : []),
            item('创建独立根零件副本','file_copy',()=>startPlacement(true)),
            '_',item('删除注册根零件','delete',deleteInstance)
        ];
        new Menu(actions).open(event);
    }
    function colliderMenu(event, rootId, boxId, targetId = '') {
        const root = parts().find(g => g.uuid === rootId && !isReused(g));
        if (!root || !Modes.edit) return;
        const tgt = resolveTargetGroup(root, targetId);
        const isSub = tgt !== root;
        const box = displayColliders(root, readTargetSettings(root, tgt), tgt).find(c => c.id === boxId);
        if (!box) return;
        const item = (name, icon, click) => ({name, icon, click:guarded(click)});
        const renameKey = (isSub ? tgt.uuid : rootId) + ':' + boxId;
        new Menu([
            item('编辑碰撞箱','tune',()=>selectSubItem(root, 'collider', boxId, -1, isSub ? tgt.uuid : '')),
            item(box.enabled ? '禁用碰撞箱' : '启用碰撞箱', box.enabled ? 'visibility_off' : 'visibility', ()=>toggleColliderEnabled(root, boxId, tgt)),
            item(isSub ? '重新贴合此子目录' : '重新贴合当前模型','fit_screen',()=>fitColliderFromSelection(root, boxId, tgt)),
            item('重命名碰撞箱','drive_file_rename_outline',()=>partPanel?.inside_vue?.startRename('collider', renameKey, box.name, rootId, boxId, isSub ? tgt.uuid : '')),
            item('复制碰撞箱','content_copy',()=>duplicateCollider(root, boxId, tgt)),
            '_',
            item('删除碰撞箱','delete',()=>deleteCollider(root, boxId, tgt))
        ]).open(event);
    }
    // Keep intermediate values inside the control. One completed gesture produces
    // one undo entry. A tap enters text mode, so dragging never selects the text.
    const numberControl = {
        props:['value','step','min','max','axis','label','integer','unit'],
        data() { return {typing:false,buffer:'',gesture:null}; },
        computed:{
            shown() {
                const n = this.gesture ? this.gesture.next : this.value;
                return Number.isFinite(n) ? +n.toFixed(6) : n;
            },
            tip() {
                return this.label+' · 拖动调整，单击输入，方向键微调'+(this.integer?'':'，Shift 精调')+'，Ctrl 加速';
            }
        },
        methods:{
            offset(start,ticks,event) {
                const factor = event.ctrlKey || event.metaKey ? 10 : event.shiftKey && !this.integer ? 0.1 : 1;
                const n = start+ticks*(this.step || 1)*factor;
                return Math.max(this.min ?? -Infinity,Math.min(this.max ?? Infinity,+n.toFixed(8)));
            },
            nudge(ticks,e) {
                const n = this.offset(this.value,ticks,e);
                if (n !== this.value) this.$emit('commit',n);
            },
            begin(e) {
                if (e.button !== 0 || this.gesture) return;
                e.currentTarget.focus({preventScroll:true});
                e.currentTarget.setPointerCapture(e.pointerId);
                this.gesture = {id:e.pointerId,x:e.clientX,start:this.value,next:this.value,moved:false};
            },
            move(e) {
                const drag = this.gesture;
                if (!drag || drag.id !== e.pointerId) return;
                const dx = e.clientX-drag.x;
                if (!drag.moved && Math.abs(dx)<3) return;
                drag.moved = true;
                const n = this.offset(drag.start,Math.round(dx/5),e);
                if (drag.next !== n) {
                    drag.next = n;
                    this.$emit('preview',n);
                }
            },
            end(e) {
                const drag = this.gesture;
                if (!drag || e.pointerId !== drag.id) return;
                this.gesture = null;
                if (!drag.moved) this.edit();
                else if (drag.next !== drag.start) this.$emit('commit',drag.next);
                else this.$emit('abort',drag.start);
            },
            cancel() {
                if (this.gesture?.moved) this.$emit('abort',this.gesture.start);
                this.gesture = null;
                this.typing = false;
            },
            edit() {
                this.buffer = String(this.value);
                this.typing = true;
                this.$nextTick(()=>this.$refs.input?.select());
            },
            accept() {
                if (!this.typing) return;
                this.typing = false;
                const n = Number(this.buffer.trim());
                if (!this.buffer.trim() || !Number.isFinite(n) || (this.integer && !Number.isInteger(n)) ||
                    n < this.min || n > this.max) {
                    const range = this.min != null && this.max != null ? '，范围 '+this.min+' 至 '+this.max : '';
                    this.$emit('invalid',this.label+' 需要'+(this.integer?'整数':'有效数值')+range);
                    return;
                }
                if (n !== this.value) this.$emit('commit',n);
            },
            key(e) {
                if (e.key === 'Escape') this.cancel();
                else if (e.key === 'Enter' || e.key === ' ') this.edit();
                else if (['ArrowUp','ArrowRight','ArrowDown','ArrowLeft'].includes(e.key)) {
                    this.nudge(e.key==='ArrowUp' || e.key==='ArrowRight' ? 1 : -1,e);
                } else return;
                e.preventDefault();
                e.stopPropagation();
            }
        },
        template:`<div class="hx-num" :data-axis="axis" :title="tip" @mousedown.stop @dblclick.stop>
            <button v-if="!axis" class="hx-nudge" @click="nudge(-1,$event)" :aria-label="label+' 减小'">−</button>
            <input v-if="typing" ref="input" type="text" inputmode="decimal" v-model="buffer" :aria-label="label"
                @blur="accept" @keydown.stop @keydown.enter.prevent="accept" @keydown.esc.prevent="cancel">
            <div v-else tabindex="0" role="spinbutton" class="hx-drag" :class="{'hx-moving':gesture && gesture.moved}"
                :aria-label="label" :aria-valuenow="shown" :aria-valuemin="min" :aria-valuemax="max"
                @pointerdown.stop.prevent="begin" @pointermove.stop="move" @pointerup.stop="end"
                @pointercancel="cancel" @lostpointercapture="gesture && cancel()" @keydown="key">
                <b v-if="axis">{{ axis }}</b><span>{{ shown }}</span><small v-if="unit">{{ unit }}</small>
            </div>
            <button v-if="!axis" class="hx-nudge" @click="nudge(1,$event)" :aria-label="label+' 增大'">+</button>
        </div>`
    };
    const axes = ['X','Y','Z'];
    const units = {travel:'格',angle:'°',ticks:'刻',reach:'格'};
    function installPanel() {
        partStyle = Blockbench.addCSS(`
            .hx-left-nav { display:flex; flex:none; gap:3px; padding:3px 4px;
                background:var(--color-back); border-bottom:1px solid var(--color-border); }
            .hx-left-nav button { flex:1 1 0px; min-width:0; display:flex; align-items:center; justify-content:center;
                gap:4px; height:26px; padding:0 6px; border:0; border-radius:4px; background:transparent;
                color:var(--color-subtle_text); font-size:12px; white-space:nowrap; overflow:hidden; cursor:pointer; }
            .hx-left-nav button:hover { background:var(--color-button); color:var(--color-text); }
            .hx-left-nav button.hx-current { background:var(--color-accent); color:var(--color-accent_text); font-weight:500; }
            .hx-left-nav .material-icons { font-size:15px; }
            .hx-left-nav small { opacity:.85; font-size:11px; font-variant-numeric:tabular-nums; }
            #left_bar.hx-left-hexie > .panel_container:not([panel_id=hexie_parts]),
            #left_bar.hx-left-hexie > .panel:not(#panel_hexie_parts),
            #left_bar.hx-left-hexie > .panel_spacer,
            #left_bar.hx-left-hexie > .resizer { display:none !important; }
            #left_bar.hx-left-native > .panel_container[panel_id=hexie_parts],
            #left_bar.hx-left-native > #panel_hexie_parts { display:none !important; }
            #left_bar.hx-left-hexie > .panel_container[panel_id=hexie_parts],
            #left_bar.hx-left-hexie > #panel_hexie_parts {
                flex:1 1 0px !important; height:auto !important; min-height:0 !important;
                max-height:none !important; display:flex !important; flex-direction:column !important;
            }
            #left_bar.hx-left-hexie .panel_handle[panel_id=hexie_parts],
            #left_bar.hx-left-hexie > .panel_container[panel_id=hexie_parts] > .panel_handle,
            #left_bar.hx-left-hexie > #panel_hexie_parts > .panel_handle,
            #left_bar.hx-left-hexie #panel_hexie_parts > h3.panel_handle,
            #left_bar.hx-left-hexie #panel_hexie_parts > .panel_handle { display:none !important; }
            .panel_handle[panel_id=hexie_parts] > span { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
            #panel_hexie_parts { display:flex; flex-direction:column; flex:1 1 0px; min-height:0; min-width:0; overflow:hidden; }
            #panel_hexie_parts > .hx-parts { display:flex; flex-direction:column; flex:1 1 0px;
                min-height:0; min-width:0; overflow:hidden; padding:3px 6px 4px; }
            .hx-parts > .hx-line,.hx-parts > .hx-notice { flex:none; min-width:0; }
            .hx-parts [title], .hx-modes [title], .hx-right-slot [title] { box-sizing:border-box; }
            .hx-parts .hx-line, .hx-modes, .hx-dock-row { display:flex; align-items:center; gap:3px; }
            .hx-parts button,.hx-modes button,.hx-right-slot button { display:flex; align-items:center; justify-content:center;
                gap:4px; height:24px; min-width:22px; padding:0 4px; border:0; border-radius:3px;
                background:transparent; box-shadow:none; color:var(--color-text); white-space:nowrap; cursor:pointer; }
            .hx-parts button:hover,.hx-modes button:hover,.hx-right-slot button:hover,.hx-row:hover { background:var(--color-button); }
            .hx-parts .material-icons,.hx-modes .material-icons,.hx-right-slot .material-icons { font-size:15px; }
            .hx-parts button:disabled,.hx-modes button:disabled,.hx-right-slot button:disabled { opacity:.4; cursor:not-allowed; }
            .hx-parts .hx-current,.hx-parts button.hx-current,.hx-modes button.hx-current,.hx-right-slot button.hx-current {
                color:var(--color-accent_text); background:var(--color-accent); }
            .hx-row.hx-current button,.hx-row:hover button,.hx-child-row.hx-current button { color:inherit; }
            .hx-parts .hx-pane { display:flex; flex-direction:column; min-height:0; min-width:0; overflow:hidden; }
            .hx-parts .hx-pane-head { display:flex; align-items:center; gap:2px; flex:none; padding:2px 0; }
            .hx-parts .hx-pane-title { display:flex; align-items:center; gap:4px; flex:1; min-width:0;
                font-size:12px; font-weight:600; color:var(--color-text); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
            .hx-parts .hx-pane-title small { font-weight:400; color:var(--color-subtle_text); font-variant-numeric:tabular-nums; }
            .hx-parts .hx-splitter { flex:none; height:8px; margin:2px -6px; cursor:ns-resize;
                display:flex; align-items:center; justify-content:center; user-select:none; touch-action:none;
                border-top:1px solid var(--color-border); border-bottom:1px solid var(--color-border);
                background:var(--color-back); }
            .hx-parts .hx-splitter::before { content:''; width:34px; height:2px; border-radius:2px; background:var(--color-subtle_text); opacity:.5; }
            .hx-parts .hx-splitter:hover::before,.hx-parts .hx-splitter.hx-dragging::before { background:var(--color-accent); opacity:1; }
            .hx-parts .hx-items { flex:1 1 0px; min-height:0; overflow-x:hidden; overflow-y:auto;
                overscroll-behavior:contain; margin:3px 0 0; scrollbar-gutter:stable; }
            .hx-parts .hx-row { display:flex; border-radius:3px; align-items:center; }
            .hx-parts .hx-row button { height:23px; }
            .hx-parts .hx-name { flex:1; min-width:0; justify-content:flex-start; text-align:left; gap:4px; }
            .hx-parts .hx-name span,.hx-parts .hx-clip,.hx-right-slot .hx-clip { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
            .hx-parts .hx-count,.hx-parts .hx-pos { padding:0 3px; opacity:.8; font-size:11px; font-variant-numeric:tabular-nums; }
            .hx-parts .hx-add-reuse { color:var(--color-accent); }
            .hx-parts .hx-row.hx-current .hx-add-reuse { color:inherit; }
            .hx-parts .hx-off { opacity:.5; }
            .hx-parts .hx-caret { min-width:18px; width:18px; padding:0; opacity:.75; }
            .hx-parts .hx-caret:hover { opacity:1; }
            .hx-parts .hx-children { margin:0 0 3px 14px; padding-left:5px; border-left:1px solid var(--color-border); }
            .hx-parts .hx-child-row { display:flex; align-items:center; border-radius:3px; min-height:21px; }
            .hx-parts .hx-child-row:hover { background:var(--color-button); }
            .hx-parts .hx-child-row.hx-current { background:var(--color-accent); color:var(--color-accent_text); }
            .hx-parts .hx-child-row button { height:21px; font-size:12px; }
            .hx-parts .hx-child-row .material-icons { font-size:14px; opacity:.85; }
            .hx-parts .hx-handle-anchor .material-icons { color:#13d9df; }
            .hx-parts .hx-handle-door .material-icons { color:#15aabf; }
            .hx-parts .hx-handle-kf .material-icons { color:#ffbd42; }
            .hx-parts .hx-handle-pivot .material-icons { color:#9c6ade; }
            .hx-parts .hx-handle-contact .material-icons { color:#f08c2b; }
            .hx-parts .hx-collider-row .material-icons { color:#e59922; }
            .hx-parts .hx-collider-door .material-icons { color:#15aabf; }
            .hx-parts .hx-child-row.hx-current .material-icons { color:inherit; opacity:1; }
            .hx-parts .hx-badge { flex:none; font-size:10px; line-height:14px; padding:0 4px; border-radius:3px;
                background:var(--color-back); color:var(--color-subtle_text); border:1px solid var(--color-border); }
            .hx-parts .hx-badge.hx-b-glass { color:#15aabf; border-color:#15aabf66; }
            .hx-parts .hx-badge.hx-b-cutout { color:var(--color-accent); border-color:color-mix(in srgb,var(--color-accent) 45%,transparent); }
            .hx-parts .hx-badge.hx-b-lamp { color:#e59922; border-color:#e5992266; }
            .hx-parts .hx-badge.hx-b-door { color:#15aabf; border-color:#15aabf88; }
            .hx-parts .hx-badge.hx-b-coupler { color:#9c6ade; border-color:#9c6ade88; }
            .hx-parts .hx-current .hx-badge { background:rgba(255,255,255,.18); color:inherit; border-color:transparent; }
            .hx-parts .hx-reused-group { background:color-mix(in srgb,var(--color-back) 48%,transparent); margin-top:2px; }
            .hx-parts .hx-reused-group.hx-has-active { outline:1px solid var(--color-accent); outline-offset:-1px; }
            .hx-parts .hx-reused-children { margin:0 0 3px 14px; padding-left:5px; border-left:1px solid var(--color-border); }
            .hx-parts .hx-eject { opacity:.55; min-width:20px; width:20px; }
            .hx-parts .hx-eject:hover { opacity:1; color:var(--color-error,#f4514e); }
            .hx-parts .hx-eye { opacity:.65; min-width:20px; width:20px; }
            .hx-parts .hx-eye:hover { opacity:1; }
            .hx-parts .hx-rename-in { flex:1; min-width:0; height:21px !important; padding:0 4px !important;
                border:1px solid var(--color-accent) !important; border-radius:3px; background:var(--color-back); color:var(--color-text); font-size:12px; }
            .hx-parts .hx-row.hx-drop-target { outline:2px solid var(--color-accent); outline-offset:-2px;
                background:color-mix(in srgb,var(--color-accent) 24%,transparent); }
            .hx-parts .hx-pane.hx-drop-new { outline:2px dashed var(--color-accent); outline-offset:-2px;
                background:color-mix(in srgb,var(--color-accent) 10%,transparent); border-radius:4px; }
            .hx-parts .hx-pane.hx-drop-deny { outline:2px dashed var(--color-error,#f4514e); outline-offset:-2px;
                background:color-mix(in srgb,var(--color-error,#f4514e) 12%,transparent); border-radius:4px; }
            .hx-parts .hx-drop-banner { flex:none; margin:2px 0; padding:3px 6px; border-radius:4px; font-size:12px;
                text-align:center; background:var(--color-accent); color:var(--color-accent_text); }
            .hx-parts .hx-drop-banner.hx-deny { background:var(--color-error,#f4514e); color:#fff; }
            .hx-parts input,.hx-parts select,.hx-modes input,.hx-right-slot input {
                padding:2px 4px; height:24px; min-width:0; font-size:12px; line-height:18px; box-sizing:border-box;
            }
            .hx-parts input[type=search] {
                flex:1; width:100%; height:24px !important; min-height:24px !important; max-height:24px !important;
                padding:2px 6px !important; font-size:12px !important; line-height:18px !important;
                border-radius:3px; background:var(--color-back); color:var(--color-text); border:1px solid var(--color-border);
            }
            .hx-parts p,.hx-right-slot p { margin:4px 2px; color:var(--color-subtle_text); font-size:12px; line-height:1.45; }
            .hx-parts .hx-link,.hx-right-slot .hx-link { color:var(--color-accent); font-size:12px; }
            .hx-parts .hx-foot { border-top:1px solid var(--color-border); padding-top:3px; }
            .hx-num { display:flex; min-width:0; overflow:hidden; align-items:stretch;
                border-radius:4px; background:var(--color-button); height:24px; }
            .hx-num:focus-within { box-shadow:inset 0 0 0 1px var(--color-accent); }
            .hx-num .hx-drag { display:flex; min-width:0; flex:1; align-items:center; justify-content:center;
                cursor:ew-resize; user-select:none; touch-action:none; padding:0 3px; font-variant-numeric:tabular-nums; font-size:12px; }
            .hx-num .hx-drag:hover,.hx-num .hx-moving { background:color-mix(in srgb,var(--color-accent) 18%,transparent); }
            .hx-drag span { text-align:center; flex:1; overflow:hidden; text-overflow:ellipsis; color:var(--color-text); }
            .hx-drag small { font-size:10px; color:var(--color-subtle_text); }
            .hx-num b { font-size:10px; padding:0 3px; color:var(--color-text); font-weight:600; }
            .hx-num[data-axis=X] b { border-left:2px solid #e84545; }
            .hx-num[data-axis=Y] b { border-left:2px solid #47c45a; }
            .hx-num[data-axis=Z] b { border-left:2px solid #3e90ff; }
            button.hx-nudge { min-width:18px; padding:0 2px; font-size:14px; }
            button.hx-nudge:hover { background:var(--color-accent); color:var(--color-accent_text); }
            .hx-num input { text-align:center; min-width:0; width:100%; flex:1; font-size:12px; }
            .hx-hud { position:absolute; inset:0; z-index:6; pointer-events:none; }
            .hx-hud > * { pointer-events:auto; }
            .hx-modes { position:absolute; top:6px; left:50%; transform:translateX(-50%); max-width:calc(100% - 20px);
                z-index:7; background:var(--color-ui); padding:3px 5px; border-radius:5px;
                box-shadow:0 1px 8px #0005; flex-wrap:wrap; justify-content:center; font-size:12px; border:1px solid var(--color-border); }
            .hx-modes .hx-num { width:62px; }
            .hx-modes .hx-num input { width:100%; background:var(--color-back); }
            .hx-modes .hx-error { color:var(--color-error,#ff766d); width:100%; text-align:center; }
            .hx-modes .hx-cut { border-left:1px solid var(--color-border); padding:0 5px; color:var(--color-subtle_text); }
            .hx-modes .hx-op-wrap { display:flex; align-items:center; gap:4px; border-left:1px solid var(--color-border); padding:0 4px 0 6px; font-size:11px; color:var(--color-subtle_text); }
            .hx-modes .hx-op-wrap input[type=range] { width:56px; height:14px; accent-color:var(--color-accent); cursor:pointer; }
            .hx-modes .hx-op-wrap b { min-width:28px; text-align:right; color:var(--color-text); font-weight:500; font-variant-numeric:tabular-nums; }
            /* Native right-sidebar inspector panel attached as a tab alongside Transform / Element */
            #panel_hexie_inspector { display:flex; flex-direction:column; flex:1 1 auto; min-width:0; overflow-y:auto; overflow-x:hidden; }
            .panel_container.fixed_height > #panel_hexie_inspector,
            .panel_container.floating > #panel_hexie_inspector { flex:1 1 0px; min-height:0; overflow-y:auto; overflow-x:hidden; }
            #panel_hexie_inspector .hx-right-slot { display:flex; flex-direction:column; flex:0 0 auto; width:100%; min-width:0;
                color:var(--color-text); font-size:12px; box-sizing:border-box; }
            .hx-right-slot * { box-sizing:border-box; }
            .hx-dock-head { display:flex; align-items:center; gap:4px; padding:4px 8px; flex:none;
                background:color-mix(in srgb,var(--color-back) 65%,var(--color-ui)); border-bottom:1px solid var(--color-border); }
            .hx-dock-head b { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:12px; }
            .hx-dock-head b.hx-t-door { color:#15aabf; }
            .hx-dock-head b.hx-t-box { color:#e59922; }
            .hx-dock-head b.hx-t-pivot { color:#9c6ade; }
            .hx-dock-body { display:flex; flex-direction:column; gap:6px; padding:6px 8px; min-width:0; }
            .hx-dock-sec { display:flex; flex-direction:column; gap:4px; padding-top:5px; border-top:1px solid var(--color-border); min-width:0; }
            .hx-dock-sec:first-child { border-top:0; padding-top:0; }
            .hx-dock-sec-title { display:flex; align-items:center; justify-content:space-between; font-size:11px; font-weight:600; color:var(--color-subtle_text); }
            .hx-dock-lbl { min-width:28px; flex:none; font-size:11px; color:var(--color-subtle_text); }
            .hx-dock-triple { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:3px; flex:1; min-width:0; }
            .hx-pills { display:flex; gap:2px; flex:1; min-width:0; }
            .hx-pills button { flex:1 1 0px; min-width:0; height:23px; font-size:11px; padding:0 3px;
                background:var(--color-button); color:var(--color-text); border-radius:3px; border:1px solid transparent; }
            .hx-pills button:hover { filter:brightness(1.08); }
            .hx-pills button.hx-current { background:var(--color-accent); color:var(--color-accent_text); font-weight:500; }
            .hx-pills button.hx-cyan { background:#1593b0; color:#fff; font-weight:500; }
            .hx-pills button.hx-axis-x { background:#d94141; color:#fff; font-weight:600; }
            .hx-pills button.hx-axis-y { background:#3aa84b; color:#fff; font-weight:600; }
            .hx-pills button.hx-axis-z { background:#347de8; color:#fff; font-weight:600; }
            .hx-pills button.hx-dimmed { opacity:.42; }
            .hx-pills button.hx-outline { background:transparent; border-color:#1593b0; color:#15aabf; }
            .hx-pills button.hx-kf-active { background:color-mix(in srgb,#1593b0 26%,var(--color-button)); border-color:#15aabf; color:var(--color-text); font-weight:600; }
            .hx-dock-slider { display:flex; align-items:center; gap:5px; }
            .hx-dock-slider input[type=range] { flex:1; min-width:50px; accent-color:var(--color-accent); cursor:pointer; }
            .hx-dock-slider .hx-num { width:58px; flex:none; }
            .hx-dock-notice { padding:4px 6px; border-radius:4px; font-size:11px; background:var(--color-back); color:var(--color-subtle_text); display:flex; align-items:center; gap:4px; }
            .hx-dock-notice.hx-err { background:color-mix(in srgb,#e35b4e 18%,transparent); color:#ff766d; }
            .hx-dock-kf-list { display:flex; flex-wrap:wrap; gap:3px; }
            .hx-dock-kf-list button { height:21px; padding:0 6px; font-size:11px; background:var(--color-button); border-radius:3px; }
            .hx-dock-kf-list button.hx-kf-active { background:#1593b0; color:#fff; }
            .hx-dock-input { flex:1; min-width:0; height:24px; padding:0 6px; border-radius:4px;
                border:1px solid var(--color-border); background:var(--color-back); color:var(--color-text); font-size:12px; }
            .hx-dock-input:focus { border-color:var(--color-accent); outline:none; }
            .hx-dock-done { width:100%; height:25px !important; background:var(--color-accent) !important; color:var(--color-accent_text) !important; font-weight:500; border-radius:4px !important; }
            .hx-dock-danger { color:var(--color-error,#f4514e) !important; }
            .hx-dock-hint { font-size:11px; color:var(--color-subtle_text); line-height:1.4; padding:2px 0; }
        `);
        partPanel = new Panel('hexie_parts',{
            name:'随心导 · 装配体',icon:'view_module',condition:inWorkspace,
            default_position:{slot:'left_bar',height:420,fixed_height:false,sidebar_index:0},
            resizable:true,min_height:160,
            component:{
                name:'hexie-parts',components:{'hx-number':numberControl},
                data() { return {reusedRows:[],rootRows:[],active:'',activeReused:false,activeRootId:'',activeName:'',activeRootName:'',
                    count:0,affected:1,mode:'edit',allTextures:false,onlyActiveRootReused:false,carriagePreview:false,
                    subKind:'',subId:'',subTargetId:'',kfIndex:-1,doorPlaying:false,reusedQuery:'',rootQuery:'',readOnly:false,
                    splitRatio:0.44,resizing:null,expanded:{},reusedCollapsed:{},dropTarget:null,
                    renaming:null,renameText:'',lastClick:{key:'',time:0}}; },
                computed:{
                    filteredReused() {
                        let list = this.reusedRows;
                        if (this.onlyActiveRootReused && this.activeRootId) {
                            list = list.filter(r => r.rootId === this.activeRootId);
                        }
                        const q = this.reusedQuery.trim().toLowerCase().replace(/\s/g,'');
                        if (!q) return list;
                        return list.filter(r => r.name.toLowerCase().replace(/\s/g,'').includes(q)
                            || r.rootName.toLowerCase().replace(/\s/g,'').includes(q)
                            || r.position.replace(/\s/g,'').includes(q));
                    },
                    reusedGroups() {
                        const map = new Map();
                        for (const item of this.filteredReused) {
                            let grp = map.get(item.rootId);
                            if (!grp) {
                                grp = {
                                    rootId: item.rootId,
                                    rootName: item.rootName,
                                    icon: item.icon,
                                    collapsed: !!this.reusedCollapsed[item.rootId],
                                    hasActive: false,
                                    items: []
                                };
                                map.set(item.rootId, grp);
                            }
                            if (item.id === this.active) grp.hasActive = true;
                            grp.items.push(item);
                        }
                        return [...map.values()].map(g => ({...g, count: g.items.length}));
                    },
                    allReusedCollapsed() {
                        return this.reusedGroups.length > 0 && this.reusedGroups.every(g => g.collapsed);
                    },
                    filteredRoots() {
                        const q = this.rootQuery.trim().toLowerCase().replace(/\s/g,'');
                        if (!q) return this.rootRows;
                        return this.rootRows.filter(r => r.name.toLowerCase().replace(/\s/g,'').includes(q)
                            || r.position.replace(/\s/g,'').includes(q)
                            || r.colliders.some(c => c.name.toLowerCase().replace(/\s/g,'').includes(q))
                            || r.children.some(c => (c.name || '').toLowerCase().replace(/\s/g,'').includes(q)));
                    },
                    currentRoot() { return this.rootRows.find(r=>r.id===this.activeRootId); },
                    legacy() { return !this.activeReused && !!this.currentRoot?.legacy; },
                    legacyCount() { return this.currentRoot?.legacyCount || 1; }
                },
                methods:{
                    choose(id) {
                        const g = id ? parts().find(m=>m.uuid===id) : null;
                        if (!id || g) focusPart(g);
                    },
                    toggleReusedGroup(rootId) {
                        const next = !this.reusedCollapsed[rootId];
                        if (this.$set) this.$set(this.reusedCollapsed, rootId, next);
                        else this.reusedCollapsed = {...this.reusedCollapsed, [rootId]: next};
                    },
                    toggleAllReusedGroups() {
                        if (this.allReusedCollapsed) {
                            this.reusedCollapsed = {};
                        } else {
                            const next = {...this.reusedCollapsed};
                            for (const g of this.reusedGroups) next[g.rootId] = true;
                            this.reusedCollapsed = next;
                        }
                    },
                    clickRoot(row) {
                        const now = Date.now();
                        const key = 'root:' + row.id;
                        if (!this.readOnly && this.lastClick.key === key && now - this.lastClick.time < 350) {
                            this.lastClick = {key:'',time:0};
                            this.startRename('root', row.id, row.name);
                            return;
                        }
                        this.lastClick = {key, time:now};
                        if (this.active === row.id) {
                            if (this.subKind) { clearSubSelection(); refreshParts(); }
                            setRightTab('hexie');
                            return;
                        }
                        this.choose(row.id);
                    },
                    clickCollider(rootId, c, targetId = '') {
                        const now = Date.now();
                        const owner = targetId || rootId;
                        const key = 'cb:' + owner + ':' + c.id;
                        if (!this.readOnly && this.lastClick.key === key && now - this.lastClick.time < 350) {
                            this.lastClick = {key:'',time:0};
                            this.startRename('collider', owner + ':' + c.id, c.name, rootId, c.id, targetId);
                            return;
                        }
                        this.lastClick = {key, time:now};
                        const root = parts().find(m => m.uuid === rootId);
                        if (root) selectSubItem(root, 'collider', c.id, -1, targetId);
                    },
                    startRename(kind, key, current, rootId = '', boxId = '', targetId = '') {
                        this.renaming = {kind, key, rootId, boxId, targetId};
                        this.renameText = current || '';
                        this.$nextTick(() => {
                            const input = this.$el.querySelector('.hx-rename-in');
                            input?.focus();
                            input?.select();
                        });
                    },
                    commitRename:guarded(function() {
                        const r = this.renaming;
                        if (!r) return;
                        this.renaming = null;
                        const text = this.renameText.trim();
                        if (!text) return;
                        if (r.kind === 'root') {
                            const root = parts().find(m => m.uuid === r.key);
                            if (root) renameRootInline(root, text);
                        } else if (r.kind === 'collider') {
                            const root = parts().find(m => m.uuid === r.rootId);
                            if (root) renameColliderInline(root, r.boxId, text, resolveTargetGroup(root, r.targetId));
                        }
                    }),
                    cancelRename() { this.renaming = null; },
                    blank:guarded(newPart),load:guarded(importPart),edit:guarded(configure),place:guarded(place),
                    reuse:guarded(reuseRoot),goRoot:guarded(editRootPart),
                    addBox:guarded(function() {
                        const root = parts().find(m => m.uuid === this.activeRootId);
                        check(root, '请先在下栏选择一个注册根零件');
                        addColliderToRoot(root, false, null, resolveTargetGroup(root));
                    }),
                    fitBox:guarded(function() {
                        const root = parts().find(m => m.uuid === this.activeRootId);
                        check(root, '请先在下栏选择一个注册根零件');
                        fitColliderFromSelection(root, null, resolveTargetGroup(root));
                    }),
                    toggleBox:guarded((rootId, boxId, targetId = '') => {
                        const root = parts().find(m => m.uuid === rootId);
                        if (root) toggleColliderEnabled(root, boxId, resolveTargetGroup(root, targetId));
                    }),
                    delBox:guarded((rootId, boxId, targetId = '') => {
                        const root = parts().find(m => m.uuid === rootId);
                        if (root) deleteCollider(root, boxId, resolveTargetGroup(root, targetId));
                    }),
                    boxMenu:guarded(colliderMenu),
                    selectHandle:guarded((rootId, kind, targetId = '') => {
                        const root = parts().find(m => m.uuid === rootId);
                        if (root) selectSubItem(root, kind, '', -1, targetId);
                    }),
                    selectKf:guarded((rootId, idx, targetId = '') => {
                        const root = parts().find(m => m.uuid === rootId);
                        if (root) selectSubItem(root, 'keyframe', '', idx, targetId);
                    }),
                    addKfFor:guarded((rootId, targetId = '') => {
                        const root = parts().find(m => m.uuid === rootId);
                        if (root) {
                            if (activePart() !== root) focusPart(root);
                            addDoorKeyframeToRoot(root, resolveTargetGroup(root, targetId));
                        }
                    }),
                    delKfFor:guarded((rootId, idx, targetId = '') => {
                        const root = parts().find(m => m.uuid === rootId);
                        if (root) deleteDoorKeyframeFromRoot(root, idx, resolveTargetGroup(root, targetId));
                    }),
                    togglePlayFor:guarded((rootId, targetId = '') => {
                        const root = parts().find(m => m.uuid === rootId);
                        if (!root) return;
                        if (activePart() !== root) focusPart(root);
                        if (targetId && view().subTargetId !== targetId) {
                            selectSubItem(root, 'child', targetId, -1, targetId);
                        } else if (!targetId && view().subTargetId) {
                            clearSubSelection();
                            refreshParts();
                        }
                        playDoor();
                    }),
                    toggleExpand(id) {
                        const next = !this.expanded[id];
                        if (this.$set) this.$set(this.expanded,id,next);
                        else this.expanded = {...this.expanded,[id]:next};
                    },
                    selectChild:guarded((rootId, id) => {
                        const root = parts().find(m => m.uuid === rootId);
                        if (root) selectSubItem(root, 'child', id);
                    }),
                    ejectChild:guarded((rootId,childId) => ejectChildFromRoot(rootId,childId)),
                    startColliderDrag(e, rootId, boxId, targetId = '') {
                        if (this.readOnly || e.button !== 0 || targetId) return;
                        outlinerDrag = {id:e.pointerId, x:e.clientX, y:e.clientY, collider:{rootId, boxId}, active:false, nodes:[], target:null};
                    },
                    toggleFilterReused() {
                        view().onlyActiveRootReused = !view().onlyActiveRootReused;
                        this.onlyActiveRootReused = view().onlyActiveRootReused;
                    },
                    toggleCarriagePreview() {
                        const st = view();
                        st.carriagePreview = !st.carriagePreview;
                        this.carriagePreview = st.carriagePreview;
                        syncCarriagePreview();
                        if (st.carriagePreview) {
                            const exported = parts().filter(g => g.export !== false).length;
                            Blockbench.showQuickMessage(exported ? '车厢预览：仅显示将导出到 .crh 的 ' + exported + ' 个随心导零件' : '车厢预览：当前暂无可导出的随心导零件', 3500);
                        } else {
                            Blockbench.showQuickMessage('已退出车厢预览，恢复显示全部模型');
                        }
                    },
                    menu:guarded(partMenu),link:guarded(linkLegacy),
                    startSplit(e) {
                        if (e.button !== 0) return;
                        const rect = this.$el.getBoundingClientRect();
                        if (rect.height < 80) return;
                        e.currentTarget.setPointerCapture(e.pointerId);
                        this.resizing = {id:e.pointerId,top:rect.top,height:rect.height};
                    },
                    moveSplit(e) {
                        if (!this.resizing || this.resizing.id !== e.pointerId) return;
                        const ratio = (e.clientY - this.resizing.top) / this.resizing.height;
                        this.splitRatio = Math.max(0.2,Math.min(0.8,ratio));
                    },
                    endSplit(e) {
                        if (!this.resizing || this.resizing.id !== e.pointerId) return;
                        this.resizing = null;
                    },
                    toggleTextures() {
                        view().allTextures = !view().allTextures;
                        refreshParts(true);
                    }
                },
                template:`<div class="hx-parts">
                    <div class="hx-pane hx-reused-pane" :class="{'hx-drop-deny':dropTarget && dropTarget.kind==='deny'}" :style="{flex:'0 0 '+Math.round(splitRatio*100)+'%'}">
                        <div class="hx-pane-head">
                            <div class="hx-pane-title"><i class="material-icons">content_copy</i><span>复用零件</span><small>({{ filteredReused.length }}<template v-if="filteredReused.length!==reusedRows.length">/{{ reusedRows.length }}</template>)</small></div>
                            <button v-if="reusedGroups.length" @click="toggleAllReusedGroups" :title="allReusedCollapsed ? '展开全部复用分组' : '折叠全部复用分组'"><i class="material-icons">{{ allReusedCollapsed ? 'unfold_more' : 'unfold_less' }}</i></button>
                            <button v-if="reusedRows.length" @click="toggleFilterReused" :class="{'hx-current':onlyActiveRootReused}" title="仅显示当前选中根零件的复用实例"><i class="material-icons">filter_alt</i></button>
                            <button @click="toggleCarriagePreview" :class="{'hx-current':carriagePreview}" :title="carriagePreview ? '退出车厢预览（恢复显示全部模型）' : '车厢预览：仅显示实际会导出到 .crh 的随心导零件'"><i class="material-icons">train</i></button>
                            <button v-if="!readOnly && rootRows.length" @click="place" title="批量放置 / 阵列复用"><i class="material-icons">view_module</i></button>
                        </div>
                        <div v-if="dropTarget && dropTarget.kind==='deny'" class="hx-drop-banner hx-deny">复用零件不可修改 · 请拖入下栏注册根零件</div>
                        <div class="hx-line">
                            <input type="search" v-model="reusedQuery" placeholder="搜索复用件或坐标 XYZ…" @keydown.stop>
                        </div>
                        <div class="hx-items">
                            <template v-for="grp in reusedGroups">
                                <div :key="'rg-'+grp.rootId" class="hx-row hx-reused-group" :class="{'hx-has-active':grp.collapsed && grp.hasActive}">
                                    <button class="hx-caret" @click.stop="toggleReusedGroup(grp.rootId)" :title="grp.collapsed ? '展开此零件的复用实例' : '折叠此零件的复用实例'">
                                        <i class="material-icons">{{ grp.collapsed ? 'chevron_right' : 'expand_more' }}</i>
                                    </button>
                                    <button class="hx-name" @click="toggleReusedGroup(grp.rootId)" :title="grp.rootName+' · 共 '+grp.count+' 个复用实例（点击折叠/展开）'">
                                        <i class="material-icons">{{ grp.icon }}</i><span>{{ grp.rootName }}</span>
                                        <small class="hx-count">×{{ grp.count }}</small>
                                    </button>
                                    <button v-if="!readOnly" class="hx-add-reuse" @click.stop="reuse(grp.rootId)" title="再复用一件"><i class="material-icons">add_circle_outline</i></button>
                                    <button v-if="!readOnly" @click.stop="goRoot(grp.rootId)" title="前往编辑对应根零件"><i class="material-icons">edit</i></button>
                                </div>
                                <div v-if="!grp.collapsed" :key="'rg-items-'+grp.rootId" class="hx-reused-children">
                                    <div v-for="item in grp.items" :key="item.id" class="hx-row hx-reused-row" :data-part-id="item.id" @contextmenu.prevent.stop="menu($event,item.id)"
                                        :class="{'hx-current':item.id===active,'hx-off':item.disabled}">
                                        <button class="hx-name" @click="choose(item.id)" :title="item.name+'（根零件：'+item.rootName+' · 仅可挪动位置，修改请编辑根零件）'">
                                            <i class="material-icons">{{ item.icon }}</i><span>{{ item.name }}</span>
                                            <small class="hx-pos">{{ item.position }}</small>
                                        </button>
                                        <button v-if="!readOnly" @click.stop="goRoot(item.rootId)" title="前往编辑对应根零件"><i class="material-icons">edit</i></button>
                                        <button v-if="!readOnly" @click.stop="menu($event,item.id)" title="更多操作"><i class="material-icons">more_horiz</i></button>
                                    </div>
                                </div>
                            </template>
                            <p v-if="!reusedRows.length">暂无复用零件。点击下方根零件的 <b>＋</b> 按钮在此添加复用实例（仅移动位置，不可改模型）。</p>
                            <p v-else-if="!filteredReused.length">未找到匹配的复用零件</p>
                        </div>
                    </div>
                    <div class="hx-splitter" :class="{'hx-dragging':!!resizing}" title="上下拖动调整分栏比例"
                        @pointerdown.stop.prevent="startSplit" @pointermove.stop="moveSplit"
                        @pointerup.stop="endSplit" @pointercancel="resizing=null"></div>
                    <div class="hx-pane hx-root-pane" :class="{'hx-drop-new':dropTarget && dropTarget.kind==='new-root'}" style="flex:1 1 0px;">
                        <div class="hx-pane-head">
                            <div class="hx-pane-title"><i class="material-icons">widgets</i><span>根零件</span><small>({{ rootRows.length }})</small></div>
                            <template v-if="!readOnly">
                                <button @click="blank" title="新建注册根零件"><i class="material-icons">add</i></button>
                                <button @click="load" title="导入模型为根零件"><i class="material-icons">file_open</i></button>
                                <button @click="edit" title="将右侧已选模型定义为新根零件"><i class="material-icons">add_box</i></button>
                                <button @click="addBox" :disabled="!activeRootId" title="为当前根零件添加 1×1 碰撞箱"><i class="material-icons">check_box_outline_blank</i></button>
                                <button @click="fitBox" :disabled="!activeRootId" title="按当前模型（或选中子模型）包围盒自动贴合碰撞箱"><i class="material-icons">fit_screen</i></button>
                            </template>
                            <button @click="toggleTextures" :title="allTextures ? '仅显示当前根零件贴图' : '显示全部贴图'">
                                <i class="material-icons">{{ allTextures ? 'collections' : 'image' }}</i>
                            </button>
                        </div>
                        <div v-if="dropTarget && dropTarget.kind==='root'" class="hx-drop-banner">{{ dropTarget.collider ? '松手将碰撞箱移入「'+dropTarget.name+'」' : '松手将 '+dropTarget.count+' 项加入「'+dropTarget.name+'」' }}</div>
                        <div v-else-if="dropTarget && dropTarget.kind==='new-root'" class="hx-drop-banner">松手将 {{ dropTarget.count }} 项新建为注册根零件</div>
                        <div class="hx-line">
                            <input type="search" v-model="rootQuery" placeholder="搜索根零件、碰撞箱 · 支持从右侧拖入模型…" @keydown.stop>
                        </div>
                        <div class="hx-items">
                            <template v-for="row in filteredRoots">
                                <div :key="row.key" class="hx-row hx-root-row" :data-part-id="row.id" @contextmenu.prevent.stop="menu($event,row.id)"
                                    :class="{'hx-current':row.id===active && !subKind,'hx-off':row.disabled,'hx-drop-target':dropTarget && dropTarget.kind==='root' && dropTarget.id===row.id}">
                                    <button class="hx-caret" @click.stop="toggleExpand(row.id)" :title="expanded[row.id]?'收起内部子项':'展开内部模型 / 碰撞箱 / 控制点'">
                                        <i class="material-icons">{{ expanded[row.id] ? 'expand_more' : 'chevron_right' }}</i>
                                    </button>
                                    <input v-if="renaming && renaming.kind==='root' && renaming.key===row.id" class="hx-rename-in"
                                        v-model="renameText" @blur="commitRename" @keydown.stop @keydown.enter.prevent="commitRename" @keydown.esc.prevent="cancelRename">
                                    <button v-else class="hx-name" @click="clickRoot(row)" :title="row.name+'（双击重命名 · '+row.childCount+' 个模型 · 格 '+row.position+' · 支持从右侧拖入）'">
                                        <i class="material-icons">{{ row.icon }}</i><span>{{ row.name }}</span>
                                        <span v-if="row.lampBadge" class="hx-badge hx-b-lamp">{{ row.lampBadge }}</span>
                                        <span v-if="row.layerBadge" class="hx-badge" :class="'hx-b-'+row.layerKind">{{ row.layerBadge }}</span>
                                        <small v-if="row.reusedCount" class="hx-count" :title="'已在上方复用 '+row.reusedCount+' 次'">×{{ row.reusedCount+1 }}</small>
                                        <small v-else class="hx-pos">{{ row.childCount }}</small>
                                    </button>
                                    <button v-if="!readOnly" class="hx-add-reuse" @click.stop="reuse(row.id)" title="在上方复用此零件并摆放位置"><i class="material-icons">add_circle_outline</i></button>
                                    <button v-if="!readOnly" @click.stop="menu($event,row.id)" title="更多操作"><i class="material-icons">more_horiz</i></button>
                                </div>
                                <div v-if="expanded[row.id]" :key="row.key+'-children'" class="hx-children">
                                    <div class="hx-child-row hx-handle-anchor"
                                        :class="{'hx-current':row.id===active && subKind==='anchor'}">
                                        <button class="hx-name" @click="selectHandle(row.id, 'anchor')" :title="'选中并在 3D 视口拖动基准方块（当前格 '+row.position+'）'">
                                            <i class="material-icons">my_location</i><span>基准方块</span>
                                            <small class="hx-pos">{{ row.position }}</small>
                                        </button>
                                    </div>
                                    <div v-for="h in row.handles" :key="h.kind" class="hx-child-row"
                                        :class="['hx-handle-'+h.color, {'hx-current':row.id===active && !subTargetId && subKind===h.kind}]">
                                        <button class="hx-name" @click="selectHandle(row.id, h.kind)" :title="'点击选中并在 3D 视口调整'+h.label">
                                            <i class="material-icons">{{ h.icon }}</i><span>{{ h.label }}</span>
                                        </button>
                                    </div>
                                    <div v-for="kf in row.keyframes" :key="'kf-'+kf.index" class="hx-child-row hx-handle-kf"
                                        :class="{'hx-current':row.id===active && !subTargetId && subKind==='keyframe' && kfIndex===kf.index}">
                                        <button class="hx-name" @click="selectKf(row.id, kf.index)" :title="'选中并在 3D 视口调整'+kf.label+'（'+kf.pct+'%）'">
                                            <i class="material-icons">adjust</i><span>{{ kf.label }}</span>
                                            <small class="hx-pos">{{ kf.pct }}%</small>
                                        </button>
                                        <button v-if="kf.index===0" class="hx-eye" @click.stop="togglePlayFor(row.id)" :title="row.id===active && !subTargetId && doorPlaying ? '暂停开门预览' : '播放开关门预览'">
                                            <i class="material-icons">{{ row.id===active && !subTargetId && doorPlaying ? 'pause' : 'play_arrow' }}</i>
                                        </button>
                                        <button v-if="!readOnly && kf.index===0" class="hx-eye" @click.stop="addKfFor(row.id)" title="新增中间关键帧">
                                            <i class="material-icons">add</i>
                                        </button>
                                        <button v-if="!readOnly && kf.deletable" class="hx-eject" @click.stop="delKfFor(row.id, kf.index)" title="删除此关键帧">
                                            <i class="material-icons">close</i>
                                        </button>
                                    </div>
                                    <div v-for="cb in row.colliders" :key="cb.id" class="hx-child-row hx-collider-row"
                                        :class="{'hx-collider-door':cb.door,'hx-off':!cb.enabled,'hx-current':row.id===active && !subTargetId && subKind==='collider' && subId===cb.id}"
                                        @pointerdown="startColliderDrag($event, row.id, cb.id)"
                                        @contextmenu.prevent.stop="boxMenu($event, row.id, cb.id)">
                                        <input v-if="renaming && renaming.kind==='collider' && renaming.key===row.id+':'+cb.id" class="hx-rename-in"
                                            v-model="renameText" @blur="commitRename" @keydown.stop @keydown.enter.prevent="commitRename" @keydown.esc.prevent="cancelRename">
                                        <button v-else class="hx-name" @click="clickCollider(row.id, cb)" :title="cb.name+'（双击重命名 · 选中后在 3D 视口显示与拖拽 · 可拖到其他根零件）'">
                                            <i class="material-icons">{{ cb.door ? 'sensor_door' : 'crop_free' }}</i><span>{{ cb.name }}</span>
                                        </button>
                                        <button v-if="!readOnly" class="hx-eye" @click.stop="toggleBox(row.id, cb.id)" :title="cb.enabled?'禁用此碰撞箱':'启用此碰撞箱'">
                                            <i class="material-icons">{{ cb.enabled ? 'visibility' : 'visibility_off' }}</i>
                                        </button>
                                        <button v-if="!readOnly" class="hx-eject" @click.stop="delBox(row.id, cb.id)" title="删除此碰撞箱">
                                            <i class="material-icons">close</i>
                                        </button>
                                    </div>
                                    <template v-for="child in row.children">
                                        <div v-if="child.itemKind==='handle'" :key="child.key" class="hx-child-row"
                                            :style="{paddingLeft:(child.depth*10)+'px'}"
                                            :class="['hx-handle-'+child.color, {'hx-current':row.id===active && subTargetId===child.targetId && subKind===child.kind}]">
                                            <button class="hx-name" @click="selectHandle(row.id, child.kind, child.targetId)" :title="'点击选中并在 3D 视口调整子目录'+child.label">
                                                <i class="material-icons">{{ child.icon }}</i><span>{{ child.label }}</span>
                                            </button>
                                        </div>
                                        <div v-else-if="child.itemKind==='keyframe'" :key="child.key" class="hx-child-row hx-handle-kf"
                                            :style="{paddingLeft:(child.depth*10)+'px'}"
                                            :class="{'hx-current':row.id===active && subTargetId===child.targetId && subKind==='keyframe' && kfIndex===child.index}">
                                            <button class="hx-name" @click="selectKf(row.id, child.index, child.targetId)" :title="'选中并在 3D 视口调整子目录'+child.label+'（'+child.pct+'%）'">
                                                <i class="material-icons">adjust</i><span>{{ child.label }}</span>
                                                <small class="hx-pos">{{ child.pct }}%</small>
                                            </button>
                                            <button v-if="child.index===0" class="hx-eye" @click.stop="togglePlayFor(row.id, child.targetId)" :title="row.id===active && subTargetId===child.targetId && doorPlaying ? '暂停开门预览' : '播放此子目录开关门预览'">
                                                <i class="material-icons">{{ row.id===active && subTargetId===child.targetId && doorPlaying ? 'pause' : 'play_arrow' }}</i>
                                            </button>
                                            <button v-if="!readOnly && child.index===0" class="hx-eye" @click.stop="addKfFor(row.id, child.targetId)" title="新增中间关键帧">
                                                <i class="material-icons">add</i>
                                            </button>
                                            <button v-if="!readOnly && child.deletable" class="hx-eject" @click.stop="delKfFor(row.id, child.index, child.targetId)" title="删除此关键帧">
                                                <i class="material-icons">close</i>
                                            </button>
                                        </div>
                                        <div v-else-if="child.itemKind==='collider'" :key="child.key" class="hx-child-row hx-collider-row"
                                            :style="{paddingLeft:(child.depth*10)+'px'}"
                                            :class="{'hx-collider-door':child.door,'hx-off':!child.enabled,'hx-current':row.id===active && subTargetId===child.targetId && subKind==='collider' && subId===child.id}"
                                            @contextmenu.prevent.stop="boxMenu($event, row.id, child.id, child.targetId)">
                                            <input v-if="renaming && renaming.kind==='collider' && renaming.key===child.targetId+':'+child.id" class="hx-rename-in"
                                                v-model="renameText" @blur="commitRename" @keydown.stop @keydown.enter.prevent="commitRename" @keydown.esc.prevent="cancelRename">
                                            <button v-else class="hx-name" @click="clickCollider(row.id, child, child.targetId)" :title="child.name+'（子目录碰撞箱 · 双击重命名 · 选中后在 3D 视口调整）'">
                                                <i class="material-icons">{{ child.door ? 'sensor_door' : 'crop_free' }}</i><span>{{ child.name }}</span>
                                            </button>
                                            <button v-if="!readOnly" class="hx-eye" @click.stop="toggleBox(row.id, child.id, child.targetId)" :title="child.enabled?'禁用此碰撞箱':'启用此碰撞箱'">
                                                <i class="material-icons">{{ child.enabled ? 'visibility' : 'visibility_off' }}</i>
                                            </button>
                                            <button v-if="!readOnly" class="hx-eject" @click.stop="delBox(row.id, child.id, child.targetId)" title="删除此碰撞箱">
                                                <i class="material-icons">close</i>
                                            </button>
                                        </div>
                                        <div v-else :key="child.key" class="hx-child-row"
                                            :style="{paddingLeft:(child.depth*10)+'px'}"
                                            :class="{'hx-current':row.id===active && subKind==='child' && subId===child.id}">
                                            <button class="hx-name" @click="selectChild(row.id, child.id)" :title="child.isGroup ? '选中子目录「'+child.name+'」（可独立设置门、车钩、碰撞箱、材质与车灯）' : '选中「'+child.name+'」（可在右侧属性栏单独标记材质与车灯）'">
                                                <i class="material-icons">{{ child.icon }}</i><span>{{ child.name }}</span>
                                                <span v-if="child.roleBadge" class="hx-badge" :class="'hx-b-'+child.role">{{ child.roleBadge }}</span>
                                                <span v-if="child.lampBadge" class="hx-badge hx-b-lamp">{{ child.lampBadge }}</span>
                                                <span v-if="child.layerBadge" class="hx-badge" :class="'hx-b-'+child.layerKind">{{ child.layerBadge }}</span>
                                                <small v-if="child.count" class="hx-pos">{{ child.count }}</small>
                                            </button>
                                            <button v-if="!readOnly && child.direct" class="hx-eject" @click.stop="ejectChild(row.id,child.id)" title="移出此零件（退回右侧原版大纲顶层）">
                                                <i class="material-icons">close</i>
                                            </button>
                                        </div>
                                    </template>
                                    <p v-if="!row.children.length">暂无模型 · 直接从右侧原版大纲把模型拖到上方行名即可加入</p>
                                </div>
                            </template>
                            <p v-if="!rootRows.length">新建、导入，或直接把右侧原版大纲的模型拖到这里创建根零件。</p>
                            <p v-else-if="!filteredRoots.length">未找到注册根零件</p>
                        </div>
                        <div class="hx-line hx-foot" v-if="legacy && !readOnly">
                            <span class="hx-clip">检测到 {{ legacyCount }} 件相同旧版零件</span>
                            <button class="hx-link" @click="link" title="关联相同的旧版零件（第 1 件为根零件，其余进入上方复用）">关联 {{ legacyCount }} 件</button>
                        </div>
                    </div>
                </div>`
            }
        });
        installLeftNav();
        installViewport();
        for (const [event,fn] of Object.entries(viewEvents)) Blockbench.on(event,fn);
        Codecs.project.on('parsed',resetView);
        syncLeftSidebar();
        refreshParts();
    }
    function definitionFields(s) {
        const door = f => f?.role === 'door', fold = f => door(f) && f.motion === 'folding';
        const hook = f => f?.role === 'coupler', custom = f => f?.collision === 'custom';
        return {
            role: select('零件特性', {static:'静态件', door:'车门', coupler:'车钩'}, s.role),
            motion: select('门型', {sliding:'平移门', plug:'塞拉门', folding:'折叠门'}, s.motion, door),
            direction: select('滑动方向 / 转轴', directions, s.direction, door),
            outward: select('推出方向', directions, s.outward, f => door(f) && f.motion === 'plug'),
            travel: num('滑动距离（格）',s.travel,0.01,16,0.05,f => door(f) && !fold(f)),
            angle: num('打开角度（°）',s.angle,1,360,1,fold),
            pivot: vec('门轴位置（格）',s.pivot,fold),
            ticks: num('开门时长（刻）',s.ticks,2,200,1,door),
            profile: {label:'车钩型号 ID',type:'text',value:s.profile,condition:hook},
            joint: vec('支点（格）',s.joint,hook),
            contact: vec('接触点（格）',s.contact,hook),
            reach: num('最大伸长（格）',s.reach,0,4,0.05,hook),
            collision: select('碰撞与交互', {none:'无',cell:'仅基准格',bounds:'模型外框',custom:'自定义碰撞盒'},s.collision),
            low: vec('最小角（格）',s.low,custom),
            high: vec('最大角（格）',s.high,custom),
            layer: select('渲染层', {auto:'自动',opaque:'不透明',cutout:'镂空',glass:'玻璃'},s.layer),
            opacity: num('玻璃不透明度',s.opacity,0.05,1,0.05,f => f?.layer === 'glass'),
            lamp: select('灯光', {off:'关闭',always:'常亮',headlight:'头灯',taillight:'尾灯'},s.lamp),
            intensity: num('发光强度',s.intensity,1,2.5,0.1,f => f?.lamp !== 'off'),
            allowRotate:{label:'允许旋转',type:'checkbox',value:s.allowRotate},
            allowFlip:{label:'允许翻转',type:'checkbox',value:s.allowFlip}
        };
    }
    function configure() {
        const loose = selectNodesRaw();
        if (loose.length) return createPartFromNodes(loose);
        const selected = activePart() || selectedRoot();
        if (selected) return openInspector(selected);
        check(false, '请先在右侧大纲选中要归为零件的模型或组，或直接拖入左侧下栏');
    }
    function place() {
        const all = parts();
        check(all.length, '请先定义或导入一个零件');
        const reference = activePart() || selectedRoot() || all[0];
        const choices = Object.fromEntries(all.map(g => [g.uuid, (isReused(g)?'[复用] ':'[根] ') + g.name + '  (' + cellOf(g).join(', ') + ')']));
        const repeat = f => f?.mode === 'array';
        ask('place','放置 / 阵列复用零件', {
            source: select('源零件',choices,reference.uuid),
            mode: select('放置方式',{copy:'放置复用实例',array:'线性阵列复用',move:'移动当前实例'},'copy'),
            relative: select('坐标基准', {absolute:'装配体原点',selected:'相对 ' + reference.name},'absolute'),
            target: vec('首件位置 / 偏移（格）', nextCell()),
            count: num('新增件数',3,1,256,1,repeat),
            step: vec('每件步长 XYZ（格）',[0,0,1],repeat),
            facing: select('朝向',{keep:'保留原朝向',north:'北 −Z',east:'东 +X',south:'南 +Z',west:'西 −X'},'keep'),
            half: select('安装面',{keep:'保留安装面',...halves},'keep')
        }, f => {
            const source = all.find(g => g.uuid === f.source);
            walk(source,checkModel);
            const moving = f.mode === 'move';
            const start = f.relative === 'absolute' ? f.target : add(cellOf(reference),f.target);
            const count = repeat(f) ? range(f.count,1,256,'新增件数') : 1;
            check(Number.isInteger(count), '请填写整数件数');
            const targets = Array.from({length:count}, (_,i) => add(start,mul(f.step,i)));
            checkFree(targets, moving ? source : null);
            const s = read(source);
            const q = f.facing === 'keep' ? yawOf(source) : ordinal(FACINGS,f.facing);
            const half = f.half === 'keep' ? s.half : f.half;
            if (moving) setPose(source,targets[0],q,half,s.open);
            else placeCopies(source,targets,q,half);
        });
    }
    function importPart() {
        const project = Project;
        Blockbench.import({type:'Blockbench 零件', extensions:['bbmodel'], multiple:false, resource_id:ID},
            guarded(files => {
                if (!files.length) return;
                const file = files[0];
                const model = autoParseJSON(file.content);
                check(Project === project && model?.meta && model.elements?.length && model.outliner, '需要有效的 Blockbench 模型');
                check(model.elements.every(el => ['cube','mesh'].includes(el.type)), '仅支持由立方体和网格组成的零件');
                const marked = model.groups?.filter(g => g.hexie_part) || [];
                const saved = marked[0];
                check(!saved || (marked.length === 1 && model.outliner.length === 1 && model.outliner[0].uuid === saved.uuid),
                    '该文件是装配体，请用「打开模型」打开，或用 Blockbench 的「导入工程」合并');
                if (saved) { read(saved); yawOf(saved); }
                const sourceCell = saved ? cellOf(saved) : ZERO;
                ask('import','导入模型为一个随心导零件', {
                    name:{label:'零件名',type:'text',value:saved?.name || file.name.replace(/\.bbmodel$/i,'')},
                    base:{...vec('源模型基准格',sourceCell),readonly:!!saved},
                    target:vec('装配体目标格',nextCell())
                }, ({name,base,target}) => {
                    checkFree([target]);
                    grid(base,'源模型基准格');
                    check(name.trim(),'请填写零件名');
                    const offset = mul(sub(target,base),16);
                    function translate(nodes) {
                        for (const node of nodes) {
                            if (typeof node === 'string') continue;
                            if (node.origin || node.name) node.origin = add(node.origin || ZERO,offset);
                            if (node.children) translate(node.children);
                        }
                    }
                    translate(model.outliner);
                    translate(model.groups || []);
                    for (const el of model.elements) {
                        el.origin = add(el.origin || ZERO,offset);
                        el.locked = false;
                        if (el.type === 'cube') {
                            el.from = add(el.from,offset);
                            el.to = add(el.to,offset);
                        }
                    }
                    const uuid = guid();
                    if (saved) {
                        saved.name = name.trim();
                        saved.hexie_part = JSON.stringify({...read(saved),definition:guid(),label:saved.name,reused:false});
                        saved.uuid = model.outliner[0].uuid = uuid;
                    } else {
                        model.groups ||= [];
                        model.groups.push({uuid,name:name.trim(),origin:mul(target,16),hexie_part:JSON.stringify({...defaults,definition:guid(),label:name.trim(),reused:false})});
                        model.outliner = [{uuid,children:model.outliner}];
                    }
                    // This is a model import. Animations and display settings are project-level.
                    delete model.animations;
                    delete model.animation_controllers;
                    delete model.display;
                    Codecs.project.merge(model,file.path);
                    const group = Group.all.find(g => g.uuid === uuid);
                    check(group?.children.length, '未找到导入的模型，请撤销导入后检查大纲');
                    Canvas.updateAll();
                    setLeftTab('hexie');
                    focusPart(group);
                });
            }));
    }
    function exportAssembly() {
        const groups = parts().filter(g => g.export !== false);
        check(groups.length, '请先定义或导入随心导零件');
        const loose = Outliner.root.find(el => el.export !== false && !groups.includes(el));
        check(!loose, '「' + loose?.name + '」未定义为零件，请定义或关闭其导出');
        ask('export','导出 CRH 单车装配体 · ' + groups.length + ' 件', {
            title:{label:'蓝图名称',type:'text',value: Project.name || '随心导装配体'},
            author:{label:'作者',type:'text',value:Project.credit || ''},
            height:num('地板高度',20,10,30,1)
        }, meta => {
            check(Project.view_mode !== 'uv','请先退出 UV 预览模式');
            Canvas.updateAll();
            const assets = new Assets();
            const list = groups.map(g => {
                const info = {name:labelOf(g), xyz:cellOf(g), q:yawOf(g), s:read(g)};
                try { return {...info, ...collectMesh(g,assets,info.s)}; }
                catch (err) { throw new Error(g.name + ' · ' + err.message); }
            });
            const {bytes, proxies} = archive(list,assets,meta);
            Blockbench.export({
                type:'HeXie CRH 3.1', extensions:['crh'], resource_id:ID+'_crh',
                name:meta.title.replace(/[\\/:*?"<>|]/g,'_'), savetype:'binary', content:bytes
            }, () => Blockbench.showQuickMessage('已导出 ' + list.length + ' 件，' + proxies + ' 个碰撞代理，' + assets.entries.size + ' 份资源',5000));
        });
    }
    // Workbench 3D overlay & gizmo engine (aligned with CRH-HeXie ModelWorkbenchGizmoEngine).
    // Helpers use assembly coordinates, while saved part/collider/keyframe fields stay in root part frame.
    let visual = null, visualDrag = null;
    const colors = [0xe84545,0x47c45a,0x3e90ff];
    const turquoise = 0x22dfd0, gold = 0xffbd42, orange = 0xf5b72b, orangeSel = 0xffa624;
    const clamp = (x,lo,hi) => Math.max(lo,Math.min(x,hi));
    const V = a => new THREE.Vector3().fromArray(a);
    const unit = (i,sign=1) => new THREE.Vector3().setComponent(i,sign);
    const axisVector = k => unit(k >> 1,k%2 ? -1 : 1);
    const reverseAxis = k => (k[0]==='+'?'-':'+')+k[1];
    function visualBounds(g) {
        try {
            const box=collectMesh(g);
            return [...box.min,...box.max].every(Number.isFinite) ? box : null;
        } catch { return null; } // Empty/unfinished parts still have a usable anchor cell.
    }
    function orientedPoint(v,p) {
        return V(v.g.origin).addScaledVector(V(rotate([p[0],v.s.half==='top'?1-p[1]:p[1],p[2]],v.q)),16);
    }
    function modelCenter(v) {
        const c = v.bounds ? mul(add(v.bounds.min,v.bounds.max),0.5) : [0,0.5,0];
        return V(v.g.origin).addScaledVector(V(rotate(c,v.q)),16);
    }
    function clearOverlay(v) {
        v.overlay.traverse(obj=>{
            if (obj.geometry && !obj.userData?.sharedGeometry) obj.geometry.dispose();
            if (obj.material) obj.material.dispose();
        });
        v.overlay.clear();
        v.handles.length=0;
        v.axes.root.visible=false;
    }
    function disposePreviewModel(v) {
        if (!v) return;
        if (v.hidden) { v.hidden.visible = v.visible; v.hidden = null; }
        if (v.materials) { for (const m of v.materials) m.dispose(); v.materials = null; }
        if (v.preview) { v.preview.parent?.remove(v.preview); v.preview = null; v.model = null; }
    }
    function endVisual() {
        if (rightDock) { rightDock.picking=false; rightDock.warning=''; }
        if (!visual) return;
        const v=visual;
        visual=visualDrag=null;
        if (v.hoverCanvas) v.hoverCanvas.style.cursor=v.oldCursor;
        disposePreviewModel(v);
        clearOverlay(v);
        disposeGizmo(v.axes);
        v.root.parent?.remove(v.root);
    }
    function ensurePreviewModel(v) {
        const st = view();
        const isSubDoorAnim = !!(v.target && v.target !== v.g && v.s.role === 'door'
            && (st.doorPlaying || st.doorProgress > 1e-4 || st.subKind === 'keyframe'));
        const need = st.previewSurface || isSubDoorAnim || (v.s.role === 'door' && (st.doorPlaying || st.doorProgress > 1e-4 || st.subKind === 'keyframe'));
        if (!need) { disposePreviewModel(v); return; }
        const subsetRoot = isSubDoorAnim ? v.target : null;
        if (v.preview && v.previewSubset !== subsetRoot) disposePreviewModel(v);
        if (!v.preview) {
            v.previewSubset = subsetRoot;
            v.model = previewModel(v.g, subsetRoot);
            v.preview = new THREE.Group();
            v.preview.add(v.model);
            v.root.add(v.preview);
            v.hidden = (subsetRoot || v.g).mesh;
            v.visible = v.hidden.visible;
            v.preview.visible = v.visible !== false;
            v.hidden.visible = false;
            v.materials = [];
            v.meshSurfaces = [];
            v.preview.traverse(obj => {
                if (!obj.isMesh) return;
                const convert = m => {
                    const temp = new THREE.MeshBasicMaterial({
                        map:m?.map || m?.uniforms?.map?.value || null,
                        color:m?.color?.clone?.() || 0xffffff, side:THREE.DoubleSide
                    });
                    temp.userData.base = temp.color.clone();
                    v.materials.push(temp);
                    return temp;
                };
                const mats = Array.isArray(obj.material) ? obj.material.map(convert) : [convert(obj.material)];
                obj.material = Array.isArray(obj.material) ? mats : mats[0];
                v.meshSurfaces.push({el: obj.userData.sourceEl, mats});
            });
        }
        applyAppearance(v);
        updateVisualPose(v);
    }
    // Shade every child mesh according to its effective (inherited or overridden) hexie_surface.
    function applyAppearance(v) {
        if (!v.preview || !v.meshSurfaces) return;
        const previewSurf = view().previewSurface;
        const baseSettings = v.rootS || v.s;
        const liveTarget = v.liveSurfaceTarget || null;
        const isInsideTarget = el => {
            if (!liveTarget) return false;
            let cur = el;
            while (cur && cur !== v.g && cur !== 'root') {
                if (cur === liveTarget) return true;
                cur = cur.parent;
            }
            return false;
        };
        for (const {el, mats} of v.meshSurfaces) {
            let surf = previewSurf && el ? effectiveSurface(el, v.g, baseSettings) : defaults;
            if (previewSurf && liveTarget && isInsideTarget(el)) {
                surf = {...surf, layer:v.s.layer, opacity:v.s.opacity, lamp:v.s.lamp, intensity:v.s.intensity};
            }
            for (const m of mats) {
                m.color.copy(m.userData.base);
                if (previewSurf && surf.lamp !== 'off') m.color.multiplyScalar(surf.intensity);
                m.opacity = previewSurf && surf.layer === 'glass' ? surf.opacity : 1;
                m.transparent = previewSurf && (surf.layer === 'glass' || surf.layer === 'auto');
                m.alphaTest = previewSurf && surf.layer === 'cutout' ? 0.5 : 0.01;
                m.depthWrite = !(previewSurf && surf.layer === 'glass');
                m.needsUpdate = true;
            }
        }
    }
    function visualObject(v,obj,point,order=1100,depthTest=false) {
        obj.raycast=()=>{};
        obj.renderOrder=order;
        obj.material.depthTest=depthTest;
        obj.material.depthWrite=false;
        obj.material.transparent=true;
        if (point) obj.position.copy(point);
        v.overlay.add(obj);
        return obj;
    }
    function line(v,points,color,opacity=1,order=1100,depthTest=false) {
        const geo=new THREE.BufferGeometry().setFromPoints(points);
        return visualObject(v,new THREE.Line(geo,new THREE.LineBasicMaterial({color,opacity})),null,order,depthTest);
    }
    function handle(v,point,color,action,round=false) {
        const geo=round?new THREE.SphereGeometry(0.55,16,10):new THREE.BoxGeometry(1,1,1);
        const obj=visualObject(v,new THREE.Mesh(geo,new THREE.MeshBasicMaterial({color})),point,1115);
        v.handles.push({obj,point,...action});
    }
    function axesAt(v,point,key) {
        v.axes.root.position.copy(point);
        v.axes.root.visible=true;
        v.axes.root.traverse(obj=>obj.renderOrder=1110);
        v.axisKey=key;
    }
    function drawReferenceGrid(v) {
        const ox = v.g.origin[0], oy = v.g.origin[1] + 0.04, oz = v.g.origin[2];
        const half = 6 * 16;
        for (let i = -6; i <= 6; i++) {
            if (i === 0) continue;
            const op = i % 2 === 0 ? 0.36 : 0.18;
            const d = i * 16;
            line(v, [V([ox+d, oy, oz-half]), V([ox+d, oy, oz+half])], 0xb8c2d1, op, 990, true);
            line(v, [V([ox-half, oy, oz+d]), V([ox+half, oy, oz+d])], 0xb8c2d1, op, 990, true);
        }
        // Golden 1x1 anchor footprint
        const by = oy + 0.04;
        line(v, [
            V([ox-8, by, oz-8]), V([ox+8, by, oz-8]),
            V([ox+8, by, oz+8]), V([ox-8, by, oz+8]), V([ox-8, by, oz-8])
        ], 0xffd95a, 0.9, 992, true);
        // Red X and Blue Z center axes
        const ay = oy + 0.06;
        line(v, [V([ox-half, ay, oz]), V([ox+half, ay, oz])], 0xf24752, 0.85, 993, true);
        line(v, [V([ox, ay, oz-half]), V([ox, ay, oz+half])], 0x4794fa, 0.85, 993, true);
    }
    function resolveColliderList(v, s) {
        if (v.target && v.target !== v.g) return Array.isArray(s.colliders) ? s.colliders : [];
        if (Array.isArray(s.colliders)) return s.colliders;
        if (s.collision === 'none') return [];
        if (s.collision === 'cell') return [{id:'legacy_cell', name:'基准格碰撞箱', low:[0,0,0], high:[1,1,1], enabled:true}];
        if (s.collision === 'custom') return [{id:'legacy_custom', name:'碰撞箱_1', low:[...s.low], high:[...s.high], enabled:true}];
        const b = v.bounds;
        if (!b) return [{id:'legacy_bounds', name:'自动贴合外框', low:[0,0,0], high:[1,1,1], enabled:true}];
        const raw = collisionBox({s:{...s, colliders:null, collision:'bounds'}, q:0, min:b.min, max:b.max});
        const local = s.half === 'top' ? transformBox(raw, ([x,y,z]) => [x,1-y,z]) : raw;
        return [{id:'legacy_bounds', name:'自动贴合外框', low:local.slice(0,3), high:local.slice(3), enabled:true}];
    }
    function drawAnchorHandle(v) {
        const xyz = v.anchorPreview || cellOf(v.g);
        const center = V(add(mul(xyz, 16), [0, 8, 0]));
        const color = v.anchorError ? 0xff4343 : 0x13d9df;
        const geometry = new THREE.BoxGeometry(16, 16, 16);
        visualObject(v, new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
            color, opacity: v.anchorError ? 0.24 : 0.16
        })), center, 1098);
        visualObject(v, new THREE.LineSegments(new THREE.EdgesGeometry(geometry), new THREE.LineBasicMaterial({
            color, opacity: 1
        })), center, 1099);
        // Highlight every visible mesh belonging to this root part so alignment is effortless
        if (v.g.mesh) {
            Project.model_3d.updateMatrixWorld?.(true);
            v.g.mesh.updateWorldMatrix?.(true, true);
            const invRoot = Project.model_3d.matrixWorld.clone().invert();
            const applyLocal = (obj, mat) => {
                obj.matrixAutoUpdate = false;
                if (typeof obj.matrix.copy === 'function') obj.matrix.copy(mat);
                else obj.matrix = mat;
                obj.matrixWorldNeedsUpdate = true;
            };
            walk(v.g, n => {
                if (n instanceof Group || n.visibility === false || n.export === false || !n.mesh?.geometry) return;
                const localMat = invRoot.clone().multiply(n.mesh.matrixWorld);
                const tint = visualObject(v, new THREE.Mesh(n.mesh.geometry, new THREE.MeshBasicMaterial({
                    color: 0xffe055, opacity: 0.22, side: THREE.DoubleSide
                })), null, 1095);
                tint.userData.sharedGeometry = true;
                applyLocal(tint, localMat);
                const wire = visualObject(v, new THREE.LineSegments(new THREE.EdgesGeometry(n.mesh.geometry, 25),
                    new THREE.LineBasicMaterial({color: 0xffdd44, opacity: 0.95})), null, 1096);
                applyLocal(wire, localMat.clone());
            });
            if (v.bounds) {
                const mc = modelCenter(v);
                if (mc.distanceTo ? mc.distanceTo(center) > 4 : mc.clone().sub(center).length() > 4) {
                    line(v, [center, mc], 0xffdd44, 0.78, 1097);
                    visualObject(v, new THREE.Mesh(new THREE.SphereGeometry(0.9, 10, 8),
                        new THREE.MeshBasicMaterial({color: 0xffdd44, opacity: 0.95})), mc, 1098);
                }
            }
        }
        axesAt(v, center, 'anchor');
        if (v.anchorError && rightDock) rightDock.warning = v.anchorError;
    }
    function drawColliders(v, pose, progress) {
        const st = view(), s = v.s;
        const selectedId = st.subKind === 'collider' ? st.subId : '';
        if (!st.showColliders && !selectedId) return;
        const list = resolveColliderList(v, s);
        if (!list.length) return;
        const reserved = new Set(parts().filter(g => g !== v.g && g.export !== false).map(g => cellOf(g).join()));
        const xyz = cellOf(v.g);
        const isDoor = s.role === 'door';
        for (const item of list) {
            const isSel = item.id === selectedId;
            if (!st.showColliders && !isSel) continue;
            if (!item.enabled && !isSel) continue;
            let orientedBox;
            try {
                orientedBox = transformBox([...item.low, ...item.high], ([x,y,z]) => rotate([x, s.half==='top'?1-y:y, z], v.q));
            } catch { continue; }
            let conflict = false;
            if (item.enabled) {
                try {
                    const hit = proxies([orientedBox], pose).find(p => reserved.has(add(p.delta, xyz).join()));
                    if (hit) {
                        conflict = true;
                        if (rightDock) rightDock.warning = '碰撞「' + item.name + '」占用了其他基准格 (' + add(hit.delta, xyz).join(', ') + ')';
                    }
                } catch (err) { conflict = true; if (rightDock) rightDock.warning = err.message; }
            }
            const shownBox = isDoor && progress > 1e-4 ? animatedBox(orientedBox, pose, progress) : orientedBox;
            const center = V(v.g.origin).add(V(mul(sub(add(shownBox.slice(0,3), shownBox.slice(3)), [1,0,1]), 8)));
            const size = mul(sub(shownBox.slice(3), shownBox.slice(0,3)), 16);
            const color = conflict ? 0xf74746 : !item.enabled ? 0x9aa5b5 : isSel ? orangeSel : isDoor ? turquoise : orange;
            const geometry = new THREE.BoxGeometry(...size);
            visualObject(v, new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
                color, opacity: !item.enabled ? 0.05 : isSel ? 0.22 : 0.11
            })), center, isSel ? 1098 : 1094);
            visualObject(v, new THREE.LineSegments(new THREE.EdgesGeometry(geometry), new THREE.LineBasicMaterial({
                color, opacity: !item.enabled ? 0.45 : isSel ? 1 : 0.78
            })), center, isSel ? 1099 : 1095);
            if (isSel && progress <= 1e-4) {
                for (let i = 0; i < 3; i++) for (const sign of [-1, 1]) {
                    const pt = center.clone().addScaledVector(unit(i), sign * size[i] / 2);
                    handle(v, pt, colors[i], {key:'face', boxId:item.id, dir:unit(i), sign});
                }
                handle(v, center, orangeSel, {key:'box', boxId:item.id}, true);
                axesAt(v, center, 'box');
            }
        }
    }
    function drawFoldingHinge(v, pose) {
        const st = view(), s = v.s;
        if (s.role !== 'door' || s.motion !== 'folding') return;
        const isSel = st.subKind === 'hinge';
        const rodCol = isSel ? 0x2ef0ff : 0xffb820;
        const capCol = isSel ? 0xffe040 : 0xffcc3d;
        const arcCol = isSel ? 0x59f5ff : 0xffc233;
        const p = orientedPoint(v, s.pivot);
        const dir = axisVector(pose.move);
        const axisIdx = pose.move >> 1;
        const axVec = unit(axisIdx, 1);
        // Orthonormal basis (u, v) perpendicular to signed rotation axis dir (u x v = +dir)
        const basisMap = [
            [[0,1,0],[0,0,1]], [[0,1,0],[0,0,-1]],
            [[1,0,0],[0,0,-1]], [[1,0,0],[0,0,1]],
            [[1,0,0],[0,1,0]], [[1,0,0],[0,-1,0]]
        ];
        const [uArr, vArr] = basisMap[pose.move];
        const uVec = V(uArr), vVec = V(vArr);
        let lo = axisIdx === 1 ? -3.2 : -12.8, hi = axisIdx === 1 ? 28.8 : 12.8;
        if (v.bounds) {
            const pMin = orientedPoint(v, [v.bounds.min[0], s.half==='top'?1-v.bounds.max[1]:v.bounds.min[1], v.bounds.min[2]]);
            const pMax = orientedPoint(v, [v.bounds.max[0], s.half==='top'?1-v.bounds.min[1]:v.bounds.max[1], v.bounds.max[2]]);
            const a0 = pMin.clone().sub(p).dot(axVec), a1 = pMax.clone().sub(p).dot(axVec);
            lo = Math.min(Math.min(a0, a1) - 2.4, -2.4);
            hi = Math.max(Math.max(a0, a1) + 2.4, 2.4);
            if (hi - lo < 9.6) { const mid = (lo + hi) / 2; lo = mid - 4.8; hi = mid + 4.8; }
        }
        const p0 = p.clone().addScaledVector(axVec, lo);
        const p1 = p.clone().addScaledVector(axVec, hi);
        line(v, [p0, p1], rodCol, 0.98, 1102);
        // 4 barrel sleeve lines
        const sr = isSel ? 0.45 : 0.35;
        for (const [su, sv] of [[sr,0],[-sr,0],[0,sr],[0,-sr]]) {
            const off = uVec.clone().multiplyScalar(su).addScaledVector(vVec, sv);
            line(v, [p0.clone().add(off), p1.clone().add(off)], capCol, 0.85, 1101);
        }
        // End caps
        const capSz = isSel ? 1.5 : 1.2;
        const capGeo = new THREE.BoxGeometry(capSz, capSz, capSz);
        visualObject(v, new THREE.Mesh(capGeo, new THREE.MeshBasicMaterial({color:capCol, opacity:0.92})), p0, 1103);
        visualObject(v, new THREE.Mesh(capGeo.clone(), new THREE.MeshBasicMaterial({color:capCol, opacity:0.92})), p1, 1103);
        // Center diamond octahedron
        const dr = isSel ? 1.7 : 1.3;
        const dTop = p.clone().addScaledVector(axVec, dr), dBot = p.clone().addScaledVector(axVec, -dr);
        const ring = [
            p.clone().addScaledVector(uVec, dr), p.clone().addScaledVector(vVec, dr),
            p.clone().addScaledVector(uVec, -dr), p.clone().addScaledVector(vVec, -dr)
        ];
        for (let i = 0; i < 4; i++) {
            const cur = ring[i], nxt = ring[(i + 1) & 3];
            line(v, [dTop, cur], rodCol, 0.95, 1103);
            line(v, [dBot, cur], rodCol, 0.95, 1103);
            line(v, [cur, nxt], capCol, 0.9, 1103);
        }
        // 90-degree swing direction arc + arrowhead at mid-span
        const mid = p.clone().addScaledVector(axVec, (lo + hi) * 0.5);
        const arcR = 5.8;
        const arcPts = Array.from({length:17}, (_, i) => {
            const ang = (Math.PI * 0.5 * i) / 16;
            return mid.clone().addScaledVector(uVec, Math.cos(ang) * arcR).addScaledVector(vVec, Math.sin(ang) * arcR);
        });
        line(v, arcPts, arcCol, 0.95, 1103);
        const tip = arcPts[arcPts.length - 1];
        const wingA = tip.clone().addScaledVector(uVec, 1.5).addScaledVector(vVec, 1.0);
        const wingB = tip.clone().addScaledVector(uVec, 1.5).addScaledVector(vVec, -1.0);
        line(v, [tip, wingA], arcCol, 0.95, 1103);
        line(v, [tip, wingB], arcCol, 0.95, 1103);
        if (isSel) {
            handle(v, p, turquoise, {key:'pivot'}, true);
            axesAt(v, p, 'pivot');
        }
    }
    function drawCouplerGuides(v, pose) {
        const st = view(), s = v.s;
        if (s.role !== 'coupler') return;
        const selPivot = st.subKind === 'coupler_pivot';
        const selContact = st.subKind === 'coupler_contact';
        const joint = orientedPoint(v, s.joint);
        const contact = orientedPoint(v, s.contact);
        const dir = contact.clone().sub(joint);
        if (dir.lengthSq() < 1e-10) dir.copy(V(rotate([0, 0, -1], v.q)));
        dir.normalize();
        const end = contact.clone().addScaledVector(dir, s.reach * 16);
        // Lever arm link + reach extension line
        line(v, [joint, contact], 0x73ebdc, 0.82, 1101);
        line(v, [contact, end], 0xc594ff, 0.85, 1101);
        // 1. Vertical coupler pivot rod + caps + center diamond
        const pCol = selPivot ? 0xffe033 : 0x24e0bd;
        const hh = 5.8;
        const pBot = joint.clone().add(V([0, -hh, 0])), pTop = joint.clone().add(V([0, hh, 0]));
        line(v, [pBot, pTop], pCol, 0.98, 1102);
        const capSz = selPivot ? 1.5 : 1.2;
        const capGeo = new THREE.BoxGeometry(capSz, capSz, capSz);
        visualObject(v, new THREE.Mesh(capGeo, new THREE.MeshBasicMaterial({color:pCol, opacity:0.92})), pBot, 1103);
        visualObject(v, new THREE.Mesh(capGeo.clone(), new THREE.MeshBasicMaterial({color:pCol, opacity:0.92})), pTop, 1103);
        const dr = selPivot ? 1.6 : 1.2;
        const ring = [
            joint.clone().add(V([dr,0,0])), joint.clone().add(V([0,0,dr])),
            joint.clone().add(V([-dr,0,0])), joint.clone().add(V([0,0,-dr]))
        ];
        const dTop = joint.clone().add(V([0,dr,0])), dBot = joint.clone().add(V([0,-dr,0]));
        for (let i = 0; i < 4; i++) {
            line(v, [dTop, ring[i]], pCol, 0.95, 1103);
            line(v, [dBot, ring[i]], pCol, 0.95, 1103);
            line(v, [ring[i], ring[(i+1)&3]], pCol, 0.85, 1103);
        }
        // 2. Contact mating plane quad + crosshair + outward arrow
        const cCol = selContact ? 0xffeb3d : 0xff6b2e;
        const fVec = [[0,0,-1],[1,0,0],[0,0,1],[-1,0,0]][pose.facing];
        const fx = fVec[0], fz = fVec[2], rx = -fz, rz = fx;
        const qr = 2.9;
        const c00 = contact.clone().add(V([-rx*qr, -qr, -rz*qr]));
        const c10 = contact.clone().add(V([rx*qr, -qr, rz*qr]));
        const c11 = contact.clone().add(V([rx*qr, qr, rz*qr]));
        const c01 = contact.clone().add(V([-rx*qr, qr, -rz*qr]));
        line(v, [c00, c10, c11, c01, c00], cCol, 0.96, 1103);
        line(v, [c00, c11], cCol, 0.72, 1103);
        line(v, [c10, c01], cCol, 0.72, 1103);
        const slabGeo = new THREE.BoxGeometry(Math.abs(rx)*qr*2 + Math.abs(fx)*0.5, qr*2, Math.abs(rz)*qr*2 + Math.abs(fz)*0.5);
        visualObject(v, new THREE.Mesh(slabGeo, new THREE.MeshBasicMaterial({color:cCol, opacity:selContact?0.34:0.22})), contact, 1101);
        const arrowLen = 6.8;
        const tip = contact.clone().add(V([fx*arrowLen, 0, fz*arrowLen]));
        const wingL = contact.clone().add(V([fx*(arrowLen-1.9)+rx*1.6, 0, fz*(arrowLen-1.9)+rz*1.6]));
        const wingR = contact.clone().add(V([fx*(arrowLen-1.9)-rx*1.6, 0, fz*(arrowLen-1.9)-rz*1.6]));
        line(v, [contact, tip], cCol, 0.98, 1104);
        line(v, [tip, wingL], cCol, 0.98, 1104);
        line(v, [tip, wingR], cCol, 0.98, 1104);
        if (selPivot || selContact) {
            handle(v, joint, 0x24e0bd, {key:'joint'}, true);
            handle(v, contact, 0xff6b2e, {key:'contact'});
            handle(v, end, 0xc594ff, {key:'reach', dir}, true);
            axesAt(v, selPivot ? joint : contact, selPivot ? 'joint' : 'contact');
        }
    }
    function drawKeyframeHandles(v, pose) {
        const st = view(), s = v.s;
        if (s.role !== 'door' || st.subKind !== 'keyframe') return;
        const idx = st.kfIndex;
        const frames = pose.frames;
        if (idx < 0 || idx >= frames.length) return;
        const kf = frames[idx];
        const center = modelCenter(v);
        if (s.motion === 'folding') {
            const p = orientedPoint(v, s.pivot);
            const direction = axisVector(pose.move);
            const radial = center.clone().sub(p);
            radial.addScaledVector(direction, -radial.dot(direction));
            if (radial.length() < 0.001) radial.copy(unit(Math.abs(direction.x) > 0.5 ? 2 : 0));
            radial.setLength(clamp(radial.length(), 10, 48));
            const axisIdx = pose.move >> 1;
            const sign = pose.move % 2 ? -1 : 1;
            const curAngle = kf[4 + axisIdx] * sign;
            const at = deg => p.clone().add(radial.clone().applyAxisAngle(direction, deg * Math.PI / 180));
            const pts = Array.from({length:49}, (_, i) => at(curAngle * i / 48));
            line(v, [p, pts[0]], gold, 0.5, 1104);
            line(v, pts, gold, 0.95, 1104);
            line(v, [p, pts[48]], gold, 0.75, 1104);
            handle(v, pts[48], gold, {key:'kf_angle', kfIndex:idx, center:p, axis:direction, radial}, true);
        } else {
            const pts = frames.map(f => center.clone().addScaledVector(V(f.slice(1,4)), 16));
            line(v, pts, gold, 0.9, 1104);
            const pt = pts[idx];
            handle(v, pt, gold, {key:'kf_pos', kfIndex:idx}, true);
            axesAt(v, pt, 'kf_pos');
        }
    }
    function drawVisual() {
        const v = visual;
        if (!v) return;
        clearOverlay(v);
        if (rightDock) { rightDock.warning = ''; rightDock.picking = false; }
        v.marker = null;
        const st = view();
        const pose = oriented(v.s, v.q);
        if (st.showGrid) drawReferenceGrid(v);
        if (st.subKind === 'anchor') drawAnchorHandle(v);
        if (st.subKind === 'collider' || st.showColliders) drawColliders(v, pose, st.doorProgress);
        if (st.subKind === 'hinge') drawFoldingHinge(v, pose);
        if (st.subKind === 'coupler_pivot' || st.subKind === 'coupler_contact') drawCouplerGuides(v, pose);
        if (st.subKind === 'keyframe') drawKeyframeHandles(v, pose);
        ensurePreviewModel(v);
        sizeHandles(v);
    }
    function updateVisualPose(v) {
        if (!v.preview) return;
        const st = view();
        const pose = oriented(v.s, v.q);
        const frame = sampleDoor(pose.frames, v.s.role === 'door' ? st.doorProgress : 0);
        const p = mul(pose.pivot, 16);
        v.preview.position.fromArray(add(v.g.origin, add(p, mul(frame.slice(1,4), 16))));
        v.preview.rotation.set(...frame.slice(4).map(deg => deg * Math.PI / 180), 'ZYX');
        v.model.position.fromArray(mul(p, -1));
        v.model.rotation.y = -v.q * Math.PI / 2;
    }
    function sizeHandles(v) {
        if (v.axes.root.visible) {
            const length = bbGizmoScale(v.axes.root.position);
            for (const arrow of v.axes.arrows) arrow.scale.setScalar(length);
        }
        for (const h of v.handles) h.obj.scale.setScalar(worldPerPixel(h.point) * (h.key === 'face' ? 10 : 12));
    }
    function visualFrame(now = Date.now()) {
        const v = visual;
        if (!v) return;
        if (v.hidden) v.hidden.visible = false;
        sizeHandles(v);
        const st = view();
        if (v.s.role !== 'door' || !st.doorPlaying) return;
        const seconds = clamp((now - v.time) / 1000, 0, 0.1);
        v.time = now;
        st.doorProgress = clamp(st.doorProgress + v.sign * seconds * 20 / v.s.ticks, 0, 1);
        if (st.doorProgress === 0 || st.doorProgress === 1) v.sign *= -1;
        if (rightDock) rightDock.doorProgress = st.doorProgress;
        updateVisualPose(v);
        // Keep door colliders moving synchronously during playback.
        if (st.showColliders || st.subKind === 'collider') {
            clearOverlay(v);
            const pose = oriented(v.s, v.q);
            if (st.showGrid) drawReferenceGrid(v);
            drawColliders(v, pose, st.doorProgress);
            sizeHandles(v);
        }
    }
    function seekDoor(value) {
        const st = view();
        st.doorPlaying = false;
        st.doorProgress = clamp(Number(value), 0, 1);
        if (rightDock) { rightDock.doorPlaying = false; rightDock.doorProgress = st.doorProgress; }
        if (visual) drawVisual();
    }
    function playDoor() {
        const st = view();
        if (st.doorProgress >= 1) { if (visual) visual.sign = -1; }
        if (st.doorProgress <= 0) { if (visual) visual.sign = 1; }
        st.doorPlaying = !st.doorPlaying;
        if (st.doorPlaying && st.subKind === 'keyframe') {
            if (st.subTargetId) { st.subKind = 'child'; st.subId = st.subTargetId; }
            else { st.subKind = ''; st.subId = ''; }
            st.kfIndex = -1;
        }
        if (visual) { visual.time = Date.now(); drawVisual(); }
        if (rightDock) { rightDock.doorPlaying = st.doorPlaying; syncDock(); }
    }
    function syncOverlay() {
        const g = activePart();
        if (!g || isReused(g) || !strip || !Modes.edit || view().mode !== 'edit') {
            endVisual();
            return;
        }
        const target = resolveTargetGroup(g);
        const rootS = read(g);
        const s = readTargetSettings(g, target), q = yawOf(g);
        const same = visual?.g === g;
        const sign = same ? visual.sign : 1;
        if (same) {
            if (!visualDrag) disposePreviewModel(visual);
            visual.target = target;
            visual.rootS = rootS;
            visual.s = s;
            visual.q = q;
            visual.liveSurfaceTarget = null;
            visual.bounds = visualBoundsFor(g, target);
            drawVisual();
            return;
        }
        endVisual();
        const root = new THREE.Group(), axes = newGizmo(), overlay = new THREE.Group();
        axes.fill.visible = axes.edges.visible = false;
        root.no_export = true;
        Project.model_3d.add(root);
        root.add(overlay);
        visual = {g, target, rootS, s, q, root, axes, overlay, handles:[], sign, time:Date.now(), bounds:visualBoundsFor(g, target)};
        drawVisual();
    }
    function pickTool() {
        const v = visual;
        if (!v || !rightDock) return;
        if (rightDock.picking) { drawVisual(); return; }
        if (view().subKind === 'hinge') seekDoor(0);
        rightDock.picking = true;
        rightDock.warning = '';
        v.pickMeshes = [];
        function visit(n) {
            if (n.visibility === false || n.export === false) return;
            if (n instanceof Group) n.children.forEach(visit);
            else if ((n instanceof Cube || n instanceof Mesh) && n.mesh?.isMesh) v.pickMeshes.push(n.mesh);
        }
        visit(v.g);
        v.marker = visualObject(v, new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 8),
            new THREE.MeshBasicMaterial({color:0xffffff})), null, 1150);
        v.marker.visible = false;
    }
    function surfaceHit(v, preview, e) {
        const ray = rayFor(preview, e);
        const caster = new THREE.Raycaster(ray.origin, ray.direction);
        caster.layers.mask = -1;
        v.g.mesh.updateWorldMatrix(true, true);
        const hit = caster.intersectObjects(v.pickMeshes, false)[0];
        if (v.marker) v.marker.visible = !!hit;
        if (!hit) return null;
        const point = Project.model_3d.worldToLocal(hit.point.clone());
        const step = e.shiftKey ? 0.01 : e.ctrlKey ? 0.1 : 1/16;
        const delta = localDelta(mul(sub(point.toArray(), v.g.origin), 1/16), v.g, true);
        if (v.s.half === 'top') delta[1] += 1;
        const local = delta.map(n => clean(+(Math.round(n / step) * step).toFixed(6)));
        if (v.marker) {
            v.marker.position.copy(view().subKind === 'collider' ? point : orientedPoint(v, local));
            v.marker.scale.setScalar(worldPerPixel(v.marker.position, preview) * 11);
        }
        return {object:hit.object, local};
    }
    function commitPick(preview, e) {
        const v = visual, hit = surfaceHit(v, preview, e);
        if (!hit) { if (rightDock) rightDock.warning = '请点当前零件的模型表面，或按 Esc 取消'; return; }
        const st = view(), tgt = v.target || v.g;
        if (st.subKind === 'collider') {
            const matrix = v.g.mesh.matrixWorld.clone().invert().multiply(hit.object.matrixWorld);
            const box = new THREE.Box3(), p = new THREE.Vector3();
            const geo = hit.object.geometry, position = geo.attributes.position;
            for (let i = 0; i < (geo.index?.count ?? position.count); i++) {
                const k = geo.index ? geo.index.getX(i) : i;
                box.expandByPoint(p.fromBufferAttribute(position, k).applyMatrix4(matrix).multiplyScalar(1/16));
            }
            if (box.isEmpty()) return;
            const raw = collisionBox({s:{...v.s, colliders:null, collision:'bounds'}, q:0, min:box.min.toArray(), max:box.max.toArray()});
            const local = v.s.half === 'top' ? transformBox(raw, ([x,y,z]) => [x,1-y,z]) : raw;
            updateCollider(v.g, st.subId, c => ({...c, low:local.slice(0,3), high:local.slice(3)}), '点选贴合碰撞箱', tgt);
        } else if (st.subKind === 'hinge') {
            syncTargetSettings(v.g, tgt, '设置折页门轴', s => ({...s, pivot:hit.local}));
        } else if (st.subKind === 'coupler_pivot') {
            syncTargetSettings(v.g, tgt, '设置车钩轴', s => ({...s, joint:hit.local}));
        } else if (st.subKind === 'coupler_contact') {
            syncTargetSettings(v.g, tgt, '设置车钩接触面', s => ({...s, contact:hit.local}));
        }
        if (rightDock) rightDock.picking = false;
        refreshParts();
    }
    function projectedHandle(preview, e) {
        const v = visual;
        if (!v) return null;
        const rect = preview.canvas.getBoundingClientRect();
        let found = null, best = 12;
        for (const h of v.handles) {
            const ndc = h.point.clone().project(preview.camera);
            if (Math.abs(ndc.z) > 1) continue;
            const distance = Math.hypot(e.clientX - rect.left - (1 + ndc.x) * rect.width / 2,
                e.clientY - rect.top - (1 - ndc.y) * rect.height / 2);
            if (distance < best) { best = distance; found = h; }
        }
        if (found) return found;
        if (v.axes.root.visible) {
            const i = hitAxis(preview, e, v.axes);
            if (i >= 0) return {key:v.axisKey, point:v.axes.root.position.clone(), dir:unit(i)};
        }
        return null;
    }
    function hasActiveSubGizmo() {
        const k = view().subKind;
        return ['anchor','collider','hinge','coupler_pivot','coupler_contact','keyframe'].includes(k);
    }
    function startVisualDrag(preview, e) {
        if (!hasActiveSubGizmo()) return false;
        const h = projectedHandle(preview, e);
        if (!h) return false;
        capture(e);
        const v = visual, st = view();
        const tid = v.target && v.target !== v.g ? v.target.uuid : '';
        if (h.key === 'joint') selectSubItem(v.g, 'coupler_pivot', '', -1, tid);
        else if (h.key === 'contact') selectSubItem(v.g, 'coupler_contact', '', -1, tid);
        const ray = rayFor(preview, e), normal = ray.direction.clone();
        if (h.key === 'kf_angle') normal.copy(h.axis);
        else if (h.dir) normal.addScaledVector(h.dir, -normal.dot(h.dir));
        if (normal.lengthSq() < 1e-6 || Math.abs(normal.normalize().dot(ray.direction)) < 0.01) {
            if (rightDock) rightDock.warning = '请稍微转动视角后再拖动';
            return true;
        }
        const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, h.point);
        const start = ray.intersectPlane(plane, new THREE.Vector3());
        if (!start) return true;
        const initial = JSON.parse(JSON.stringify(v.s));
        let box = null;
        if (st.subKind === 'collider') {
            const list = resolveColliderList(v, initial);
            const target = list.find(c => c.id === st.subId) || list[0];
            if (target) box = [...target.low, ...target.high];
        }
        const anchorStart = h.key === 'anchor' ? cellOf(v.g) : null;
        visualDrag = {h, preview, plane, start, initial, box, anchorStart, id:e.pointerId, subKind:st.subKind, subId:st.subId, kfIndex:st.kfIndex, changed:false};
        st.doorPlaying = false;
        if (rightDock) rightDock.doorPlaying = false;
        preview.canvas.setPointerCapture?.(e.pointerId);
        return true;
    }
    // Exact snap increments matching ModelWorkbenchEditorState (1/16, Ctrl 0.1, Shift 0.01; rot 15/5/1 deg).
    function dragValue(v, d, hit, e) {
        const {h, initial, box} = d;
        const snap = (n, step) => clean(+(Math.round(n / step) * step).toFixed(7));
        const step = e.shiftKey ? 0.01 : e.ctrlKey ? 0.1 : 1/16;
        const delta = hit.clone().sub(d.start);
        const amount = h.dir ? snap(delta.dot(h.dir) / 16, step) : 0;
        const world = h.dir ? h.dir.clone().multiplyScalar(amount).toArray() : delta.toArray().map(n => snap(n / 16, step));
        const local = localDelta(world, v.g, true);
        if (h.key === 'kf_angle') {
            const frames = activeKeyframes(initial).map(f => [...f]);
            const kf = frames[d.kfIndex];
            if (!kf) return initial;
            const a = d.start.clone().sub(h.center), b = hit.clone().sub(h.center);
            const deg = Math.atan2(a.clone().cross(b).dot(h.axis), a.dot(b)) * 180 / Math.PI;
            const rotStep = e.shiftKey ? 1 : e.ctrlKey ? 5 : 15;
            const dirIdx = ordinal(AXES, initial.direction);
            const axisIdx = dirIdx >> 1;
            const sign = dirIdx % 2 ? -1 : 1;
            const cur = kf[4 + axisIdx] + sign * snap(deg, rotStep);
            kf[4 + axisIdx] = clamp(clean(+cur.toFixed(4)), -720, 720);
            return {...initial, keyframes:frames, angle:extractAngle(initial, frames)};
        }
        if (h.key === 'kf_pos') {
            const frames = activeKeyframes(initial).map(f => [...f]);
            const kf = frames[d.kfIndex];
            if (!kf) return initial;
            for (let i = 0; i < 3; i++) kf[1 + i] = clamp(clean(+(kf[1 + i] + local[i]).toFixed(6)), -16, 16);
            return {...initial, keyframes:frames, travel:extractTravel(initial, frames)};
        }
        if (h.key === 'reach') return {...initial, reach:clamp(+(initial.reach + amount).toFixed(6), 0, 4)};
        if (h.key === 'face' || h.key === 'box') {
            if (!box) return initial;
            const low = box.slice(0,3), high = box.slice(3);
            if (h.key === 'box') {
                for (let i = 0; i < 3; i++) {
                    const n = clamp(local[i], -12 - low[i], 13 - high[i]);
                    low[i] = clean(+(low[i] + n).toFixed(6));
                    high[i] = clean(+(high[i] + n).toFixed(6));
                }
            } else {
                const normal = localDelta(h.dir.clone().multiplyScalar(h.sign).toArray(), v.g, true);
                const i = normal.findIndex(x => x !== 0);
                if (normal[i] < 0) low[i] = clean(+clamp(low[i] + local[i], -12, high[i] - 1/16).toFixed(6));
                else high[i] = clean(+clamp(high[i] + local[i], low[i] + 1/16, 13).toFixed(6));
            }
            if (world.every(n => n === 0)) return initial;
            const list = resolveColliderList(v, initial).map(c => ({...c, low:[...c.low], high:[...c.high]}));
            const idx = d.subId.startsWith('legacy_') ? 0 : list.findIndex(c => c.id === d.subId);
            if (idx >= 0) list[idx] = {...list[idx], low, high};
            return {...initial, collision:'custom', colliders:list};
        }
        return {...initial, [h.key]:add(initial[h.key], local).map(n => clamp(clean(+n.toFixed(6)), -16, 16))};
    }
    function moveVisual(e) {
        const d = visualDrag, v = visual;
        if (!d || d.id !== e.pointerId) return;
        capture(e);
        const hit = rayFor(d.preview, e).intersectPlane(d.plane, new THREE.Vector3());
        if (!hit) return;
        if (d.h.key === 'anchor') {
            const blocks = Math.round(hit.clone().sub(d.start).dot(d.h.dir) / 16);
            const nextXyz = add(d.anchorStart, mul(d.h.dir.toArray(), blocks));
            if (v.anchorPreview && v.anchorPreview.join(',') === nextXyz.join(',')) return;
            v.anchorPreview = nextXyz;
            v.anchorError = '';
            try { validateTargets(anchorChanges(v.g, nextXyz)); }
            catch (err) { v.anchorError = err.message; }
            d.changed = nextXyz.join(',') !== d.anchorStart.join(',');
            drawVisual();
            syncDock();
            return;
        }
        const next = dragValue(v, d, hit, e);
        if (JSON.stringify(next) === JSON.stringify(v.s)) return;
        d.changed = JSON.stringify(next) !== JSON.stringify(d.initial);
        v.s = next;
        drawVisual();
        syncDock(next);
    }
    function finishVisual(e, cancel = false) {
        const d = visualDrag;
        if (!d || !visual) return;
        if (e) capture(e);
        visualDrag = null;
        if (d.preview.canvas.hasPointerCapture?.(d.id)) d.preview.canvas.releasePointerCapture(d.id);
        const v = visual;
        if (d.h.key === 'anchor') {
            const targetXyz = v.anchorPreview;
            const errMsg = v.anchorError;
            v.anchorPreview = null;
            v.anchorError = '';
            if (cancel || !d.changed || !targetXyz || errMsg) {
                if (errMsg && !cancel) Blockbench.showQuickMessage(errMsg, 4500);
                drawVisual();
                syncDock();
                return;
            }
            try {
                setAnchor(v.g, targetXyz);
                view().subKind = 'anchor';
            } catch (err) {
                Blockbench.showQuickMessage(err.message, 4500);
            }
            refreshParts();
            return;
        }
        if (cancel || !d.changed) {
            v.s = d.initial;
            drawVisual();
            syncDock();
            return;
        }
        const finalState = v.s;
        const tgt = v.target || v.g;
        try {
            if (d.subKind === 'collider') {
                const list = resolveColliderList(v, finalState);
                const idx = d.subId.startsWith('legacy_') ? 0 : list.findIndex(c => c.id === d.subId);
                if (idx >= 0) {
                    const edited = list[idx];
                    updateCollider(v.g, d.subId, c => ({...c, low:edited.low, high:edited.high}), '调整碰撞箱', tgt);
                }
            } else if (d.subKind === 'keyframe') {
                const frames = activeKeyframes(finalState);
                if (d.kfIndex >= 0 && d.kfIndex < frames.length) {
                    updateDoorKeyframe(v.g, d.kfIndex, frames[d.kfIndex], '调整车门关键帧', tgt);
                }
            } else if (d.subKind === 'hinge') {
                syncTargetSettings(v.g, tgt, '移动折页门轴', s => ({...s, pivot:finalState.pivot}));
            } else if (d.subKind === 'coupler_pivot' || d.subKind === 'coupler_contact') {
                syncTargetSettings(v.g, tgt, '调整车钩控制点', s => ({...s, joint:finalState.joint, contact:finalState.contact, reach:finalState.reach}));
            }
        } catch (err) {
            if (rightDock) rightDock.warning = err.message;
        }
        refreshParts();
    }
    function hoverVisual(e) {
        const v = visual, p = previewAt(e);
        if (!v || e.buttons) return;
        const isPicking = !!rightDock?.picking;
        if (p && isPicking) surfaceHit(v, p, e);
        const h = p && (isPicking || (hasActiveSubGizmo() && projectedHandle(p, e)));
        if (v.hoverCanvas && (!h || v.hoverCanvas !== p.canvas)) {
            v.hoverCanvas.style.cursor = v.oldCursor;
            v.hoverCanvas = null;
        }
        if (!h || v.hoverCanvas) return;
        v.hoverCanvas = p.canvas;
        v.oldCursor = p.canvas.style.cursor;
        p.canvas.style.cursor = isPicking ? 'crosshair' : 'grab';
    }

    // The viewport strip and gizmos are helpers only. Drags do not change
    // native geometry or the undo stack until the user confirms the preview.
    let strip, draft, drag, gizmo, ghost;
    const faded = [];
    const hiddenForCarriage = [];
    function restoreCarriagePreview() {
        for (const {mesh, wasVisible} of hiddenForCarriage.splice(0)) {
            mesh.visible = wasVisible;
        }
    }
    function syncCarriagePreview() {
        restoreCarriagePreview();
        if (!inWorkspace() || !view().carriagePreview) return;
        const hideMesh = node => {
            if (node.mesh && node.mesh.visible) {
                hiddenForCarriage.push({mesh: node.mesh, wasVisible: true});
                node.mesh.visible = false;
            }
        };
        function visit(node, insideExportedPart) {
            if (!node) return;
            if (!insideExportedPart || node.export === false) {
                walk(node, hideMesh);
                return;
            }
            if (node instanceof Group) {
                for (const c of node.children) visit(c, true);
            }
        }
        for (const root of Outliner.root) {
            const exported = isPart(root) && root.export !== false;
            visit(root, exported);
        }
    }
    function restoreMaterials() {
        for (const {mesh,original,replacement} of faded.splice(0)) {
            if (mesh.material === replacement) mesh.material = original;
            for (const m of [].concat(replacement)) m.dispose();
        }
    }
    function dimOthers(group, opacity = 0.25) {
        if (opacity >= 0.999) { restoreMaterials(); return; }
        if (faded.length) {
            for (const {replacement} of faded) {
                for (const m of [].concat(replacement)) { m.opacity = opacity; m.needsUpdate = true; }
            }
            return;
        }
        for (const other of parts()) {
            if (other === group) continue;
            walk(other, node => {
                if (node instanceof Group || !node.mesh?.material) return;
                const mesh = node.mesh, original = mesh.material;
                const make = m => new THREE.MeshBasicMaterial({
                    color:0xb8ccd6, map:m?.map || m?.uniforms?.map?.value || null,
                    transparent:true, opacity, depthWrite:false, side:THREE.DoubleSide
                });
                const replacement = Array.isArray(original) ? original.map(make) : make(original);
                faded.push({mesh,original,replacement});
                mesh.material = replacement;
            });
        }
    }
    function newGizmo() {
        const root = new THREE.Group();
        root.no_export = true;
        const box = new THREE.BoxGeometry(16,16,16);
        const fill = new THREE.Mesh(box,new THREE.MeshBasicMaterial({transparent:true,opacity:0.14}));
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box),new THREE.LineBasicMaterial());
        const palette = typeof gizmo_colors !== 'undefined' && gizmo_colors
            ? [gizmo_colors.r, gizmo_colors.g, gizmo_colors.b]
            : [0xe84545, 0x47c45a, 0x3e90ff];
        const arrows = palette.map((color,i) => {
            const dir = new THREE.Vector3().setComponent(i,1);
            // Match Blockbench TransformGizmo arrow cone (r=0.07 -> headWidth=0.14, height=0.2, centered at 1.0 -> tip at 1.1)
            return new THREE.ArrowHelper(dir,new THREE.Vector3(),1.1,color,0.2,0.14);
        });
        root.add(fill,edges,...arrows);
        root.traverse(obj => {
            obj.raycast = () => {};
            obj.renderOrder = obj === fill ? 1000 : 1001;
            if (obj.material) {
                obj.material.depthTest = false;
                obj.material.depthWrite = false;
                obj.material.transparent = true;
            }
        });
        Project.model_3d.add(root);
        return {root,fill,edges,arrows};
    }
    function disposeGizmo(helper) {
        if (!helper) return;
        const {root,edges,fill} = helper;
        root.parent?.remove(root);
        root.traverse(obj=>obj.material?.dispose());
        edges.geometry.dispose();
        fill.geometry.dispose();
    }
    function removeGizmo() { disposeGizmo(gizmo); gizmo = null; }
    function worldPerPixel(point,preview=Preview.selected) {
        if (!preview) return 0.2;
        const {camera,canvas} = preview;
        const height = canvas.clientHeight || canvas.getBoundingClientRect().height;
        if (!height) return 0.2;
        const depth = camera.isOrthographicCamera ? 1 :
            -point.clone().applyMatrix4(camera.matrixWorldInverse).z;
        return 2 * Math.max(0.001,depth) / (height * camera.projectionMatrix.elements[5]);
    }
    function bbGizmoScale(point, preview = Preview.selected) {
        if (preview && typeof preview.calculateControlScale === 'function') {
            const world = point.clone();
            Project?.model_3d?.localToWorld?.(world);
            const ctrl = (typeof Settings !== 'undefined' && Settings.get?.('control_size'))
                || globalThis.settings?.control_size?.value || 10;
            return preview.calculateControlScale(world) * ctrl * 0.74;
        }
        return 110 * worldPerPixel(point, preview);
    }
    function resizeGizmo() {
        if (hiddenForCarriage.length) {
            for (const {mesh} of hiddenForCarriage) mesh.visible = false;
        }
        if (gizmo) {
            const size = bbGizmoScale(gizmo.root.position);
            for (const arrow of gizmo.arrows) arrow.scale.setScalar(size);
        }
        if (visual) visualFrame();
    }
    function previewModel(g, subsetRoot = null) {
        const model = new THREE.Group();
        // Reuse buffers and materials, without cloning BB selection helpers.
        function copy(el, parent) {
            if (!el.mesh || !el.visibility) return;
            const node = el instanceof Group ? new THREE.Group() : new THREE.Mesh(el.mesh.geometry, el.mesh.material);
            node.userData.sourceEl = el;
            node.raycast = () => {};
            node.position.copy(el.mesh.position);
            node.quaternion.copy(el.mesh.quaternion);
            node.scale.copy(el.mesh.scale);
            parent.add(node);
            if (el instanceof Group) el.children.forEach(c => copy(c, node));
        }
        if (subsetRoot && subsetRoot !== g) {
            const chain = [];
            let cur = subsetRoot;
            while (cur && cur !== g && cur !== 'root') {
                chain.unshift(cur);
                cur = cur.parent;
            }
            let parent = model;
            for (const anc of chain) {
                if (!anc.mesh || !anc.visibility) return model;
                const node = new THREE.Group();
                node.userData.sourceEl = anc;
                node.raycast = () => {};
                node.position.copy(anc.mesh.position);
                node.quaternion.copy(anc.mesh.quaternion);
                node.scale.copy(anc.mesh.scale);
                parent.add(node);
                parent = node;
            }
            subsetRoot.children.forEach(c => copy(c, parent));
            return model;
        }
        g.children.forEach(c => copy(c, model));
        return model;
    }
    function previewInstance(g,state) {
        if (!ghost) {
            const root = new THREE.Group(), model = previewModel(g);
            root.no_export = true;
            root.add(model);
            Project.model_3d.add(root);
            ghost = {root,model};
            if (state.kind === 'move') {
                ghost.hidden = g.mesh;
                ghost.wasVisible = g.mesh.visible;
                g.mesh.visible = false;
            }
        }
        ghost.root.position.fromArray(mul(state.xyz,16));
        ghost.root.rotation.y = -state.q*Math.PI/2;
        const flip = state.half !== read(g).half;
        ghost.model.scale.y = flip ? -1 : 1;
        ghost.model.position.y = flip ? 16 : 0;
    }
    function cancelDraft() {
        drag = null;
        draft = null;
        if (ghost) {
            ghost.root.parent?.remove(ghost.root);
            if (ghost.hidden) ghost.hidden.visible = ghost.wasVisible;
            ghost = null;
        }
    }
    function clearViewport() {
        clearOutlinerDrag();
        endVisual();
        cancelDraft();
        removeGizmo();
        restoreMaterials();
        if (strip) strip.visible = false;
        syncRightHost();
    }
    function syncDock(liveSettings = null) {
        if (!rightDock) return;
        const g = activePart();
        if (!g || !Modes.edit) { rightDock.dockContext = ''; syncRightHost(); return; }
        const st = view();
        const reused = isReused(g);
        const target = reused ? g : resolveTargetGroup(g);
        const isSub = !reused && target !== g;
        const rootS = read(g);
        const s = liveSettings || (isSub ? readSubSpec(target, g, rootS) : rootS);
        const targetLabel = isSub ? (target.name || '子目录') : labelOf(g);
        rightDock.dockError = '';
        rightDock.canRotate = metaOf(g).allowRotate !== false;
        rightDock.canFlip = metaOf(g).allowFlip !== false;
        rightDock.rootId = rootOf(g).uuid;
        rightDock.subTargetId = isSub ? target.uuid : '';
        rightDock.subTargetName = isSub ? targetLabel : '';
        rightDock.activeName = reused ? g.name : labelOf(g);
        rightDock.activeRootName = labelOf(rootOf(g));
        rightDock.reusedCount = Math.max(0, family(g).length - 1);
        rightDock.partSettings = JSON.parse(JSON.stringify(s));
        rightDock.anchorXyz = visual?.anchorPreview ? [...visual.anchorPreview] : cellOf(g);
        rightDock.instancePose = {xyz:cellOf(g), facing:FACINGS[yawOf(g)], half:rootS.half, open:!!rootS.open};
        rightDock.couplerPresetLabel = couplerLabel(s.profile);
        rightDock.couplerFacing = FACINGS[inferCouplerFacing(s.joint, s.contact, 0)];
        rightDock.keyframes = s.role === 'door' ? activeKeyframes(s).map(f => [...f]) : [];
        rightDock.doorProgress = st.doorProgress;
        rightDock.doorPlaying = st.doorPlaying;
        rightDock.kfIndex = st.kfIndex;
        if (reused) {
            rightDock.dockContext = 'reused';
            rightDock.dockTitle = '复用实例 · ' + g.name;
            rightDock.dockTitleClass = '';
        } else if (st.subKind === 'anchor') {
            rightDock.dockContext = 'anchor';
            rightDock.dockTitle = '基准方块 · ' + labelOf(g);
            rightDock.dockTitleClass = 'hx-t-door';
        } else if (st.subKind === 'collider') {
            const list = visual ? resolveColliderList(visual, s) : displayColliders(g, s, target);
            const cb = list.find(c => c.id === st.subId) || list[0];
            if (cb) {
                const center = [
                    clean(+((cb.low[0] + cb.high[0]) / 2 - 0.5).toFixed(5)),
                    clean(+((cb.low[1] + cb.high[1]) / 2).toFixed(5)),
                    clean(+((cb.low[2] + cb.high[2]) / 2 - 0.5).toFixed(5))
                ];
                const size = [
                    clean(+(cb.high[0] - cb.low[0]).toFixed(5)),
                    clean(+(cb.high[1] - cb.low[1]).toFixed(5)),
                    clean(+(cb.high[2] - cb.low[2]).toFixed(5))
                ];
                rightDock.dockContext = 'collider';
                const prefix = isSub ? (targetLabel + ' · ') : '';
                rightDock.dockTitle = prefix + (s.role === 'door' ? ('车门碰撞·交互箱 · ' + cb.name) : ('碰撞箱 · ' + cb.name));
                rightDock.dockTitleClass = s.role === 'door' ? 'hx-t-door' : 'hx-t-box';
                rightDock.activeCollider = {id:cb.id, name:cb.name, enabled:cb.enabled !== false, center, size};
            } else {
                rightDock.dockContext = 'root';
                rightDock.dockTitle = '根零件 · ' + labelOf(g);
                rightDock.dockTitleClass = '';
            }
        } else if (st.subKind === 'hinge') {
            rightDock.dockContext = 'hinge';
            rightDock.dockTitle = '折页门轴 · ' + targetLabel;
            rightDock.dockTitleClass = 'hx-t-door';
        } else if (st.subKind === 'coupler_pivot' || st.subKind === 'coupler_contact') {
            rightDock.dockContext = st.subKind;
            rightDock.dockTitle = (st.subKind === 'coupler_pivot' ? '车钩轴 · ' : '车钩接触面 · ') + targetLabel;
            rightDock.dockTitleClass = st.subKind === 'coupler_pivot' ? 'hx-t-pivot' : 'hx-t-door';
        } else if (st.subKind === 'keyframe' && st.kfIndex >= 0 && st.kfIndex < rightDock.keyframes.length) {
            const kf = rightDock.keyframes[st.kfIndex];
            const pct = Math.round(kf[0] * 100);
            const tag = st.kfIndex === 0 ? '车门起始帧' : st.kfIndex === rightDock.keyframes.length - 1 ? '车门结束帧' : '车门中间帧';
            rightDock.dockContext = 'keyframe';
            rightDock.dockTitle = (isSub ? targetLabel + ' · ' : '') + tag + ' · ' + pct + '%';
            rightDock.dockTitleClass = 'hx-t-door';
            rightDock.activeKeyframe = [...kf];
        } else if (st.subKind === 'child') {
            const node = findNodeById(st.subId);
            if (node && node !== g && topLevel(node) === g) {
                const eff = effectiveSurface(node, g, rootS);
                const own = readSurface(node);
                rightDock.childSurface = {
                    id:node.uuid, name:node.name || (node instanceof Group ? '子目录' : '模型'),
                    layer:eff.layer, opacity:eff.opacity, lamp:eff.lamp, intensity:eff.intensity,
                    hasOverride:!!own
                };
                if (node instanceof Group) {
                    rightDock.dockContext = 'subgroup';
                    rightDock.dockTitle = '子目录 · ' + (node.name || '组');
                    rightDock.dockTitleClass = s.role === 'door' ? 'hx-t-door' : s.role === 'coupler' ? 'hx-t-pivot' : '';
                } else {
                    rightDock.dockContext = 'child';
                    rightDock.dockTitle = '子部件 · ' + (node.name || '模型');
                    rightDock.dockTitleClass = '';
                }
            } else {
                rightDock.dockContext = 'root';
                rightDock.dockTitle = '根零件 · ' + labelOf(g);
                rightDock.dockTitleClass = '';
            }
        } else {
            rightDock.dockContext = 'root';
            rightDock.dockTitle = '根零件 · ' + labelOf(g);
            rightDock.dockTitleClass = '';
        }
        syncRightHost();
    }
    function refreshViewport() {
        const g = activePart();
        if (!strip) return;
        if (!g || !Modes.edit) return clearViewport();
        const st = view();
        const reused = isReused(g);
        strip.visible = true;
        strip.reused = reused;
        strip.rootId = rootOf(g).uuid;
        strip.mode = reused ? 'assembly' : st.mode;
        strip.unselectedOpacity = st.unselectedOpacity;
        strip.showGrid = st.showGrid;
        strip.showColliders = st.showColliders;
        strip.showAnchors = showAnchors;
        strip.previewSurface = st.previewSurface;
        strip.count = family(g).length;
        strip.canRotate = metaOf(g).allowRotate !== false;
        strip.canFlip = metaOf(g).allowFlip !== false;
        restoreMaterials();
        if (st.unselectedOpacity < 0.999) dimOthers(g, st.unselectedOpacity);
        if (strip.mode === 'edit') {
            removeGizmo();
            syncOverlay();
            syncDock();
            return;
        }
        endVisual();
        drawPose();
        syncDock();
    }
    function drawPose() {
        if (!strip) return;
        const g = activePart();
        const xyz = draft?.xyz || mul(g.origin,1/16);
        strip.xyz = [...xyz];
        strip.error = draft?.error || '';
        strip.pending = draft?.kind || '';
        if (!gizmo) gizmo = newGizmo();
        const color = strip.error ? 0xff4343 : 0x13d9df;
        gizmo.edges.material.color.setHex(color);
        gizmo.fill.material.color.setHex(color);
        gizmo.root.position.fromArray(add(mul(xyz,16),[0,8,0]));
        resizeGizmo();
        if (draft && draft.kind !== 'anchor') previewInstance(g,draft);
    }
    function setMode(mode) {
        const g = activePart();
        check(g,'先点选一个零件');
        if (isReused(g) && mode !== 'assembly') {
            check(false,'复用零件仅可调整位置与朝向，修改请前往下栏的对应根零件');
        }
        if (mode === 'anchor') {
            const vm = partPanel?.inside_vue;
            if (vm) vm.$set ? vm.$set(vm.expanded, g.uuid, true) : (vm.expanded[g.uuid] = true);
            selectSubItem(g, 'anchor');
            return;
        }
        if (mode !== 'edit') {
            cellOf(g);
            yawOf(g);
            clearSubSelection();
            unselectAllElements();
            updateSelection();
        }
        cancelDraft();
        view().mode = mode;
        refreshParts();
    }
    function stage(xyz, options = {}) {
        const g = activePart();
        check(g,'请选择要操作的实例');
        const s = read(g);
        const state = draft || {kind:view().mode==='anchor'?'anchor':'move',q:yawOf(g),half:s.half};
        Object.assign(state,options);
        state.xyz = [...xyz];
        state.error = '';
        try {
            checkPose(g,state.q,state.half);
            if (state.kind === 'anchor') validateTargets(anchorChanges(g,xyz));
            else validateTargets([{group:state.kind==='move' ? g : null,xyz}]);
        } catch (err) { state.error = err.message; }
        draft = state;
        drawPose();
    }
    function startPlacement(independent) {
        const g = activePart();
        check(g,'请选择零件');
        walk(g,checkModel);
        setMode('assembly');
        const xyz = cellOf(g), used = new Set(parts().map(n=>cellOf(n).join(',')));
        while (used.has(xyz.join(','))) xyz[2]++;
        stage(xyz,{kind:independent?'independent':'linked',following:true});
    }
    function confirmDraft() {
        const g = activePart();
        if (!g || !draft) return;
        const {kind,xyz,q,half,error} = draft;
        check(!error,error);
        if (kind==='anchor') setAnchor(g,xyz);
        else if (kind==='move') setPose(g,xyz,q,half,read(g).open);
        else placeCopies(g,[xyz],q,half,kind==='independent');
    }
    function resetAnchor() {
        const g = activePart();
        stage(sub(cellOf(g),localDelta(read(g).base || ZERO,g)));
    }
    function rotateOrFlip(flip) {
        const g = activePart();
        check(g, '请选择要操作的实例');
        const q = draft?.q ?? yawOf(g), half = draft?.half ?? read(g).half;
        const nextQ = flip ? q : (q + 1) % 4;
        const nextHalf = flip ? (half === 'bottom' ? 'top' : 'bottom') : half;
        if (draft && (draft.kind === 'linked' || draft.kind === 'independent')) {
            stage(draft.xyz, {q: nextQ, half: nextHalf});
            return;
        }
        setPose(g, cellOf(g), nextQ, nextHalf, read(g).open);
    }
    function discard() {
        cancelDraft();
        if (view().mode === 'anchor') setMode('edit');
        else refreshViewport();
    }
    function capture(event) {
        event.stopImmediatePropagation();
        event.preventDefault();
    }
    function keyDown(e) {
        if (outlinerDrag && e.key==='Escape') { clearOutlinerDrag(); return; }
        if (!inWorkspace() || !Modes.edit || !activePart() || e.altKey || e.isComposing) return;
        if (document.querySelector('dialog[open], .contextMenu') || e.target.closest?.('[contenteditable=true]')) return;
        if (e.target.closest?.('.hx-num input,.hx-moving,.hx-rename-in')) return;
        if (visualDrag && (e.key==='Escape' || ((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='z'))) {
            finishVisual(e,true); return;
        }
        if (visual && e.key==='Escape' && !e.target.closest?.('input[type=text]')) {
            if (rightDock?.picking) { capture(e); drawVisual(); return; }
            if (hasActiveSubGizmo()) {
                capture(e);
                const st = view(), g = activePart();
                if (st.subTargetId && g) {
                    selectSubItem(g, 'child', st.subTargetId, -1, st.subTargetId);
                } else {
                    clearSubSelection();
                    refreshParts();
                }
                return;
            }
        }
        const inStrip = strip?.$el.contains(e.target) || rightDock?.$el.contains(e.target);
        if (!inStrip && e.target.closest?.('input,textarea,select')) return;
        if (draft && (e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='z') {
            capture(e); discard(); return;
        }
        if (e.key==='Escape' && (draft || view().mode==='anchor')) {
            capture(e); discard(); return;
        }
        if (e.key==='Enter' && draft) {
            capture(e); confirmDraft(); return;
        }
        if (inStrip) return;
        const insidePanel = partPanel.node.contains(e.target) || (typeof Prop!=='undefined' && Prop.active_panel==='hexie_parts');
        if (!insidePanel && (view().mode!=='assembly' || !e.target.closest?.('#preview') &&
            typeof Prop!=='undefined' && !['preview','hexie_parts'].includes(Prop.active_panel))) return;
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && ['c','v'].includes(e.key.toLowerCase())) {
            capture(e);
            if (e.key.toLowerCase()==='c') copyInstance();
            else pasteInstance();
        }
    }
    function previewAt(e) {
        return Preview.all.find(p=>p.canvas===e.target);
    }
    function rayFor(preview,e) {
        const rect = preview.canvas.getBoundingClientRect();
        const mouse = new THREE.Vector2((e.clientX-rect.left)/rect.width*2-1,1-(e.clientY-rect.top)/rect.height*2);
        const cast = new THREE.Raycaster();
        cast.setFromCamera(mouse,preview.camera);
        return cast.ray;
    }
    function hitAxis(preview,e,helper=gizmo) {
        const rect = preview.canvas.getBoundingClientRect();
        const project = point => {
            point.project(preview.camera);
            return [rect.left+(point.x+1)*rect.width/2,rect.top+(1-point.y)*rect.height/2];
        };
        const root = helper.root.position;
        const [x,y] = project(root.clone());
        let best = 14, result = -1;
        helper.arrows.forEach((arrow,i) => {
            const [ax,ay] = project(root.clone().setComponent(i,root.getComponent(i)+arrow.scale.y*1.1));
            const dx=ax-x, dy=ay-y, length=dx*dx+dy*dy;
            if (length < 64) return;
            const u = Math.max(0.08,Math.min(1,((e.clientX-x)*dx+(e.clientY-y)*dy)/length));
            const distance = Math.hypot(x+u*dx-e.clientX,y+u*dy-e.clientY);
            if (distance < best) { best = distance; result = i; }
        });
        return result;
    }
    function hitPart(preview,e) {
        const hit = preview.raycast?.(e);
        if (hit?.element) {
            const g = topLevel(hit.element);
            if (isPart(g)) return g;
        }
        // Fallback raycast so locked reused instances remain selectable in assembly mode.
        const meshes = [], owner = new Map();
        for (const g of parts()) {
            if (g.visibility === false) continue;
            walk(g,n => {
                if (n.visibility === false) return;
                if ((n instanceof Cube || n instanceof Mesh) && n.mesh?.isMesh) {
                    meshes.push(n.mesh);
                    owner.set(n.mesh,g);
                }
            });
        }
        if (!meshes.length) return null;
        const ray = rayFor(preview,e);
        const caster = new THREE.Raycaster(ray.origin,ray.direction);
        caster.layers.mask = -1;
        const found = caster.intersectObjects(meshes,false)[0];
        return found ? owner.get(found.object) || null : null;
    }
    let outlinerDrag = null;
    function clearOutlinerDrag() {
        outlinerDrag = null;
        if (partPanel?.inside_vue) partPanel.inside_vue.dropTarget = null;
    }
    function findOutlinerNode(el) {
        let cur = el?.closest?.('[id]');
        while (cur && cur.id !== 'cubes_list' && cur.id !== 'outliner' && cur.id !== 'panel_outliner') {
            const node = findNodeById(cur.id);
            if (node && (node instanceof Cube || node instanceof Mesh || node instanceof Group)) return node;
            cur = cur.parentElement?.closest?.('[id]');
        }
        return null;
    }
    function resolveDraggedNodes(startNode) {
        const selected = [...Group.multi_selected,...Outliner.selected];
        const inSelection = startNode && (selected.includes(startNode) || Group.first_selected === startNode);
        const raw = inSelection ? selected : (startNode ? [startNode] : selected);
        return pruneTopNodes(raw);
    }
    function rectContains(rect, x, y) {
        return rect && rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    }
    function hitDropTarget(e, count, isCollider = false) {
        const vm = partPanel?.inside_vue;
        if (!vm || leftTab !== 'hexie' || !Modes.edit || !vm.$el) return null;
        const x = e.clientX, y = e.clientY;
        if (!rectContains(vm.$el.getBoundingClientRect(),x,y)) return null;
        for (const rowEl of vm.$el.querySelectorAll?.('.hx-root-row[data-part-id]') || []) {
            if (rectContains(rowEl.getBoundingClientRect(),x,y)) {
                const id = rowEl.getAttribute('data-part-id');
                if (isCollider && outlinerDrag?.collider?.rootId === id) return null;
                const g = parts().find(m => m.uuid === id && !isReused(m));
                if (g) return {kind:'root',id,name:labelOf(g),count,collider:isCollider};
            }
        }
        if (isCollider) return null;
        const reusedPane = vm.$el.querySelector?.('.hx-reused-pane');
        if (reusedPane && rectContains(reusedPane.getBoundingClientRect(),x,y)) return {kind:'deny',count};
        const rootPane = vm.$el.querySelector?.('.hx-root-pane');
        if (rootPane && rectContains(rootPane.getBoundingClientRect(),x,y)) return {kind:'new-root',count};
        return null;
    }
    function handleOutlinerDrop(dragInfo, target) {
        if (!target) return;
        if (dragInfo.collider) {
            if (target.kind === 'root') moveColliderToRoot(dragInfo.collider.rootId, dragInfo.collider.boxId, target.id);
            return;
        }
        const nodes = dragInfo.nodes;
        if (!nodes?.length) return;
        if (target.kind === 'deny') {
            Blockbench.showQuickMessage('复用零件不可修改，请将模型拖入下栏的注册根零件',4000);
            return;
        }
        if (target.kind === 'root') {
            const root = parts().find(g => g.uuid === target.id && !isReused(g));
            if (root) adoptNodesIntoPart(nodes,root);
            return;
        }
        if (target.kind === 'new-root') createPartFromNodes(nodes);
    }
    function pointerDown(e) {
        if (inWorkspace() && Modes.edit && e.button===0 && !e.altKey
            && e.target?.closest?.('#cubes_list, #panel_outliner')
            && !e.target.closest?.('button, input, select, .icon_open_state, .outliner_toggle, .outliner_header, .tool')) {
            const startNode = findOutlinerNode(e.target);
            if (startNode) {
                setRightTab('native');
                outlinerDrag = {id:e.pointerId,x:e.clientX,y:e.clientY,startNode,active:false,nodes:[],target:null};
            }
        }
        if (!(gizmo || visual) || !inWorkspace() || !activePart() || e.button!==0 || e.altKey) return;
        const preview = previewAt(e);
        if (!preview) return;
        if (visual) {
            if (rightDock?.picking) { capture(e); commitPick(preview,e); return; }
            if (startVisualDrag(preview,e)) return;
            // In edit mode without an active sub-gizmo, let Blockbench native modeling handle viewport clicks untouched.
            return;
        }
        if (draft?.following) {
            capture(e);
            confirmDraft();
            return;
        }
        const i = hitAxis(preview,e);
        if (i !== -1) {
            capture(e);
            const ray = rayFor(preview,e);
            const normal = ray.direction.clone().setComponent(i,0).normalize();
            const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal,gizmo.root.position);
            const start = ray.intersectPlane(plane,new THREE.Vector3());
            if (start) drag = {preview,i,plane,start,xyz:draft?.xyz || cellOf(activePart())};
            if (draft) draft.following = false;
            return;
        }
        const g = hitPart(preview,e);
        if (!g) return;
        capture(e);
        if (view().mode==='anchor' || draft) return;
        focusPart(g,true);
    }
    function pointerMove(e) {
        if (outlinerDrag && outlinerDrag.id===e.pointerId) {
            if (!outlinerDrag.active) {
                if (Math.hypot(e.clientX-outlinerDrag.x,e.clientY-outlinerDrag.y) < 6) return;
                outlinerDrag.active = true;
                if (!outlinerDrag.collider) outlinerDrag.nodes = resolveDraggedNodes(outlinerDrag.startNode);
            }
            const target = outlinerDrag.collider
                ? hitDropTarget(e, 1, true)
                : (outlinerDrag.nodes.length ? hitDropTarget(e, outlinerDrag.nodes.length, false) : null);
            outlinerDrag.target = target;
            if (partPanel?.inside_vue) partPanel.inside_vue.dropTarget = target;
            return;
        }
        if (visualDrag) return moveVisual(e);
        if (visual) return hoverVisual(e);
        if (drag) {
            capture(e);
            const {i,plane,start,xyz,preview} = drag;
            const hit = rayFor(preview,e).intersectPlane(plane,new THREE.Vector3());
            if (!hit) return;
            const next = [...xyz];
            next[i] += Math.round((hit.getComponent(i)-start.getComponent(i))/16);
            if (next[i] !== draft?.xyz[i]) stage(next);
        } else if (draft?.following) {
            const preview = previewAt(e);
            if (!preview) return;
            const y = draft.xyz[1], point = new THREE.Vector3();
            const plane = new THREE.Plane(new THREE.Vector3(0,1,0),-y*16);
            if (rayFor(preview,e).intersectPlane(plane,point)) {
                const xyz = [Math.round(point.x/16),y,Math.round(point.z/16)];
                if (xyz.join() !== draft.xyz.join()) stage(xyz);
            }
        }
    }
    function pointerUp(e) {
        if (outlinerDrag && outlinerDrag.id===e.pointerId) {
            const pending = outlinerDrag;
            clearOutlinerDrag();
            if (e.type!=='pointercancel' && pending.active && pending.target && (pending.collider || pending.nodes.length)) {
                setTimeout(guarded(()=>handleOutlinerDrop(pending, pending.target)),0);
            }
            return;
        }
        if (visualDrag && visualDrag.id===e.pointerId) return finishVisual(e,e.type==='pointercancel');
        if (drag) {
            capture(e);
            drag = null;
            if (draft?.kind === 'move') {
                const pending = draft;
                if (e.type === 'pointercancel' || pending.error) {
                    if (pending.error && e.type !== 'pointercancel') Blockbench.showQuickMessage(pending.error, 4500);
                    cancelDraft();
                    refreshViewport();
                } else if (activePart() && pending.xyz.join(',') !== cellOf(activePart()).join(',')) {
                    try { confirmDraft(); }
                    catch (err) {
                        Blockbench.showQuickMessage(err.message || String(err), 4500);
                        cancelDraft();
                        refreshViewport();
                    }
                } else {
                    cancelDraft();
                    refreshViewport();
                }
            }
        }
    }
    function dragOver(e) {
        if (!outlinerDrag) return;
        if (!outlinerDrag.active) {
            outlinerDrag.active = true;
            if (!outlinerDrag.collider) outlinerDrag.nodes = resolveDraggedNodes(outlinerDrag.startNode);
        }
        const target = outlinerDrag.collider
            ? hitDropTarget(e, 1, true)
            : (outlinerDrag.nodes.length ? hitDropTarget(e, outlinerDrag.nodes.length, false) : null);
        outlinerDrag.target = target;
        if (partPanel?.inside_vue) partPanel.inside_vue.dropTarget = target;
        if (target) e.preventDefault();
    }
    function dropOutliner(e) {
        if (!outlinerDrag?.target) return;
        e.preventDefault();
        const pending = outlinerDrag;
        clearOutlinerDrag();
        handleOutlinerDrop(pending, pending.target);
    }
    const listeners = {pointerdown:guarded(pointerDown),pointermove:guarded(pointerMove),pointerup:pointerUp,
        pointercancel:pointerUp,dragover:guarded(dragOver),drop:guarded(dropOutliner),dragend:clearOutlinerDrag,
        keydown:guarded(keyDown)};
    function installViewport() {
        if (typeof document === 'undefined') return;
        // Slim top HUD bar in #preview (zero floating side dock obstructing the 3D viewport)
        strip = new Vue({
            components:{'hx-number':numberControl},
            data:{
                visible:false, reused:false, rootId:'', mode:'edit', xyz:[0,0,0], error:'', pending:'',
                count:0, canRotate:true, canFlip:true,
                unselectedOpacity:1, showGrid:false, showColliders:false, showAnchors:false, previewSurface:false
            },
            methods:{
                set:guarded(setMode), cancel:discard, commit:guarded(confirmDraft), reset:guarded(resetAnchor),
                editRoot:guarded(()=>editRootPart(strip.rootId)),
                turn:guarded(rotateOrFlip),
                previewAxis:guarded(function(i, value) {
                    if (Number.isInteger(value)) {
                        const xyz = [...strip.xyz]; xyz[i] = value; stage(xyz, {following:false});
                    }
                }),
                commitAxis:guarded(function(i, value) {
                    if (!Number.isInteger(value)) return;
                    const g = activePart();
                    if (!g) return;
                    const xyz = [...strip.xyz]; xyz[i] = value;
                    if (draft && (draft.kind === 'linked' || draft.kind === 'independent')) {
                        stage(xyz, {following:false});
                        confirmDraft();
                        return;
                    }
                    setPose(g, xyz, yawOf(g), read(g).half, read(g).open);
                }),
                abortAxis() {
                    if (draft?.kind === 'move') discard();
                },
                setUnselectedOpacity(val) {
                    const op = clamp(+val, 0, 1);
                    view().unselectedOpacity = op;
                    this.unselectedOpacity = op;
                    const g = activePart();
                    if (g) dimOthers(g, op);
                },
                toggleGrid() { view().showGrid = !view().showGrid; refreshViewport(); },
                toggleColliders() { view().showColliders = !view().showColliders; refreshViewport(); },
                toggleSurfacePreview() { view().previewSurface = !view().previewSurface; refreshViewport(); },
                toggleAnchors() {
                    showAnchors = !showAnchors;
                    this.showAnchors = showAnchors;
                    refreshAnchors();
                }
            },
            template:`<div class="hx-hud" v-show="visible">
              <div class="hx-modes" @pointerdown.stop @mousedown.stop @dblclick.stop>
                <button :class="{'hx-current':mode==='assembly'}" @click="set('assembly')">装配</button>
                <button :disabled="reused" :class="{'hx-current':mode==='edit'}" @click="set('edit')" :title="reused?'复用零件不可编辑，请编辑根零件':'编辑根零件几何、UV 与左下大纲随心导子项'">编辑零件</button>
                <template v-if="reused">
                    <small class="hx-cut">复用件</small>
                    <button @click="editRoot" title="切换到对应根零件进行模型与属性编辑"><i class="material-icons">edit</i>编辑根零件</button>
                </template>
                <template v-if="mode==='edit'">
                    <div class="hx-op-wrap" title="未选中部件不透明度">
                        <span>未选</span>
                        <input type="range" min="0" max="1" step="0.05" :value="unselectedOpacity" @input="setUnselectedOpacity($event.target.value)">
                        <b>{{ Math.round(unselectedOpacity*100) }}%</b>
                    </div>
                    <button @click="toggleGrid" :class="{'hx-current':showGrid}" title="显示 / 隐藏 13×13 基准参考网格"><i class="material-icons">grid_on</i></button>
                    <button @click="toggleColliders" :class="{'hx-current':showColliders}" title="常显当前零件全部碰撞箱（关闭时仅在左下大纲选中碰撞箱时显示）"><i class="material-icons">crop_free</i></button>
                    <button @click="toggleAnchors" :class="{'hx-current':showAnchors}" title="透视整车全部基准格线框"><i class="material-icons">select_all</i></button>
                    <button @click="toggleSurfacePreview" :class="{'hx-current':previewSurface}" title="预览玻璃透明与车灯发光效果（关闭以恢复原生建模选择）"><i class="material-icons">opacity</i></button>
                </template>
                <template v-else>
                    <small v-if="pending==='linked' || pending==='independent'" class="hx-cut">{{ pending==='linked'?'复用放置':'独立根零件' }}</small>
                    <hx-number v-for="(v,i) in xyz" :key="i" :axis="'XYZ'[i]" :label="'格坐标 '+'XYZ'[i]"
                        :value="v" :integer="true" :step="1" @preview="previewAxis(i,$event)" @commit="commitAxis(i,$event)"
                        @abort="abortAxis" @invalid="error=$event"/>
                    <button v-if="canRotate" @click="turn(false)" title="顺时针 90°"><i class="material-icons">rotate_right</i></button>
                    <button v-if="canFlip" @click="turn(true)" title="上下翻转"><i class="material-icons">flip</i></button>
                    <button v-if="pending==='linked' || pending==='independent'" @click="cancel" title="取消放置 Esc"><i class="material-icons">close</i></button>
                    <span v-if="error" class="hx-error">{{ error }}</span>
                </template>
              </div>
            </div>`
        }).$mount();
        document.getElementById('preview').append(strip.$el);

        // Native right-sidebar Panel attached directly to Blockbench's Transform/Element tab group
        inspectorPanel = new Panel('hexie_inspector', {
            name:'随心导', icon:'tune',
            condition:() => inWorkspace() && Modes.edit,
            resizable:true, min_height:120,
            default_position:{slot:'right_bar', height:260, attached_to:'transform', attached_index:0, sidebar_index:3},
            component:{
                name:'hexie-inspector',
                components:{'hx-number':numberControl},
                data() {
                    return {
                        visible:false, rootId:'', subTargetId:'', subTargetName:'', canRotate:true, canFlip:true,
                        dockContext:'', dockTitle:'', dockTitleClass:'', dockError:'',
                        activeName:'', activeRootName:'', reusedCount:0,
                        partSettings:{...defaults}, anchorXyz:[0,0,0], instancePose:{xyz:[0,0,0],facing:'north',half:'bottom',open:false},
                        activeCollider:null, activeKeyframe:null, childSurface:null,
                        keyframes:[], kfIndex:-1, doorProgress:0, doorPlaying:false,
                        couplerPresetLabel:'詹氏/通用', couplerFacing:'north', editingCouplerId:false, couplerIdDraft:'',
                        picking:false, warning:'',
                        axes, directions:AXES, facings:FACINGS, facingLabels:FACING_LABELS,
                        roles:[{id:'static',label:'固定'},{id:'door',label:'车门'},{id:'coupler',label:'车钩'}],
                        motions:[{id:'plug',label:'塞拉门'},{id:'sliding',label:'滑动门'},{id:'folding',label:'折页门'}],
                        layers:[{id:'auto',label:'默认'},{id:'opaque',label:'不透明'},{id:'cutout',label:'透明'},{id:'glass',label:'玻璃'}],
                        lamps:[{id:'off',label:'关'},{id:'always',label:'常亮'},{id:'headlight',label:'前灯'},{id:'taillight',label:'尾灯'}]
                    };
                },
                computed:{
                    intermediateFrames() {
                        if (this.keyframes.length <= 2) return [];
                        return this.keyframes.slice(1, -1).map((f, idx) => ({index: idx + 1, pct: Math.round(f[0] * 100)}));
                    },
                    pickHint() {
                        if (!this.picking) return '';
                        return this.dockContext === 'collider'
                            ? '请点当前根零件中的一个模型以贴合碰撞箱 · Esc 取消'
                            : '请点击模型表面定位控制点 · Shift 精调 · Esc 取消';
                    }
                },
                methods:{
                    editRoot:guarded(()=>editRootPart(rightDock.rootId)),
                    exitSub() {
                        this.picking = false;
                        const st = view(), g = activePart();
                        if (st.subTargetId && st.subKind !== 'child' && g) {
                            selectSubItem(g, 'child', st.subTargetId, -1, st.subTargetId);
                            return;
                        }
                        clearSubSelection();
                        refreshParts();
                    },
                    backToRoot() {
                        this.picking = false;
                        clearSubSelection();
                        refreshParts();
                    },
                    axisClass(dir, activeDir, parallelTo = null) {
                        if (dir === activeDir) return dir[1] === 'x' ? 'hx-axis-x' : dir[1] === 'y' ? 'hx-axis-y' : 'hx-axis-z';
                        if (parallelTo && dir[1] === parallelTo[1]) return 'hx-dimmed';
                        return '';
                    },
                    // Root or sub-group mutations (resolved via active target)
                    setRole:guarded(role => { const g = activePart(); if (g) setPartRole(g, role, resolveTargetGroup(g)); }),
                    setMotion:guarded(motion => { const g = activePart(); if (g) setDoorPresetProp(g, {motion}, resolveTargetGroup(g)); }),
                    setDirection:guarded(direction => { const g = activePart(); if (g) setDoorPresetProp(g, {direction}, resolveTargetGroup(g)); }),
                    setOutward:guarded(outward => { const g = activePart(); if (g) setDoorPresetProp(g, {outward}, resolveTargetGroup(g)); }),
                    setTicks:guarded(ticks => {
                        const g = activePart();
                        if (g) syncTargetSettings(g, resolveTargetGroup(g), '修改开门时长', s => ({...s, ticks}));
                        refreshParts();
                    }),
                    seek:seekDoor, play:playDoor,
                    editHinge:guarded(() => { const g = activePart(); if (g) selectSubItem(g, 'hinge', '', -1, view().subTargetId); }),
                    editKf:guarded(idx => { const g = activePart(); if (g) selectSubItem(g, 'keyframe', '', idx, view().subTargetId); }),
                    addKf:guarded(() => { const g = activePart(); if (g) addDoorKeyframeToRoot(g, resolveTargetGroup(g)); }),
                    delKf:guarded(function() {
                        const g = activePart();
                        if (g) deleteDoorKeyframeFromRoot(g, this.kfIndex, resolveTargetGroup(g));
                    }),
                    // Coupler mutations
                    cycleCoupler:guarded(() => {
                        const g = activePart();
                        if (!g) return;
                        const tgt = resolveTargetGroup(g);
                        const next = nextCouplerId(readTargetSettings(g, tgt).profile);
                        syncTargetSettings(g, tgt, '切换车钩类型', s => ({...s, profile:next}));
                        refreshParts();
                    }),
                    startCustomCoupler() {
                        this.editingCouplerId = true;
                        this.couplerIdDraft = this.partSettings.profile || 'hexie:knuckle';
                        this.$nextTick(() => this.$el.querySelector('.hx-coupler-in')?.select());
                    },
                    commitCustomCoupler:guarded(function() {
                        this.editingCouplerId = false;
                        const g = activePart();
                        const id = this.couplerIdDraft.trim().toLowerCase();
                        if (!g || !id) return;
                        syncTargetSettings(g, resolveTargetGroup(g), '设置自定义车钩型号', s => ({...s, profile:id}));
                        refreshParts();
                    }),
                    setCouplerFacing:guarded(f => {
                        const g = activePart();
                        if (!g) return;
                        const idx = ordinal(FACINGS, f);
                        syncTargetSettings(g, resolveTargetGroup(g), '调整车钩朝向', s => alignCouplerFacing(s, idx));
                        refreshParts();
                    }),
                    editCouplerHandle:guarded(kind => { const g = activePart(); if (g) selectSubItem(g, kind, '', -1, view().subTargetId); }),
                    setReach:guarded(reach => {
                        const g = activePart();
                        if (g) syncTargetSettings(g, resolveTargetGroup(g), '调整车钩最大伸长', s => ({...s, reach}));
                        refreshParts();
                    }),
                    // Root or sub-group surface & lamp
                    setRootLayer:guarded(function(layer) {
                        const g = activePart();
                        if (!g) return;
                        const tgt = resolveTargetGroup(g);
                        if (layer === 'glass') view().previewSurface = true;
                        if (tgt !== g) {
                            setChildSurface(g, tgt, {layer, ...(layer === 'glass' ? {opacity:this.partSettings.opacity} : {})});
                            return;
                        }
                        syncRootSettings(g, '修改零件材质层', s => ({...s, layer}));
                        refreshParts();
                    }),
                    previewRootSurface(key, val) {
                        if (!visual || !Number.isFinite(val)) return;
                        view().previewSurface = true;
                        if (strip) strip.previewSurface = true;
                        this.partSettings[key] = val;
                        visual.s = {...visual.s, [key]:val};
                        if (visual.target && visual.target !== visual.g) visual.liveSurfaceTarget = visual.target;
                        else visual.rootS = {...(visual.rootS || visual.s), [key]:val};
                        ensurePreviewModel(visual);
                    },
                    commitRootSurface:guarded(function(key, val) {
                        const g = activePart();
                        if (!g) return;
                        const tgt = resolveTargetGroup(g);
                        if (tgt !== g) {
                            setChildSurface(g, tgt, {[key]:val});
                            return;
                        }
                        syncRootSettings(g, key === 'opacity' ? '调整玻璃透明度' : '调整车灯亮度', s => ({...s, [key]:val}));
                        refreshParts();
                    }),
                    setRootLamp:guarded(function(lamp) {
                        const g = activePart();
                        if (!g) return;
                        const tgt = resolveTargetGroup(g);
                        if (lamp !== 'off') view().previewSurface = true;
                        if (tgt !== g) {
                            setChildSurface(g, tgt, {lamp, ...(lamp !== 'off' ? {intensity:this.partSettings.intensity} : {})});
                            return;
                        }
                        syncRootSettings(g, '修改零件车灯', s => ({...s, lamp}));
                        refreshParts();
                    }),
                    addSubBox:guarded(() => {
                        const g = activePart();
                        if (!g) return;
                        addColliderToRoot(g, false, null, resolveTargetGroup(g));
                    }),
                    fitSubBox:guarded(() => {
                        const g = activePart();
                        if (!g) return;
                        fitColliderFromSelection(g, null, resolveTargetGroup(g));
                    }),
                    togglePerm:guarded(key => {
                        const g = activePart();
                        if (!g) return;
                        syncRootSettings(g, '修改放置权限', s => ({...s, [key]:!s[key]}));
                        refreshParts();
                    }),
                    editAnchor:guarded(() => {
                        const g = activePart();
                        if (!g || isReused(g)) return;
                        const vm = partPanel?.inside_vue;
                        if (vm) vm.$set ? vm.$set(vm.expanded, g.uuid, true) : (vm.expanded[g.uuid] = true);
                        selectSubItem(g, 'anchor');
                    }),
                    snapAnchor:guarded(() => { const g = activePart(); if (g) snapAnchorToModel(g); }),
                    resetAnchorDirect:guarded(() => { const g = activePart(); if (g) resetAnchorToInitial(g); }),
                    snapHinge:guarded(() => {
                        const g = activePart();
                        if (!g) return;
                        const tgt = resolveTargetGroup(g);
                        const pt = computeHingeNearModel(g, readTargetSettings(g, tgt), tgt);
                        check(pt, '当前目标暂无模型几何，无法吸附门轴');
                        syncTargetSettings(g, tgt, '吸附门轴到模型边缘', s => ({...s, pivot:pt}));
                        refreshParts();
                    }),
                    snapCoupler:guarded(() => {
                        const g = activePart();
                        if (!g) return;
                        const tgt = resolveTargetGroup(g);
                        const res = computeCouplerNearModel(g, readTargetSettings(g, tgt), tgt);
                        check(res, '当前目标暂无模型几何，无法吸附车钩');
                        syncTargetSettings(g, tgt, '吸附车钩到模型附近', s => ({...s, joint:res.joint, contact:res.contact}));
                        refreshParts();
                    }),
                    commitAnchorAxis:guarded(function(axisIdx, val) {
                        const g = activePart();
                        if (!g || !Number.isInteger(val)) return;
                        const next = [...this.anchorXyz];
                        next[axisIdx] = val;
                        setAnchor(g, next);
                    }),
                    // Child surface mutations
                    setChildLayer:guarded(function(layer) {
                        const g = activePart(), node = findNodeById(this.childSurface?.id);
                        if (!g || !node) return;
                        view().previewSurface = true;
                        setChildSurface(g, node, {layer, ...(layer === 'glass' ? {opacity:this.childSurface.opacity} : {})});
                    }),
                    setChildLamp:guarded(function(lamp) {
                        const g = activePart(), node = findNodeById(this.childSurface?.id);
                        if (!g || !node) return;
                        if (lamp !== 'off') view().previewSurface = true;
                        setChildSurface(g, node, {lamp, ...(lamp !== 'off' ? {intensity:this.childSurface.intensity} : {})});
                    }),
                    commitChildNumber:guarded(function(key, val) {
                        const g = activePart(), node = findNodeById(this.childSurface?.id);
                        if (!g || !node) return;
                        setChildSurface(g, node, {[key]:val});
                    }),
                    resetChildSurface:guarded(function() {
                        const g = activePart(), node = findNodeById(this.childSurface?.id);
                        if (g && node) setChildSurface(g, node, null, true);
                    }),
                    fitChildBox:guarded(() => {
                        const g = activePart();
                        if (g) fitColliderFromSelection(g);
                    }),
                    // Collider mutations
                    commitColliderAxis:guarded(function(kind, axisIdx, val) {
                        const g = activePart(), cb = this.activeCollider;
                        if (!g || !cb) return;
                        const tgt = resolveTargetGroup(g);
                        const center = [...cb.center], size = [...cb.size];
                        if (kind === 'center') center[axisIdx] = val;
                        else size[axisIdx] = Math.max(1/16, val);
                        const ox = [0.5, 0, 0.5];
                        const low = [0,1,2].map(i => clean(+(center[i] + ox[i] - size[i]/2).toFixed(6)));
                        const high = [0,1,2].map(i => clean(+(center[i] + ox[i] + size[i]/2).toFixed(6)));
                        updateCollider(g, cb.id, c => ({...c, low, high}), '编辑碰撞箱', tgt);
                        refreshParts();
                    }),
                    toggleActiveCollider:guarded(function() {
                        const g = activePart(), cb = this.activeCollider;
                        if (g && cb) toggleColliderEnabled(g, cb.id, resolveTargetGroup(g));
                        refreshParts();
                    }),
                    refitActiveCollider:guarded(function() {
                        const g = activePart(), cb = this.activeCollider;
                        if (g && cb) fitColliderFromSelection(g, cb.id, resolveTargetGroup(g));
                    }),
                    dupActiveCollider:guarded(function() {
                        const g = activePart(), cb = this.activeCollider;
                        if (g && cb) duplicateCollider(g, cb.id, resolveTargetGroup(g));
                    }),
                    delActiveCollider:guarded(function() {
                        const g = activePart(), cb = this.activeCollider;
                        if (g && cb) deleteCollider(g, cb.id, resolveTargetGroup(g));
                    }),
                    // Virtual handle mutations (hinge / coupler pivot / coupler contact)
                    commitPointAxis:guarded(function(prop, axisIdx, val) {
                        const g = activePart();
                        if (!g) return;
                        syncTargetSettings(g, resolveTargetGroup(g), '调整控制点位置', s => {
                            const vec = [...s[prop]];
                            vec[axisIdx] = val;
                            return {...s, [prop]:vec};
                        });
                        refreshParts();
                    }),
                    pick:guarded(pickTool),
                    // Keyframe mutations
                    commitKfField:guarded(function(slot, val) {
                        const g = activePart();
                        if (!g || !this.activeKeyframe) return;
                        const next = [...this.activeKeyframe];
                        next[slot] = val;
                        updateDoorKeyframe(g, this.kfIndex, next, '编辑车门关键帧', resolveTargetGroup(g));
                    }),
                    // Reused instance pose mutations
                    previewPoseAxis(axisIdx, val) {
                        const xyz = [...this.instancePose.xyz];
                        xyz[axisIdx] = val;
                        this.dockError = previewPosition(xyz);
                    },
                    abortPosePreview:abortPosition,
                    commitPose:guarded(function(patch) {
                        const g = activePart();
                        if (!g) return;
                        const p = {...this.instancePose, ...patch};
                        setPose(g, p.xyz, ordinal(FACINGS, p.facing), p.half, p.open);
                        this.dockError = '';
                    }),
                    commitPoseAxis:guarded(function(axisIdx, val) {
                        if (!Number.isInteger(val)) return;
                        const xyz = [...this.instancePose.xyz];
                        xyz[axisIdx] = val;
                        this.commitPose({xyz});
                    }),
                    reuseActive:guarded(() => reuseRoot(activePart()?.uuid)),
                    detachActive:guarded(() => { const g = activePart(); if (g) detach(g); })
                },
                template:`<div class="hx-right-slot" @pointerdown.stop @mousedown.stop @dblclick.stop>
                  <template v-if="visible && dockContext">
                      <div class="hx-dock-head">
                          <b :class="dockTitleClass" :title="dockTitle">{{ dockTitle }}</b>
                      </div>
                      <div class="hx-dock-body">
                          <div v-if="warning || dockError" class="hx-dock-notice hx-err">{{ warning || dockError }}</div>
                          <div v-if="picking" class="hx-dock-notice">{{ pickHint }}</div>

                          <!-- Context 1: Reused Instance -->
                          <template v-if="dockContext==='reused'">
                              <div class="hx-dock-notice">
                                  <span class="hx-clip">复用件不可改模型 · 根：{{ activeRootName }}</span>
                                  <button class="hx-link" @click="editRoot">编辑根</button>
                              </div>
                              <div class="hx-dock-sec">
                                  <div class="hx-dock-row">
                                      <span class="hx-dock-lbl">位置</span>
                                      <div class="hx-dock-triple">
                                          <hx-number v-for="(v,i) in instancePose.xyz" :key="'r'+i" :axis="axes[i]" :label="'位置 '+axes[i]"
                                              :value="v" :integer="true" :step="1"
                                              @preview="previewPoseAxis(i,$event)" @abort="abortPosePreview" @commit="commitPoseAxis(i,$event)" @invalid="dockError=$event"/>
                                      </div>
                                  </div>
                                  <div class="hx-dock-row" v-if="canRotate">
                                      <span class="hx-dock-lbl">朝向</span>
                                      <div class="hx-pills">
                                          <button v-for="f in facings" :key="f" :class="{'hx-current':instancePose.facing===f}" @click="commitPose({facing:f})">{{ facingLabels[f] }}</button>
                                      </div>
                                  </div>
                                  <div class="hx-dock-row" v-if="canFlip">
                                      <span class="hx-dock-lbl">安装</span>
                                      <div class="hx-pills">
                                          <button :class="{'hx-current':instancePose.half==='bottom'}" @click="commitPose({half:'bottom'})">底部·正装</button>
                                          <button :class="{'hx-current':instancePose.half==='top'}" @click="commitPose({half:'top'})">顶部·翻转</button>
                                      </div>
                                  </div>
                                  <div class="hx-dock-row" v-if="partSettings.role==='door'">
                                      <span class="hx-dock-lbl">初始</span>
                                      <div class="hx-pills">
                                          <button :class="{'hx-current':!instancePose.open}" @click="commitPose({open:false})">关闭</button>
                                          <button :class="{'hx-cyan':instancePose.open}" @click="commitPose({open:true})">打开</button>
                                      </div>
                                  </div>
                              </div>
                              <div class="hx-dock-sec">
                                  <div class="hx-pills">
                                      <button @click="reuseActive"><i class="material-icons">add</i>再复用</button>
                                      <button @click="detachActive"><i class="material-icons">link_off</i>独立为根</button>
                                  </div>
                              </div>
                          </template>

                          <!-- Context 1b: Anchor Block Edit -->
                          <template v-else-if="dockContext==='anchor'">
                              <div v-if="reusedCount" class="hx-dock-notice">调整将同步偏移 {{ reusedCount }} 个复用件 · 模型世界位置不变</div>
                              <div class="hx-dock-sec">
                                  <div class="hx-dock-row">
                                      <span class="hx-dock-lbl">格位</span>
                                      <div class="hx-dock-triple">
                                          <hx-number v-for="(v,i) in anchorXyz" :key="'anc'+i" :axis="axes[i]" :label="'基准格 '+axes[i]"
                                              :value="v" :integer="true" :step="1" @commit="commitAnchorAxis(i,$event)" @invalid="dockError=$event"/>
                                      </div>
                                  </div>
                                  <div class="hx-pills">
                                      <button @click="snapAnchor" title="把基准方块一键移动到当前模型最近的空闲格"><i class="material-icons">center_focus_strong</i>吸附模型</button>
                                      <button @click="resetAnchorDirect" title="恢复为零件初始基准格"><i class="material-icons">restart_alt</i>重置初始</button>
                                  </div>
                                  <button class="hx-dock-done" @click="exitSub">完成基准方块编辑 (Esc)</button>
                              </div>
                              <div class="hx-dock-hint">在 3D 视口直接拖动红绿蓝三轴按整格移动基准方块，松手即生效（Ctrl+Z 可撤销）。</div>
                          </template>

                          <!-- Context 2: Collider Edit -->
                          <template v-else-if="dockContext==='collider' && activeCollider">
                              <div class="hx-dock-sec">
                                  <div class="hx-dock-row">
                                      <span class="hx-dock-lbl">中心</span>
                                      <div class="hx-dock-triple">
                                          <hx-number v-for="(v,i) in activeCollider.center" :key="'cc'+i" :axis="axes[i]" :label="'中心 '+axes[i]"
                                              :value="v" :step="0.0625" :min="-12" :max="13" @commit="commitColliderAxis('center',i,$event)" @invalid="dockError=$event"/>
                                      </div>
                                  </div>
                                  <div class="hx-dock-row">
                                      <span class="hx-dock-lbl">尺寸</span>
                                      <div class="hx-dock-triple">
                                          <hx-number v-for="(v,i) in activeCollider.size" :key="'cs'+i" :axis="axes[i]" :label="'尺寸 '+axes[i]"
                                              :value="v" :step="0.0625" :min="0.0625" :max="25" @commit="commitColliderAxis('size',i,$event)" @invalid="dockError=$event"/>
                                      </div>
                                  </div>
                              </div>
                              <div class="hx-dock-sec">
                                  <div class="hx-pills">
                                      <button :class="{'hx-current':activeCollider.enabled}" @click="toggleActiveCollider">{{ activeCollider.enabled ? '已启用' : '已禁用' }}</button>
                                      <button :class="{'hx-cyan':picking}" @click="pick" title="在视口点击一个模型按其外框贴合"><i class="material-icons">ads_click</i>点选贴合</button>
                                  </div>
                                  <div class="hx-pills">
                                      <button @click="refitActiveCollider" title="按当前模型自动贴合">重新贴合</button>
                                      <button @click="dupActiveCollider">复制</button>
                                      <button class="hx-dock-danger" @click="delActiveCollider">删除</button>
                                  </div>
                                  <button class="hx-dock-done" @click="exitSub">完成碰撞箱编辑 (Esc)</button>
                              </div>
                              <div class="hx-dock-hint">在 3D 视口拖六个面心方块拉伸，拖中心或三轴移动（默认 1/16 格，Ctrl 0.1，Shift 0.01）。</div>
                          </template>

                          <!-- Context 3: Folding Door Hinge / Coupler Pivot / Coupler Contact -->
                          <template v-else-if="dockContext==='hinge' || dockContext==='coupler_pivot' || dockContext==='coupler_contact'">
                              <div class="hx-dock-sec">
                                  <div class="hx-dock-row">
                                      <span class="hx-dock-lbl">位置</span>
                                      <div class="hx-dock-triple">
                                          <hx-number v-for="(v,i) in partSettings[dockContext==='hinge'?'pivot':dockContext==='coupler_pivot'?'joint':'contact']"
                                              :key="'pt'+i" :axis="axes[i]" :label="'位置 '+axes[i]" :value="v" :step="0.0625" :min="-16" :max="16"
                                              @commit="commitPointAxis(dockContext==='hinge'?'pivot':dockContext==='coupler_pivot'?'joint':'contact',i,$event)" @invalid="dockError=$event"/>
                                      </div>
                                  </div>
                                  <div class="hx-pills">
                                      <button :class="{'hx-cyan':picking}" @click="pick"><i class="material-icons">ads_click</i>表面取点</button>
                                      <button v-if="dockContext==='hinge'" @click="snapHinge" title="把门轴自动吸附到模型边缘">吸附模型</button>
                                      <button v-else @click="snapCoupler" title="把车钩轴与接触面自动吸附到模型附近">吸附模型</button>
                                  </div>
                                  <div v-if="dockContext!=='hinge'" class="hx-pills">
                                      <button v-if="dockContext==='coupler_pivot'" class="hx-outline" @click="editCouplerHandle('coupler_contact')">切接触面</button>
                                      <button v-if="dockContext==='coupler_contact'" class="hx-outline" @click="editCouplerHandle('coupler_pivot')">切车钩轴</button>
                                  </div>
                                  <button class="hx-dock-done" @click="exitSub">完成编辑 (Esc)</button>
                              </div>
                              <div class="hx-dock-hint">直接在 3D 视口拖动三轴箭头或点「表面取点」定位。</div>
                          </template>

                          <!-- Context 4: Door Keyframe Edit -->
                          <template v-else-if="dockContext==='keyframe' && activeKeyframe">
                              <div class="hx-dock-sec">
                                  <div class="hx-dock-row">
                                      <span class="hx-dock-lbl">位置</span>
                                      <div class="hx-dock-triple">
                                          <hx-number v-for="i in [0,1,2]" :key="'kfp'+i" :axis="axes[i]" :label="'帧位置 '+axes[i]"
                                              :value="activeKeyframe[1+i]" :step="0.0625" :min="-16" :max="16"
                                              @commit="commitKfField(1+i,$event)" @invalid="dockError=$event"/>
                                      </div>
                                  </div>
                                  <div class="hx-dock-row">
                                      <span class="hx-dock-lbl">旋转</span>
                                      <div class="hx-dock-triple">
                                          <hx-number v-for="i in [0,1,2]" :key="'kfr'+i" :axis="axes[i]" :label="'帧旋转 '+axes[i]"
                                              :value="activeKeyframe[4+i]" :step="5" :min="-720" :max="720" unit="°"
                                              @commit="commitKfField(4+i,$event)" @invalid="dockError=$event"/>
                                      </div>
                                  </div>
                                  <div class="hx-dock-row">
                                      <span class="hx-dock-lbl">时间</span>
                                      <hx-number :value="activeKeyframe[0]" label="关键帧时间" :step="0.05" :min="0" :max="1"
                                          @commit="commitKfField(0,$event)" @invalid="dockError=$event" style="flex:1"/>
                                  </div>
                              </div>
                              <div class="hx-dock-sec">
                                  <div class="hx-pills">
                                      <button class="hx-outline" @click="editKf(kfIndex===0 ? keyframes.length-1 : 0)">{{ kfIndex===0 ? '切结束帧' : '切起始帧' }}</button>
                                      <button v-if="keyframes.length>2" class="hx-dock-danger" @click="delKf">删除此帧</button>
                                  </div>
                                  <button class="hx-dock-done" @click="exitSub">完成关键帧编辑 (Esc)</button>
                              </div>
                          </template>

                          <!-- Context 5: Child Sub-part Appearance Override -->
                          <template v-else-if="dockContext==='child' && childSurface">
                              <div class="hx-dock-notice">
                                  <span class="hx-clip">{{ childSurface.hasOverride ? '已为该子部件单独覆写外观' : '当前继承根零件外观' }}</span>
                                  <button v-if="childSurface.hasOverride" class="hx-link" @click="resetChildSurface">恢复继承</button>
                              </div>
                              <div class="hx-dock-sec">
                                  <div class="hx-dock-row">
                                      <span class="hx-dock-lbl">材质</span>
                                      <div class="hx-pills">
                                          <button v-for="l in layers" :key="l.id"
                                              :class="childSurface.layer===l.id ? (l.id==='glass'?'hx-cyan':'hx-current') : ''"
                                              @click="setChildLayer(l.id)">{{ l.label }}</button>
                                      </div>
                                  </div>
                                  <div class="hx-dock-slider" v-if="childSurface.layer==='glass'">
                                      <span class="hx-dock-lbl">透明</span>
                                      <input type="range" min="0.05" max="1" step="0.01" :value="childSurface.opacity"
                                          @change="commitChildNumber('opacity',+$event.target.value)">
                                      <hx-number :value="childSurface.opacity" label="玻璃透明度" :step="0.05" :min="0.05" :max="1"
                                          @commit="commitChildNumber('opacity',$event)"/>
                                  </div>
                                  <div class="hx-dock-row">
                                      <span class="hx-dock-lbl">车灯</span>
                                      <div class="hx-pills">
                                          <button v-for="m in lamps" :key="m.id"
                                              :class="childSurface.lamp===m.id ? (m.id==='taillight'?'hx-axis-x':m.id==='off'?'hx-current':'hx-cyan') : ''"
                                              @click="setChildLamp(m.id)">{{ m.label }}</button>
                                      </div>
                                  </div>
                                  <div class="hx-dock-slider" v-if="childSurface.lamp!=='off'">
                                      <span class="hx-dock-lbl">亮度</span>
                                      <input type="range" min="1" max="2.5" step="0.05" :value="childSurface.intensity"
                                          @change="commitChildNumber('intensity',+$event.target.value)">
                                      <hx-number :value="childSurface.intensity" label="车灯亮度" :step="0.1" :min="1" :max="2.5"
                                          @commit="commitChildNumber('intensity',$event)"/>
                                  </div>
                              </div>
                              <div class="hx-dock-sec">
                                  <div class="hx-pills">
                                      <button @click="fitChildBox"><i class="material-icons">fit_screen</i>按此子件贴合碰撞箱</button>
                                  </div>
                                  <button @click="exitSub">返回根零件属性</button>
                              </div>
                          </template>

                          <!-- Context 6: Registered Root Part OR Sub-directory Group -->
                          <template v-else-if="dockContext==='root' || dockContext==='subgroup'">
                              <div v-if="dockContext==='subgroup'" class="hx-dock-notice">
                                  <span class="hx-clip">子目录属性 · 设门/车钩/碰撞箱后将独立导出</span>
                                  <button class="hx-link" @click="backToRoot">返回根零件</button>
                              </div>
                              <div v-else-if="reusedCount" class="hx-dock-notice">根零件 · 修改同步 {{ reusedCount }} 个复用件 · Ctrl+Z 撤销</div>
                              <div class="hx-dock-sec">
                                  <div class="hx-dock-row">
                                      <span class="hx-dock-lbl">类型</span>
                                      <div class="hx-pills">
                                          <button v-for="r in roles" :key="r.id"
                                              :class="partSettings.role===r.id ? (r.id==='static'?'hx-current':'hx-cyan') : ''"
                                              @click="setRole(r.id)">{{ r.label }}</button>
                                      </div>
                                  </div>
                                  <!-- Door controls -->
                                  <template v-if="partSettings.role==='door'">
                                      <div class="hx-pills">
                                          <button v-for="m in motions" :key="m.id" :class="{'hx-cyan':partSettings.motion===m.id}" @click="setMotion(m.id)">{{ m.label }}</button>
                                      </div>
                                      <div class="hx-dock-row" v-if="partSettings.motion==='plug'">
                                          <span class="hx-dock-lbl">外移</span>
                                          <div class="hx-pills">
                                              <button v-for="d in directions" :key="'o'+d" :class="axisClass(d, partSettings.outward)" @click="setOutward(d)">{{ d.toUpperCase() }}</button>
                                          </div>
                                      </div>
                                      <div class="hx-dock-row">
                                          <span class="hx-dock-lbl">{{ partSettings.motion==='plug'?'平移':partSettings.motion==='folding'?'旋转':'方向' }}</span>
                                          <div class="hx-pills">
                                              <button v-for="d in directions" :key="'d'+d"
                                                  :class="axisClass(d, partSettings.direction, partSettings.motion==='plug'?partSettings.outward:null)"
                                                  @click="setDirection(d)">{{ d.toUpperCase() }}</button>
                                          </div>
                                      </div>
                                      <div class="hx-pills" v-if="partSettings.motion==='folding'">
                                          <button class="hx-outline" @click="editHinge"><i class="material-icons">sync</i>编辑门轴位置</button>
                                      </div>
                                      <div class="hx-dock-slider">
                                          <button @click="play" :title="doorPlaying?'暂停预览':'播放开关门预览'"><i class="material-icons">{{ doorPlaying?'pause':'play_arrow' }}</i></button>
                                          <input type="range" min="0" max="1" step="0.005" :value="doorProgress" @input="seek($event.target.value)" aria-label="车门进度">
                                          <hx-number :value="partSettings.ticks" label="开门时长" :integer="true" :step="1" :min="2" :max="200" unit="t" @commit="setTicks($event)"/>
                                      </div>
                                      <div class="hx-pills">
                                          <button :class="{'hx-kf-active':kfIndex===0}" @click="editKf(0)">起始帧</button>
                                          <button :class="{'hx-kf-active':kfIndex===keyframes.length-1}" @click="editKf(keyframes.length-1)">结束帧</button>
                                          <button @click="addKf" title="在当前进度添加中间关键帧" style="flex:0 0 38px">+帧</button>
                                          <button v-if="keyframes.length>2" class="hx-dock-danger" @click="delKf" title="删除末尾关键帧" style="flex:0 0 26px"><i class="material-icons">delete</i></button>
                                      </div>
                                      <div v-if="intermediateFrames.length" class="hx-dock-row">
                                          <span class="hx-dock-lbl">中间帧</span>
                                          <div class="hx-dock-kf-list">
                                              <button v-for="f in intermediateFrames" :key="f.index"
                                                  :class="{'hx-kf-active':kfIndex===f.index}" @click="editKf(f.index)">{{ f.pct }}%</button>
                                          </div>
                                      </div>
                                  </template>
                                  <!-- Coupler controls -->
                                  <template v-else-if="partSettings.role==='coupler'">
                                      <div class="hx-dock-row">
                                          <input v-if="editingCouplerId" class="hx-dock-input hx-coupler-in" v-model="couplerIdDraft"
                                              @blur="commitCustomCoupler" @keydown.stop @keydown.enter.prevent="commitCustomCoupler" @keydown.esc.prevent="editingCouplerId=false">
                                          <button v-else class="hx-wide" style="flex:1;background:var(--color-button)" @click="cycleCoupler" :title="'点击循环切换车钩型号 ('+partSettings.profile+')'">
                                              类型：{{ couplerPresetLabel }}
                                          </button>
                                          <button class="hx-outline" style="padding:0 6px;border:1px solid #1593b0;color:#15aabf"
                                              @click="editingCouplerId ? commitCustomCoupler() : startCustomCoupler()">{{ editingCouplerId ? '确定' : '自定' }}</button>
                                      </div>
                                      <div class="hx-dock-row">
                                          <span class="hx-dock-lbl">朝向</span>
                                          <div class="hx-pills">
                                              <button v-for="f in facings" :key="'cf'+f" :class="{'hx-current':couplerFacing===f}" @click="setCouplerFacing(f)">{{ facingLabels[f] }}</button>
                                          </div>
                                      </div>
                                      <div class="hx-pills">
                                          <button class="hx-outline" @click="editCouplerHandle('coupler_pivot')">编辑车钩轴</button>
                                          <button class="hx-outline" @click="editCouplerHandle('coupler_contact')">编辑接触面</button>
                                      </div>
                                      <div class="hx-dock-row">
                                          <span class="hx-dock-lbl">伸长</span>
                                          <hx-number :value="partSettings.reach" label="最大伸长" :step="0.05" :min="0" :max="4" unit="格"
                                              @commit="setReach($event)" style="flex:1"/>
                                      </div>
                                  </template>
                              </div>

                              <!-- Appearance: Render Layer & Lamp -->
                              <div class="hx-dock-sec">
                                  <div v-if="dockContext==='subgroup' && childSurface" class="hx-dock-sec-title">
                                      <span>{{ childSurface.hasOverride ? '外观已覆写' : '外观继承上级' }}</span>
                                      <button v-if="childSurface.hasOverride" class="hx-link" @click="resetChildSurface" style="height:18px;padding:0 4px">恢复继承</button>
                                  </div>
                                  <div class="hx-dock-row">
                                      <span class="hx-dock-lbl">材质</span>
                                      <div class="hx-pills">
                                          <button v-for="l in layers" :key="'rl'+l.id"
                                              :class="partSettings.layer===l.id ? (l.id==='glass'?'hx-cyan':'hx-current') : ''"
                                              @click="setRootLayer(l.id)">{{ l.label }}</button>
                                      </div>
                                  </div>
                                  <div class="hx-dock-slider" v-if="partSettings.layer==='glass'">
                                      <span class="hx-dock-lbl">透明</span>
                                      <input type="range" min="0.05" max="1" step="0.01" :value="partSettings.opacity"
                                          @input="previewRootSurface('opacity',+$event.target.value)"
                                          @change="commitRootSurface('opacity',+$event.target.value)">
                                      <hx-number :value="partSettings.opacity" label="玻璃透明度" :step="0.05" :min="0.05" :max="1"
                                          @preview="previewRootSurface('opacity',$event)" @commit="commitRootSurface('opacity',$event)"/>
                                  </div>
                                  <div class="hx-dock-row">
                                      <span class="hx-dock-lbl">车灯</span>
                                      <div class="hx-pills">
                                          <button v-for="m in lamps" :key="'rm'+m.id"
                                              :class="partSettings.lamp===m.id ? (m.id==='taillight'?'hx-axis-x':m.id==='off'?'hx-current':'hx-cyan') : ''"
                                              @click="setRootLamp(m.id)">{{ m.label }}</button>
                                      </div>
                                  </div>
                                  <div class="hx-dock-slider" v-if="partSettings.lamp!=='off'">
                                      <span class="hx-dock-lbl">亮度</span>
                                      <input type="range" min="1" max="2.5" step="0.05" :value="partSettings.intensity"
                                          @input="previewRootSurface('intensity',+$event.target.value)"
                                          @change="commitRootSurface('intensity',+$event.target.value)">
                                      <hx-number :value="partSettings.intensity" label="车灯亮度" :step="0.1" :min="1" :max="2.5"
                                          @preview="previewRootSurface('intensity',$event)" @commit="commitRootSurface('intensity',$event)"/>
                                  </div>
                              </div>

                              <!-- Sub-group Colliders -->
                              <div v-if="dockContext==='subgroup'" class="hx-dock-sec">
                                  <div class="hx-dock-sec-title">
                                      <span>子目录碰撞箱</span>
                                  </div>
                                  <div class="hx-pills">
                                      <button @click="addSubBox" title="为当前子目录添加 1×1 碰撞箱"><i class="material-icons">add_box</i>1×1碰撞箱</button>
                                      <button @click="fitSubBox" title="按当前子目录模型包围盒自动贴合碰撞箱"><i class="material-icons">fit_screen</i>贴合碰撞箱</button>
                                  </div>
                              </div>

                              <!-- Anchor & Placement Permissions (Root only) -->
                              <div v-else class="hx-dock-sec">
                                  <div class="hx-dock-sec-title">
                                      <span>基准方块与放置</span>
                                      <button class="hx-link" @click="editAnchor" style="height:18px;padding:0 4px">视口拖动基准</button>
                                  </div>
                                  <div class="hx-dock-row">
                                      <span class="hx-dock-lbl">基准</span>
                                      <div class="hx-dock-triple">
                                          <hx-number v-for="(v,i) in anchorXyz" :key="'ax'+i" :axis="axes[i]" :label="'基准格 '+axes[i]"
                                              :value="v" :integer="true" :step="1" @commit="commitAnchorAxis(i,$event)" @invalid="dockError=$event"/>
                                      </div>
                                  </div>
                                  <div class="hx-pills">
                                      <button @click="snapAnchor" title="把基准方块一键移动到当前模型最近的空闲格">吸附模型</button>
                                      <button :class="{'hx-current':partSettings.allowRotate!==false}" @click="togglePerm('allowRotate')">允许旋转</button>
                                      <button :class="{'hx-current':partSettings.allowFlip!==false}" @click="togglePerm('allowFlip')">允许翻转</button>
                                  </div>
                              </div>
                          </template>
                      </div>
                  </template>
                  <div v-else class="hx-dock-body">
                      <p>在左侧「随心导」大纲选中任意根零件、复用件、基准方块、碰撞箱或控制点即可在此编辑属性。</p>
                  </div>
                </div>`
            }
        });
        rightDock = inspectorPanel.inside_vue;
        ensureInspectorAttached();
        if (Panels.transform && typeof Panels.transform.update === 'function') Panels.transform.update();
        syncRightHost();
        for (const [key,fn] of Object.entries(listeners)) document.addEventListener(key,fn,true);
        Blockbench.on('render_frame',resizeGizmo);
    }
    function removeViewport() {
        restoreCarriagePreview();
        clearViewport();
        removeRightDock();
        if (!strip) return;
        for (const [key,fn] of Object.entries(listeners)) document.removeEventListener(key,fn,true);
        Blockbench.removeListener('render_frame',resizeGizmo);
        strip.$destroy();
        strip.$el.remove();
        strip = null;
    }

    // Preview-only wireframes follow their native group, including while dragging.
    // Neither the project codec nor collectMesh walks these Three.js helpers.
    let showAnchors = false;
    const markers = [];
    function clearAnchors() {
        for (const marker of markers.splice(0)) {
            marker.parent?.remove(marker);
            marker.geometry.dispose();
            marker.material.dispose();
        }
    }
    function refreshAnchors() {
        clearAnchors();
        if (!showAnchors || !Project || Format.id !== 'free' || !Modes.edit) return;
        for (const group of parts()) {
            if (!group.mesh || !group.visibility) continue;
            const cube = new THREE.BoxGeometry(16,16,16);
            const edges = new THREE.EdgesGeometry(cube);
            cube.dispose();
            const marker = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({
                color:0x2bd6ce, transparent:true, opacity:0.78, depthTest:false, depthWrite:false
            }));
            marker.position.y = 8;
            marker.renderOrder = 999;
            marker.no_export = true;
            marker.raycast = () => {};
            group.mesh.add(marker);
            markers.push(marker);
        }
    }
    const markerEvents = ['finished_edit','undo','redo','select_project','select_mode'];
    if (typeof Blockbench === 'undefined') {
        module.exports = {
            Assets, PartMesh, collectMesh, archive, plan, settings, cellOf, yawOf,
            collisionBox, collisionBoxes, proxies, oriented, buildPresetFrames, sampleDoor,
            effectiveSurface, alignCouplerFacing, COUPLER_PRESETS,
            readSubSpec, isIndependentSubRoot, rebaseSubRaw
        };
        return;
    }
    const actions = [];
    let property, surfaceProps = [];
    BBPlugin.register(ID, {
        title:'和谐 · 随心导装配', author:'HeXie', icon:'view_in_ar', version:'0.5.0',
        description:'用 Blockbench 模型定义随心导零件，左侧复用/根零件双大纲协同装配，导出带贴图、多碰撞箱与子部件材质的 CRH 单车蓝图。',
        variant:'desktop', min_version:'5.2.0',
        onload() {
            property = new Property(Group,'string','hexie_part',{exposed:false,condition:{formats:['free']}});
            surfaceProps = [Group, Cube, Mesh].map(Type =>
                new Property(Type,'string','hexie_surface',{exposed:false,condition:{formats:['free']}})
            );
            for (const event of markerEvents) Blockbench.on(event,refreshAnchors);
            function action(key,name,icon,click,condition = () => !!Project && Format.id === 'free' && Modes.edit) {
                const item = new Action(ID+'_'+key,{name,icon,category:'tools',click:guarded(click),condition});
                actions.push(item);
                return item;
            }
            action('new','新建随心导装配体','create_new_folder',() => {
                newProject(Formats.free);
                Project.name = '随心导装配体';
                setLeftTab('hexie');
                Blockbench.showQuickMessage('在左侧「随心导」标签页下栏新建或导入根零件',5000);
            }, () => true);
            action('blank','新建注册根零件…','add',newPart);
            action('import','导入模型为注册根零件…','file_open',importPart);
            action('edit','定义 / 编辑零件…','tune',configure);
            action('place','放置 / 阵列复用…','view_module',place);
            const focused = () => !!Project && Modes.edit && !!activePart();
            const focusedRoot = () => focused() && !isReused(activePart());
            action('add_collider','添加 1×1 碰撞箱','check_box_outline_blank',()=>addColliderToRoot(activePart(),false),focusedRoot);
            action('fit_collider','自动贴合碰撞箱','fit_screen',()=>fitColliderFromSelection(activePart()),focusedRoot);
            action('reuse','复用当前零件','add_circle_outline',()=>reuseRoot(activePart()?.uuid),focused);
            action('copy','复制当前实例','content_copy',copyInstance,focused);
            action('paste','粘贴复用实例','content_paste',pasteInstance,()=>focused() && !!view().clipboard);
            action('duplicate','创建独立根零件副本','file_copy',()=>startPlacement(true),focused);
            action('detach','使复用实例独立为根零件','link_off',()=>detach(activePart()),()=>focused() && isReused(activePart()));
            action('pose','当前实例位置与朝向','place',()=>openInspector(activePart(),'instance'),focused);
            action('anchors','显示 / 隐藏基准格','select_all',() => {
                showAnchors = !showAnchors;
                if (strip) strip.showAnchors = showAnchors;
                refreshAnchors();
                Blockbench.showQuickMessage(showAnchors ? '青色线框表示随心导基准格' : '已隐藏基准格');
            });
            const output = action('export','导出随心导装配体 (.crh)…','train',exportAssembly);
            MenuBar.addAction({name:'和谐 · 随心导装配',id:ID,icon:'view_in_ar',children:actions},'tools');
            MenuBar.addAction(output,'file.export');
            installPanel();
        },
        onunload() {
            for (const [event,fn] of Object.entries(viewEvents)) Blockbench.removeListener(event,fn);
            Codecs.project.removeListener('parsed',resetView);
            restorePanels();
            closeInspector();
            removeViewport();
            removeLeftNav();
            removeHiddenReusedOutliner();
            partPanel.inside_vue.$destroy();
            partPanel.delete();
            partStyle.delete();
            for (const event of markerEvents) Blockbench.removeListener(event,refreshAnchors);
            clearAnchors();
            MenuBar.removeAction('tools.'+ID);
            for (const item of actions.splice(0)) item.delete();
            property.delete();
            for (const sp of surfaceProps.splice(0)) sp.delete();
        }
    });
})();
