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
    const defaults = {
        allowRotate:true, allowFlip:true, half: 'bottom', role: 'static', collision: 'none', low: ZERO, high: [1, 1, 1],
        layer: 'auto', opacity: 0.6, lamp: 'off', intensity: 1.6,
        motion: 'sliding', direction: '+x', outward: '-z', travel: 0.85,
        angle: 90, ticks: 20, pivot: ZERO, open: false,
        profile: 'hexie:knuckle', joint: [0, 0.5, 0], contact: [0, 0.5, -0.75], reach: 0.5
    };
    const add = (a, b) => a.map((v, i) => v + b[i]);
    const sub = (a, b) => a.map((v, i) => v - b[i]);
    const mul = (a, s) => a.map(v => v * s);
    const hash = bytes => createHash('sha256').update(bytes).digest('hex');
    const rotate = ([x, y, z], q) => [[x,y,z], [-z,y,x], [-x,y,-z], [z,y,-x]][q];
    const clean = n => Math.abs(n) < 1e-8 ? 0 : n;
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
    function settings(data) {
        const s = {...defaults, ...data};
        ordinal(ROLES, s.role);
        ordinal(LAYERS, s.layer);
        ordinal(LAMPS, s.lamp);
        ordinal(['bottom', 'top'], s.half);
        ordinal(['none', 'cell', 'bounds', 'custom'], s.collision);
        range(s.opacity, 0.05, 1, '玻璃不透明度');
        range(s.intensity, 1, 2.5, '亮度');
        if (s.collision === 'custom') validateBox([...s.low, ...s.high]);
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
        }
        if (s.role === 'coupler') {
            check(typeof s.profile === 'string' && /^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(s.profile)
                && s.profile.length <= 128, '请填写有效的车钩型号 ID');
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
    function collectMesh(group, assets) {
        // With no asset sink this is a bounds query. It visits the same exported
        // triangles without encoding textures or allocating a mesh asset.
        const part = assets ? new PartMesh() : new THREE.Box3();
        function visit(el) {
            if (el.export === false) return;
            if (el instanceof Group) {
                check(!el.hexie_part, '零件不能嵌套，请把「' + el.name + '」移到大纲顶层');
                el.children.forEach(visit);
                return;
            }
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
                        if (!assets) { part.expandByPoint(pos); continue; }
                        n.fromBufferAttribute(normal, k).applyMatrix3(normalMatrix).normalize();
                        vertices.push([pos.x, pos.y, pos.z, n.x, n.y, n.z, uv.getX(k), 1 - uv.getY(k)].map(clean));
                    }
                    if (assets) part.triangle(mat, vertices);
                }
            }
            check(start === geo.index.count, '面的次序与视口不匹配 · ' + el.name);
        }
        group.mesh.updateMatrixWorld(true);
        group.children.forEach(visit);
        if (!assets) {
            check(!part.isEmpty(),'模型没有可见面');
            return {min:part.min.toArray(),max:part.max.toArray()};
        }
        return part.finish(assets);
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
        const frames = [];
        if (s.role === 'door') {
            frames.push([0, ...ZERO, ...ZERO]);
            const plug = s.motion === 'plug' ? mul(out, 1/16) : ZERO;
            if (s.motion === 'plug') frames.push([0.25, ...plug, ...ZERO]);
            const delta = folding ? ZERO : add(plug, mul(move, s.travel));
            frames.push([1, ...delta, ...(folding ? mul(move, s.angle) : ZERO)]);
        }
        const axisCode = v => v.findIndex(n => n !== 0) * 2 + (v.includes(-1) ? 1 : 0);
        const joint = point(s.joint), contact = point(s.contact);
        const [dx,,dz] = sub(contact, joint);
        const facing = Math.hypot(dx, dz) <= 0.05 ? q : Math.abs(dz) >= Math.abs(dx) ? (dz < 0 ? 0 : 2) : (dx < 0 ? 3 : 1);
        return {frames, move: axisCode(move), out: axisCode(out), joint, contact, facing,
            pivot: s.role === 'door' && folding ? point(s.pivot) : ZERO};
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
    // WorkbenchModels.Keyframe.sample, shared by the live preview and the CRH collider planner.
    function sampleDoor(frames, t) {
        if (!frames.length || t<=0) return [0,...ZERO,...ZERO];
        if (t>=1) return frames[frames.length-1];
        const i = frames.findIndex(f => f[0] >= t);
        const a = frames[i-1], b = frames[i];
        const u = (t - a[0]) / (b[0] - a[0]);
        return a.map((v,k) => v + (b[k]-v) * u*u*(3-2*u));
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
    // proxies for cells reached by a moving door at quarter-progress samples.
    function proxies(box, pose) {
        const result = new Map();
        if (!box) return [];
        function slice(b, closed) {
            for (let x = Math.floor(b[0]); x < b[3]; x++)
            for (let y = Math.floor(b[1]); y < b[4]; y++)
            for (let z = Math.floor(b[2]); z < b[5]; z++) {
                if (!x && !y && !z) continue;
                const delta = [x,y,z], key = delta.join(',');
                if (result.has(key)) continue;
                const clipped = b.map((v,i) => Math.max(0, Math.min(1, v-delta[i%3])));
                if (delta.some((v,i) => clipped[i+3]-clipped[i] <= 1e-4)) continue;
                check(delta.every(v => Math.abs(v) <= 12), '碰撞或门动画超出随心导的 ±12 格范围');
                result.set(key, {delta, box: closed ? clipped : null});
                check(result.size <= 4096, '单件碰撞代理超过 4096 格');
            }
        }
        slice(box, true);
        if (pose.frames.length) for (const t of [0.25,0.5,0.75,1]) slice(animatedBox(box, pose, t), false);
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
                check(Number.isInteger(part.q) && assets.entries.get(part.mesh)?.kind === 'WORKBENCH_MESH', '零件朝向或网格无效');
                const pose = oriented(s, part.q);
                const box = collisionBox({...part, s});
                const external = proxies(box, pose);
                const open = s.role === 'door' && !!s.open;
                insert({...part, s, pose, box, open, external});
                for (const {delta, box} of external) {
                    insert({name: part.name + '（碰撞代理）', xyz: add(part.xyz, delta), delta, box, open, door: s.role === 'door'});
                }
            } catch (err) { throw new Error(part.name + ' · ' + err.message); }
        }
        return [...cells.values()];
    }

    // CellPayloadBinaryCodec.writeWorkbenchNode, wire v5. Keep the role on a
    // visible root group and the imported mesh on its child, like the game editor.
    function writeNode(w, part, root) {
        const {name, mesh, pose, q, box} = part;
        const s = root ? part.s : defaults;
        w.utf(root ? 'grp_part' : 'mdl_part', 192);
        w.utf(name, 1024);
        w.u8(root); w.u8(true); w.u8(false);
        w.f32(...mul(pose.pivot, root ? 1 : -1), 0, root ? 0 : -90*q, 0, 1,1,1, 0,0,0);
        w.utf(root ? '' : mesh, 128); w.utf('', 128); w.utf(root ? '' : 'bbmodel', 64);
        w.u8(ordinal(ROLES, s.role)); w.i32(s.ticks);
        w.i32(root ? pose.frames.length : 0);
        if (root) for (const frame of pose.frames) w.f32(...frame);
        w.i32(root && box ? 1 : 0);
        if (root && box) {
            w.utf('box_part', 192); w.utf('碰撞盒', 512); w.f32(...box); w.u8(true);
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
        w.i32(root ? 1 : 0);
        if (root) writeNode(w, part, false);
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
            for (const door of [false,true]) {
                const has = cell.box && cell.door === door;
                w.i32(has ? 1 : 0);
                if (has) cell.box.forEach(n => w.f64(n));
            }
        } else {
            w.u8(0x0a); w.i32(5); w.u8(cell.open); w.i32(1);
            writeNode(w, cell, true);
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
        const couplers = cells.filter(c => c.s?.role === 'coupler');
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
        return settings(out);
    }
    function anchorChanges(source, xyz) {
        grid(xyz,'基准格');
        const delta = localDelta(sub(xyz,cellOf(source)),source,true);
        return family(source).map(group => ({
            group, xyz:add(cellOf(group),localDelta(delta,group)),
            q:yawOf(group), s:rebase(read(group),delta)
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
            if (el instanceof Group) return [el.name,el.origin,el.rotation,el.export,el.children.map(snapshot)];
            return el.getSaveCopy();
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
        return (...args) => {
            try { return fn(...args); }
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
    function nextCell() {
        const used = new Set(parts().map(g => cellOf(g).join(',')));
        let z = 0;
        while (used.has('0,0,'+z)) z++;
        return [0,0,z];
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
    // Outliner.root, Project.outliner, Project.textures and Three.js stay intact.
    const views = new WeakMap();
    let partPanel, partStyle, leftNav, leftBarEl, leftTab = 'hexie';
    let displayedProject, isolatedTextures = false, editing, changingView = false;
    const inWorkspace = () => !!Project && Format.id === 'free' && (Modes.edit || Modes.paint);
    function view() {
        if (!views.has(Project)) views.set(Project,{id:undefined,mode:'edit',allTextures:false,dim:false});
        return views.get(Project);
    }
    function activePart() {
        if (!inWorkspace()) return null;
        const id = view().id;
        return id && Outliner.root.find(g => g.uuid === id && isPart(g)) || null;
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
    function suggestCell(nodes) {
        const used = new Set(parts().map(g => cellOf(g).join(',')));
        const first = nodes.find(n => Array.isArray(n?.origin) && n.origin.length === 3);
        if (first) {
            const guess = first.origin.map(n => Math.round(n / 16));
            if (guess.every(Number.isFinite) && !used.has(guess.join(','))) return guess;
        }
        return nextCell();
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
        change('将模型加入「'+labelOf(targetRoot)+'」',existing,remember => {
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
        }
        if (state.id !== null && all.length && !all.some(g => g.uuid === state.id)) {
            const initial = selectedRoot() || (all.length === Outliner.root.length ? all.find(g => !isReused(g)) || all[0] : null);
            state.id = initial?.uuid || null;
        }
        const group = activePart();
        const groupReused = !!group && isReused(group);
        if (groupReused && state.mode !== 'assembly') state.mode = 'assembly';
        const switched = projectChanged || vm.active !== (group?.uuid || '');
        if (!group) restorePanels();
        if (!all.length) state.id = undefined;
        vm.readOnly = !Modes.edit;
        vm.active = group?.uuid || '';
        vm.activeReused = groupReused;
        vm.activeRootId = group ? rootOf(group).uuid : '';
        vm.activeName = group ? (groupReused ? group.name : labelOf(group)) : '';
        vm.activeRootName = group ? labelOf(rootOf(group)) : '';
        vm.allTextures = state.allTextures;
        const legacyCounts = new Map();
        for (const g of all) {
            const info = rowIdentity(g);
            if (info.legacy) legacyCounts.set(info.key,(legacyCounts.get(info.key) || 0)+1);
        }
        const reusedRows = [], rootRows = [];
        for (const g of all) {
            let role;
            try { role = metaOf(g).role; } catch { role = 'invalid'; }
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
                const children = g.children.map(c => ({
                    id:c.uuid,
                    name:c.name || (c instanceof Group ? '组' : '模型'),
                    icon:c instanceof Group ? 'folder' : c instanceof Mesh ? 'change_history' : 'check_box_outline_blank',
                    count:c instanceof Group ? countElements(c) : 0
                }));
                rootRows.push({
                    id:g.uuid, key:g.uuid, name:labelOf(g), icon,
                    disabled:g.export === false, position,
                    reusedCount:reusedOf(g).length,
                    childCount:countElements(g),
                    children,
                    legacy:info.legacy && legacyCount > 1, legacyCount
                });
            }
        }
        vm.reusedRows = reusedRows;
        vm.rootRows = rootRows;
        vm.count = all.length;
        vm.affected = group ? family(group).length : 1;
        vm.dim = state.dim;
        vm.mode = state.mode;
        if (leftNav) {
            leftNav.reusedCount = reusedRows.length;
            leftNav.rootCount = rootRows.length;
        }
        if (projectChanged || switched || vm.readOnly) closeInspector();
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
        refreshViewport();
    }
    function focusPart(group, fromViewport = false) {
        if (!inWorkspace() || changingView) return;
        changingView = true;
        try {
            const reused = !!group && isReused(group);
            if (reused) unselectAllElements();
            cancelDraft();
            const state = view();
            state.id = group?.uuid || null;
            if (!group) state.mode = 'edit';
            else if (reused) state.mode = 'assembly';
            else if (!fromViewport || state.mode === 'anchor') state.mode = 'edit';
            state.allTextures = false;
            Panels.textures.inside_vue.search_term = '';
            refreshParts(true);
            if (reused) updateSelection();
            const vm = partPanel.inside_vue;
            if (group) {
                if (reused && vm.reusedQuery && !vm.filteredReused.some(r => r.id === group.uuid)) vm.reusedQuery = '';
                if (!reused && vm.rootQuery && !vm.filteredRoots.some(r => r.id === group.uuid)) vm.rootQuery = '';
            }
            vm.$nextTick(() => {
                vm.$el.querySelector('.hx-row.hx-current')?.scrollIntoView({block:'nearest'});
            });
        } finally { changingView = false; }
    }
    function followSelection() {
        if (ownEdit || changingView || !inWorkspace() || (editing && Undo.current_save)) return;
        const roots = new Set([...Group.multi_selected,...Outliner.selected].map(topLevel));
        if (!roots.size) return;
        // Selecting loose/non-part elements in the right Outliner should not disturb the left HeXie view.
        if (roots.size !== 1) return;
        const group = selectedRoot();
        if (!group) return;
        if (visual && group !== visual.g) closeInspector();
        if (isReused(group)) {
            focusPart(group,false);
            return;
        }
        if (view().mode !== 'edit') setMode('edit');
        if (group !== activePart()) focusPart(group,true);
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
        if (inWorkspace() && partPanel.inside_vue.inspector && activePart()) {
            openInspector(activePart(),partPanel.inside_vue.inspector);
        }
    }
    const viewEvents = {
        init_edit:guarded(beginTreeEdit), finish_edit:guarded(finishTreeEdit), finished_edit:resetView,
        load_undo_save() { legacyRows = new WeakMap(); resetView(); },
        undo:resetView, redo:resetView, select_project:resetView, select_mode:resetView,
        update_selection:followSelection,
        unselect_project() { editing = null; displayedProject = null; isolatedTextures = false; clearViewport(); syncLeftSidebar(); },
        add_texture() {
            if (!ownEdit && activePart() && !isReused(activePart()) && !(editing && Undo.current_save)) {
                view().allTextures = true;
                refreshParts();
            }
        }
    };
    function closeInspector() {
        if (!partPanel) return;
        const wasOpen = partPanel.inside_vue.inspector;
        partPanel.inside_vue.inspector = '';
        partPanel.inside_vue.problem = '';
        if (ghost && !draft) cancelDraft();
        endVisual();
        if (wasOpen) partPanel.inside_vue.$nextTick(()=>{
            partPanel?.inside_vue.$el.querySelector('.hx-row.hx-current')?.scrollIntoView({block:'nearest'});
        });
    }
    function openInspector(group, tab = 'part') {
        if (!group || !Modes.edit) return;
        const reused = isReused(group);
        if (reused) tab = 'instance';
        setLeftTab('hexie');
        if (activePart() !== group) focusPart(group);
        const vm = partPanel.inside_vue;
        const s = read(group);
        const currentTool = visual?.g===group ? visual.tool : null;
        if (tab==='part' && strip && !currentTool) {
            if (view().mode!=='edit') setMode('edit');
            unselectAllElements();
            updateSelection();
        }
        if (tab!=='part') endVisual();
        if (draft || ghost) { cancelDraft(); refreshViewport(); }
        vm.problem = '';
        vm.inspector = tab;
        vm.inspected = group.uuid;
        vm.form = tab === 'part' ? {...JSON.parse(JSON.stringify(s)),name:labelOf(group)} :
            {xyz:cellOf(group),facing:FACINGS[yawOf(group)],half:s.half,open:s.open};
        vm.fields = tab === 'part' ? {
            name:{type:'text',label:'零件名'},...definitionFields(s)
        } : {
            xyz:vec('位置（格）',vm.form.xyz),
            facing:select('朝向',{north:'北 −Z',east:'东 +X',south:'南 +Z',west:'西 −X'},vm.form.facing,()=>s.allowRotate),
            half:select('安装面',halves,s.half,()=>s.allowFlip),
            open:{label:'初始打开',type:'checkbox',condition:()=>s.role==='door'}
        };
        if (tab==='part') startVisual(currentTool || defaultVisual(s));
    }
    function applyInspector() {
        const vm = partPanel.inside_vue, g = activePart();
        if (!vm.inspector || !g || g.uuid !== vm.inspected) return;
        try {
            const f = vm.form;
            if (vm.inspector === 'part') saveDefinition(g,f);
            else setPose(g,f.xyz,ordinal(FACINGS,f.facing),f.half,f.open);
            vm.problem = '';
        } catch (err) {
            if (ghost && !draft) abortPosition();
            openInspector(g,vm.inspector);
            vm.problem = err.message;
        }
    }
    function toolForField(k,n) {
        if (k==='role') return n==='static'?'collision':n;
        if (['motion','travel','angle','direction','outward','pivot','ticks'].includes(k)) return 'door';
        if (['joint','contact','reach','profile'].includes(k)) return 'coupler';
        if (['collision','low','high'].includes(k)) return 'collision';
        if (['layer','opacity','lamp','intensity'].includes(k)) return 'surface';
        return null;
    }
    function previewField(k,n,index) {
        if (k==='xyz') return previewPosition(index,n);
        const tool=toolForField(k,n);
        if (!visual || !tool) return;
        if (tool!==visual.tool) startVisual(tool);
        const s=read(visual.g);
        if (index==null) s[k]=n;
        else { s[k]=[...s[k]]; s[k][index]=n; }
        try {
            visual.s=settings(s);
            if (k==='angle' || k==='travel') seekDoor(1);
            if (k==='joint' || k==='contact') visual.selected=k;
            drawVisual();
        } catch (err) { strip.warning=err.message; }
    }
    function previewPosition(index,value) {
        if (!strip || draft) return;
        const vm = partPanel.inside_vue, g = activePart();
        if (!g || vm.inspector !== 'instance' || vm.inspected !== g.uuid) return;
        const xyz = [...vm.form.xyz];
        xyz[index] = value;
        try {
            validateTargets([{group:g,xyz}]);
            vm.problem = '';
        } catch (err) { vm.problem = err.message; }
        previewInstance(g,{kind:'move',xyz,q:yawOf(g),half:read(g).half});
        if (gizmo) {
            gizmo.root.position.fromArray(add(mul(xyz,16),[0,8,0]));
            gizmo.edges.material.color.setHex(vm.problem ? 0xff4343 : 0x13d9df);
        }
    }
    function abortPosition() {
        if (!draft) {
            cancelDraft();
            refreshViewport();
        }
        if (visual) startVisual(visual.tool);
        partPanel.inside_vue.problem = '';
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
            '_',
            item('零件属性与可视属性','tune',()=>openInspector(g,'part')),
            item('实例位置与朝向','place',()=>openInspector(g,'instance')),
            item('调整基准方块','my_location',()=>setMode('anchor')),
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
    const sections = [
        ['基本属性','name role motion direction outward travel angle pivot ticks profile joint contact reach'],
        ['放置设置','allowRotate allowFlip'],
        ['碰撞与交互','collision low high'],
        ['渲染与灯光','layer opacity lamp intensity']
    ];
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
            .hx-parts [title], .hx-modes [title] { box-sizing:border-box; }
            .hx-parts .hx-line, .hx-modes { display:flex; align-items:center; gap:3px; }
            .hx-parts button,.hx-modes button { display:flex; align-items:center; justify-content:center;
                gap:4px; height:25px; min-width:24px; padding:0 4px; border:0; border-radius:3px;
                background:transparent; box-shadow:none; color:var(--color-text); white-space:nowrap; }
            .hx-parts button:hover,.hx-modes button:hover,.hx-row:hover { background:var(--color-button); }
            .hx-parts .material-icons,.hx-modes .material-icons { font-size:16px; }
            .hx-parts button:disabled,.hx-modes button:disabled { opacity:.4; cursor:not-allowed; }
            .hx-parts .hx-current,.hx-parts button.hx-current,.hx-modes button.hx-current {
                color:var(--color-accent_text); background:var(--color-accent); }
            .hx-row.hx-current button,.hx-row:hover button { color:inherit; }
            .hx-parts .hx-pane { display:flex; flex-direction:column; min-height:0; min-width:0; overflow:hidden; }
            .hx-parts .hx-pane-head { display:flex; align-items:center; gap:3px; flex:none; padding:2px 0; }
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
            .hx-parts .hx-name { flex:1; min-width:0; justify-content:flex-start; text-align:left; gap:5px; }
            .hx-parts .hx-name span,.hx-parts .hx-clip { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
            .hx-parts .hx-count,.hx-parts .hx-pos { padding:0 4px; opacity:.8; font-size:11px; font-variant-numeric:tabular-nums; }
            .hx-parts .hx-add-reuse { color:var(--color-accent); }
            .hx-parts .hx-row.hx-current .hx-add-reuse { color:inherit; }
            .hx-parts .hx-off { opacity:.55; }
            .hx-parts .hx-caret { min-width:18px; width:18px; padding:0; opacity:.75; }
            .hx-parts .hx-caret:hover { opacity:1; }
            .hx-parts .hx-children { margin:0 0 3px 16px; padding-left:5px; border-left:1px solid var(--color-border); }
            .hx-parts .hx-child-row { display:flex; align-items:center; border-radius:3px; }
            .hx-parts .hx-child-row:hover { background:var(--color-button); }
            .hx-parts .hx-child-row button { height:21px; font-size:12px; }
            .hx-parts .hx-child-row .material-icons { font-size:14px; opacity:.8; }
            .hx-parts .hx-eject { opacity:.6; }
            .hx-parts .hx-eject:hover { opacity:1; color:var(--color-error,#f4514e); }
            .hx-parts .hx-row.hx-drop-target { outline:2px solid var(--color-accent); outline-offset:-2px;
                background:color-mix(in srgb,var(--color-accent) 24%,transparent); }
            .hx-parts .hx-pane.hx-drop-new { outline:2px dashed var(--color-accent); outline-offset:-2px;
                background:color-mix(in srgb,var(--color-accent) 10%,transparent); border-radius:4px; }
            .hx-parts .hx-pane.hx-drop-deny { outline:2px dashed var(--color-error,#f4514e); outline-offset:-2px;
                background:color-mix(in srgb,var(--color-error,#f4514e) 12%,transparent); border-radius:4px; }
            .hx-parts .hx-drop-banner { flex:none; margin:2px 0; padding:3px 6px; border-radius:4px; font-size:12px;
                text-align:center; background:var(--color-accent); color:var(--color-accent_text); }
            .hx-parts .hx-drop-banner.hx-deny { background:var(--color-error,#f4514e); color:#fff; }
            .hx-parts .hx-readonly-banner { display:flex; align-items:center; gap:4px; padding:4px 6px; margin:4px 0 2px;
                border-radius:4px; background:var(--color-back); font-size:12px; color:var(--color-subtle_text); }
            .hx-parts input,.hx-parts select,.hx-modes input { padding:2px 4px; height:24px; min-width:0; }
            .hx-parts input[type=search],.hx-parts select { flex:1; width:100%; }
            .hx-parts p { margin:4px 2px; color:var(--color-subtle_text); font-size:12px; line-height:1.45; }
            .hx-parts summary { cursor:pointer; font-size:13px; padding:6px 3px; font-weight:500;
                border-top:1px solid var(--color-border); color:var(--color-text); list-style:none; }
            .hx-parts summary::-webkit-details-marker { display:none; }
            .hx-parts summary i { vertical-align:middle; margin-right:4px; }
            .hx-parts details[open] summary i { transform:rotate(90deg); }
            .hx-parts summary:hover { background:var(--color-button); }
            .hx-parts .hx-field { display:grid; grid-template-columns:minmax(68px,38%) minmax(0,1fr);
                align-items:center; font-size:12px; gap:6px; margin:3px 2px 6px; min-height:26px; }
            .hx-parts .hx-field.hx-vector { display:flex; align-items:stretch; flex-direction:column; gap:4px; }
            .hx-parts .hx-triple { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:4px; }
            .hx-parts .hx-field input:not([type=checkbox]),.hx-parts .hx-field select {
                width:100%; min-width:0; padding:2px 6px; border:1px solid transparent;
                color:var(--color-text); background:var(--color-button); border-radius:4px; font-size:13px; }
            .hx-parts select,.hx-parts .hx-field select {
                appearance:none; cursor:pointer; padding-right:21px;
                background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),
                                 linear-gradient(135deg,currentColor 50%,transparent 50%);
                background-position:right 10px center,right 6px center;
                background-size:4px 4px; background-repeat:no-repeat;
            }
            .hx-parts .hx-field input:focus,.hx-parts .hx-field select:focus { border-color:var(--color-accent); }
            .hx-parts .hx-field input[type=checkbox] { justify-self:end; width:17px; height:17px; margin-right:4px; }
            .hx-parts .hx-notice { color:var(--color-subtle_text); font-size:12px; padding:3px; }
            .hx-parts .hx-notice.hx-problem { color:var(--color-error,#e35b4e); max-height:46px; overflow:auto; }
            .hx-parts .hx-tabs { background:var(--color-back); padding:2px; margin:3px 0 0; border-radius:5px; }
            .hx-parts .hx-link { color:var(--color-accent); font-size:12px; }
            .hx-num { display:flex; min-width:0; overflow:hidden; align-items:stretch;
                border-radius:4px; background:var(--color-button); height:25px; }
            .hx-num:focus-within { box-shadow:inset 0 0 0 1px var(--color-accent); }
            .hx-num .hx-drag { display:flex; min-width:0; flex:1; align-items:center; justify-content:center;
                cursor:ew-resize; user-select:none; touch-action:none; padding:0 3px; font-variant-numeric:tabular-nums; }
            .hx-num .hx-drag:hover,.hx-num .hx-moving { background:color-mix(in srgb,var(--color-accent) 18%,transparent); }
            .hx-drag span { text-align:center; flex:1; overflow:hidden; text-overflow:ellipsis; color:var(--color-text); }
            .hx-drag small { font-size:11px; color:var(--color-subtle_text); }
            .hx-num b { font-size:11px; padding:0 3px; color:var(--color-text); font-weight:500; }
            .hx-num[data-axis=X] b { border-left:2px solid #ef626b; }
            .hx-num[data-axis=Y] b { border-left:2px solid #72bb65; }
            .hx-num[data-axis=Z] b { border-left:2px solid #599cf5; }
            .hx-parts button.hx-nudge { min-width:19px; padding:0 3px; font-size:15px; }
            .hx-parts button.hx-nudge:hover { background:var(--color-accent); color:var(--color-accent_text); }
            .hx-num input { text-align:center; min-width:0; width:100%; flex:1; }
            .hx-parts .hx-foot { border-top:1px solid var(--color-border); padding-top:3px; }
            .hx-parts .hx-wide { flex:1; }
            .hx-hud { position:absolute; inset:0; z-index:6; pointer-events:none; }
            .hx-hud > * { pointer-events:auto; }
            .hx-visual { position:absolute; bottom:12px; left:50%; transform:translateX(-50%);
                background:var(--color-ui); color:var(--color-text); font-size:12px; padding:6px 8px;
                border-radius:6px; box-shadow:0 2px 10px #0004; width:max-content; max-width:96%;
                max-height:46%; overflow:auto; }
            .hx-visual-line { display:flex; align-items:center; gap:4px; flex-wrap:wrap; margin:2px 0; }
            .hx-visual-line:first-child { border-bottom:1px solid var(--color-border); padding-bottom:4px; }
            .hx-visual-line button { display:flex; align-items:center; justify-content:center; gap:3px;
                min-width:24px; padding:2px 6px; height:25px; background:transparent; border:0; border-radius:4px;
                color:var(--color-text); white-space:nowrap; }
            .hx-visual-line button:hover { background:var(--color-button); }
            .hx-visual-line button.hx-current { background:var(--color-accent); color:var(--color-accent_text); }
            .hx-visual-line .material-icons { font-size:16px; }
            .hx-visual-line select { appearance:auto; padding:1px 5px; border-radius:3px; height:24px; font-size:12px; }
            .hx-visual-line input[type=range] { flex:1; min-width:70px; width:130px; accent-color:var(--color-accent); }
            .hx-visual-line .hx-readout { margin-left:auto; font-variant-numeric:tabular-nums; }
            .hx-hint { padding:4px; color:var(--color-subtle_text); }
            .hx-hint.hx-alert { color:var(--color-error,#f4514e); }
            .hx-modes { position:absolute; top:6px; left:50%; transform:translateX(-50%); max-width:96%;
                z-index:6; background:var(--color-ui); padding:3px; border-radius:5px;
                box-shadow:0 1px 6px #0005; flex-wrap:wrap; justify-content:center; font-size:12px; }
            .hx-modes .hx-num { width:63px; }
            .hx-modes .hx-num input { width:100%; background:var(--color-back); }
            .hx-modes .hx-error { color:var(--color-error,#ff766d); width:100%; text-align:center; }
            .hx-modes .hx-cut { border-left:1px solid var(--color-border); padding:0 5px; }
        `);
        partPanel = new Panel('hexie_parts',{
            name:'随心导 · 装配体',icon:'view_module',condition:inWorkspace,
            default_position:{slot:'left_bar',height:420,fixed_height:false,sidebar_index:0},
            resizable:true,min_height:160,
            component:{
                name:'hexie-parts',components:{'hx-number':numberControl},
                data() { return {reusedRows:[],rootRows:[],active:'',activeReused:false,activeRootId:'',activeName:'',activeRootName:'',
                    count:0,affected:1,mode:'edit',allTextures:false,dim:false,reusedQuery:'',rootQuery:'',readOnly:false,
                    splitRatio:0.48,resizing:null,expanded:{},dropTarget:null,
                    inspector:'',inspected:'',fields:{},form:{},problem:'',axes,units}; },
                computed:{
                    filteredReused() {
                        const q = this.reusedQuery.trim().toLowerCase().replace(/\s/g,'');
                        if (!q) return this.reusedRows;
                        return this.reusedRows.filter(r => r.name.toLowerCase().replace(/\s/g,'').includes(q)
                            || r.rootName.toLowerCase().replace(/\s/g,'').includes(q)
                            || r.position.replace(/\s/g,'').includes(q));
                    },
                    filteredRoots() {
                        const q = this.rootQuery.trim().toLowerCase().replace(/\s/g,'');
                        if (!q) return this.rootRows;
                        return this.rootRows.filter(r => r.name.toLowerCase().replace(/\s/g,'').includes(q)
                            || r.position.replace(/\s/g,'').includes(q));
                    },
                    currentRoot() { return this.rootRows.find(r=>r.id===this.activeRootId); },
                    legacy() { return !this.activeReused && !!this.currentRoot?.legacy; },
                    legacyCount() { return this.currentRoot?.legacyCount || 1; },
                    groups() {
                        const list = this.inspector==='part' ? sections : [['当前实例','xyz facing half open']];
                        return list.map(([name,keys])=>({name,keys:keys.split(' ').filter(k=>{
                            const f = this.fields[k];
                            return f && (!f.condition || f.condition(this.form));
                        })}));
                    }
                },
                methods:{
                    choose(id) {
                        const g = id ? parts().find(m=>m.uuid===id) : null;
                        if (!id || g) focusPart(g);
                    },
                    blank:guarded(newPart),load:guarded(importPart),edit:guarded(configure),place:guarded(place),
                    reuse:guarded(reuseRoot),goRoot:guarded(editRootPart),
                    toggleExpand(id) {
                        const next = !this.expanded[id];
                        if (this.$set) this.$set(this.expanded,id,next);
                        else this.expanded = {...this.expanded,[id]:next};
                    },
                    selectChild:guarded(id => {
                        const node = findNodeById(id);
                        if (!node) return;
                        unselectAllElements();
                        if (typeof node.select === 'function') node.select();
                        updateSelection();
                    }),
                    ejectChild:guarded((rootId,childId) => ejectChildFromRoot(rootId,childId)),
                    inspectItem:guarded((id,tab)=>{
                        const g = parts().find(m=>m.uuid===id);
                        if (g) openInspector(g,tab);
                    }),
                    menu:guarded(partMenu),close:closeInspector,apply:applyInspector,link:guarded(linkLegacy),
                    invalid(message) { this.problem=message; },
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
                    options(k) {
                        const options = this.fields[k].options;
                        if (k !== 'outward') return options;
                        return Object.fromEntries(Object.entries(options).filter(([key])=>key[1]!==this.form.direction[1]));
                    },
                    selectValue(k,n) {
                        if (k==='collision' && n==='custom' && visual && visual.s.collision!=='custom') {
                            const box=localCollider(visual,visual.s);
                            this.form.low=box.slice(0,3);
                            this.form.high=box.slice(3);
                        }
                        if (this.inspector==='part' && (k==='direction' || k==='motion')) {
                            const motion = k==='motion' ? n : this.form.motion;
                            const direction = k==='direction' ? n : this.form.direction;
                            if (motion==='plug' && this.form.outward[1]===direction[1]) {
                                this.form.outward = direction[1]==='z' ? '+x' : '-z';
                            }
                        }
                        this.commit(k,n);
                    },
                    previewField,previewPosition,abortPosition,
                    commit(k,n,index) {
                        if (index==null) this.form[k]=n;
                        else this.form[k].splice(index,1,n);
                        applyInspector();
                        if (!visual || this.problem) return;
                        const target = toolForField(k,n);
                        if (target && target!==visual.tool) startVisual(target);
                    },
                    changeText(k,value) {
                        if (value.trim()!==this.form[k]) this.commit(k,value.trim());
                    },
                    inspect:guarded(tab=>openInspector(activePart(),tab)),
                    locate:guarded(()=>setMode('anchor')),
                    toggleTextures() {
                        view().allTextures = !view().allTextures;
                        refreshParts(true);
                    }
                },
                template:`<div class="hx-parts" :class="{'hx-inspector':!!inspector}">
                  <template v-if="!inspector">
                    <div class="hx-pane hx-reused-pane" :class="{'hx-drop-deny':dropTarget && dropTarget.kind==='deny'}" :style="{flex:'0 0 '+Math.round(splitRatio*100)+'%'}">
                        <div class="hx-pane-head">
                            <div class="hx-pane-title"><i class="material-icons">content_copy</i><span>复用零件</span><small>({{ reusedRows.length }})</small></div>
                            <button @click="choose('')" title="装配体总览" :class="{'hx-current':!active}"><i class="material-icons">train</i></button>
                            <button v-if="!readOnly && rootRows.length" @click="place" title="批量放置 / 阵列复用"><i class="material-icons">view_module</i></button>
                        </div>
                        <div v-if="dropTarget && dropTarget.kind==='deny'" class="hx-drop-banner hx-deny">复用零件不可修改 · 请拖入下栏注册根零件</div>
                        <div class="hx-line">
                            <input type="search" v-model="reusedQuery" placeholder="搜索复用件或坐标 XYZ…" @keydown.stop>
                        </div>
                        <div class="hx-items">
                            <div v-for="item in filteredReused" :key="item.id" class="hx-row hx-reused-row" :data-part-id="item.id" @contextmenu.prevent.stop="menu($event,item.id)"
                                :class="{'hx-current':item.id===active,'hx-off':item.disabled}">
                                <button class="hx-name" @click="choose(item.id)" :title="item.name+'（根零件：'+item.rootName+' · 仅可挪动位置，修改请编辑根零件）'">
                                    <i class="material-icons">{{ item.icon }}</i><span>{{ item.name }}</span>
                                    <small class="hx-pos">{{ item.position }}</small>
                                </button>
                                <button v-if="!readOnly" @click.stop="inspectItem(item.id,'instance')" title="实例位置与朝向"><i class="material-icons">place</i></button>
                                <button v-if="!readOnly" @click.stop="goRoot(item.rootId)" title="前往编辑对应根零件"><i class="material-icons">edit</i></button>
                                <button v-if="!readOnly" @click.stop="menu($event,item.id)" title="更多操作"><i class="material-icons">more_horiz</i></button>
                            </div>
                            <p v-if="!reusedRows.length">暂无复用零件。点击下方注册零件的 <b>＋</b> 按钮在此添加复用实例（仅移动位置，不可改模型）。</p>
                            <p v-else-if="!filteredReused.length">未找到匹配的复用零件</p>
                        </div>
                    </div>
                    <div class="hx-splitter" :class="{'hx-dragging':!!resizing}" title="上下拖动调整分栏比例"
                        @pointerdown.stop.prevent="startSplit" @pointermove.stop="moveSplit"
                        @pointerup.stop="endSplit" @pointercancel="resizing=null"></div>
                    <div class="hx-pane hx-root-pane" :class="{'hx-drop-new':dropTarget && dropTarget.kind==='new-root'}" style="flex:1 1 0px;">
                        <div class="hx-pane-head">
                            <div class="hx-pane-title"><i class="material-icons">widgets</i><span>注册零件</span><small>({{ rootRows.length }})</small></div>
                            <template v-if="!readOnly">
                                <button @click="blank" title="新建注册零件"><i class="material-icons">add</i></button>
                                <button @click="load" title="导入模型为注册零件"><i class="material-icons">file_open</i></button>
                                <button @click="edit" title="将右侧已选模型定义为新注册零件"><i class="material-icons">add_box</i></button>
                            </template>
                            <button @click="toggleTextures" :title="allTextures ? '仅显示当前根零件贴图' : '显示全部贴图'">
                                <i class="material-icons">{{ allTextures ? 'collections' : 'image' }}</i>
                            </button>
                        </div>
                        <div v-if="dropTarget && dropTarget.kind==='root'" class="hx-drop-banner">松手将 {{ dropTarget.count }} 项加入「{{ dropTarget.name }}」</div>
                        <div v-else-if="dropTarget && dropTarget.kind==='new-root'" class="hx-drop-banner">松手将 {{ dropTarget.count }} 项新建为注册零件</div>
                        <div class="hx-line">
                            <input type="search" v-model="rootQuery" placeholder="搜索注册根零件 · 支持从右侧拖入模型…" @keydown.stop>
                        </div>
                        <div class="hx-items">
                            <template v-for="row in filteredRoots">
                                <div :key="row.key" class="hx-row hx-root-row" :data-part-id="row.id" @contextmenu.prevent.stop="menu($event,row.id)"
                                    :class="{'hx-current':row.id===active,'hx-off':row.disabled,'hx-drop-target':dropTarget && dropTarget.kind==='root' && dropTarget.id===row.id}">
                                    <button class="hx-caret" @click.stop="toggleExpand(row.id)" :title="expanded[row.id]?'收起内部模型':'展开查看内部模型 ('+row.childCount+')'">
                                        <i class="material-icons">{{ expanded[row.id] ? 'expand_more' : 'chevron_right' }}</i>
                                    </button>
                                    <button class="hx-name" @click="choose(row.id)" :title="row.name+'（根零件 · '+row.childCount+' 个模型 · 格 '+row.position+' · 可直接从右侧拖入模型）'">
                                        <i class="material-icons">{{ row.icon }}</i><span>{{ row.name }}</span>
                                        <small v-if="row.reusedCount" class="hx-count" :title="'已在上方复用 '+row.reusedCount+' 次'">×{{ row.reusedCount+1 }}</small>
                                        <small v-else class="hx-pos">{{ row.childCount }}</small>
                                    </button>
                                    <button v-if="!readOnly" class="hx-add-reuse" @click.stop="reuse(row.id)" title="在上方复用此零件并摆放位置"><i class="material-icons">add_circle_outline</i></button>
                                    <button v-if="!readOnly" @click.stop="inspectItem(row.id,'part')" title="编辑根零件属性与可视属性"><i class="material-icons">settings</i></button>
                                    <button v-if="!readOnly" @click.stop="menu($event,row.id)" title="更多操作"><i class="material-icons">more_horiz</i></button>
                                </div>
                                <div v-if="expanded[row.id]" :key="row.key+'-children'" class="hx-children">
                                    <div v-for="child in row.children" :key="child.id" class="hx-child-row">
                                        <button class="hx-name" @click="selectChild(child.id)" :title="'选中「'+child.name+'」'">
                                            <i class="material-icons">{{ child.icon }}</i><span>{{ child.name }}</span>
                                            <small v-if="child.count" class="hx-pos">{{ child.count }}</small>
                                        </button>
                                        <button v-if="!readOnly" class="hx-eject" @click.stop="ejectChild(row.id,child.id)" title="移出此零件（退回右侧大纲顶层）">
                                            <i class="material-icons">close</i>
                                        </button>
                                    </div>
                                    <p v-if="!row.children.length">空零件 · 直接从右侧大纲把模型拖到上方行名即可加入</p>
                                </div>
                            </template>
                            <p v-if="!rootRows.length">新建、导入，或直接把右侧大纲的模型拖到这里创建注册零件。</p>
                            <p v-else-if="!filteredRoots.length">未找到注册零件</p>
                        </div>
                        <div class="hx-line hx-foot" v-if="legacy && !readOnly">
                            <span class="hx-clip">检测到 {{ legacyCount }} 件相同旧版零件</span>
                            <button class="hx-link" @click="link" title="关联相同的旧版零件（第 1 件为根零件，其余进入上方复用）">关联 {{ legacyCount }} 件</button>
                        </div>
                    </div>
                  </template>
                  <template v-else-if="active">
                    <div class="hx-line">
                        <button @click="close" title="返回双大纲"><i class="material-icons">arrow_back</i></button>
                        <b class="hx-clip">{{ activeName }}</b>
                        <button v-if="!activeReused" @click="locate" title="调整基准方块"><i class="material-icons">my_location</i>基准</button>
                    </div>
                    <div v-if="!activeReused" class="hx-line hx-tabs">
                        <button class="hx-wide" :class="{'hx-current':inspector==='part'}" @click="inspect('part')">零件属性</button>
                        <button class="hx-wide" :class="{'hx-current':inspector==='instance'}" @click="inspect('instance')">实例位置</button>
                    </div>
                    <div v-else class="hx-readonly-banner">
                        <span class="hx-clip">复用件不可改模型与属性</span>
                        <button class="hx-link" @click="goRoot(activeRootId)">编辑根零件</button>
                    </div>
                    <div v-if="problem" class="hx-notice hx-problem" role="alert" @click="problem=''">{{ problem }}</div>
                    <div v-else-if="legacy && inspector==='part'" class="hx-line hx-notice">
                        <span class="hx-clip">仅修改当前件</span>
                        <button class="hx-link" @click="link" title="将这组旧版零件设为关联实例，可撤销">关联 {{ legacyCount }} 件</button>
                    </div>
                    <div v-else class="hx-notice">{{ inspector==='part' && affected>1 ? '根零件 · 同步 '+(affected-1)+' 个复用件' : '仅当前实例位置' }} · 即时生效 · Ctrl+Z 撤销</div>
                    <div class="hx-items" :key="inspector" @keydown.esc="close">
                        <details v-for="(section,index) in groups" :key="section.name" :open="index===0">
                            <summary><i class="material-icons">chevron_right</i>{{ section.name }}</summary>
                            <div v-for="k in section.keys" :key="k" class="hx-field" :class="{'hx-vector':fields[k].type==='vector'}">
                                <span>{{ fields[k].label }}</span>
                                <select v-if="fields[k].type==='select'" :aria-label="fields[k].label" v-model="form[k]" @change="selectValue(k,$event.target.value)">
                                    <option v-for="(text,id) in options(k)" :value="id" :key="id">{{ text }}</option>
                                </select>
                                <div v-else-if="fields[k].type==='vector'" class="hx-triple">
                                    <hx-number v-for="(v,i) in form[k]" :key="i" :axis="axes[i]" :label="fields[k].label+' '+axes[i]"
                                        :value="v" :step="k==='xyz'?1:0.0625" :integer="k==='xyz'"
                                        @preview="previewField(k,$event,i)" @abort="abortPosition"
                                        @commit="commit(k,$event,i)" @invalid="invalid"/>
                                </div>
                                <hx-number v-else-if="fields[k].type==='number'" :value="form[k]" :label="fields[k].label"
                                    :unit="units[k]" :integer="k==='ticks'" :min="fields[k].min" :max="fields[k].max"
                                    :step="fields[k].step" @preview="previewField(k,$event)" @abort="abortPosition"
                                    @commit="commit(k,$event)" @invalid="invalid"/>
                                <input v-else-if="fields[k].type==='checkbox'" type="checkbox" :aria-label="fields[k].label"
                                    v-model="form[k]" @change="apply">
                                <input v-else type="text" :aria-label="fields[k].label" :value="form[k]" @change="changeText(k,$event.target.value)"
                                    @keydown.stop @keydown.enter.prevent="$event.target.blur()" @keydown.esc="$event.target.value=form[k];$event.target.blur()">
                            </div>
                            <p v-if="index===0 && form.role==='door' && form.motion==='plug'">塞拉门固定推出 1/16 格</p>
                        </details>
                    </div>
                  </template>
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
                try { return {...info, ...collectMesh(g,assets)}; }
                catch (err) { throw new Error(g.name + ' · ' + err.message); }
            });
            const {bytes, proxies} = archive(list,assets,meta);
            Blockbench.export({
                type:'HeXie CRH 3.1', extensions:['crh'], resource_id:ID+'_crh',
                name:meta.title.replace(/[\\/:*?"<>|]/g,'_'), savetype:'binary', content:bytes
            }, () => Blockbench.showQuickMessage('已导出 ' + list.length + ' 件，' + proxies + ' 个碰撞代理，' + assets.entries.size + ' 份资源',5000));
        });
    }
    // Workbench property tools. Helpers use assembly coordinates, while the
    // saved door, coupler and collider fields remain in the original part frame.
    let visual = null, visualDrag = null;
    const colors = [0xf15c69,0x72d269,0x549aff];
    const turquoise = 0x22dfd0, gold = 0xffbd42;
    const clamp = (x,lo,hi) => Math.max(lo,Math.min(x,hi));
    const V = a => new THREE.Vector3().fromArray(a);
    const unit = (i,sign=1) => new THREE.Vector3().setComponent(i,sign);
    const axisVector = k => unit(k >> 1,k%2 ? -1 : 1);
    const reverseAxis = k => (k[0]==='+'?'-':'+')+k[1];
    function defaultVisual(s) {
        return s.role!=='static' ? s.role : s.lamp!=='off' || s.layer==='glass' ? 'surface' : 'collision';
    }
    function visualBounds(g) {
        try {
            const box=collectMesh(g);
            return [...box.min,...box.max].every(Number.isFinite) ? box : null;
        } catch { return null; } // Empty/unfinished parts still have a usable anchor cell.
    }
    function localCollider(v,s) {
        if (s.collision==='custom') return [...s.low,...s.high];
        if (s.collision==='cell' || !v.bounds) return [0,0,0,1,1,1];
        try {
            const box = collisionBox({...v.bounds,q:0,s:{...s,collision:'bounds'}});
            return s.half==='top' ? transformBox(box,([x,y,z])=>[x,1-y,z]) : box;
        } catch { return [0,0,0,1,1,1]; }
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
            if (obj.geometry) obj.geometry.dispose();
            if (obj.material) obj.material.dispose();
        });
        v.overlay.clear();
        v.handles.length=0;
        v.axes.root.visible=false;
    }
    function endVisual() {
        if (strip) { strip.tool=''; strip.playing=false; strip.picking=false; }
        if (!visual) return;
        const v=visual;
        visual=visualDrag=null;
        if (v.hoverCanvas) v.hoverCanvas.style.cursor=v.oldCursor;
        if (v.hidden) v.hidden.visible=v.visible;
        if (v.materials) for (const m of v.materials) m.dispose();
        clearOverlay(v);
        disposeGizmo(v.axes);
        v.root.parent?.remove(v.root);
    }
    // Only helper-owned materials are modified. Geometry, UVs and the original
    // Blockbench texture materials stay intact when previewing appearance.
    function appearance(v) {
        if (!v.preview) return;
        const s=v.s;
        if (!v.materials) {
            v.materials=[];
            const convert=m=>{
                const temp=new THREE.MeshBasicMaterial({
                    map:m?.map || m?.uniforms?.map?.value || null,
                    color:m?.color?.clone?.() || 0xffffff,side:THREE.DoubleSide
                });
                temp.userData.base=temp.color.clone();
                v.materials.push(temp);
                return temp;
            };
            v.preview.traverse(obj=>{
                if (obj.isMesh) obj.material=Array.isArray(obj.material) ? obj.material.map(convert) : convert(obj.material);
            });
        }
        for (const m of v.materials) {
            m.color.copy(m.userData.base);
            if (s.lamp!=='off') m.color.multiplyScalar(s.intensity);
            m.opacity=s.layer==='glass' ? s.opacity : 1;
            m.transparent=s.layer==='glass' || s.layer==='auto';
            m.alphaTest=s.layer==='cutout'?0.5:0.01;
            m.depthWrite=s.layer!=='glass';
            m.needsUpdate=true;
        }
    }
    function visualObject(v,obj,point,order=1100) {
        obj.raycast=()=>{};
        obj.renderOrder=order;
        obj.material.depthTest=false;
        obj.material.depthWrite=false;
        obj.material.transparent=true;
        if (point) obj.position.copy(point);
        v.overlay.add(obj);
        return obj;
    }
    function line(v,points,color,opacity=1) {
        const geo=new THREE.BufferGeometry().setFromPoints(points);
        return visualObject(v,new THREE.Line(geo,new THREE.LineBasicMaterial({color,opacity})));
    }
    function handle(v,point,color,action,round=false) {
        const geo=round?new THREE.SphereGeometry(0.55,16,10):new THREE.BoxGeometry(1,1,1);
        const obj=visualObject(v,new THREE.Mesh(geo,new THREE.MeshBasicMaterial({color})),point,1110);
        v.handles.push({obj,point,...action});
    }
    function axesAt(v,point,key) {
        v.axes.root.position.copy(point);
        v.axes.root.visible=true;
        v.axes.root.traverse(obj=>obj.renderOrder=1105);
        v.axisKey=key;
    }
    function showCollider(v) {
        const s=v.s, local=localCollider(v,s);
        const box=collisionBox({s:{...s,collision:'custom',low:local.slice(0,3),high:local.slice(3)},q:v.q});
        const center=V(v.g.origin).add(V(mul(sub(add(box.slice(0,3),box.slice(3)),[1,0,1]),8)));
        const size=mul(sub(box.slice(3),box.slice(0,3)),16);
        const off=s.collision==='none';
        let conflict=false;
        if (!off) {
            try {
                const reserved=new Set(parts().filter(g=>g!==v.g && g.export!==false).map(g=>cellOf(g).join()));
                const xyz=cellOf(v.g);
                const hit=proxies(box,oriented(s,v.q)).find(p=>reserved.has(add(p.delta,xyz).join()));
                if (hit) {
                    conflict=true;
                    strip.warning='碰撞占用了其他基准格 ('+add(hit.delta,xyz).join(', ')+')';
                }
            } catch (err) { conflict=true; strip.warning=err.message; }
        }
        const color=conflict?0xf74746:off?0xa8b5c8:turquoise;
        const geometry=new THREE.BoxGeometry(...size);
        visualObject(v,new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({color,opacity:off?0.045:0.16})),center,1098);
        visualObject(v,new THREE.LineSegments(new THREE.EdgesGeometry(geometry),
            new THREE.LineBasicMaterial({color,opacity:off?0.65:1})),center,1099);
        for (let i=0;i<3;i++) for (const sign of [-1,1]) {
            const point=center.clone().addScaledVector(unit(i),sign*size[i]/2);
            handle(v,point,colors[i],{key:'face',dir:unit(i),sign});
        }
        handle(v,center,turquoise,{key:'box'},true);
        axesAt(v,center,'box');
        strip.measure=size.map(x=>+(x/16).toFixed(3)).join(' × ')+' 格';
    }
    function doorHandles(v) {
        const s=v.s,pose=oriented(s,v.q);
        const direction=axisVector(pose.move);
        if (s.motion!=='folding') {
            const center=modelCenter(v);
            const start=center.clone();
            if (s.motion==='plug') start.add(axisVector(pose.out));
            const end=start.clone().addScaledVector(direction,16*s.travel);
            line(v,[center,start,end],gold);
            handle(v,center,turquoise,{key:'progress'},true);
            handle(v,end,gold,{key:'travel',dir:direction},true);
            strip.measure=s.travel+' 格';
        } else {
            const p=orientedPoint(v,s.pivot);
            line(v,[p.clone().addScaledVector(direction,-16),p.clone().addScaledVector(direction,16)],turquoise);
            const radial=modelCenter(v).sub(p);
            radial.addScaledVector(direction,-radial.dot(direction));
            if (radial.length()<0.001) radial.copy(unit(Math.abs(direction.x)>0.5?2:0));
            radial.setLength(clamp(radial.length(),10,48));
            const at=deg=>p.clone().add(radial.clone().applyAxisAngle(direction,deg*Math.PI/180));
            const pts=Array.from({length:65},(_,i)=>at(s.angle*i/64));
            line(v,[p,pts[0]],gold,0.5);
            line(v,pts,gold);
            line(v,[p,pts[64]],gold,0.7);
            handle(v,pts[64],gold,{key:'angle',center:p,axis:direction,radial},true);
            handle(v,p,turquoise,{key:'pivot'},true);
            axesAt(v,p,'pivot');
            strip.measure=s.angle+'°';
        }
    }
    function couplerHandles(v) {
        const joint=orientedPoint(v,v.s.joint),contact=orientedPoint(v,v.s.contact);
        const dir=contact.clone().sub(joint);
        if (dir.lengthSq()<1e-10) dir.copy(V(rotate([0,0,-1],v.q)));
        dir.normalize();
        const end=contact.clone().addScaledVector(dir,v.s.reach*16);
        line(v,[joint,contact],gold);
        line(v,[contact,end],turquoise,0.8);
        handle(v,joint,gold,{key:'joint'},true);
        handle(v,contact,turquoise,{key:'contact'});
        handle(v,end,0xc594ff,{key:'reach',dir},true);
        axesAt(v,v.selected==='joint'?joint:contact,v.selected);
        strip.measure='伸长 '+v.s.reach+' 格';
    }
    function drawVisual() {
        const v=visual;
        if (!v) return;
        clearOverlay(v);
        strip.warning='';
        strip.picking=false;
        v.marker=null;
        strip.measure='';
        strip.values={...v.s};
        strip.point=v.selected;
        if (v.tool==='collision') showCollider(v);
        else if (v.tool==='door' && v.s.role==='door') doorHandles(v);
        else if (v.tool==='coupler' && v.s.role==='coupler') couplerHandles(v);
        else if (v.tool==='surface') appearance(v);
        updateVisualPose(v);
        sizeHandles(v);
    }
    function updateVisualPose(v) {
        if (!v.preview) return;
        const pose=oriented(v.s,v.q);
        const frame=sampleDoor(pose.frames,v.tool==='door'?strip.progress:0);
        const p=mul(pose.pivot,16);
        v.preview.position.fromArray(add(v.g.origin,add(p,mul(frame.slice(1,4),16))));
        v.preview.rotation.set(...frame.slice(4).map(deg=>deg*Math.PI/180),'ZYX');
        v.model.position.fromArray(mul(p,-1));
        v.model.rotation.y=-v.q*Math.PI/2;
    }
    function sizeHandles(v) {
        if (v.axes.root.visible) {
            const length=68*worldPerPixel(v.axes.root.position);
            for (const arrow of v.axes.arrows) arrow.scale.setScalar(length);
        }
        for (const h of v.handles) h.obj.scale.setScalar(worldPerPixel(h.point)*(h.key==='face'?9:12));
    }
    function visualFrame(now=Date.now()) {
        const v=visual;
        if (!v) return;
        if (v.hidden) v.hidden.visible=false;
        sizeHandles(v);
        if (v.tool!=='door' || !v.preview || !strip.playing) return;
        const seconds=clamp((now-v.time)/1000,0,0.1);
        v.time=now;
        strip.progress=clamp(strip.progress+v.sign*seconds*20/v.s.ticks,0,1);
        if (strip.progress===0 || strip.progress===1) v.sign*=-1;
        updateVisualPose(v);
    }
    function seekDoor(value) {
        if (!visual) return;
        strip.playing=false;
        strip.progress=clamp(Number(value),0,1);
        updateVisualPose(visual);
    }
    function playDoor() {
        if (!visual) return;
        if (strip.progress===1) visual.sign=-1;
        if (strip.progress===0) visual.sign=1;
        visual.time=Date.now();
        strip.playing=!strip.playing;
    }
    function startVisual(tool) {
        const g=activePart();
        if (!g || isReused(g) || !strip || !Modes.edit || partPanel.inside_vue.inspector!=='part') return;
        const s=read(g),q=yawOf(g);
        const same=visual?.g===g && visual.tool===tool;
        const playing=same && strip.playing, selected=same ? visual.selected : 'joint';
        const sign=same ? visual.sign : 1;
        if (!same) strip.progress=0;
        endVisual();
        removeGizmo();
        const root=new THREE.Group(),axes=newGizmo(),overlay=new THREE.Group();
        axes.fill.visible=axes.edges.visible=false;
        root.no_export=true;
        Project.model_3d.add(root);
        root.add(overlay);
        const v=visual={g,s,q,root,axes,overlay,tool,handles:[],selected,sign,time:Date.now(),bounds:visualBounds(g)};
        strip.tool=tool;
        if (tool==='surface' || (tool==='door' && s.role==='door')) {
            v.model=previewModel(g);
            v.preview=new THREE.Group();
            v.preview.add(v.model);
            v.root.add(v.preview);
            v.hidden=g.mesh;
            v.visible=v.hidden.visible;
            v.preview.visible=v.visible!==false;
            v.hidden.visible=false;
            strip.playing=!!playing;
        }
        drawVisual();
    }
    function chooseVisual(tool) {
        if (!activePart()) return;
        if (partPanel.inside_vue.inspector!=='part') openInspector(activePart(),'part');
        if (visual?.tool!==tool) startVisual(tool);
    }
    function setVisualValue(key,value) {
        if (!visual) return;
        const vm=partPanel.inside_vue;
        vm.selectValue(key,value);
    }
    function updateSurface(key,n,finish=false) {
        if (!visual || !Number.isFinite(n)) return;
        if (finish) return setVisualValue(key,n);
        visual.s={...visual.s,[key]:n};
        strip.values={...visual.s};
        appearance(visual);
    }
    function selectPoint(key) {
        if (!visual) return;
        visual.selected=key;
        drawVisual();
    }
    function pickTool() {
        const v=visual;
        if (!v) return;
        if (strip.picking) { drawVisual(); return; }
        if (v.tool==='door') seekDoor(0);
        strip.picking=true;
        strip.warning='';
        v.pickMeshes=[];
        function visit(n) {
            if (n.visibility===false || n.export===false) return;
            if (n instanceof Group) n.children.forEach(visit);
            else if ((n instanceof Cube || n instanceof Mesh) && n.mesh?.isMesh) v.pickMeshes.push(n.mesh);
        }
        visit(v.g);
        v.marker=visualObject(v,new THREE.Mesh(new THREE.SphereGeometry(0.5,12,8),
            new THREE.MeshBasicMaterial({color:0xffffff})),null,1150);
        v.marker.visible=false;
    }
    function surfaceHit(v,preview,e) {
        const ray=rayFor(preview,e);
        const caster=new THREE.Raycaster(ray.origin,ray.direction);
        caster.layers.mask=-1;
        v.g.mesh.updateWorldMatrix(true,true);
        const hit=caster.intersectObjects(v.pickMeshes,false)[0];
        v.marker.visible=!!hit;
        if (!hit) return null;
        const point=Project.model_3d.worldToLocal(hit.point.clone());
        const step=e.shiftKey?0.01:e.ctrlKey?0.1:1/16;
        const delta=localDelta(mul(sub(point.toArray(),v.g.origin),1/16),v.g,true);
        if (v.s.half==='top') delta[1]+=1;
        const local=delta.map(n=>clean(+(Math.round(n/step)*step).toFixed(6)));
        v.marker.position.copy(v.tool==='collision'?point:orientedPoint(v,local));
        v.marker.scale.setScalar(worldPerPixel(v.marker.position,preview)*11);
        return {object:hit.object,local};
    }
    function commitPick(preview,e) {
        const v=visual,hit=surfaceHit(v,preview,e);
        if (!hit) { strip.warning='请点当前零件的模型表面，或按 Esc 取消'; return; }
        const vm=partPanel.inside_vue;
        if (v.tool==='collision') {
            // Transform individual vertices into the part frame before taking
            // bounds. A rotated child cannot be fitted from its world AABB.
            const matrix=v.g.mesh.matrixWorld.clone().invert().multiply(hit.object.matrixWorld);
            const box=new THREE.Box3(),p=new THREE.Vector3();
            const geo=hit.object.geometry,position=geo.attributes.position;
            for (let i=0;i<(geo.index?.count ?? position.count);i++) {
                const k=geo.index?geo.index.getX(i):i;
                box.expandByPoint(p.fromBufferAttribute(position,k).applyMatrix4(matrix).multiplyScalar(1/16));
            }
            if (box.isEmpty()) return;
            const raw=collisionBox({s:{...v.s,collision:'bounds'},q:0,min:box.min.toArray(),max:box.max.toArray()});
            const local=v.s.half==='top'?transformBox(raw,([x,y,z])=>[x,1-y,z]):raw;
            Object.assign(vm.form,{collision:'custom',low:local.slice(0,3),high:local.slice(3)});
            applyInspector();
        } else vm.commit(v.tool==='door'?'pivot':v.selected,hit.local);
    }
    function projectedHandle(preview,e) {
        const v=visual;
        if (!v) return null;
        const rect=preview.canvas.getBoundingClientRect();
        let handle=null,best=11;
        for (const h of v.handles) {
            const ndc=h.point.clone().project(preview.camera);
            if (Math.abs(ndc.z)>1) continue;
            const distance=Math.hypot(e.clientX-rect.left-(1+ndc.x)*rect.width/2,
                e.clientY-rect.top-(1-ndc.y)*rect.height/2);
            if (distance<best) { best=distance; handle=h; }
        }
        if (handle) return handle;
        if (v.axes.root.visible) {
            const i=hitAxis(preview,e,v.axes);
            if (i>=0) return {key:v.axisKey,point:v.axes.root.position.clone(),dir:unit(i)};
        }
        return null;
    }
    function startVisualDrag(preview,e) {
        const h=projectedHandle(preview,e);
        if (!h) return false;
        capture(e);
        if (h.key==='progress') { seekDoor(0); return true; }
        const v=visual;
        if (['joint','contact'].includes(h.key)) selectPoint(h.key);
        const ray=rayFor(preview,e), normal=ray.direction.clone();
        if (h.key==='angle') normal.copy(h.axis);
        else if (h.dir) normal.addScaledVector(h.dir,-normal.dot(h.dir));
        if (normal.lengthSq()<1e-6 || Math.abs(normal.normalize().dot(ray.direction))<0.01) {
            strip.warning='请稍微转动视角后再拖动';
            return true;
        }
        const plane=new THREE.Plane().setFromNormalAndCoplanarPoint(normal,h.point);
        const start=ray.intersectPlane(plane,new THREE.Vector3());
        if (!start) return true;
        const box=v.tool==='collision'?localCollider(v,v.s):null;
        visualDrag={h,preview,plane,start,initial:v.s,box,id:e.pointerId,previous:strip.progress,changed:false};
        strip.playing=false;
        preview.canvas.setPointerCapture?.(e.pointerId);
        return true;
    }
    // The same snap increments as ModelWorkbenchEditorState. All deltas are
    // measured from pointerdown so repeated rounding cannot accumulate drift.
    function dragValue(v,d,hit,e) {
        const {h,initial,box}=d;
        const snap=(n,step)=>clean(+(Math.round(n/step)*step).toFixed(7));
        const step=e.shiftKey?0.01:e.ctrlKey?0.1:1/16;
        const delta=hit.clone().sub(d.start);
        const amount=h.dir ? snap(delta.dot(h.dir)/16,step) : 0;
        const world=h.dir ? h.dir.clone().multiplyScalar(amount).toArray() : delta.toArray().map(n=>snap(n/16,step));
        const local=localDelta(world,v.g,true);
        if (h.key==='angle') {
            const a=d.start.clone().sub(h.center), b=hit.clone().sub(h.center);
            const angle=Math.atan2(a.clone().cross(b).dot(h.axis),a.dot(b))*180/Math.PI;
            let next=initial.angle+angle;
            next+=Math.round((v.s.angle-next)/360)*360;
            return {...initial,angle:clamp(snap(next,e.shiftKey?1:e.ctrlKey?5:15),1,360)};
        }
        if (h.key==='travel') {
            const value=initial.travel+amount;
            return {...initial,travel:clamp(+Math.abs(value).toFixed(6),0.01,16),
                direction:value<0?reverseAxis(initial.direction):initial.direction};
        }
        if (h.key==='reach') return {...initial,reach:clamp(+(initial.reach+amount).toFixed(6),0,4)};
        if (h.key==='face' || h.key==='box') {
            const low=box.slice(0,3),high=box.slice(3);
            if (h.key==='box') {
                for (let i=0;i<3;i++) {
                    const n=clamp(local[i],-12-low[i],13-high[i]);
                    low[i]+=n; high[i]+=n;
                }
            } else {
                const normal=localDelta(h.dir.clone().multiplyScalar(h.sign).toArray(),v.g,true);
                const i=normal.findIndex(x=>x!==0);
                if (normal[i]<0) low[i]=clamp(low[i]+local[i],-12,high[i]-1/16);
                else high[i]=clamp(high[i]+local[i],low[i]+1/16,13);
            }
            if (world.every(n=>n===0)) return initial;
            return {...initial,collision:'custom',low,high};
        }
        return {...initial,[h.key]:add(initial[h.key],local).map(n=>clamp(+n.toFixed(7),-16,16))};
    }
    function moveVisual(e) {
        const d=visualDrag,v=visual;
        if (!d || d.id!==e.pointerId) return;
        capture(e);
        const hit=rayFor(d.preview,e).intersectPlane(d.plane,new THREE.Vector3());
        if (!hit) return;
        const next=dragValue(v,d,hit,e);
        if (JSON.stringify(next)===JSON.stringify(v.s)) return;
        d.changed=JSON.stringify(next)!==JSON.stringify(d.initial);
        if (d.h.key==='travel' || d.h.key==='angle') strip.progress=1;
        v.s=next;
        const vm=partPanel.inside_vue;
        vm.form={...next,name:vm.form.name};
        drawVisual();
    }
    function finishVisual(e,cancel=false) {
        const d=visualDrag;
        if (!d || !visual) return;
        if (e) capture(e);
        visualDrag=null;
        if (d.preview.canvas.hasPointerCapture?.(d.id)) d.preview.canvas.releasePointerCapture(d.id);
        if (cancel || !d.changed) {
            strip.progress=d.previous;
            visual.s=d.initial;
            const vm=partPanel.inside_vue;
            vm.form={...d.initial,name:vm.form.name};
            drawVisual();
        } else applyInspector();
    }
    function hoverVisual(e) {
        const v=visual,p=previewAt(e);
        if (!v || e.buttons) return;
        if (p && strip.picking) surfaceHit(v,p,e);
        const h=p && (strip.picking || projectedHandle(p,e));
        if (v.hoverCanvas && (!h || v.hoverCanvas!==p.canvas)) {
            v.hoverCanvas.style.cursor=v.oldCursor;
            v.hoverCanvas=null;
        }
        if (!h || v.hoverCanvas) return;
        v.hoverCanvas=p.canvas;
        v.oldCursor=p.canvas.style.cursor;
        p.canvas.style.cursor=strip.picking?'crosshair':'grab';
    }

    // The viewport strip and gizmos are helpers only. Drags do not change
    // native geometry or the undo stack until the user confirms the preview.
    let strip, draft, drag, gizmo, ghost;
    const faded = [];
    function restoreMaterials() {
        for (const {mesh,original,replacement} of faded.splice(0)) {
            if (mesh.material === replacement) mesh.material = original;
            for (const m of [].concat(replacement)) m.dispose();
        }
    }
    function dimOthers(group) {
        for (const other of parts()) {
            if (other === group) continue;
            walk(other, node => {
                if (node instanceof Group || !node.mesh?.material) return;
                const mesh = node.mesh, original = mesh.material;
                const make = m => new THREE.MeshBasicMaterial({
                    color:0xb0c7d0, map:m?.map || m?.uniforms?.map?.value || null,
                    transparent:true, opacity:0.23, depthWrite:false, side:THREE.DoubleSide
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
        const arrows = [0xf75b68,0x75d86b,0x4b9aff].map((color,i) => {
            const dir = new THREE.Vector3().setComponent(i,1);
            return new THREE.ArrowHelper(dir,new THREE.Vector3(),1,color,0.2,0.09);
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
    function resizeGizmo() {
        if (gizmo) {
            const size = 84 * worldPerPixel(gizmo.root.position);
            for (const arrow of gizmo.arrows) arrow.scale.setScalar(size);
        }
        if (visual) visualFrame();
    }
    function previewModel(g) {
        const model = new THREE.Group();
        // Reuse buffers and materials, without cloning BB selection helpers.
        function copy(el,parent) {
            if (!el.mesh || !el.visibility) return;
            const node = el instanceof Group ? new THREE.Group() : new THREE.Mesh(el.mesh.geometry,el.mesh.material);
            node.raycast = () => {};
            node.position.copy(el.mesh.position);
            node.quaternion.copy(el.mesh.quaternion);
            node.scale.copy(el.mesh.scale);
            parent.add(node);
            if (el instanceof Group) el.children.forEach(c => copy(c,node));
        }
        g.children.forEach(c => copy(c,model));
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
    }
    function refreshViewport() {
        restoreMaterials();
        const g = activePart();
        if (!strip) return;
        if (!g || !Modes.edit) return clearViewport();
        const reused = isReused(g);
        strip.visible = true;
        strip.reused = reused;
        strip.rootId = rootOf(g).uuid;
        strip.mode = reused ? 'assembly' : view().mode;
        strip.dim = view().dim;
        strip.count = family(g).length;
        strip.canRotate = metaOf(g).allowRotate !== false;
        strip.canFlip = metaOf(g).allowFlip !== false;
        if (strip.mode === 'edit') {
            removeGizmo();
            if (view().dim) dimOthers(g);
            return;
        }
        drawPose();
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
        if (mode !== 'edit') {
            cellOf(g);
            yawOf(g);
            unselectAllElements();
            updateSelection();
        }
        closeInspector();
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
        const q = draft?.q ?? yawOf(g), half = draft?.half ?? read(g).half;
        const options = flip ? {half:half==='bottom'?'top':'bottom'} : {q:(q+1)%4};
        stage(draft?.xyz || cellOf(g),options);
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
        if (e.target.closest?.('.hx-num input,.hx-moving')) return;
        if (visualDrag && (e.key==='Escape' || ((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='z'))) {
            finishVisual(e,true); return;
        }
        if (visual && e.key==='Escape' && !e.target.closest?.('input[type=text]')) {
            capture(e);
            if (strip.picking) drawVisual();
            else closeInspector();
            return;
        }
        const inStrip = strip?.$el.contains(e.target);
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
        if (inStrip || partPanel.inside_vue.inspector) return;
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
        let best = 10, result = -1;
        helper.arrows.forEach((arrow,i) => {
            const [ax,ay] = project(root.clone().setComponent(i,root.getComponent(i)+arrow.scale.y));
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
    function hitDropTarget(e, count) {
        const vm = partPanel?.inside_vue;
        if (!vm || leftTab !== 'hexie' || vm.inspector || !Modes.edit || !vm.$el) return null;
        const x = e.clientX, y = e.clientY;
        if (!rectContains(vm.$el.getBoundingClientRect(),x,y)) return null;
        for (const rowEl of vm.$el.querySelectorAll?.('.hx-root-row[data-part-id]') || []) {
            if (rectContains(rowEl.getBoundingClientRect(),x,y)) {
                const id = rowEl.getAttribute('data-part-id');
                const g = parts().find(m => m.uuid === id && !isReused(m));
                if (g) return {kind:'root',id,name:labelOf(g),count};
            }
        }
        const reusedPane = vm.$el.querySelector?.('.hx-reused-pane');
        if (reusedPane && rectContains(reusedPane.getBoundingClientRect(),x,y)) return {kind:'deny',count};
        const rootPane = vm.$el.querySelector?.('.hx-root-pane');
        if (rootPane && rectContains(rootPane.getBoundingClientRect(),x,y)) return {kind:'new-root',count};
        return null;
    }
    function handleOutlinerDrop(nodes, target) {
        if (!target || !nodes.length) return;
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
                outlinerDrag = {id:e.pointerId,x:e.clientX,y:e.clientY,startNode,active:false,nodes:[],target:null};
            }
        }
        if (!(gizmo || visual) || !inWorkspace() || !activePart() || e.button!==0 || e.altKey) return;
        const preview = previewAt(e);
        if (!preview) return;
        if (visual) {
            if (strip.picking) { capture(e); commitPick(preview,e); return; }
            if (!startVisualDrag(preview,e)) {
                const target=hitPart(preview,e);
                if (target) capture(e);
                if (target && target!==visual.g) {
                    focusPart(target);
                    if (!isReused(target)) openInspector(target,'part');
                }
            }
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
                outlinerDrag.nodes = resolveDraggedNodes(outlinerDrag.startNode);
            }
            const target = outlinerDrag.nodes.length ? hitDropTarget(e,outlinerDrag.nodes.length) : null;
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
            if (e.type!=='pointercancel' && pending.active && pending.target && pending.nodes.length) {
                const {nodes,target} = pending;
                setTimeout(guarded(()=>handleOutlinerDrop(nodes,target)),0);
            }
            return;
        }
        if (visualDrag && visualDrag.id===e.pointerId) return finishVisual(e,e.type==='pointercancel');
        if (drag) { capture(e); drag = null; }
    }
    function dragOver(e) {
        if (!outlinerDrag) return;
        if (!outlinerDrag.active) {
            outlinerDrag.active = true;
            outlinerDrag.nodes = resolveDraggedNodes(outlinerDrag.startNode);
        }
        const target = outlinerDrag.nodes.length ? hitDropTarget(e,outlinerDrag.nodes.length) : null;
        outlinerDrag.target = target;
        if (partPanel?.inside_vue) partPanel.inside_vue.dropTarget = target;
        if (target) e.preventDefault();
    }
    function dropOutliner(e) {
        if (!outlinerDrag?.target) return;
        e.preventDefault();
        const {nodes,target} = outlinerDrag;
        clearOutlinerDrag();
        handleOutlinerDrop(nodes,target);
    }
    const listeners = {pointerdown:guarded(pointerDown),pointermove:guarded(pointerMove),pointerup:pointerUp,
        pointercancel:pointerUp,dragover:guarded(dragOver),drop:guarded(dropOutliner),dragend:clearOutlinerDrag,
        keydown:guarded(keyDown)};
    function installViewport() {
        if (typeof document === 'undefined') return;
        strip = new Vue({
            components:{'hx-number':numberControl},
            data:{visible:false,reused:false,rootId:'',mode:'edit',xyz:[0,0,0],error:'',pending:'',count:0,dim:false,canRotate:true,canFlip:true,
                tool:'',picking:false,playing:false,progress:0,measure:'',warning:'',point:'joint',values:{},
                directions:AXES,boxes:{none:'无碰撞',cell:'基准格',bounds:'贴合模型',custom:'自定义'},
                doors:{sliding:'平移门',plug:'塞拉门',folding:'折叠门'},
                layers:{auto:'自动',opaque:'不透明',cutout:'镂空',glass:'玻璃'},
                lamps:{off:'灯光关闭',always:'常亮',headlight:'头灯',taillight:'尾灯'},
                tools:[{id:'collision',name:'碰撞',icon:'view_in_ar'},{id:'door',name:'车门',icon:'meeting_room'},
                    {id:'coupler',name:'车钩',icon:'link'},{id:'surface',name:'外观',icon:'opacity'}]
            },
            computed:{
                hint() {
                    if (this.picking) return this.tool==='collision' ? '点当前件中的立方体或网格以贴合它 · Esc 取消' :
                        '点击模型表面定位'+(this.tool==='door'?'门轴':this.point==='joint'?'支点':'接触点')+' · Shift 精调 · Esc 取消';
                    if (this.tool==='collision') return (this.values.collision==='none'?'灰框为参考 · ':'')+'拖面心方块改尺寸，拖中心移动 · 松开转为自定义';
                    if (this.tool==='surface') return '玻璃和亮度为预览 · 灯光开关由游戏控制';
                    if (this.values.role!==this.tool) return '切换零件特性后可直接在模型上调整';
                    if (this.tool==='coupler') return '金色支点 · 青色接触点 · 拖紫色端点调整伸长';
                    return this.values.motion==='folding'?'拖青色门轴定位，拖金色圆弧端点改角度':'拖金色端点改行程，越过起点可反向';
                }
            },
            methods:{
                set:guarded(setMode),cancel:discard,commit:guarded(confirmDraft),reset:guarded(resetAnchor),
                properties:guarded(()=>openInspector(activePart())),exit:closeInspector,
                editRoot:guarded(()=>editRootPart(strip.rootId)),
                choose:guarded(chooseVisual),change:guarded(setVisualValue),choosePoint:selectPoint,
                seek:seekDoor,play:playDoor,surface:guarded(updateSurface),pick:guarded(pickTool),
                reverse:guarded(()=>setVisualValue('direction',reverseAxis(visual.s.direction))),
                toggle() { view().dim=!view().dim; refreshParts(); },
                turn:guarded(rotateOrFlip),
                update:guarded(function(i,value) {
                    if (Number.isInteger(value)) {
                        const xyz = [...strip.xyz]; xyz[i]=value; stage(xyz,{following:false});
                    }
                })
            },
            template:`<div class="hx-hud" v-show="visible">
              <div class="hx-modes" @pointerdown.stop @mousedown.stop @dblclick.stop>
                <button :class="{'hx-current':mode==='assembly'}" @click="set('assembly')">装配</button>
                <button :disabled="reused" :class="{'hx-current':mode==='edit' && !tool}" @click="set('edit')" :title="reused?'复用零件不可编辑，请编辑根零件':'编辑根零件几何与 UV'">编辑零件</button>
                <button :disabled="reused" :class="{'hx-current':!!tool}" @click="properties" :title="reused?'复用零件不可改属性，请编辑根零件':'编辑根零件可视属性'">可视属性</button>
                <button :disabled="reused" :class="{'hx-current':mode==='anchor'}" @click="set('anchor')" :title="reused?'复用零件不可调基准，请编辑根零件':'调整根零件基准格'">调整基准</button>
                <template v-if="reused">
                    <small class="hx-cut">复用件 · 仅可移动</small>
                    <button @click="editRoot" title="切换到对应根零件进行模型与属性编辑"><i class="material-icons">edit</i>编辑根零件</button>
                </template>
                <template v-if="mode==='edit'">
                    <small v-if="count>1" class="hx-cut">根零件 · 同步 {{ count-1 }} 个复用件</small>
                    <button @click="toggle" :class="{'hx-current':dim}" title="淡化其他实例"><i class="material-icons">tonality</i></button>
                </template>
                <template v-else>
                    <small v-if="mode==='anchor'" class="hx-cut">基准 · {{ count }} 件</small>
                    <small v-if="pending==='linked' || pending==='independent'" class="hx-cut">{{ pending==='linked'?'复用放置':'独立根零件' }}</small>
                    <hx-number v-for="(v,i) in xyz" :key="i" :axis="'XYZ'[i]" :label="'格坐标 '+'XYZ'[i]"
                        :value="v" :integer="true" :step="1" @preview="update(i,$event)" @commit="update(i,$event)"
                        @abort="update(i,$event)" @invalid="error=$event"/>
                    <button v-if="mode==='anchor'" @click="reset" title="预览初始基准"><i class="material-icons">restart_alt</i></button>
                    <template v-else>
                        <button v-if="canRotate" @click="turn(false)" title="顺时针 90°"><i class="material-icons">rotate_right</i></button>
                        <button v-if="canFlip" @click="turn(true)" title="上下翻转"><i class="material-icons">flip</i></button>
                    </template>
                    <button v-if="pending" class="hx-current" @click="commit" title="确认 Enter"><i class="material-icons">done</i></button>
                    <button v-if="pending || mode==='anchor'" @click="cancel" title="取消 Esc"><i class="material-icons">close</i></button>
                    <span v-if="error" class="hx-error">{{ error }}</span>
                </template>
              </div>
                <div v-if="tool" class="hx-visual" @pointerdown.stop @mousedown.stop @dblclick.stop>
                    <div class="hx-visual-line">
                        <button v-for="t in tools" :key="t.id" :class="{'hx-current':tool===t.id}" @click="choose(t.id)">
                            <i class="material-icons">{{ t.icon }}</i>{{ t.name }}
                        </button>
                        <span class="hx-readout">{{ measure }}</span>
                        <button @click="exit" title="关闭可视属性 · Esc"><i class="material-icons">close</i></button>
                    </div>
                    <div class="hx-visual-line" v-if="tool==='collision'">
                        <button v-for="(label,k) in boxes" :key="k" :class="{'hx-current':values.collision===k}"
                            @click="change('collision',k)">{{ label }}</button>
                        <button :class="{'hx-current':picking}" @click="pick" title="点模型中的一块，按它的外框设置碰撞"><i class="material-icons">ads_click</i>点选贴合</button>
                    </div>
                    <div v-else-if="tool==='door' && values.role==='door'">
                        <div class="hx-visual-line">
                            <button v-for="(label,k) in doors" :key="k" :class="{'hx-current':values.motion===k}"
                                @click="change('motion',k)">{{ label }}</button>
                            <label>轴向
                                <select :value="values.direction" @change="change('direction',$event.target.value)">
                                    <option v-for="axis in directions" :value="axis" :key="axis">{{ axis.toUpperCase() }}</option>
                                </select>
                            </label>
                            <button @click="reverse" title="反向"><i class="material-icons">swap_horiz</i></button>
                            <button v-if="values.motion==='folding'" :class="{'hx-current':picking}" @click="pick"><i class="material-icons">ads_click</i>取门轴</button>
                        </div>
                        <div class="hx-visual-line">
                            <button @click="play" :title="playing?'暂停':'播放开关门'"><i class="material-icons">{{playing?'pause':'play_arrow'}}</i></button>
                            <button @click="seek(0)">关</button>
                            <input type="range" min="0" max="1" step="0.001" :value="progress" @input="seek($event.target.value)" aria-label="车门开度">
                            <button @click="seek(1)">开</button>
                            <span class="hx-readout">{{Math.round(progress*100)}}% · {{values.ticks}} 刻</span>
                        </div>
                    </div>
                    <div class="hx-visual-line" v-else-if="tool==='coupler' && values.role==='coupler'">
                        <button :class="{'hx-current':point==='joint'}" @click="choosePoint('joint')">支点</button>
                        <button :class="{'hx-current':point==='contact'}" @click="choosePoint('contact')">接触点</button>
                        <button :class="{'hx-current':picking}" @click="pick"><i class="material-icons">ads_click</i>表面取点</button>
                        <span>{{ values.profile }}</span>
                    </div>
                    <div v-else-if="tool==='surface'">
                        <div class="hx-visual-line">
                            <button v-for="(label,k) in layers" :key="k" :class="{'hx-current':values.layer===k}"
                                @click="change('layer',k)">{{ label }}</button>
                        </div>
                        <div class="hx-visual-line" v-if="values.layer==='glass'">
                            <span>不透明度</span>
                            <input type="range" min="0.05" max="1" step="0.01" :value="values.opacity"
                                @input="surface('opacity',+$event.target.value)" @change="surface('opacity',+$event.target.value,true)" aria-label="不透明度">
                            <span class="hx-readout">{{ Math.round(values.opacity*100) }}%</span>
                        </div>
                        <div class="hx-visual-line">
                            <select :value="values.lamp" @change="change('lamp',$event.target.value)" aria-label="灯光">
                                <option v-for="(label,k) in lamps" :key="k" :value="k">{{ label }}</option>
                            </select>
                            <template v-if="values.lamp!=='off'">
                                <input type="range" min="1" max="2.5" step="0.05" :value="values.intensity" aria-label="灯光强度"
                                    @input="surface('intensity',+$event.target.value)" @change="surface('intensity',+$event.target.value,true)">
                                <span class="hx-readout">{{ values.intensity.toFixed(2) }} ×</span>
                            </template>
                        </div>
                    </div>
                    <div v-else class="hx-visual-line">
                        <button class="hx-current" @click="change('role',tool)">将 {{count}} 件设为{{tool==='door'?'车门':'车钩'}}</button>
                    </div>
                    <div class="hx-hint" :class="{'hx-alert':warning}">{{warning || hint}}</div>
                </div>
            </div>`
        }).$mount();
        document.getElementById('preview').append(strip.$el);
        for (const [key,fn] of Object.entries(listeners)) document.addEventListener(key,fn,true);
        Blockbench.on('render_frame',resizeGizmo);
    }
    function removeViewport() {
        clearViewport();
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
        module.exports = {Assets, PartMesh, collectMesh, archive, plan, settings, cellOf, yawOf};
        return;
    }
    const actions = [];
    let property;
    BBPlugin.register(ID, {
        title:'和谐 · 随心导装配', author:'HeXie', icon:'view_in_ar', version:'0.4.0',
        description:'用 Blockbench 模型定义随心导零件，复制装配并导出带贴图的 CRH 单车蓝图。',
        variant:'desktop', min_version:'5.2.0',
        onload() {
            property = new Property(Group,'string','hexie_part',{exposed:false,condition:{formats:['free']}});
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
                Blockbench.showQuickMessage('在左侧「随心导」标签页下栏新建或导入注册零件',5000);
            }, () => true);
            action('blank','新建注册零件…','add',newPart);
            action('import','导入模型为注册零件…','file_open',importPart);
            action('edit','定义 / 编辑零件…','tune',configure);
            action('place','放置 / 阵列复用…','view_module',place);
            const focused = () => !!Project && Modes.edit && !!activePart();
            action('reuse','复用当前零件','add_circle_outline',()=>reuseRoot(activePart()?.uuid),focused);
            action('copy','复制当前实例','content_copy',copyInstance,focused);
            action('paste','粘贴复用实例','content_paste',pasteInstance,()=>focused() && !!view().clipboard);
            action('duplicate','创建独立根零件副本','file_copy',()=>startPlacement(true),focused);
            action('detach','使复用实例独立为根零件','link_off',()=>detach(activePart()),()=>focused() && isReused(activePart()));
            action('pose','当前实例位置与朝向','place',()=>openInspector(activePart(),'instance'),focused);
            action('anchors','显示 / 隐藏基准格','select_all',() => {
                showAnchors = !showAnchors;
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
            partPanel.inside_vue.$destroy();
            partPanel.delete();
            partStyle.delete();
            for (const event of markerEvents) Blockbench.removeListener(event,refreshAnchors);
            clearAnchors();
            MenuBar.removeAction('tools.'+ID);
            for (const item of actions.splice(0)) item.delete();
            property.delete();
        }
    });
})();
