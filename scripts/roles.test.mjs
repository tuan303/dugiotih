// Kiểm thử offline cho server/roles.js (phân quyền) và server/scopes.js (ghép phiếu ↔ người, dựng phạm vi).
// Trọng tâm: các kiểm thử PHỦ ĐỊNH về quyền riêng tư – giáo viên không thấy tiết dạy của người khác, tổ trưởng chỉ thấy tổ mình,
// BGH cấp chỉ thấy cấp mình, phạm vi cá nhân không lộ email/mã của người khác.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseFormTable, parseStaffTable, fold, nameKey, TO_BGH, TO_OTHER, LEVELS, LEVELS_SIG } from '../lib/shared.js';
import { resolveAccess, parseRolesTable, parseRoleName } from '../server/roles.js';
import {
  buildScopes, benchmark, makeMatcher, personRecord, MIN_BENCH_TEACHERS, levelStaff, scopeIdTo, effectiveTo,
  publishBenchmarks, coarseBench, benchCutoff, BENCH_RULES, benchGroupId, obsDaysOf, staffObsKey, formRecord,
} from '../server/scopes.js';
import { hydrate, hash53 } from '../lib/shared.js';
import {
  TIH_FORM_COLS, THCS_FORM_COLS, tihRow, thcsRow, tihStaffTable, thcsStaffTable, rolesTable, em, TIH_STAFF_ROWS, THCS_STAFF_ROWS,
} from './fixtures.mjs';

const formOf = (cols, rows, cap) => parseFormTable({ cols: structuredClone(cols), rows }, { cap });
// Nhân thân tối giản cho kiểm thử makeMatcher.
const human = (name, ma, { caps = ['tih'], hid = name, persons = [], emails = [], to = '' } = {}) => ({
  hid, emails: new Set(emails), mas: new Set(ma ? [String(ma)] : []), names: [{ f: fold(name), k: nameKey(name) }], folds: new Set([fold(name)]),
  caps: new Set(caps), anyLevel: false, rows: to ? [{ cap: caps[0], row: { to } }] : [], persons,
});

// Thêm cột “Tình trạng làm việc” (cuối bảng DS Nhân sự) với giá trị theo họ tên (mảng: lần lượt cho từng dòng cùng họ tên).
const withStatus = (t, byName = {}) => {
  t.cols.push({ id: 'ST', label: 'Tình trạng làm việc', type: 'string' });
  const nth = new Map();
  t.rows.forEach(r => {
    const name = r.c[1]?.v, k = nth.get(name) || 0, v = byName[name];
    nth.set(name, k + 1);
    const st = Array.isArray(v) ? v[k] : v;
    r.c.push(st ? { v: st } : null);
  });
  return t;
};

// Bộ phiếu chuẩn cho các kiểm thử quyền. status: { tih|thcs|thpt: { họ tên: tình trạng } }; thptStaff: dòng DS Nhân sự THPT (cần thpt: true).
function scenario({ tihRows, thcsRows, roles = [], env = {}, thpt = false, tihStaff = TIH_STAFF_ROWS, thcsStaff = THCS_STAFF_ROWS, status = null, thptStaff = null } = {}) {
  const tih = formOf(TIH_FORM_COLS, tihRows ?? [
    // 0: Tổ trưởng Tổ 1 dự Phạm Văn Hai (mã + tên khớp)
    tihRow(0, { oe: em('totruong1'), om: 100130, og: 'Tổ 1', obsCol: 'to1', on: 'Nguyễn Thị Một', tm: 100131, tg: 'Tổ 1', teachCol: 'to1', tn: 'Phạm Văn Hai' }),
    // 1: Phó HT dự Đỗ Thị Ba – người dự gõ NHẦM mã của chính mình vào ô mã GV dạy (mã ↔ tên mâu thuẫn → tin họ tên)
    tihRow(1, { oe: em('pho.tih'), om: 100191, og: 'Ban Giám hiệu', obsCol: 'bgh', on: 'Trần Thị Phó', tm: 100191, tg: 'Tổ 1', teachCol: 'to1', tn: 'Đỗ Thị Ba' }),
    // 2: Phạm Văn Hai dự Hoàng Văn Bốn (Tổ Tiếng Anh) – email gõ sai tên miền → ghép người dự theo mã + tên
    tihRow(2, { oe: 'gv.hai@hoangmaistartschool.edu.vn', om: 100131, og: 'Tổ 1', obsCol: 'to1', on: 'Phạm Văn Hai', tm: 100133, tg: 'Tổ Tiếng Anh', teachCol: 'ta', tn: 'Hoàng Văn Bốn' }),
    // 3: GV TiH trùng họ tên với một GV THCS (khác người) – chỉ người TiH được nhận
    tihRow(3, { oe: em('gv.bon'), om: 100133, og: 'Tổ Tiếng Anh', obsCol: 'ta', on: 'Hoàng Văn Bốn', tm: null, tg: 'Tổ 2', teachCol: 'to1', tn: 'Trùng Tên Văn' }),
    // 4: Ngô Văn Năm (Tổ Toán - Tiếng Anh trong DS → Tổ Tiếng Anh)
    tihRow(4, { oe: em('gv.bon'), om: 100133, og: 'Tổ Tiếng Anh', obsCol: 'ta', on: 'Hoàng Văn Bốn', tm: 100893, tg: 'Tổ Tiếng Anh', teachCol: 'ta', tn: 'Ngô Văn Năm' }),
    // 5: GV Liên cấp (chỉ có trong DS THCS dạng Liên cấp + DS TiH) – không mã → ghép theo tên
    tihRow(5, { oe: em('totruong1'), om: 100130, og: 'Tổ 1', obsCol: 'to1', on: 'Nguyễn Thị Một', tm: null, tg: 'Tổ 2', teachCol: 'to1', tn: 'Mai Thị Liên' }),
    // 6: GV không có trong DS (giáo viên mới) – không ghép ai
    tihRow(6, { oe: em('pho.tih'), om: 100191, og: 'Ban Giám hiệu', obsCol: 'bgh', on: 'Trần Thị Phó', tm: 109999, tg: 'Tổ Tiếng Anh', teachCol: 'ta', tn: 'Người Mới Toanh' }),
    // 7: Người hai email (hann@ ở TiH, hanh@ ở THCS) được dự
    tihRow(7, { oe: em('pho.tih'), om: 100191, og: 'Ban Giám hiệu', obsCol: 'bgh', on: 'Trần Thị Phó', tm: 101392, tg: 'Tổ Năng khiếu', teachCol: 'to1', tn: 'Nguyễn Hai Mail' }),
    // 8: Lý Văn Sáu (Tổ 1) – thêm GV để benchmark Tổ 1 đủ 3 người
    tihRow(8, { oe: em('totruong1'), om: 100130, og: 'Tổ 1', obsCol: 'to1', on: 'Nguyễn Thị Một', tm: 100136, tg: 'Tổ 1', teachCol: 'to1', tn: 'Lý Văn Sáu' }),
    // 9–12: thêm phiếu để Tổ 1 và Tổ Tiếng Anh đủ 5 phiếu (ngưỡng công bố số liệu đối sánh)
    tihRow(9, { oe: em('totruong1'), om: 100130, og: 'Tổ 1', obsCol: 'to1', on: 'Nguyễn Thị Một', tm: 100131, tg: 'Tổ 1', teachCol: 'to1', tn: 'Phạm Văn Hai' }),
    tihRow(10, { oe: em('totruong1'), om: 100130, og: 'Tổ 1', obsCol: 'to1', on: 'Nguyễn Thị Một', tm: 100132, tg: 'Tổ 1', teachCol: 'to1', tn: 'Đỗ Thị Ba' }),
    tihRow(11, { oe: em('pho.tih'), om: 100191, og: 'Ban Giám hiệu', obsCol: 'bgh', on: 'Trần Thị Phó', tm: 100133, tg: 'Tổ Tiếng Anh', teachCol: 'ta', tn: 'Hoàng Văn Bốn' }),
    tihRow(12, { oe: em('pho.tih'), om: 100191, og: 'Ban Giám hiệu', obsCol: 'bgh', on: 'Trần Thị Phó', tm: 100893, tg: 'Tổ Tiếng Anh', teachCol: 'ta', tn: 'Ngô Văn Năm' }),
  ], 'tih');
  const thcs = formOf(THCS_FORM_COLS, thcsRows ?? [
    // 0: Tổ trưởng Toán dự Đỗ Thị Ánh
    thcsRow(0, { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', tm: 100081, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Đỗ Thị Ánh' }),
    // 1: KHXH (cột cuối bảng): Trần Thị Sử dự Lê Phương Địa – mã GV dạy gõ nhầm thành mã người dự (101601)
    thcsRow(1, { oe: em('gv.su'), om: 101601, og: 'Tổ KHXH', obsCol: 'khxh', on: 'Trần Thị Sử', tm: 101601, tg: 'Tổ KHXH', teachCol: 'khxh', tn: 'Lê Phương Địa' }),
    // 2: hai người trùng tên “Ninh Thị Lan Anh” – có mã → đúng người
    thcsRow(2, { oe: em('tv.bgh'), om: 100575, og: 'Ban Giám Hiệu', obsCol: 'bgh', on: 'Nguyễn Thị Kiều', tm: 101210, tg: 'Tổ KHCN', teachCol: 'khcn', tn: 'Ninh Thị Lan Anh' }),
    // 3: trùng tên, mã KHÔNG khớp ai → không ghép (không đoán)
    thcsRow(3, { oe: em('tv.bgh'), om: 100575, og: 'Ban Giám Hiệu', obsCol: 'bgh', on: 'Nguyễn Thị Kiều', tm: 555, tg: 'Tổ KHCN', teachCol: 'khcn', tn: 'Ninh Thị Lan Anh' }),
    // 4: GV THCS trùng tên với GV TiH – chỉ người THCS
    thcsRow(4, { oe: em('pht.thcs'), om: 100193, og: 'Ban Giám Hiệu', obsCol: 'bgh', on: 'Đỗ Thị Thường Trực', tm: null, tg: 'Tổ Ngoại ngữ', teachCol: 'van', tn: 'Trùng Tên Văn' }),
    // 5: một người hai email trong DS THCS (cùng mã) → cả hai email đều thấy
    thcsRow(5, { oe: em('pht.thcs'), om: 100193, og: 'Ban Giám Hiệu', obsCol: 'bgh', on: 'Đỗ Thị Thường Trực', tm: 101506, tg: 'Tổ KHCN', teachCol: 'khcn', tn: 'Trần Hai Thư' }),
    // 6: Ngữ văn – GV có dòng DS cũ “Tổ Xã hội THCS” (không email) và dòng mới “Tổ Ngữ văn THCS”
    thcsRow(6, { oe: em('totruong.van'), om: 101611, og: 'Tổ Ngữ văn', obsCol: 'van', on: 'Nguyễn Thị Văn', tm: 101465, tg: 'Tổ Ngữ văn', teachCol: 'van', tn: 'Trần Hai Dòng' }),
    // 7, 8: thêm GV Toán để benchmark Tổ Toán đủ 3 người
    thcsRow(7, { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', tm: 100082, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Phạm Văn Toán Hai' }),
    thcsRow(8, { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', tm: 100083, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Vũ Thị Toán Ba' }),
    // 9: “Không rõ” tên GV dạy, mã của một người → KHÔNG ghép (thiếu bằng chứng)
    thcsRow(9, { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', tm: 100081, tg: 'Tổ Toán', teachCol: 'toan', tn: '' }),
  ], 'thcs');
  const tbl = (cap, t) => (status?.[cap] ? withStatus(t, status[cap]) : t);
  const levels = {
    tih: { cap: 'tih', enabled: true, ...tih, staffRows: parseStaffTable(tbl('tih', tihStaffTable(tihStaff)), { cap: 'tih' }).rows },
    thcs: { cap: 'thcs', enabled: true, ...thcs, staffRows: parseStaffTable(tbl('thcs', thcsStaffTable(thcsStaff)), { cap: 'thcs' }).rows },
    thpt: thpt
      ? { cap: 'thpt', enabled: true, records: [], crit: tih.crit, staffRows: thptStaff ? parseStaffTable(tbl('thpt', tihStaffTable(thptStaff)), { cap: 'thpt' }).rows : [] }
      : { cap: 'thpt', enabled: false, records: [], crit: [], staffRows: [] },
  };
  const rolesRows = parseRolesTable(rolesTable(roles)).rows;
  const res = resolveAccess({ levels, rolesRows, env });
  const scopes = buildScopes({ levels, people: res.people, tos: res.tos, recKeys: res.recKeys, rowKey: res.rowKey, rowTo: res.rowTo });
  const scope = id => scopes.find(s => s.id === id);
  const recsOf = id => scope(id).chunks.flatMap(c => JSON.parse(c.data));
  const acc = local => res.access[local.includes('@') ? local : em(local)];
  const pScope = local => scope(`P_${acc(local).roles.person.key}`);
  const pRecs = local => recsOf(`P_${acc(local).roles.person.key}`);
  // phiếu (theo id) mà một email nhận được, kèm quan hệ – [] khi không có quyền / không có phạm vi cá nhân
  const relOf = local => { const a = acc(local); return a?.roles.person ? pRecs(local).map(r => `${r.rel}:${r.id}`).sort() : []; };
  return { levels, res, scopes, scope, recsOf, acc, pScope, pRecs, relOf, tih, thcs };
}

describe('resolveAccess – vai trò TỰ ĐỘNG từ DS Nhân sự', () => {
  const S = scenario();
  test('BGH liên cấp → mọi cấp đang bật (không cần phạm vi tổ)', () => {
    const a = S.acc('tonght');
    assert.equal(a.roles.bghAll, true);
    assert.deepEqual(a.scopes.filter(s => s.startsWith('L_')), ['L_thcs', 'L_tih']);
    assert.ok(!a.scopes.some(s => s.startsWith('T_')));
  });
  test('BGH cấp → CHỈ phạm vi cấp mình (không thấy cấp khác)', () => {
    const t = S.acc('pho.tih');
    assert.deepEqual([t.roles.bghAll, t.roles.bghCaps], [false, ['tih']]);
    assert.ok(t.scopes.includes('L_tih'));
    assert.ok(!t.scopes.includes('L_thcs') && !t.scopes.includes('L_thpt'));
    const c = S.acc('pht.thcs');
    assert.deepEqual(c.roles.bghCaps, ['thcs']);
    assert.ok(c.scopes.includes('L_thcs') && !c.scopes.includes('L_tih'));
    assert.deepEqual(S.acc('chuyen.gia').roles.bghCaps, ['thcs'], 'Liên cấp ở “Ban Giám hiệu THCS” → BGH cấp THCS (không phải liên cấp)');
  });
  test('Tổ trưởng → phạm vi tổ của cấp đó', () => {
    const t = S.acc('totruong1');
    assert.deepEqual(t.roles.toTruong, [{ cap: 'tih', to: 'Tổ 1', label: 'Tổ 1 – Tiểu học' }]);
    assert.ok(t.scopes.includes('T_tih_to-1'));
    assert.ok(!t.scopes.some(s => s.startsWith('L_')));
    assert.deepEqual(S.acc('totruong.khcn').roles.toTruong.map(x => x.to), ['Tổ KHCN']);
    assert.deepEqual(S.acc('totruong.toan').scopes.filter(s => s.startsWith('T_')), ['T_thcs_to-toan']);
  });
  test('Liên cấp, cùng email ở hai DS → MỘT người, tổ trưởng ở cả hai cấp', () => {
    const t = S.acc('the.thao');
    assert.deepEqual(t.roles.toTruong.map(x => `${x.cap}:${x.to}`), ['tih:Tổ Thể thao', 'thcs:Tổ Thể thao']);
    assert.deepEqual(t.scopes.filter(s => s.startsWith('T_')).sort(), ['T_thcs_to-the-thao', 'T_tih_to-the-thao']);
    assert.deepEqual(S.acc('lien.cap').roles.person.caps, ['tih', 'thcs']);
    assert.equal(S.res.people.filter(p => p.email === em('lien.cap')).length, 1);
  });
  test('nhiều vai trò → hợp phạm vi; L_<cấp> đã bao trùm thì không thêm T_', () => {
    const k = S.acc('tv.bgh');
    assert.deepEqual(k.roles.bghCaps, ['thcs']);
    assert.deepEqual(k.roles.toTruong.map(x => x.to), ['Tổ KHCN']);
    assert.deepEqual(k.scopes, ['L_thcs', `P_${k.roles.person.key}`]);
  });
  test('mọi dòng đang làm việc có email → giáo viên (phạm vi cá nhân); không email / đã nghỉ → không có quyền', () => {
    const g = S.acc('gv.hai');
    assert.deepEqual([g.roles.bghAll, g.roles.bghCaps, g.roles.toTruong], [false, [], []]);
    assert.deepEqual(g.scopes, [`P_${g.roles.person.key}`]);
    assert.equal(S.acc('danghi'), undefined);
    assert.equal(S.acc('nghi.thcs'), undefined);
    assert.ok(!Object.values(S.res.access).some(a => a.name === 'Bùi Không Email'));
    assert.equal(S.acc('troly').roles.bghCaps.length, 0);
    assert.equal(S.acc('photo').roles.toTruong.length, 0);
    assert.equal(S.acc('khoi').roles.toTruong.length, 0, 'tổ trưởng khối không phải tổ trưởng');
  });
  test('personKey = hash email (không chứa email); access doc đúng cấu trúc', () => {
    const g = S.acc('gv.hai');
    assert.deepEqual(Object.keys(g).sort(), ['email', 'name', 'roles', 'scopes']);
    assert.ok(!g.roles.person.key.includes('@'));
    assert.match(g.roles.person.key, /^[0-9a-z]+$/);
  });
});

describe('resolveAccess – tab Phân quyền và ADMIN_EMAILS', () => {
  const roles = [
    ['IT@Truong.vn', 'BGH liên cấp', '', '', 'CNTT'],
    [em('gv.hai'), 'BGH cấp', 'THCS, THPT', '', ''],
    [em('gv.anh'), 'Tổ trưởng', 'THCS', 'Tổ Toán THCS', ''],
    ['moi@truong.vn', 'Giáo viên', 'Tiểu học', '', 'GV mới chưa có trong DS'],
    [em('tonght'), 'Không truy cập', '', '', 'thu hồi'],
    [em('admin.it'), 'Không truy cập', '', '', ''],
    ['khong-phai-email', 'BGH cấp', 'THCS', '', ''],
    [em('gv.ba'), 'Quản lý?', 'THCS', '', ''],
    [em('gv.ba'), 'Phó hiệu trưởng', '', '', ''],
    [em('gv.ba'), 'Tổ trưởng', 'THCS', '', ''],
  ];
  const S = scenario({ roles, env: { ADMIN_EMAILS: `Admin.IT@${'hoangmaistarschool.edu.vn'}, boss@x.vn` } });

  test('BGH liên cấp cho email ngoài DS', () => {
    const a = S.acc('it@truong.vn');
    assert.deepEqual([a.roles.bghAll, a.roles.person, a.name], [true, null, '']);
    assert.deepEqual(a.scopes, ['L_thcs', 'L_tih']);
  });
  test('BGH cấp nhiều cấp: cấp chưa kết nối (THPT) có trong roles nhưng không có phạm vi', () => {
    const a = S.acc('gv.hai');
    assert.deepEqual(a.roles.bghCaps, ['thcs', 'thpt']);
    assert.ok(a.scopes.includes('L_thcs'));
    assert.ok(!a.scopes.includes('L_thpt') && !a.scopes.includes('L_tih'));
    assert.ok(a.scopes.includes(`P_${a.roles.person.key}`), 'vẫn giữ phạm vi cá nhân (cộng dồn với quyền tự động)');
  });
  test('Tổ trưởng ghi đè: tên tổ được chuẩn hóa theo cấp', () => {
    const a = S.acc('gv.anh');
    assert.deepEqual(a.roles.toTruong, [{ cap: 'thcs', to: 'Tổ Toán', label: 'Tổ Toán – THCS' }]);
    assert.ok(a.scopes.includes('T_thcs_to-toan'));
  });
  test('Giáo viên ghi đè cho email chưa có trong DS → phạm vi cá nhân', () => {
    const a = S.acc('moi@truong.vn');
    assert.deepEqual(a.roles.person.caps, ['tih']);
    assert.equal(a.scopes.length, 1);
  });
  test('“Không truy cập” thu hồi MỌI quyền (kể cả tự động và ADMIN_EMAILS) – có cảnh báo', () => {
    assert.equal(S.acc('tonght'), undefined);
    assert.equal(S.acc('admin.it'), undefined);
    assert.ok(S.res.warnings.some(w => /ADMIN_EMAILS.*Không truy cập/.test(w)));
    assert.ok(!S.res.people.some(p => p.email === em('tonght')));
    assert.ok(S.recsOf('L_tih').length > 0, 'phiếu của người bị thu hồi quyền vẫn nằm trong dữ liệu cấp');
  });
  test('ADMIN_EMAILS → BGH liên cấp (email viết thường)', () => {
    assert.equal(S.acc('boss@x.vn').roles.bghAll, true);
  });
  test('dòng không hợp lệ → cảnh báo nêu số dòng; vai trò không nhận ra → TẠM THU HỒI quyền của email đó (an toàn)', () => {
    assert.ok(S.res.warnings.some(w => /dòng 8: email/.test(w)));
    assert.ok(S.res.warnings.some(w => /dòng 9: vai trò “Quản lý\?” không hợp lệ.*TẠM THU HỒI/.test(w)));
    assert.ok(S.res.warnings.some(w => /dòng 10: vai trò “BGH cấp” cần cột Cấp/.test(w)));
    assert.ok(S.res.warnings.some(w => /dòng 11: vai trò “Tổ trưởng” cần cột Cấp và cột Tổ/.test(w)));
    assert.equal(S.acc('gv.ba'), undefined, 'gv.ba có dòng vai trò không hợp lệ → không còn quyền nào');
    assert.ok(!S.res.people.some(p => p.email === em('gv.ba')));
  });
  test('parseRoleName / parseRolesTable', () => {
    assert.equal(parseRoleName('BGH liên cấp'), 'bghAll');
    assert.equal(parseRoleName('bgh cap'), 'bghCap');
    assert.equal(parseRoleName('Tổ trưởng'), 'toTruong');
    assert.equal(parseRoleName('Giáo viên'), 'giaoVien');
    assert.equal(parseRoleName('Không truy cập'), 'none');
    for (const w of ['Không được xem', 'Không cho xem', 'Ngừng truy cập', 'Khóa quyền', 'Thu hồi', 'Tạm dừng', 'Chặn']) assert.equal(parseRoleName(w), 'none', w);
    assert.equal(parseRoleName('Hiệu phó'), 'bghCap');
    assert.equal(parseRoleName('???'), '');
    const wrongTab = parseRolesTable({ cols: structuredClone(TIH_FORM_COLS), rows: [] });
    assert.equal(wrongTab.recognized, false, 'gviz trả tab đầu tiên (biểu mẫu) khi sai tên tab → không nhận');
  });
});

describe('Ghép phiếu ↔ người', () => {
  const S = scenario();
  const lessons = local => S.pRecs(local).map(r => `${r.rel}:${r.tn}`).sort();

  test('mã + họ tên khớp → GV dạy (rel t) và người dự (rel o)', () => {
    assert.ok(lessons('gv.hai').includes('t:Phạm Văn Hai'));
    assert.ok(lessons('totruong1').includes('o:Phạm Văn Hai'));
  });
  test('mã GV dạy gõ nhầm thành mã người dự → tin họ tên; người dự KHÔNG bị coi là GV dạy', () => {
    assert.ok(lessons('gv.ba').includes('t:Đỗ Thị Ba'));
    assert.deepEqual(S.pRecs('pho.tih').filter(r => r.tn === 'Đỗ Thị Ba').map(r => r.rel), ['o']);
    assert.deepEqual(S.pRecs('gv.dia').map(r => r.rel), ['t'], 'THCS: Lê Phương Địa (mã gõ nhầm 101601)');
    assert.deepEqual(S.pRecs('gv.su').map(r => r.rel), ['o']);
  });
  test('email người gửi gõ sai → ghép người dự theo mã + họ tên', () => {
    assert.ok(lessons('gv.hai').includes('o:Hoàng Văn Bốn'));
  });
  test('trùng họ tên khác cấp → chỉ người đúng cấp', () => {
    assert.deepEqual(lessons('trung.ten.tih'), ['t:Trùng Tên Văn']);
    assert.deepEqual(S.pRecs('trung.ten.tih').map(r => r.cap), ['tih']);
    assert.deepEqual(S.pRecs('trung.ten.thcs').map(r => r.cap), ['thcs']);
  });
  test('trùng họ tên cùng cấp: có mã → đúng người; mã không khớp → không ghép ai', () => {
    assert.equal(S.pRecs('lananh2').length, 1);
    assert.equal(S.pRecs('lananh1').length, 0);
    const amb = S.res.stats.match.thcs.taughtHow.ambiguous;
    assert.equal(amb, 1);
  });
  test('GV Liên cấp ghép theo tên ở cấp khác; một người hai email → cả hai đều thấy', () => {
    assert.ok(lessons('lien.cap').includes('t:Mai Thị Liên'));
    assert.deepEqual(S.pRecs('hann').map(r => r.tn), ['Nguyễn Hai Mail']);
    assert.deepEqual(S.pRecs('hanh').map(r => r.tn), ['Nguyễn Hai Mail']);
    assert.equal(S.pRecs('thu.a').length, 1);
    assert.equal(S.pRecs('thu.b').length, 1);
  });
  test('không có họ tên GV dạy → không ghép dù mã khớp; GV không có trong DS → không ghép', () => {
    assert.deepEqual(S.pRecs('gv.anh').map(r => r.tn), ['Đỗ Thị Ánh']);
    assert.ok(S.res.stats.match.tih.unmatchedTeachers['Người Mới Toanh'] === 1);
  });
  test('makeMatcher: mã khớp + tên gõ sai nhưng cùng tên gọi → ghép; khác tên gọi → không', () => {
    const { resolve } = makeMatcher([human('Lò Thị Hoa', '1')]);
    assert.equal(resolve('tih', '1', 'Lo Thi Hoa').how, 'ma+name', 'không dấu vẫn khớp (cách viết bỏ dấu là duy nhất)');
    assert.equal(resolve('tih', '1', 'Lò Thị Hoà').how, 'ma+name', 'vị trí dấu thanh khác (hoà/hòa) vẫn khớp');
    assert.equal(resolve('tih', '1', 'Lò T. Hoa').how, 'ma');
    assert.equal(resolve('tih', '1', 'Trần Văn Nam').how, 'none');
    assert.equal(resolve('thcs', '', 'Lò Thị Hoa').how, 'none', 'tên khớp nhưng khác cấp');
  });
});

describe('Phạm vi – nội dung và quyền riêng tư', () => {
  const S = scenario();
  test('L_<cấp>: đủ phiếu của cấp, đủ trường (email/mã) cho BGH; độ phủ bỏ BGH, người nghỉ, dòng trùng, dòng cấp khác', () => {
    const recs = S.recsOf('L_thcs');
    assert.equal(recs.length, S.thcs.records.length);
    assert.ok(recs.every(r => r.cap === 'thcs'));
    assert.ok(recs.some(r => r.oe && r.om && r.tm));
    const doc = S.scope('L_thcs').doc;
    assert.deepEqual([doc.kind, doc.cap, doc.label, doc.color], ['level', 'thcs', 'THCS', '#2da037']);
    const names = doc.staff.map(s => s.name);
    assert.ok(!names.includes('Đinh Đã Nghỉ') && !names.includes('Trịnh Cấp Ba') && !names.includes('Đỗ Thị Thường Trực'));
    assert.equal(names.filter(n => n === 'Trần Hai Dòng').length, 1, 'người có 2 dòng DS chỉ tính một lần');
    assert.equal(doc.staff.find(s => s.name === 'Trần Hai Dòng').group, 'Tổ Ngữ văn');
    assert.ok(doc.bgh.some(b => b.name === 'Đỗ Thị Thường Trực'));
    assert.deepEqual(Object.keys(doc).sort(), ['bgh', 'cap', 'chunkIds', 'color', 'count', 'crit', 'hash', 'kind', 'label', 'obsDays', 'sheetUrl', 'staff', 'staffOff']);
    assert.deepEqual(doc.staffOff, { 'Tổ Toán': 1 }, 'người đã nghỉ (Thâm niên “nghỉ việc”) được đếm riêng, không vào độ phủ');
    const tih = S.scope('L_tih').doc;
    assert.ok(!('staffOff' in tih));
    assert.deepEqual(tih.bghOff.map(b => [b.name, typeof b.k]), [['Lê Đã Nghỉ', 'string']], 'BGH Tiểu học đã nghỉ việc: danh sách riêng, không trong bgh');
    assert.ok(!tih.bgh.some(b => b.name === 'Lê Đã Nghỉ'));
    assert.deepEqual(S.scope('T_thcs_to-toan').doc.staffOff, { 'Tổ Toán': 1 });
    assert.ok(!('staffOff' in S.scope('T_thcs_to-ngu-van').doc), 'tổ không có người nghỉ → không có trường');
  });
  test('T_<cấp>_<tổ>: CHỈ phiếu của tổ đó, nhân sự của tổ đó', () => {
    for (const s of S.scopes.filter(x => x.doc.kind === 'to')) {
      const recs = S.recsOf(s.id);
      assert.ok(recs.every(r => r.tg === s.doc.to && r.cap === s.doc.cap), s.id);
      assert.ok(s.doc.staff.every(m => m.group === s.doc.to), s.id);
    }
    const t1 = S.recsOf('T_tih_to-1');
    assert.deepEqual([...new Set(t1.map(r => r.tn))].sort(), ['Lý Văn Sáu', 'Phạm Văn Hai', 'Đỗ Thị Ba'].sort());
    assert.ok(!t1.some(r => r.tg === 'Tổ Tiếng Anh'));
    assert.deepEqual(S.scope('T_tih_to-1').doc.label, 'Tổ 1 – Tiểu học');
  });
  test('P_: giáo viên KHÔNG thấy tiết dạy của giáo viên khác (trừ phiếu chính mình đi dự)', () => {
    for (const p of S.res.people) {
      const recs = S.recsOf(`P_${p.key}`);
      for (const r of recs) {
        const taughtByMe = p.names.has(fold(r.tn));
        const observedByMe = r.oe === p.email || p.names.has(fold(r.on));
        assert.ok(taughtByMe || observedByMe, `${p.email} thấy phiếu không liên quan: ${r.tn} / ${r.on}`);
        if (r.rel === 't') assert.ok(taughtByMe, `${p.email}: rel t nhưng không phải tiết của mình`);
        if (r.rel === 'o') assert.ok(observedByMe, `${p.email}: rel o nhưng không phải người dự`);
      }
    }
    assert.ok(!S.pRecs('gv.hai').some(r => r.tn === 'Đỗ Thị Ba'), 'cùng tổ nhưng không thấy tiết của đồng nghiệp');
  });
  test('P_: xóa email/mã của người khác, giữ của chính mình', () => {
    for (const p of S.res.people) {
      for (const r of S.recsOf(`P_${p.key}`)) {
        assert.ok(!r.oe || r.oe === p.email, `${p.email}: lộ email ${r.oe}`);
        assert.ok(!r.om || p.mas.has(r.om), `${p.email}: lộ mã người dự ${r.om}`);
        assert.ok(!r.tm || p.mas.has(r.tm), `${p.email}: lộ mã GV dạy ${r.tm}`);
      }
    }
    const t = S.pRecs('gv.hai').find(r => r.rel === 't');
    assert.deepEqual([t.oe, t.om, t.tm], ['', '', '100131']);
    const o = S.pRecs('totruong1').find(r => r.rel === 'o');
    assert.deepEqual([o.oe, o.om, o.tm], [em('totruong1'), '100130', '']);
    const ba = S.pRecs('gv.ba')[0];
    assert.equal(ba.tm, '', 'mã gõ nhầm (của người dự) không được đưa cho GV dạy');
  });
  test('P_: benchmark ẩn danh của cấp và tổ; tổ < 3 GV → không công bố điểm', () => {
    const d = S.pScope('gv.hai').doc;
    assert.deepEqual([d.kind, d.caps, d.tos], ['person', ['tih'], { tih: ['Tổ 1'] }]);
    assert.deepEqual(Object.keys(d.crit), ['tih']);
    const lb = d.benchmarks.levels.tih;
    assert.ok(lb.n >= 9 && lb.teachers >= 3 && typeof lb.avg === 'number' && lb.crit.length === 3);
    assert.equal(typeof d.benchmarks.tos.tih['Tổ 1'].avg, 'number');
    const kx = S.pScope('gv.dia').doc.benchmarks.tos.thcs['Tổ KHXH'];
    assert.deepEqual([kx.suppressed, 'avg' in kx, kx.teachers], [true, false, 1], 'Tổ KHXH (THCS) chỉ có 1 GV được dự → không lộ điểm của người đó');
    assert.equal(typeof S.pScope('gv.bon').doc.benchmarks.tos.tih['Tổ Tiếng Anh'].avg, 'number', 'Tổ Tiếng Anh có 3 GV được dự');
    assert.ok(!JSON.stringify(d.benchmarks).includes('@'));
  });
  test('BGH: phạm vi cá nhân không có tổ', () => {
    assert.deepEqual(S.pScope('pho.tih').doc.tos, { tih: [] });
  });
  test('benchmark(): trung bình theo phiếu, lĩnh vực, tiêu chí, phân loại', () => {
    const crit = [{ code: '1.1', d: 1 }, { code: '1.2', d: 1 }, { code: '5.1', d: 5 }];
    const recs = [{ tn: 'A', sc: [5, 5, 5] }, { tn: 'B', sc: [3, 3, null] }, { tn: 'C', sc: [4, null, 2] }];
    const b = benchmark(recs, crit);
    assert.deepEqual([b.n, b.teachers, b.avg], [3, 3, 3.667]);
    assert.deepEqual(b.dom, { 1: 4, 2: null, 3: null, 4: null, 5: 3.5 });
    assert.deepEqual(b.crit, [4, 4, 3.5]);
    assert.deepEqual(b.dist, { tot: 1, dat: 0, chua: 2, nguy: 0 }, 'TB 5 → Tốt; TB 3 → Chưa đạt (2,6 – dưới 3,4)');
    assert.deepEqual(benchmark(recs.slice(0, 2), crit), { n: 2, teachers: 2, suppressed: true });
    assert.equal(MIN_BENCH_TEACHERS, 3);
  });
  test('hash phạm vi ổn định; đổi nội dung → đổi hash', () => {
    const again = buildScopes({ levels: S.levels, people: S.res.people, tos: S.res.tos, recKeys: S.res.recKeys, rowKey: S.res.rowKey });
    assert.deepEqual(again.map(s => s.doc.hash), S.scopes.map(s => s.doc.hash));
    const lv = structuredClone(S.levels.thcs);
    lv.records[0].pros = 'đã sửa';
    const changed = buildScopes({ levels: { ...S.levels, thcs: lv }, people: S.res.people, tos: S.res.tos, recKeys: S.res.recKeys, rowKey: S.res.rowKey });
    assert.notEqual(changed.find(s => s.id === 'L_thcs').doc.hash, S.scope('L_thcs').doc.hash);
    assert.equal(changed.find(s => s.id === 'L_tih').doc.hash, S.scope('L_tih').doc.hash);
  });
  test('cấp chưa kết nối → không có phạm vi; personRecord / levelStaff', () => {
    assert.ok(!S.scopes.some(s => s.id === 'L_thpt'));
    const p = { email: 'a@x.vn', mas: new Set(['1']) };
    assert.deepEqual(personRecord({ id: 'r', oe: 'b@x.vn', om: '2', tm: '1' }, 't', p), { id: 'r', oe: '', om: '', tm: '1', rel: 't' });
    const { staff, bgh, off, bghOff } = levelStaff([{ name: 'A', to: TO_BGH, active: true, caps: [] }, { name: 'B', to: 'Tổ 1', active: false, caps: [] }, { name: 'C', to: 'Tổ 2', active: true, caps: ['thcs'] }], 'tih');
    assert.deepEqual([staff, bgh.map(b => b.name), off, bghOff], [[], ['A'], { 'Tổ 1': 1 }, []]);
    // Đếm người đã nghỉ: mỗi người một lần; còn một dòng đang làm thì không tính; BGH gộp; dòng cấp khác không tính.
    const r2 = levelStaff([
      { ma: '1', name: 'X', to: 'Tổ 1', active: false, caps: [] }, { ma: '1', name: 'X', to: 'Tổ 1', active: false, caps: [] },
      { ma: '2', name: 'Y', to: 'Tổ 1', active: false, caps: [] }, { ma: '2', name: 'Y', to: 'Tổ 1', active: true, caps: [] },
      { ma: '3', name: 'Z', to: TO_BGH, active: false, caps: [] }, { ma: '4', name: 'W', to: 'Tổ 2', active: false, caps: ['thpt'] },
    ], 'tih');
    assert.deepEqual(r2.off, { 'Tổ 1': 1 });
    assert.deepEqual(r2.bghOff.map(b => b.name), ['Z']);
    assert.deepEqual(r2.staff.map(s => s.name), ['Y']);
    // cùng nhân thân (khóa k) nhưng khác mã/họ tên ở hai dòng: còn một dòng đang làm → không tính là đã nghỉ
    const r3 = levelStaff([{ ma: '7', name: 'K', to: 'Tổ 1', active: true, caps: [] }, { ma: '', name: 'K.', to: 'Tổ 1', active: false, caps: [] }], 'tih', r => r.to, () => 'h1');
    assert.deepEqual([r3.staff.length, r3.off], [1, {}]);
    // BGH đã nghỉ trùng họ tên với BGH đang công tác → không đưa vào bghOff (dashboard ghép theo họ tên)
    const r4 = levelStaff([{ ma: '1', name: 'Hà', to: TO_BGH, active: true, caps: [] }, { ma: '2', name: 'Hà', to: TO_BGH, active: false, caps: [] }], 'tih');
    assert.deepEqual([r4.bgh.length, r4.bghOff], [1, []]);
    // chuyển cấp (out 'moved') đếm riêng với đã nghỉ; dòng bản lưu cũ (không có out) → đã nghỉ; BGH chuyển cấp có moved: true
    const r5 = levelStaff([
      { ma: '1', name: 'M', to: 'Tổ 1', active: false, out: 'moved', moveTo: 'thcs', caps: [] },
      { ma: '2', name: 'N', to: 'Tổ 1', active: false, out: 'left', caps: [] },
      { ma: '3', name: 'O', to: 'Tổ 2', active: false, caps: [] },
      { ma: '4', name: 'P', role: 'PHT', to: TO_BGH, active: false, out: 'moved', caps: [] },
      { ma: '5', name: 'Q', role: 'TV BGH', to: TO_BGH, active: false, out: 'left', caps: [] },
    ], 'tih');
    assert.deepEqual([r5.off, r5.moved], [{ 'Tổ 1': 1, 'Tổ 2': 1 }, { 'Tổ 1': 1 }]);
    assert.deepEqual(r5.bghOff, [{ name: 'P', role: 'PHT', moved: true }, { name: 'Q', role: 'TV BGH' }]);
    assert.equal(scopeIdTo('thcs', 'Tổ Ngữ văn'), 'T_thcs_to-ngu-van');
  });
});

describe('Tổ theo DS Nhân sự (DS là chuẩn, kể cả khi biểu mẫu ghi tổ khác)', () => {
  const m = (cap, tg, og, rel) => ({ rec: { cap, tg, og }, rel });
  test('effectiveTo: có MỘT tổ hợp lệ trong DS → tổ đó, dù biểu mẫu ghi tổ khác / chưa có phiếu / phiếu ở cấp khác', () => {
    assert.equal(effectiveTo([m('thcs', 'Tổ Ngữ văn', '', 't'), m('thcs', 'Tổ Ngữ văn', '', 'to'), m('thcs', 'Tổ Toán', '', 't')], 'thcs', ['Tổ KHXH']), 'Tổ KHXH');
    assert.equal(effectiveTo([m('thcs', 'Tổ Toán', 'Tổ Ngữ văn', 'o')], 'thcs', ['Tổ KHXH']), 'Tổ KHXH');
    assert.equal(effectiveTo([m('tih', 'Tổ 1', '', 't')], 'thcs', ['Tổ KHXH']), 'Tổ KHXH');
    assert.equal(effectiveTo([], 'thcs', 'Tổ Toán'), 'Tổ Toán');
    assert.equal(effectiveTo([], 'thcs', ['Tổ KHCN', 'Tổ KHCN', TO_BGH, TO_OTHER]), 'Tổ KHCN', 'trùng lặp / BGH / “Khác” không tính là tổ khác');
  });
  test('effectiveTo: NHIỀU tổ trong DS → tổ được ghi nhiều nhất khi dạy, rồi khi đi dự; biểu mẫu không ghi tổ nào trong số đó → tổ đầu tiên', () => {
    const own = ['Tổ Toán', 'Tổ KHCN'];
    assert.equal(effectiveTo([m('thcs', 'Tổ KHCN', '', 't'), m('thcs', 'Tổ KHCN', '', 'to'), m('thcs', 'Tổ Toán', '', 't')], 'thcs', own), 'Tổ KHCN');
    assert.equal(effectiveTo([m('thcs', 'Tổ Ngữ văn', '', 't'), m('thcs', 'Tổ Toán', 'Tổ KHCN', 'o')], 'thcs', own), 'Tổ KHCN', 'tổ khi dạy không thuộc DS → xét tổ khi đi dự');
    assert.equal(effectiveTo([m('thcs', 'Tổ Ngữ văn', '', 't'), m('tih', 'Tổ KHCN', '', 't')], 'thcs', own), 'Tổ Toán');
    // tổ đầu tiên trong DS là KHCN (cũng đứng trước theo chữ cái) → chỉ số lần ghi và thứ tự dạy → đi dự quyết định
    const own2 = ['Tổ KHCN', 'Tổ Toán'];
    assert.equal(effectiveTo([m('thcs', 'Tổ Toán', '', 't'), m('thcs', 'Tổ Toán', '', 't'), m('thcs', 'Tổ KHCN', '', 't')], 'thcs', own2), 'Tổ Toán', 'ghi nhiều nhất, không theo chữ cái');
    assert.equal(effectiveTo([m('thcs', 'Tổ Toán', '', 't'), m('thcs', 'Tổ Ngữ văn', 'Tổ KHCN', 'o'), m('thcs', 'Tổ Ngữ văn', 'Tổ KHCN', 'o')], 'thcs', own2), 'Tổ Toán', 'khi dạy trước khi đi dự, dù đi dự nhiều hơn');
  });
  test('effectiveTo: KHÔNG có tổ hợp lệ trong DS (BGH, “Khác”, không có tên) → tổ biểu mẫu ghi nhiều nhất khi dạy, chưa được dự thì khi đi dự', () => {
    assert.equal(effectiveTo([m('thcs', 'Tổ Ngữ văn', '', 't'), m('thcs', 'Tổ Ngữ văn', '', 'to'), m('thcs', 'Tổ Toán', '', 't')], 'thcs', [TO_BGH]), 'Tổ Ngữ văn');
    assert.equal(effectiveTo([m('thcs', 'Tổ Toán', 'Tổ Ngữ văn', 'o')], 'thcs', []), 'Tổ Ngữ văn');
    assert.equal(effectiveTo([m('thcs', 'Tổ Toán', TO_BGH, 'o')], 'thcs', [TO_OTHER]), '');
    assert.equal(effectiveTo([m('tih', 'Tổ 1', '', 't')], 'thcs', []), '', 'phiếu của cấp khác không tính');
    assert.equal(effectiveTo([m('thcs', 'Tổ Toán', '', 't'), m('thcs', 'Tổ Ngữ văn', 'Tổ KHCN', 'o'), m('thcs', 'Tổ Ngữ văn', 'Tổ KHCN', 'o')], 'thcs', []), 'Tổ Toán', 'khi dạy trước khi đi dự');
  });
  test('GV ghi “Tổ Xã hội THCS” trong DS, biểu mẫu ghi “Tổ Ngữ văn” → độ phủ, tiết được dự, phạm vi tổ trưởng và số liệu cá nhân đều theo DS', () => {
    const S = scenario({
      thcsRows: [thcsRow(0, { oe: em('totruong.van'), om: 101611, og: 'Tổ Ngữ văn', obsCol: 'van', on: 'Nguyễn Thị Văn', tm: 100655, tg: 'Tổ Ngữ văn', teachCol: 'van', tn: 'Nguyễn Thị Khối' })],
      roles: [[em('gv.su'), 'Tổ trưởng', 'THCS', 'Tổ KHXH']],
    });
    const staff = S.scope('L_thcs').doc.staff;
    assert.equal(staff.find(x => x.name === 'Nguyễn Thị Khối').group, 'Tổ KHXH');
    assert.equal(staff.find(x => x.name === 'Lê Phương Địa').group, 'Tổ KHXH');
    const [r] = S.recsOf('L_thcs');
    assert.deepEqual([r.tn, r.tg, r.og], ['Nguyễn Thị Khối', 'Tổ KHXH', 'Tổ Ngữ văn'], 'tổ GV dạy theo DS; tổ người dự đã đúng DS → giữ');
    assert.ok(S.recsOf('T_thcs_to-khxh').some(x => x.id === r.id), 'tổ trưởng KHXH thấy tiết của GV tổ mình');
    assert.ok(S.scope('T_thcs_to-khxh').doc.staff.some(x => x.name === 'Nguyễn Thị Khối'));
    assert.ok(!S.recsOf('T_thcs_to-ngu-van').some(x => x.id === r.id), 'tổ trưởng Ngữ văn không thấy tiết của GV tổ khác qua phạm vi tổ');
    assert.ok(!S.scope('T_thcs_to-ngu-van').doc.staff.some(x => x.name === 'Nguyễn Thị Khối'));
    assert.ok(S.pRecs('totruong.van').some(x => x.id === r.id && x.tg === 'Tổ KHXH'), 'người dự vẫn thấy phiếu mình đã chấm (tổ GV dạy theo DS)');
    assert.deepEqual(S.pScope('khoi').doc.tos, { thcs: ['Tổ KHXH'] });
    assert.ok(S.pRecs('khoi').every(x => x.tg === 'Tổ KHXH'));
    assert.deepEqual(S.res.stats.match.thcs.dsTo, { tg: 1, og: 0 });
  });
  test('tổ người dự theo DS; người dự ghi “Ban Giám Hiệu”, người không có tổ hợp lệ trong DS (BGH) và phiếu chưa ghép giữ tổ ghi trên phiếu', () => {
    const S = scenario({
      thcsRows: [
        // 0: GV KHXH (DS) ghi tổ người dự “Tổ Toán” → Tổ KHXH
        thcsRow(0, { oe: em('gv.su'), om: 101601, og: 'Tổ Toán', obsCol: 'toan', on: 'Trần Thị Sử', tm: 100081, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Đỗ Thị Ánh' }),
        // 1: GV KHXH ghi người dự “Ban Giám Hiệu” → giữ (lượt BGH tính riêng)
        thcsRow(1, { oe: em('gv.su'), om: 101601, og: 'Ban Giám Hiệu', obsCol: 'bgh', on: 'Trần Thị Sử', tm: 100082, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Phạm Văn Toán Hai' }),
        // 2: TV BGH (DS “Ban Giám hiệu THCS”) dự, ghi “Tổ KHCN”; GV dạy là chính TV BGH ở phiếu 3
        thcsRow(2, { oe: em('tv.bgh'), om: 100575, og: 'Tổ KHCN', obsCol: 'khcn', on: 'Nguyễn Thị Kiều', tm: 100083, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Vũ Thị Toán Ba' }),
        // 3: TV BGH được dự, phiếu ghi “Tổ KHCN” → giữ (BGH không phải tổ chuyên môn)
        thcsRow(3, { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', tm: 100575, tg: 'Tổ KHCN', teachCol: 'khcn', tn: 'Nguyễn Thị Kiều' }),
        // 4: GV chưa có trong DS → giữ tổ ghi trên phiếu
        thcsRow(4, { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', tm: 109999, tg: 'Tổ Ngữ văn', teachCol: 'van', tn: 'Người Mới Toanh' }),
      ],
    });
    const recs = S.recsOf('L_thcs').sort((a, b) => (a.ts < b.ts ? -1 : 1));
    assert.deepEqual(recs.map(r => [r.tg, r.og]), [
      ['Tổ Toán', 'Tổ KHXH'], ['Tổ Toán', TO_BGH], ['Tổ Toán', 'Tổ KHCN'], ['Tổ KHCN', 'Tổ Toán'], ['Tổ Ngữ văn', 'Tổ Toán'],
    ]);
    assert.equal(recs.filter(r => hydrate(r, S.thcs.crit).isBGH).length, 1, 'lượt BGH giữ nguyên');
    assert.deepEqual(S.res.stats.match.thcs.dsTo, { tg: 0, og: 1 });
  });
  test('GV có NHIỀU tổ trong DS: phiếu ghi một trong các tổ đó → giữ; ghi tổ khác → tổ được ghi nhiều nhất (cũng là tổ trong độ phủ)', () => {
    const thcsStaff = [...THCS_STAFF_ROWS, [100081, 'Đỗ Thị Ánh', 'THCS', 'Tổ KHCN THCS', 'Giáo viên KHTN', em('gv.anh')]];
    const row = (i, tg) => thcsRow(i, { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', tm: 100081, tg, teachCol: 'toan', tn: 'Đỗ Thị Ánh' });
    const S = scenario({ thcsStaff, thcsRows: [row(0, 'Tổ KHCN'), row(1, 'Tổ Toán'), row(2, 'Tổ KHCN'), row(3, 'Tổ Ngữ văn')] });
    assert.deepEqual(S.recsOf('L_thcs').sort((a, b) => (a.ts < b.ts ? -1 : 1)).map(r => r.tg), ['Tổ KHCN', 'Tổ Toán', 'Tổ KHCN', 'Tổ KHCN']);
    assert.equal(S.scope('L_thcs').doc.staff.find(x => x.name === 'Đỗ Thị Ánh').group, 'Tổ KHCN');
    assert.deepEqual(S.pScope('gv.anh').doc.tos, { thcs: ['Tổ KHCN'] });
    // tổ ghi nhiều nhất là Toán (đứng SAU KHCN theo chữ cái) → Toán
    const S2 = scenario({ thcsStaff, thcsRows: [row(0, 'Tổ Toán'), row(1, 'Tổ KHCN'), row(2, 'Tổ Toán'), row(3, 'Tổ Ngữ văn')] });
    assert.deepEqual(S2.recsOf('L_thcs').sort((a, b) => (a.ts < b.ts ? -1 : 1)).map(r => r.tg), ['Tổ Toán', 'Tổ KHCN', 'Tổ Toán', 'Tổ Toán']);
    assert.equal(S2.scope('L_thcs').doc.staff.find(x => x.name === 'Đỗ Thị Ánh').group, 'Tổ Toán');
    assert.deepEqual(S2.pScope('gv.anh').doc.tos, { thcs: ['Tổ Toán'] });
  });
  test('người dự = người gửi phiếu khi ô người dự để trống / ghi họ tên của chính họ (không mã) / ghi mã của chính họ (họ tên gõ sai); email không khớp ai → người dự ghép theo họ tên (mã gõ sai). Tổ người dự đều theo DS, cùng MỘT dòng ở tab người dự', () => {
    const teach = { tm: 100081, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Đỗ Thị Ánh' };
    const S = scenario({
      thcsRows: [
        thcsRow(0, { oe: em('gv.su'), om: null, og: 'Tổ Toán', obsCol: 'khxh', on: '', ...teach }),
        thcsRow(1, { oe: em('gv.su'), om: null, og: 'Tổ Toán', obsCol: 'khxh', on: 'Trần Thị Sử', ...teach }),
        thcsRow(2, { oe: em('gv.su'), om: 101601, og: 'Tổ Toán', obsCol: 'khxh', on: 'Trần Sử', ...teach }),
        thcsRow(3, { oe: em('khong.co.trong.ds'), om: 101699, og: 'Tổ Toán', obsCol: 'khxh', on: 'Trần Thị Sử', ...teach }),
      ],
    });
    const recs = S.recsOf('L_thcs').sort((a, b) => (a.ts < b.ts ? -1 : 1));
    assert.deepEqual(recs.map(r => r.og), ['Tổ KHXH', 'Tổ KHXH', 'Tổ KHXH', 'Tổ KHXH']);
    assert.deepEqual(S.res.stats.match.thcs.dsTo, { tg: 0, og: 4 });
    assert.equal(new Set(recs.map(r => hydrate(r, S.thcs.crit).ok)).size, 1, 'một người dự → một dòng');
    assert.deepEqual(S.pRecs('gv.su').map(r => [r.rel, r.og]), Array(4).fill(['o', 'Tổ KHXH']));
  });
  test('phiếu GỬI HỘ giữa hai người TRÙNG họ tên (ô người dự ghi mã + họ tên của người kia): tổ người dự theo người được ghi, không theo người gửi', () => {
    // hai “Ninh Thị Lan Anh”: lananh1 (mã 100657, Tổ KHCN) và lananh2 (mã 101210) – DS chuyển lananh2 sang Tổ Toán
    const thcsStaff = THCS_STAFF_ROWS.map(r => (r[5] === em('lananh2') ? [r[0], r[1], r[2], 'Tổ Toán THCS', r[4], r[5]] : r));
    const teach = { tm: 100081, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Đỗ Thị Ánh' };
    const S = scenario({
      thcsStaff,
      thcsRows: [
        thcsRow(0, { oe: em('lananh1'), om: 101210, og: 'Tổ KHCN', obsCol: 'toan', on: 'Ninh Thị Lan Anh', ...teach }), // lananh1 gửi hộ lananh2
        thcsRow(1, { oe: em('lananh1'), om: 100657, og: 'Tổ Toán', obsCol: 'toan', on: 'Ninh Thị Lan Anh', ...teach }), // tự gửi (mã của mình)
      ],
    });
    const recs = S.recsOf('L_thcs').sort((a, b) => (a.ts < b.ts ? -1 : 1));
    assert.deepEqual(recs.map(r => [r.og, r.ogf]), [['Tổ Toán', 'Tổ KHCN'], ['Tổ KHCN', 'Tổ Toán']]);
  });
  test('người gửi ghi MÃ CỦA MÌNH nhưng họ tên người khác (gửi hộ, quen tay gõ mã): không lấy tổ của người gửi – tổ của người được ghi', () => {
    const teach = { tm: 100081, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Đỗ Thị Ánh' };
    const S = scenario({
      thcsRows: [
        // trợ lý (Văn phòng) gửi hộ Nguyễn Thị Toán (Tổ Toán), ô mã ghi mã của trợ lý, tổ người dự ghi nhầm → người dự là Toán → Tổ Toán
        thcsRow(0, { oe: em('troly'), om: 101700, og: 'Tổ KHCN', obsCol: 'toan', on: 'Nguyễn Thị Toán', ...teach }),
        // mã của mình + họ tên gõ sai (không khớp ai, giống họ tên của mình) → vẫn là tự dự → tổ của người gửi
        thcsRow(1, { oe: em('troly'), om: 101700, og: 'Tổ Toán', obsCol: 'toan', on: 'Lê Trợ Lí', ...teach }),
        // mã của mình + họ tên khách mời / gõ sai họ tên NGƯỜI KHÁC (không khớp ai, không giống họ tên của mình) → giữ
        thcsRow(2, { oe: em('troly'), om: 101700, og: 'Tổ Toán', obsCol: 'toan', on: 'Hoàng Khách Mời', ...teach }),
        thcsRow(3, { oe: em('troly'), om: 101700, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toám', ...teach }),
        // mã của mình, để trống họ tên → tự dự
        thcsRow(4, { oe: em('troly'), om: 101700, og: 'Tổ Toán', obsCol: 'toan', on: '', ...teach }),
      ],
    });
    const recs = S.recsOf('L_thcs').sort((a, b) => (a.ts < b.ts ? -1 : 1));
    assert.deepEqual(recs.map(r => [r.og, r.ogf]), [['Tổ Toán', 'Tổ KHCN'], ['Văn phòng', 'Tổ Toán'], ['Tổ Toán', undefined], ['Tổ Toán', undefined], ['Văn phòng', 'Tổ Toán']]);
    const hid = name => S.scope('L_thcs').doc.staff.concat(S.scope('L_thcs').doc.bgh).find(x => x.name === name)?.k;
    // người đi dự trên dữ liệu cấp (op): người được ghi (0); người gửi khi tự dự (1, 4); khách mời / gõ sai họ tên người khác → không ai (2, 3)
    assert.deepEqual(recs.map(r => r.op), [hid('Nguyễn Thị Toán'), S.res.recKeys.get(S.thcs.records[1]).op, '', '', S.res.recKeys.get(S.thcs.records[4]).op]);
    assert.ok(recs[1].op && recs[1].op === recs[4].op && recs[1].op !== recs[0].op);
    assert.deepEqual(S.relOf('troly').map(x => x.split(':')[0]), ['o', 'o'], 'trợ lý chỉ nhận 2 phiếu tự dự, không nhận phiếu gửi hộ / khách mời');
    assert.deepEqual(S.relOf('totruong.toan'), [`o:${recs[0].id}`], 'người được ghi nhận phiếu gửi hộ ở “Của tôi”');
  });
  test('họ tên người dự so khớp GIỮ dấu thanh như bộ ghép: người gửi “Thúy” ghi “Thủy” (người khác) → không phải tự dự', () => {
    const thcsStaff = [...THCS_STAFF_ROWS,
      [101710, 'Phạm Thị Thúy', 'THCS', 'Tổ KHCN THCS', 'Giáo viên Sinh học', em('thuy.sac')],
      [101711, 'Phạm Thị Thủy', 'THCS', 'Tổ Toán THCS', 'Giáo viên Toán', em('thuy.hoi')]];
    const teach = { tm: 100081, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Đỗ Thị Ánh' };
    const S = scenario({
      thcsStaff,
      thcsRows: [
        // Thúy gửi hộ Thủy, ghi mã + họ tên của Thủy → người dự là Thủy (Tổ Toán)
        thcsRow(0, { oe: em('thuy.sac'), om: 101711, og: 'Tổ KHCN', obsCol: 'toan', on: 'Phạm Thị Thủy', ...teach }),
        // Thúy ghi họ tên của Thủy, không mã → Thủy chỉ khớp theo họ tên (không ghép thêm) → không xác định được người dự → giữ tổ trên phiếu
        thcsRow(1, { oe: em('thuy.sac'), om: null, og: 'Tổ Toán', obsCol: 'toan', on: 'Phạm Thị Thủy', ...teach }),
        // Thúy ghi họ tên của chính mình, không mã → tự dự → tổ của Thúy (KHCN)
        thcsRow(2, { oe: em('thuy.sac'), om: null, og: 'Tổ Toán', obsCol: 'toan', on: 'Phạm Thị Thúy', ...teach }),
        // Thúy gõ họ tên KHÔNG DẤU (trùng cả Thúy và Thủy) → theo người gửi → tổ của Thúy
        thcsRow(3, { oe: em('thuy.sac'), om: null, og: 'Tổ Toán', obsCol: 'toan', on: 'Pham Thi Thuy', ...teach }),
        // … kèm mã của Thủy → người dự là Thủy, không phải Thúy (không ghép được theo mã + họ tên) → giữ tổ trên phiếu
        thcsRow(4, { oe: em('thuy.sac'), om: 101711, og: 'Tổ Toán', obsCol: 'toan', on: 'Pham Thi Thuy', ...teach }),
        // trợ lý (không phải Thúy hay Thủy) gõ “Pham Thi Thuy” kèm mã của CHÍNH MÌNH → họ tên đó chỉ của người khác → giữ
        thcsRow(5, { oe: em('troly'), om: 101700, og: 'Tổ Toán', obsCol: 'toan', on: 'Pham Thi Thuy', ...teach }),
      ],
    });
    const recs = S.recsOf('L_thcs').sort((a, b) => (a.ts < b.ts ? -1 : 1));
    assert.deepEqual(recs.map(r => [r.og, r.ogf]), [['Tổ Toán', 'Tổ KHCN'], ['Tổ Toán', undefined], ['Tổ KHCN', 'Tổ Toán'], ['Tổ KHCN', 'Tổ Toán'], ['Tổ Toán', undefined], ['Tổ Toán', undefined]]);
  });
  test('người được danh sách độ phủ xếp vào BGH (chức danh BGH liên cấp ở dòng Tổ Toán; hai dòng Tổ Toán + BGH): phiếu GIỮ tổ ghi trên phiếu, không vào phạm vi Tổ Toán', () => {
    const vp = [101703, 'Phạm Kiêm Nhiệm', 'THCS', 'Tổ Toán THCS', 'Phó Tổng hiệu trưởng', em('pho.tong')];
    const dual = order => [[101704, 'Lê Hai Vai', 'THCS', 'Tổ Toán THCS', 'Giáo viên Toán', em('hai.vai')],
      [101704, 'Lê Hai Vai', 'THCS', 'Ban Giám hiệu THCS', 'Phó Hiệu trưởng', em('hai.vai')]][order === 'bgh-last' ? 'slice' : 'reverse']();
    const rows = [
      thcsRow(0, { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', tm: 101703, tg: 'Ban Giám Hiệu', teachCol: 'toan', tn: 'Phạm Kiêm Nhiệm' }),
      thcsRow(1, { oe: em('pho.tong'), om: 101703, og: 'Tổ KHCN', obsCol: 'toan', on: 'Phạm Kiêm Nhiệm', tm: 100081, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Đỗ Thị Ánh' }),
      thcsRow(2, { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', tm: 101704, tg: 'Ban Giám Hiệu', teachCol: 'toan', tn: 'Lê Hai Vai' }),
    ];
    const S = scenario({ thcsStaff: [...THCS_STAFF_ROWS, vp, ...dual('bgh-last')], thcsRows: rows });
    const recs = S.recsOf('L_thcs').sort((a, b) => (a.ts < b.ts ? -1 : 1));
    assert.deepEqual(recs.map(r => [r.tg, r.og, 'tgf' in r || 'ogf' in r]), [['Ban Giám Hiệu', 'Tổ Toán', false], ['Tổ Toán', 'Tổ KHCN', false], ['Ban Giám Hiệu', 'Tổ Toán', false]]);
    const L = S.scope('L_thcs').doc;
    for (const name of ['Phạm Kiêm Nhiệm', 'Lê Hai Vai']) {
      assert.ok(L.bgh.some(x => x.name === name) && !L.staff.some(x => x.name === name), `${name}: thuộc BGH trong danh sách độ phủ`);
      assert.ok(!S.recsOf('T_thcs_to-toan').some(r => r.tn === name), `${name}: tổ trưởng Toán không thấy`);
    }
    // dòng Tổ Toán là dòng đại diện (đứng sau) → GV Tổ Toán ở độ phủ → phiếu cũng theo Tổ Toán
    const S2 = scenario({ thcsStaff: [...THCS_STAFF_ROWS, ...dual('toan-last')], thcsRows: [rows[2]] });
    assert.equal(S2.scope('L_thcs').doc.staff.find(x => x.name === 'Lê Hai Vai').group, 'Tổ Toán');
    assert.deepEqual(S2.recsOf('L_thcs').map(r => [r.tg, r.tgf]), [['Tổ Toán', 'Ban Giám Hiệu']]);
    // vừa ở BGH (dòng KHÔNG mã) vừa có dòng độ phủ Tổ Toán (có mã) – cùng email → có tên ở cả hai danh sách → phiếu theo dòng độ
    // phủ (Tổ Toán): tổ trưởng Toán thấy các tiết đó, không báo nhầm “chưa được dự”
    for (const bghRow of [[null, 'Lê Hai Vai', 'THCS', 'Ban Giám hiệu THCS', 'Phó Hiệu trưởng', em('hai.vai')], [null, 'Lê Hai Vai', 'THCS', 'Tổ Toán THCS', 'Phó Tổng hiệu trưởng', em('hai.vai')]]) {
      const lesson = thcsRow(3, { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', tm: 101704, tg: 'Tổ Ngữ văn', teachCol: 'toan', tn: 'Lê Hai Vai' });
      const S3 = scenario({ thcsStaff: [...THCS_STAFF_ROWS, bghRow, [101704, 'Lê Hai Vai', 'THCS', 'Tổ Toán THCS', 'Giáo viên Toán', em('hai.vai')]], thcsRows: [lesson] });
      const L3 = S3.scope('L_thcs').doc;
      assert.ok(L3.bgh.some(x => x.name === 'Lê Hai Vai') && L3.staff.some(x => x.name === 'Lê Hai Vai' && x.group === 'Tổ Toán'), 'có tên ở cả hai danh sách');
      assert.deepEqual(S3.recsOf('L_thcs').map(r => [r.tg, r.tgf]), [['Tổ Toán', 'Tổ Ngữ văn']]);
      assert.equal(S3.recsOf('T_thcs_to-toan').length, 1, 'tổ trưởng Toán thấy tiết');
    }
  });
  test('người chỉ đi dự, không có tổ hợp lệ trong DS (Tổ/Bộ phận trống): tổ = tổ người dự ghi nhiều nhất – ở độ phủ, “Của tôi” và trên phiếu', () => {
    const thcsStaff = [...THCS_STAFF_ROWS, [101702, 'Đặng Không Tổ', 'THCS', '', 'Giáo viên', em('gv.khongto')]];
    const obs = (i, og) => thcsRow(i, { oe: em('gv.khongto'), om: 101702, og, obsCol: 'toan', on: 'Đặng Không Tổ', tm: 100081, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Đỗ Thị Ánh' });
    const S = scenario({ thcsStaff, thcsRows: [obs(0, 'Tổ Ngữ văn'), obs(1, 'Tổ Toán'), obs(2, 'Tổ Toán')] });
    assert.equal(S.scope('L_thcs').doc.staff.find(x => x.name === 'Đặng Không Tổ').group, 'Tổ Toán');
    assert.deepEqual(S.pScope('gv.khongto').doc.tos, { thcs: ['Tổ Toán'] });
    assert.deepEqual(S.recsOf('L_thcs').sort((a, b) => (a.ts < b.ts ? -1 : 1)).map(r => r.og), ['Tổ Ngữ văn', 'Tổ Toán', 'Tổ Toán'], 'không có tổ trong DS → giữ tổ ghi trên phiếu');
  });
  test('GV không email (độ phủ theo tổ trong DS): tiết được dự cũng tính cho tổ trong DS', () => {
    const recs = [0, 1].map(i => tihRow(i, { oe: em('totruong1'), om: 100130, og: 'Tổ 1', obsCol: 'to1', on: 'Nguyễn Thị Một', tm: 100777, tg: 'Tổ 1', teachCol: 'to1', tn: 'Bùi Không Email' }));
    const S = scenario({ tihRows: recs });
    assert.equal(S.scope('L_tih').doc.staff.find(x => x.name === 'Bùi Không Email').group, 'Tổ 2');
    assert.deepEqual(S.recsOf('L_tih').map(r => r.tg), ['Tổ 2', 'Tổ 2']);
    assert.deepEqual(S.recsOf('T_tih_to-1'), [], 'tổ trưởng Tổ 1 không thấy tiết của GV Tổ 2');
  });
  test('GV đã nghỉ: phiếu cũ tính cho tổ của họ trong DS; dạy ở cấp không có tên trong DS → giữ tổ ghi trên phiếu', () => {
    const S = scenario({
      status: { thcs: { 'Lê Phương Địa': 'Đã nghỉ việc' } },
      thcsRows: [thcsRow(0, { oe: em('gv.su'), om: 101601, og: 'Tổ KHXH', obsCol: 'khxh', on: 'Trần Thị Sử', tm: 101602, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Lê Phương Địa' })],
      // GV THCS (ghép theo mã + họ tên) có tiết được dự ghi trên biểu mẫu Tiểu học
      tihRows: [tihRow(0, { oe: em('totruong1'), om: 100130, og: 'Tổ 1', obsCol: 'to1', on: 'Nguyễn Thị Một', tm: 100081, tg: 'Tổ 1', teachCol: 'to1', tn: 'Đỗ Thị Ánh' })],
    });
    assert.deepEqual(S.recsOf('L_thcs').map(r => r.tg), ['Tổ KHXH']);
    assert.deepEqual(S.scope('L_thcs').doc.staffOff, { 'Tổ Toán': 1, 'Tổ KHXH': 1 });
    const [t] = S.recsOf('L_tih');
    assert.ok(t.tp, 'đã ghép GV dạy');
    assert.equal(t.tg, 'Tổ 1');
  });
  test('Liên cấp: tổ theo dòng DS của chính cấp phiếu (dòng ở Sheet cấp khác không tính)', () => {
    // DS THCS ghi Mai Thị Liên (Liên cấp) ở Tổ KHCN, DS Tiểu học ở Tổ Thể thao
    const thcsStaff = THCS_STAFF_ROWS.map(r => (r[1] === 'Mai Thị Liên' ? [r[0], r[1], r[2], 'Tổ KHCN THCS', r[4], r[5]] : r));
    const S = scenario({
      thcsStaff,
      // phiếu Tiểu học ghi đúng tổ của dòng DS THCS (KHCN) – vẫn tính theo dòng DS Tiểu học
      tihRows: [tihRow(0, { oe: em('totruong1'), om: 100130, og: 'Tổ 1', obsCol: 'to1', on: 'Nguyễn Thị Một', tm: null, tg: 'Tổ KHCN', teachCol: 'to1', tn: 'Mai Thị Liên' })],
      thcsRows: [thcsRow(0, { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', tm: 100084, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Mai Thị Liên' })],
    });
    assert.deepEqual(S.recsOf('L_tih').map(r => r.tg), ['Tổ Thể thao']);
    assert.deepEqual(S.recsOf('T_tih_to-khcn'), [], 'tổ trưởng KHCN Tiểu học không thấy tiết này');
    assert.equal(S.scope('L_tih').doc.staff.find(x => x.name === 'Mai Thị Liên').group, 'Tổ Thể thao');
    assert.deepEqual(S.recsOf('L_thcs').map(r => r.tg), ['Tổ KHCN']);
    assert.deepEqual(S.pScope('lien.cap').doc.tos, { tih: ['Tổ Thể thao'], thcs: ['Tổ KHCN'] });
  });
  test('một người HAI email (DS Tiểu học: hann@, DS THCS: hanh@): tổ trong phạm vi cá nhân của CẢ HAI tài khoản = tổ trên phiếu', () => {
    const row = i => tihRow(i, { oe: em('pho.tih'), om: 100191, og: 'Ban Giám hiệu', obsCol: 'bgh', on: 'Trần Thị Phó', tm: 101392, tg: 'Tổ 1', teachCol: 'to1', tn: 'Nguyễn Hai Mail' });
    const S = scenario({ tihRows: [row(0), row(1)] });
    assert.deepEqual(S.recsOf('L_tih').map(r => r.tg), ['Tổ Năng khiếu', 'Tổ Năng khiếu']);
    assert.deepEqual(S.pScope('hann').doc.tos, { tih: ['Tổ Năng khiếu'] });
    assert.deepEqual(S.pScope('hanh').doc.tos, { tih: ['Tổ Năng khiếu'], thcs: ['Tổ Năng khiếu'] }, 'tài khoản THCS cũng so với TB Tổ Năng khiếu (Tiểu học)');
    assert.ok(S.pRecs('hanh').every(r => r.tg === 'Tổ Năng khiếu'));
  });
  test('GV chuyển lên THPT: tiết cũ ở THCS, số “chuyển cấp” và tổ trong phạm vi cá nhân đều theo tổ ở DS THCS', () => {
    const anh = i => thcsRow(i, { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', tm: 100081, tg: 'Tổ KHCN', teachCol: 'khcn', tn: 'Đỗ Thị Ánh' });
    const S = scenario({
      thpt: true, thptStaff: [[100081, 'Đỗ Thị Ánh', 'THPT', 'Tổ Toán THPT', 'Giáo viên Toán', em('gv.anh')]],
      status: { thcs: { 'Đỗ Thị Ánh': 'Chuyển lên cấp THPT' } },
      thcsRows: [anh(0), anh(1)],
    });
    assert.deepEqual(S.recsOf('L_thcs').map(r => r.tg), ['Tổ Toán', 'Tổ Toán']);
    assert.deepEqual(S.scope('L_thcs').doc.staffMoved, { 'Tổ Toán': 1 });
    assert.deepEqual(S.pScope('gv.anh').doc.tos, { thcs: ['Tổ Toán'], thpt: ['Tổ Toán'] });
    assert.ok(S.pRecs('gv.anh').every(r => r.tg === 'Tổ Toán'));
  });
  test('dòng DS THCS KHÔNG email của người có email ở DS Tiểu học: tiết THCS, độ phủ THCS và tổ cá nhân THCS cùng theo dòng THCS', () => {
    const thcsStaff = [...THCS_STAFF_ROWS, [100131, 'Phạm Văn Hai', 'THCS', 'Tổ Thể thao', 'Giáo viên Thể dục', '']];
    const S = scenario({
      thcsStaff,
      thcsRows: [thcsRow(0, { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', tm: 100131, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Phạm Văn Hai' })],
    });
    assert.deepEqual(S.recsOf('L_thcs').map(r => r.tg), ['Tổ Thể thao']);
    assert.equal(S.scope('L_thcs').doc.staff.find(x => x.name === 'Phạm Văn Hai').group, 'Tổ Thể thao');
    assert.deepEqual(S.pScope('gv.hai').doc.tos.thcs, ['Tổ Thể thao']);
  });
  test('GV đã nghỉ nhưng còn quyền “Giáo viên” (tab Phân quyền): tổ cá nhân = tổ trên phiếu = tổ trong DS', () => {
    const S = scenario({
      status: { thcs: { 'Lê Phương Địa': 'Đã nghỉ việc' } },
      roles: [[em('gv.dia'), 'Giáo viên', 'THCS', '', '']],
      thcsRows: [thcsRow(0, { oe: em('gv.su'), om: 101601, og: 'Tổ KHXH', obsCol: 'khxh', on: 'Trần Thị Sử', tm: 101602, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Lê Phương Địa' })],
    });
    assert.deepEqual(S.recsOf('L_thcs').map(r => r.tg), ['Tổ KHXH']);
    assert.deepEqual(S.scope('L_thcs').doc.staffOff, { 'Tổ Toán': 1, 'Tổ KHXH': 1 });
    assert.deepEqual(S.pScope('gv.dia').doc.tos, { thcs: ['Tổ KHXH'] });
  });
  test('GV không email có HAI dòng DS (Tổ 2, Tổ 1), phiếu ghi tổ khác: độ phủ và tiết được dự cùng một tổ', () => {
    const tihStaff = [...TIH_STAFF_ROWS, [100777, 'Bùi Không Email', 'Tiểu học', 'Tổ 1', 'GVCN 2A2', '']];
    const recs = [0, 1].map(i => tihRow(i, { oe: em('totruong1'), om: 100130, og: 'Tổ 1', obsCol: 'to1', on: 'Nguyễn Thị Một', tm: 100777, tg: 'Tổ 3', teachCol: 'to1', tn: 'Bùi Không Email' }));
    const S = scenario({ tihStaff, tihRows: recs });
    const tg = S.recsOf('L_tih').map(r => r.tg);
    assert.deepEqual(tg, ['Tổ 2', 'Tổ 2'], 'nhiều tổ, phiếu không ghi tổ nào trong số đó → tổ đầu tiên');
    assert.equal(S.scope('L_tih').doc.staff.find(x => x.name === 'Bùi Không Email').group, 'Tổ 2', 'độ phủ cùng tổ với tiết được dự');
    assert.ok(!S.scope('T_tih_to-1').doc.staff.some(x => x.name === 'Bùi Không Email'));
  });
  test('GV không email ĐÃ NGHỈ có HAI dòng DS (Tổ 2, Tổ 1), phiếu cũ ghi tổ khác: số “đã nghỉ” theo tổ cùng tổ với các tiết cũ', () => {
    const tihStaff = [...TIH_STAFF_ROWS, [100777, 'Bùi Không Email', 'Tiểu học', 'Tổ 1', 'GVCN 2A2', '']];
    const recs = [0, 1].map(i => tihRow(i, { oe: em('totruong1'), om: 100130, og: 'Tổ 1', obsCol: 'to1', on: 'Nguyễn Thị Một', tm: 100777, tg: 'Tổ 3', teachCol: 'to1', tn: 'Bùi Không Email' }));
    const S = scenario({ tihStaff, tihRows: recs, status: { tih: { 'Bùi Không Email': 'Đã nghỉ việc' } } });
    assert.deepEqual(S.recsOf('L_tih').map(r => r.tg), ['Tổ 2', 'Tổ 2']);
    assert.deepEqual(S.scope('L_tih').doc.staffOff, { 'Tổ 2': 1 });
  });
  test('DS ghi Tổ/Bộ phận “BGH liên cấp” → thuộc Ban Giám Hiệu (không phải tổ “BGH”): tổ người dự trên phiếu giữ nguyên', () => {
    const tihStaff = [...TIH_STAFF_ROWS, [101133, 'Chuyên Viên Một', 'Nhân Sự', 'BGH liên cấp', 'CV Nhân sự', em('cv.mot')]];
    const obs = (i, og) => tihRow(i, { oe: em('cv.mot'), om: 101133, og, obsCol: 'bgh', on: 'Chuyên Viên Một', tm: 100131, tg: 'Tổ 1', teachCol: 'to1', tn: 'Phạm Văn Hai' });
    const S = scenario({ tihStaff, tihRows: [obs(0, 'Tổ 1'), obs(1, ''), obs(2, 'BGH liên cấp')] });
    assert.equal(S.levels.tih.staffRows.find(r => r.name === 'Chuyên Viên Một').to, TO_BGH);
    assert.ok(S.scope('L_tih').doc.bgh.some(b => b.name === 'Chuyên Viên Một'));
    const recs = S.recsOf('L_tih').sort((a, b) => (a.ts < b.ts ? -1 : 1));
    assert.deepEqual(recs.map(r => r.og), ['Tổ 1', TO_OTHER, TO_BGH]);
    assert.deepEqual(recs.map(r => hydrate(r, S.tih.crit).isBGH), [false, false, true]);
    assert.deepEqual(S.res.stats.match.tih.dsTo, { tg: 0, og: 0 });
  });
  test('phiếu GỬI HỘ (email người gửi ≠ người được ghi ở ô người dự): tổ người dự theo người được ghi, không theo người gửi', () => {
    const teach = { tm: 100081, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Đỗ Thị Ánh' };
    const S = scenario({
      thcsRows: [
        // 0, 1: trợ lý (DS “Văn phòng”) gửi hộ Nguyễn Thị Toán (mã + họ tên khớp) – tổ ghi đúng / ghi nhầm
        thcsRow(0, { oe: em('troly'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', ...teach }),
        thcsRow(1, { oe: em('troly'), om: 101608, og: 'Tổ KHCN', obsCol: 'toan', on: 'Nguyễn Thị Toán', ...teach }),
        // 2: gửi hộ người chưa ghép được → giữ tổ ghi trên phiếu
        thcsRow(2, { oe: em('troly'), om: 109998, og: 'Tổ Ngữ văn', obsCol: 'van', on: 'Người Lạ Mặt', ...teach }),
        // 3: trợ lý tự đi dự, ghi nhầm tổ → tổ của trợ lý trong DS
        thcsRow(3, { oe: em('troly'), om: 101700, og: 'Tổ Toán', obsCol: 'bgh', on: 'Lê Trợ Lý', ...teach }),
      ],
    });
    const recs = S.recsOf('L_thcs').sort((a, b) => (a.ts < b.ts ? -1 : 1));
    assert.deepEqual(recs.map(r => r.og), ['Tổ Toán', 'Tổ Toán', 'Tổ Ngữ văn', 'Văn phòng']);
    assert.deepEqual(S.res.stats.match.thcs.dsTo, { tg: 0, og: 2 });
    assert.deepEqual(S.pRecs('totruong.toan').map(r => [r.rel, r.og]), [['o', 'Tổ Toán'], ['o', 'Tổ Toán']], 'người được ghi vẫn thấy phiếu mình đi dự');
  });
  test('ghép GV dạy theo họ tên dù MÃ trên phiếu gõ sai (mã lạ / mã GV khác / mã của chính người dự): tổ theo người đã ghép – tiết, độ phủ, phạm vi tổ trưởng và “Của tôi” cùng một tổ', () => {
    const obs = { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán' };
    const S = scenario({
      roles: [[em('gv.su'), 'Tổ trưởng', 'THCS', 'Tổ KHXH']],
      thcsRows: [
        thcsRow(0, { ...obs, tm: 109999, tg: 'Tổ Ngữ văn', teachCol: 'van', tn: 'Đỗ Thị Ánh' }),        // mã lạ
        thcsRow(1, { ...obs, tm: 101608, tg: 'Tổ Ngữ văn', teachCol: 'van', tn: 'Nguyễn Thị Khối' }),   // người dự gõ mã của chính mình
        thcsRow(2, { ...obs, tm: 100082, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Nguyễn Thị Khối' }),     // mã của GV khác
        thcsRow(3, { ...obs, tm: null, tg: 'Tổ Ngữ văn', teachCol: 'van', tn: 'Nguyễn Thị Khối' }),     // không ghi mã
      ],
    });
    const recs = S.recsOf('L_thcs').sort((a, b) => (a.ts < b.ts ? -1 : 1));
    assert.ok(recs.every(r => r.tp), 'ghép theo họ tên như trước');
    assert.deepEqual(recs.map(r => r.tg), ['Tổ Toán', 'Tổ KHXH', 'Tổ KHXH', 'Tổ KHXH']);
    assert.deepEqual(S.res.stats.match.thcs.dsTo, { tg: 4, og: 0 });
    const ids = id => S.recsOf(id).map(r => r.id).sort();
    assert.deepEqual(ids('T_thcs_to-toan'), [recs[0].id]);
    assert.deepEqual(ids('T_thcs_to-khxh'), recs.slice(1).map(r => r.id).sort());
    assert.deepEqual(ids('T_thcs_to-ngu-van'), []);
    // “GV được dự” như dashboard: GV trong danh sách độ phủ của tổ có ít nhất một phiếu (tp) trong CÙNG phạm vi
    const covered = (id, name) => { const st = S.scope(id).doc.staff.find(x => x.name === name); return !!st && S.recsOf(id).some(r => r.tp === st.k); };
    assert.ok(covered('T_thcs_to-toan', 'Đỗ Thị Ánh') && covered('T_thcs_to-khxh', 'Nguyễn Thị Khối'), 'tổ trưởng thấy GV đã được dự');
    assert.deepEqual(['Đỗ Thị Ánh', 'Nguyễn Thị Khối'].map(n => S.scope('L_thcs').doc.staff.find(x => x.name === n).group), ['Tổ Toán', 'Tổ KHXH']);
    assert.deepEqual(S.pScope('khoi').doc.tos, { thcs: ['Tổ KHXH'] });
    assert.ok(S.pRecs('khoi').every(r => r.tg === 'Tổ KHXH'));
  });
  test('dòng DS ghi CẤP KHÁC (vd. “THPT” trong Sheet THCS) không phải tổ THCS của người đó → tiết THCS giữ tổ ghi trên phiếu', () => {
    const S = scenario({
      roles: [[em('gv.su'), 'Tổ trưởng', 'THCS', 'Tổ KHXH']],
      thcsRows: [thcsRow(0, { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', tm: 100348, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Trịnh Cấp Ba' })],
    });
    const [r] = S.recsOf('L_thcs');
    assert.ok(r.tp);
    assert.equal(r.tg, 'Tổ Toán');
    assert.ok(S.recsOf('T_thcs_to-toan').some(x => x.id === r.id) && !S.recsOf('T_thcs_to-khxh').some(x => x.id === r.id));
    assert.ok(!S.scope('L_thcs').doc.staff.some(x => x.name === 'Trịnh Cấp Ba'), 'không trong độ phủ THCS (như trước)');
    assert.deepEqual(S.pScope('capba').doc.tos.thcs, ['Tổ Toán']);
  });
  test('người ĐÃ NGHỈ có hai dòng DS (dòng cũ “Tổ Xã hội”, dòng mới ghi nghỉ việc) → đếm một lần, theo tổ của dòng có email', () => {
    // Chỉ dòng mới (có email) ghi “Nghỉ việc…” ở Thâm niên; dòng cũ trống → cũng không còn tính (quyết định theo người).
    const thcsStaff = THCS_STAFF_ROWS.map(r => (r[1] === 'Trần Hai Dòng' && r[5] ? [...r.slice(0, 6), 'Nghỉ việc từ 1/11/2026'] : r));
    const S = scenario({ thcsStaff });
    const L = S.scope('L_thcs').doc;
    assert.ok(!L.staff.some(x => x.name === 'Trần Hai Dòng'), 'không còn trong độ phủ (kể cả dòng cũ)');
    assert.deepEqual(L.staffOff, { 'Tổ Toán': 1, 'Tổ Ngữ văn': 1 }, 'tổ của dòng có email (Ngữ văn), không theo dòng DS cũ (KHXH)');
    assert.deepEqual(S.scope('T_thcs_to-ngu-van').doc.staffOff, { 'Tổ Ngữ văn': 1 });
    assert.ok(!('staffOff' in (S.scope('T_thcs_to-khxh')?.doc || {})));
    assert.equal(S.acc('haidong'), undefined, 'không còn quyền tự động');
    assert.ok(S.recsOf('L_thcs').some(r => r.tn === 'Trần Hai Dòng'), 'phiếu cũ vẫn giữ trong thống kê');
  });
  test('dòng cũ (không email) còn ghi chú nghỉ sinh năm trước KHÔNG làm mất quyền / độ phủ của người đang làm', () => {
    const tihStaff = [...TIH_STAFF_ROWS, [100191, 'Trần Thị Phó', 'Tiểu học', 'Tổ 1', 'GVCN 1A3', '', '', 'Nghỉ sinh năm học 2023-2024']];
    const S = scenario({ tihStaff });
    assert.ok(S.acc('pho.tih').scopes.includes('L_tih'), 'Phó HT vẫn là BGH Tiểu học');
    assert.ok(S.scope('L_tih').doc.bgh.some(b => b.name === 'Trần Thị Phó'));
    assert.ok(!S.scope('L_tih').doc.bghOff.some(b => b.name === 'Trần Thị Phó'));
    const thcsStaff = THCS_STAFF_ROWS.map(r => (r[1] === 'Trần Hai Dòng' && !r[5] ? [...r.slice(0, 6), 'Nghỉ sinh năm học 2023-2024'] : r));
    const S2 = scenario({ thcsStaff });
    assert.ok(S2.acc('haidong'), 'vẫn có quyền');
    assert.equal(S2.scope('L_thcs').doc.staff.find(x => x.name === 'Trần Hai Dòng')?.group, 'Tổ Ngữ văn');
    assert.deepEqual(S2.scope('L_thcs').doc.staffOff, { 'Tổ Toán': 1 });
  });
  test('người đã nghỉ chưa có phiếu: “không tính” vào tổ của dòng có email (như lúc còn tính), không theo dòng cũ đứng trước', () => {
    const one = [thcsRow(0, { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', tm: 100081, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Đỗ Thị Ánh' })];
    assert.equal(scenario({ thcsRows: one }).scope('L_thcs').doc.staff.find(x => x.name === 'Trần Hai Dòng').group, 'Tổ Ngữ văn');
    const thcsStaff = THCS_STAFF_ROWS.map(r => (r[1] === 'Trần Hai Dòng' && r[5] ? [...r.slice(0, 6), 'Nghỉ việc từ 1/11/2026'] : r));
    const S = scenario({ thcsRows: one, thcsStaff });
    assert.deepEqual(S.scope('L_thcs').doc.staffOff, { 'Tổ Toán': 1, 'Tổ Ngữ văn': 1 });
    assert.deepEqual(S.scope('T_thcs_to-ngu-van').doc.staffOff, { 'Tổ Ngữ văn': 1 });
    assert.ok(!('staffOff' in (S.scope('T_thcs_to-khxh')?.doc || {})));
  });
  test('GV không email đã nghỉ: “không tính” vào tổ trong DS (như lúc còn tính), không theo tổ ghi trên phiếu', () => {
    const recs = [0, 1, 2].map(i => tihRow(i, { oe: em('totruong1'), om: 100130, og: 'Tổ 1', obsCol: 'to1', on: 'Nguyễn Thị Một', tm: 100777, tg: 'Tổ 1', teachCol: 'to1', tn: 'Bùi Không Email' }));
    assert.equal(scenario({ tihRows: recs }).scope('L_tih').doc.staff.find(x => x.name === 'Bùi Không Email').group, 'Tổ 2');
    const tihStaff = TIH_STAFF_ROWS.map(r => (r[1] === 'Bùi Không Email' ? [...r.slice(0, 6), 'Nghỉ việc từ 1/12/2026'] : r));
    const S = scenario({ tihRows: recs, tihStaff });
    assert.deepEqual(S.scope('L_tih').doc.staffOff, { 'Tổ 2': 1 });
    assert.ok(!('staffOff' in S.scope('T_tih_to-1').doc));
  });
});

describe('Chuyển cấp (cột “Tình trạng làm việc” ghi “Chuyển lên cấp THPT”…)', () => {
  // Đỗ Thị Ánh (GV Toán THCS, có phiếu được dự ở THCS) chuyển lên THPT.
  const ANH_THPT = [100081, 'Đỗ Thị Ánh', 'THPT', 'Tổ Toán THPT', 'Giáo viên Toán', em('gv.anh')];
  const OTHER_THPT = [300001, 'Trần Văn Ba Mươi', 'THPT', 'Tổ Toán THPT', 'Giáo viên Toán', em('gv.thpt1')];
  const moved = (st, thptStaff, extra = {}) => scenario({ thpt: !!thptStaff, thptStaff, status: { thcs: { 'Đỗ Thị Ánh': st } }, ...extra });
  const movedWarn = S => S.res.warnings.filter(w => /ghi chuyển cấp nhưng chưa có tên/.test(w));

  test('có tên ở DS THPT: không tính ở THCS (đếm riêng “chuyển cấp”, đúng tổ), tính ở THPT, vẫn có quyền; phiếu cũ giữ nguyên', () => {
    const S = moved('Chuyển lên cấp THPT', [ANH_THPT, OTHER_THPT]);
    const L = S.scope('L_thcs').doc;
    assert.ok(!L.staff.some(x => x.name === 'Đỗ Thị Ánh'));
    assert.deepEqual([L.staffOff, L.staffMoved], [{ 'Tổ Toán': 1 }, { 'Tổ Toán': 1 }], 'đã nghỉ (Đinh Đã Nghỉ) và chuyển cấp đếm riêng');
    assert.deepEqual(S.scope('T_thcs_to-toan').doc.staffMoved, { 'Tổ Toán': 1 });
    assert.ok(!('staffMoved' in S.scope('T_thcs_to-ngu-van').doc));
    assert.ok(S.scope('L_thpt').doc.staff.some(x => x.name === 'Đỗ Thị Ánh' && x.group === 'Tổ Toán'));
    const a = S.acc('gv.anh');
    assert.ok(a?.roles.person, 'vẫn có quyền (theo dòng DS THPT)');
    assert.deepEqual(a.roles.person.caps, ['thcs', 'thpt'], 'thấy cả phiếu cũ ở THCS');
    assert.ok(S.pRecs('gv.anh').some(r => r.cap === 'thcs' && r.rel === 't'));
    assert.ok(S.recsOf('L_thcs').some(r => r.tn === 'Đỗ Thị Ánh'), 'phiếu cũ vẫn trong thống kê THCS');
    assert.deepEqual(movedWarn(S), []);
  });
  test('chưa có tên ở DS THPT → không tính ở đâu, không còn quyền tự động, có cảnh báo nêu cấp mới', () => {
    const S = moved('Chuyển lên cấp THPT', [OTHER_THPT]);
    assert.deepEqual(S.scope('L_thcs').doc.staffMoved, { 'Tổ Toán': 1 });
    assert.equal(S.acc('gv.anh'), undefined);
    const w = movedWarn(S);
    assert.equal(w.length, 1);
    assert.ok(w[0].startsWith('DS Nhân sự THCS: 1 nhân sự') && w[0].includes('Đỗ Thị Ánh – mã 100081 → THPT'), w[0]);
  });
  test('không ghi cấp đích (“Chuyển cấp”): có dòng đang làm ở cấp khác → không cảnh báo; không có → cảnh báo', () => {
    assert.deepEqual(movedWarn(moved('Đã chuyển cấp', [ANH_THPT, OTHER_THPT])), []);
    const w = movedWarn(moved('Đã chuyển cấp', [OTHER_THPT]));
    assert.ok(w.length === 1 && w[0].includes('Đỗ Thị Ánh – mã 100081 → chưa ghi cấp mới'), w.join('\n'));
  });
  test('DS của cấp mới chưa đọc được (cấp chưa kết nối) → không kết luận, không cảnh báo', () => {
    const S = moved('Chuyển lên cấp THPT', null);
    assert.deepEqual(S.scope('L_thcs').doc.staffMoved, { 'Tổ Toán': 1 });
    assert.deepEqual(movedWarn(S), []);
  });
  test('chuyển TỚI cấp của Sheet (“Chuyển cấp THCS” trong Sheet THCS) → vẫn tính như đang làm', () => {
    const S = moved('Chuyển cấp THCS', null);
    assert.ok(S.scope('L_thcs').doc.staff.some(x => x.name === 'Đỗ Thị Ánh'));
    assert.ok(!('staffMoved' in S.scope('L_thcs').doc));
    assert.ok(S.acc('gv.anh')?.roles.person);
  });
  test('một người nhiều dòng (dòng tổ cũ không email, không ghi / ghi “Đang làm việc”): cảnh báo theo cả người, đúng cấp đích', () => {
    const OLD_ROW = [100081, 'Đỗ Thị Ánh', 'THCS', 'Tổ Ngữ văn THCS', 'Giáo viên', ''];
    for (const oldSt of ['', 'Đang làm việc']) {
      for (const order of ['email trước', 'dòng cũ trước']) {
        const thcsStaff = order === 'email trước' ? [...THCS_STAFF_ROWS, OLD_ROW] : [OLD_ROW, ...THCS_STAFF_ROWS];
        const sts = order === 'email trước' ? ['Chuyển lên cấp THPT', oldSt] : [oldSt, 'Chuyển lên cấp THPT'];
        const run = thptStaff => scenario({ thcsStaff, thpt: !!thptStaff, thptStaff, status: { thcs: { 'Đỗ Thị Ánh': sts } } });
        const tag = `${order}, dòng cũ “${oldSt}”`;
        // THPT chưa kết nối → không kết luận (như người một dòng)
        const S0 = run(null);
        assert.ok(!S0.scope('L_thcs').doc.staff.some(x => x.name === 'Đỗ Thị Ánh'), tag);
        assert.deepEqual(movedWarn(S0), [], tag);
        // THPT có DS nhưng chưa có tên → một mục, ghi đúng cấp đích
        const w = movedWarn(run([OTHER_THPT]));
        assert.equal(w.length, 1, tag);
        assert.ok(w[0].includes('(Đỗ Thị Ánh – mã 100081 → THPT)'), `${tag}: ${w[0]}`);
        // có tên ở DS THPT → không cảnh báo, có quyền
        const S2 = run([ANH_THPT, OTHER_THPT]);
        assert.deepEqual(movedWarn(S2), [], tag);
        assert.ok(S2.acc('gv.anh')?.roles.person, tag);
      }
    }
  });
  test('BGH chuyển cấp: không còn trong danh sách BGH cấp cũ (nhãn “chuyển cấp”), mất quyền BGH / tổ trưởng của cấp cũ', () => {
    const S = scenario({ status: { thcs: { 'Nguyễn Thị Kiều': 'Chuyển sang THPT' } } });
    const L = S.scope('L_thcs').doc;
    assert.ok(!L.bgh.some(b => b.name === 'Nguyễn Thị Kiều'));
    assert.deepEqual(L.bghOff.map(b => [b.name, b.moved === true, typeof b.k]), [['Nguyễn Thị Kiều', true, 'string']]);
    assert.equal(S.acc('tv.bgh'), undefined, 'THPT chưa kết nối, không còn dòng đang làm → không còn quyền');
  });
});

/* =====================================================================
 * Hồi quy – các phát hiện của vòng rà soát bảo mật / tích hợp (mỗi phát hiện về quyền truy cập có ít nhất một kiểm thử)
 * ===================================================================== */
describe('Hồi quy – họ tên GV dạy TRÙNG họ tên người dự (điền nhầm một ô)', () => {
  const one = { oe: em('totruong1'), om: 100130, og: 'Tổ 1', obsCol: 'to1', on: 'Nguyễn Thị Một' };
  const S = scenario({
    tihRows: [
      // 0: người dự Một (email + mã) chép tên mình vào ô GV dạy; mã GV dạy = Phạm Văn Hai → GV dạy = Hai, người dự = Một
      tihRow(0, { ...one, tm: 100131, tg: 'Tổ 1', teachCol: 'to1', tn: 'Nguyễn Thị Một' }),
      // 1: người dự (email pho.tih) chép tên GV dạy vào ô người dự; mã GV dạy = Hai → GV dạy = Hai, người dự = Phó HT
      tihRow(1, { oe: em('pho.tih'), om: 100191, og: 'Ban Giám hiệu', obsCol: 'bgh', on: 'Phạm Văn Hai', tm: 100131, tg: 'Tổ 1', teachCol: 'to1', tn: 'Phạm Văn Hai' }),
      // 2: như 0 nhưng không có mã GV dạy → không biết ai dạy (không đoán), người dự = Một
      tihRow(2, { ...one, tm: null, tg: 'Tổ 1', teachCol: 'to1', tn: 'Nguyễn Thị Một' }),
      // 3: mã GV dạy = Lý Văn Sáu (cùng tổ với tổ GV dạy trên phiếu) → Sáu; Hai (tên bị chép) không nhận gì
      tihRow(3, { ...one, on: 'Phạm Văn Hai', tm: 100136, tg: 'Tổ 1', teachCol: 'to1', tn: 'Phạm Văn Hai' }),
      // 4: mã GV dạy thuộc người tổ khác (Hoàng Văn Bốn – Tổ Tiếng Anh) mà tổ GV dạy trên phiếu là Tổ 1 → không ghép GV dạy
      tihRow(4, { ...one, tm: 100133, tg: 'Tổ 1', teachCol: 'to1', tn: 'Nguyễn Thị Một' }),
    ],
  });
  const ids = S.tih.records.map(r => r.id); // đã sắp theo thời gian gửi = thứ tự dòng
  test('không bao giờ gán “to” (vừa dạy vừa dự) chỉ vì một họ tên bị chép sang ô kia', () => {
    for (const p of S.res.people) for (const r of S.recsOf(`P_${p.key}`)) assert.notEqual(r.rel, 'to', `${p.email}: ${r.tn}`);
  });
  test('GV dạy theo mã GV dạy, người dự theo email/mã người dự', () => {
    assert.deepEqual(S.relOf('gv.hai'), [`t:${ids[0]}`, `t:${ids[1]}`].sort());
    assert.deepEqual(S.relOf('totruong1'), [`o:${ids[0]}`, `o:${ids[2]}`, `o:${ids[3]}`, `o:${ids[4]}`].sort());
    assert.deepEqual(S.relOf('pho.tih'), [`o:${ids[1]}`]);
    assert.deepEqual(S.relOf('gv.sau'), [`t:${ids[3]}`]);
    assert.deepEqual(S.relOf('gv.bon'), [], 'mã của người tổ khác (không khớp tổ GV dạy) → không đưa phiếu cho người đó');
    assert.equal(S.res.stats.match.tih.taughtHow['shared-name'], 2);
  });
  test('người đi dự ở dữ liệu cấp (op) và danh sách “GV chưa đi dự giờ”: họ tên chép sang cả hai ô không tính cho người mang họ tên đó', () => {
    const L = S.scope('L_tih').doc, k = n => [...L.staff, ...L.bgh].find(x => x.name === n)?.k;
    const byId = new Map(S.recsOf('L_tih').map(r => [r.id, r]));
    // 3: ô người dự = ô GV dạy = “Phạm Văn Hai”, GV dạy theo mã là Lý Văn Sáu → người dự theo email / mã người dự (Một), không phải Hai
    assert.deepEqual(ids.map(id => byId.get(id).op), [k('Nguyễn Thị Một'), k('Trần Thị Phó'), k('Nguyễn Thị Một'), k('Nguyễn Thị Một'), k('Nguyễn Thị Một')]);
    assert.ok(k('Phạm Văn Hai') && !(k('Phạm Văn Hai') in L.obsDays), 'Hai không được tính là đã đi dự');
    assert.ok(L.obsDays[k('Nguyễn Thị Một')]?.length > 0);
  });
});

describe('Hồi quy – người không còn quyền vẫn “giữ” phiếu của mình (không rơi sang đồng nghiệp trùng họ tên)', () => {
  const TRANG2 = [100476, 'Lương Thu Trang', 'Tiểu học', 'Tổ 3', 'GVCN 3A1', em('tranglt2')];
  const TRANG5 = [101221, 'Lương Thu Trang', 'Tiểu học', 'Tổ 4', 'GVCN 4A1', em('tranglt5')];
  const rows = [
    // Trang (mã 100476) đi dự Hai và Sáu; được dự 1 tiết; một phiếu chỉ ghi họ tên (không mã, không email)
    tihRow(0, { oe: em('tranglt2'), om: 100476, og: 'Tổ 3', obsCol: 'to1', on: 'Lương Thu Trang', tm: 100131, tg: 'Tổ 1', teachCol: 'to1', tn: 'Phạm Văn Hai' }),
    tihRow(1, { oe: em('tranglt2'), om: 100476, og: 'Tổ 3', obsCol: 'to1', on: 'Lương Thu Trang', tm: 100136, tg: 'Tổ 1', teachCol: 'to1', tn: 'Lý Văn Sáu' }),
    tihRow(2, { oe: em('totruong1'), om: 100130, og: 'Tổ 1', obsCol: 'to1', on: 'Nguyễn Thị Một', tm: 100476, tg: 'Tổ 3', teachCol: 'to1', tn: 'Lương Thu Trang' }),
    tihRow(3, { oe: '', om: null, og: 'Tổ 3', obsCol: 'to1', on: 'Lương Thu Trang', tm: 100132, tg: 'Tổ 1', teachCol: 'to1', tn: 'Đỗ Thị Ba' }),
  ];
  const base = scenario({ tihRows: rows, tihStaff: [...TIH_STAFF_ROWS, TRANG2, TRANG5] });
  test('bình thường: mỗi người đúng phiếu của mình; phiếu chỉ có họ tên trùng → không ai nhận', () => {
    assert.equal(base.relOf('tranglt2').length, 3);
    assert.deepEqual(base.relOf('tranglt5'), []);
  });
  const variants = {
    'bị “Không truy cập” trong tab Phân quyền': scenario({ tihRows: rows, tihStaff: [...TIH_STAFF_ROWS, TRANG2, TRANG5], roles: [[em('tranglt2'), 'Không truy cập', '', '', '']] }),
    'ghi chú “Nghỉ việc”': scenario({ tihRows: rows, tihStaff: [...TIH_STAFF_ROWS, [...TRANG2, '', 'Nghỉ việc từ 10/2026'], TRANG5] }),
    'dòng DS không có email': scenario({ tihRows: rows, tihStaff: [...TIH_STAFF_ROWS, [...TRANG2.slice(0, 5), ''], TRANG5] }),
  };
  for (const [what, S] of Object.entries(variants)) {
    test(`người trùng tên ${what} → đồng nghiệp trùng tên KHÔNG nhận thêm phiếu nào`, () => {
      assert.equal(S.acc('tranglt2'), undefined);
      assert.deepEqual(S.relOf('tranglt5'), [], 'phạm vi cá nhân của tranglt5 không đổi');
      assert.ok(S.res.stats.match.tih.heldBack >= 3);
      assert.equal(S.recsOf('L_tih').length, rows.length, 'phiếu vẫn nằm trong dữ liệu cấp (BGH)');
    });
  }
});

describe('Hồi quy – họ tên chỉ khác dấu thanh (Thúy ≠ Thùy)', () => {
  const S = scenario({
    tihStaff: [...TIH_STAFF_ROWS,
      [101047, 'Vương Thị Thúy', 'Tiểu học', 'Tổ 2', 'GVCN 2A5', em('thuyvt'), '', 'Nghỉ sinh'],
      [101207, 'Vương Thị Thùy', 'Tiểu học', 'Tổ 2', 'GVCN 2A4', em('thuyvt5')]],
    tihRows: [
      tihRow(0, { oe: em('totruong1'), om: 100130, on: 'Nguyễn Thị Một', tm: 101047, tg: 'Tổ 2', teachCol: 'to1', tn: 'Vương Thị Thúy' }),
      tihRow(1, { oe: em('totruong1'), om: 100130, on: 'Nguyễn Thị Một', tm: null, tg: 'Tổ 2', teachCol: 'to1', tn: 'Vương Thị Thúy' }),
      tihRow(2, { oe: em('totruong1'), om: 100130, on: 'Nguyễn Thị Một', tm: null, tg: 'Tổ 2', teachCol: 'to1', tn: 'Vuong Thi Thuy' }),
      tihRow(3, { oe: em('totruong1'), om: 100130, on: 'Nguyễn Thị Một', tm: 101207, tg: 'Tổ 2', teachCol: 'to1', tn: 'Vương Thị Thùy' }),
      tihRow(4, { oe: em('totruong1'), om: 100130, on: 'Nguyễn Thị Một', tm: null, tg: 'Tổ 2', teachCol: 'to1', tn: 'Vương Thị Thuỳ' }),
    ],
  });
  test('tiết của “Vương Thị Thúy” (đã nghỉ) không vào hồ sơ của “Vương Thị Thùy”; viết không dấu (mơ hồ) → không ghép', () => {
    const ids = S.tih.records.map(r => r.id);
    assert.deepEqual(S.relOf('thuyvt5'), [`t:${ids[3]}`, `t:${ids[4]}`].sort(), 'chỉ tiết ghi đúng “Thùy” (kể cả kiểu đặt dấu “Thuỳ”)');
  });
});

describe('Hồi quy – một email ghi cho hai người khác nhau trong DS Nhân sự', () => {
  const S = scenario({
    tihStaff: [
      [101348, 'Trịnh Thảo Nguyên', 'Tiểu học', 'Thỉnh giảng', 'GV Văn Hóa đọc', em('nguyettt')], // dòng sai email, đứng TRƯỚC
      ...TIH_STAFF_ROWS,
      [100085, 'Trịnh Thị Nguyệt', 'Tiểu học', 'Tổ Năng khiếu', 'Tổ trưởng', em('nguyettt')],
      [101349, 'Lê Văn Khác', 'Tiểu học', 'Tổ 5', 'Tổ trưởng', em('gv.hai')], // trùng email với Phạm Văn Hai, không khớp mẫu email
    ],
    tihRows: [
      tihRow(0, { oe: em('totruong1'), om: 100130, on: 'Nguyễn Thị Một', tm: 101348, tg: 'Giáo viên thỉnh giảng', teachCol: 'tg', tn: 'Trịnh Thảo Nguyên' }),
      tihRow(1, { oe: em('totruong1'), om: 100130, on: 'Nguyễn Thị Một', tm: 100085, tg: 'Tổ Năng khiếu', teachCol: 'to1', tn: 'Trịnh Thị Nguyệt' }),
      tihRow(2, { oe: em('totruong1'), om: 100130, on: 'Nguyễn Thị Một', tm: 101349, tg: 'Tổ 5', teachCol: 'to1', tn: 'Lê Văn Khác' }),
    ],
  });
  const ids = S.tih.records.map(r => r.id);
  test('email thuộc người có họ tên khớp mẫu email; người còn lại không được gắn email đó + cảnh báo', () => {
    const a = S.acc('nguyettt');
    assert.equal(a.name, 'Trịnh Thị Nguyệt');
    assert.deepEqual(a.roles.toTruong.map(t => t.to), ['Tổ Năng khiếu']);
    assert.deepEqual(S.relOf('nguyettt'), [`t:${ids[1]}`], 'tiết của Trịnh Thảo Nguyên KHÔNG vào hồ sơ của chủ email');
    assert.ok(!S.res.people.find(p => p.email === em('nguyettt')).mas.has('101348'));
    assert.ok(S.res.warnings.some(w => /nguyettt@.*2 người khác nhau.*Trịnh Thảo Nguyên/.test(w)));
  });
  test('vai trò của dòng mang email “mượn” không được cấp cho chủ email', () => {
    const a = S.acc('gv.hai');
    assert.equal(a.name, 'Phạm Văn Hai');
    assert.deepEqual(a.roles.toTruong, [], 'Lê Văn Khác là tổ trưởng nhưng email thuộc Phạm Văn Hai');
    assert.ok(!S.relOf('gv.hai').includes(`t:${ids[2]}`));
  });
});

describe('Hồi quy – hai người dùng chung MỘT mã nhân sự', () => {
  const S = scenario({
    thcsStaff: [...THCS_STAFF_ROWS,
      [101016, 'Tạ Trí Cao', 'THCS', 'Tổ Toán THCS', 'Giáo viên Toán', em('caott')],
      [101016, 'Kiều Tùng Lâm', 'THCS', 'Tổ KHCN THCS', 'Giáo viên Lý', em('lamkt')]],
    thcsRows: [
      thcsRow(0, { oe: em('totruong.toan'), om: 101608, on: 'Nguyễn Thị Toán', tm: 101016, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Tạ Chí Cao' }), // họ tên gõ sai
      thcsRow(1, { oe: em('totruong.toan'), om: 101608, on: 'Nguyễn Thị Toán', tm: 101016, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Tạ Trí Cao' }),
    ],
  });
  test('mã dùng chung + họ tên gõ sai → không ghép (không đưa cho cả hai); họ tên đúng → đúng một người', () => {
    const ids = S.thcs.records.map(r => r.id);
    assert.deepEqual(S.relOf('caott'), [`t:${ids[1]}`]);
    assert.deepEqual(S.relOf('lamkt'), []);
  });
});

describe('Hồi quy – vai trò theo cột Cấp của dòng, chức danh không phải lãnh đạo', () => {
  const S = scenario({
    thpt: true,
    thcsStaff: [...THCS_STAFF_ROWS,
      [100990, 'Phạm Phó Ba', 'THPT', 'Ban Giám hiệu THPT', 'Phó Hiệu trưởng', em('pht.thpt')],
      [100991, 'Lê Tổ Ba', 'THPT', 'Tổ Toán THPT', 'Tổ trưởng', em('tt.thpt')],
      [100992, 'Vũ Văn Thư', 'THCS', 'Ban Giám hiệu THCS', 'Văn thư', em('vanthu')],
      [100993, 'Hà Công Đoàn', 'THCS', 'Tổ Toán THCS', 'Tổ trưởng công đoàn - GV Toán', em('congdoan')],
      [100994, 'Trần Nguyên Tổ', 'THCS', 'Tổ Toán THCS', 'Nguyên Tổ trưởng, GV Toán', em('nguyento')]],
  });
  test('dòng ghi Cấp “THPT” trong Sheet THCS → không tự nhận quyền BGH/tổ trưởng của THCS hay THPT (cảnh báo)', () => {
    for (const e of ['pht.thpt', 'tt.thpt']) {
      const a = S.acc(e);
      assert.deepEqual([a.roles.bghAll, a.roles.bghCaps, a.roles.toTruong], [false, [], []], e);
      assert.ok(!a.scopes.some(x => x.startsWith('L_') || x.startsWith('T_')), e);
      assert.ok(a.roles.person, `${e} vẫn xem được dữ liệu của chính mình`);
    }
    assert.ok(S.res.warnings.some(w => /Phạm Phó Ba ghi Cấp “THPT”.*không tự cấp vai trò lãnh đạo/.test(w)));
  });
  test('văn thư thuộc BGH, tổ trưởng công đoàn, “nguyên tổ trưởng” → không có quyền lãnh đạo', () => {
    for (const e of ['vanthu', 'congdoan', 'nguyento']) {
      const a = S.acc(e);
      assert.deepEqual([a.roles.bghAll, a.roles.bghCaps, a.roles.toTruong], [false, [], []], e);
    }
  });
});

describe('Hồi quy – thu hồi viết khác chữ (không nhận ra vai trò) vẫn thu hồi', () => {
  const S = scenario({ roles: [[em('gv.hai'), 'Không được xem', '', '', ''], [em('gv.sau'), 'Ngừng truy cập', '', '', ''], [em('gv.ba'), 'Xoá?', '', '', ''], [em('totruong1'), 'Tạm dừng', '', '', '']] });
  test('mọi cách viết thu hồi / vai trò lạ → không còn quyền', () => {
    for (const e of ['gv.hai', 'gv.sau', 'gv.ba', 'totruong1']) assert.equal(S.acc(e), undefined, e);
    assert.ok(S.recsOf('L_tih').length > 0);
  });
});

describe('Hồi quy – tổ của người KHÔNG có tổ hợp lệ trong DS không suy ra từ phiếu họ chỉ gửi hộ', () => {
  const S = scenario({
    thcsStaff: [...THCS_STAFF_ROWS, [101950, 'Vũ Văn Thiết Bị', 'THCS', 'Khác', 'Nhân viên thiết bị', em('nv.khac')]],
    thcsRows: [
      // nhân viên (tổ “Khác” trong DS) gửi hộ tổ trưởng Toán hai lần – không dạy, không tự dự tiết nào
      thcsRow(0, { oe: em('nv.khac'), om: null, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', tm: 100081, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Đỗ Thị Ánh' }),
      thcsRow(1, { oe: em('nv.khac'), om: null, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', tm: 100082, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Phạm Văn Toán Hai' }),
    ],
  });
  test('độ phủ và “Của tôi” của người gửi không bị xếp vào tổ của người được gửi hộ', () => {
    const row = S.scope('L_thcs').doc.staff.find(x => x.name === 'Vũ Văn Thiết Bị');
    assert.ok(row && row.group !== 'Tổ Toán', `tổ trong danh sách độ phủ: ${row?.group}`);
    assert.deepEqual(S.pScope('nv.khac').doc.tos.thcs || [], []);
    assert.deepEqual(S.relOf('nv.khac'), []);
    assert.equal(S.relOf('totruong.toan').length, 2);
  });
});

describe('Hồi quy – người dự: phiếu GỬI HỘ thuộc về người được ghi ở ô người dự, không thuộc người gửi', () => {
  const S = scenario({
    tihRows: [
      // email + mã người dự = Phạm Văn Hai (quen tay gõ mã của mình khi gửi hộ), ô họ tên người dự ghi Lý Văn Sáu → người dự là Sáu
      tihRow(0, { oe: em('gv.hai'), om: 100131, og: 'Tổ 1', obsCol: 'to1', on: 'Lý Văn Sáu', tm: 100132, tg: 'Tổ 1', teachCol: 'to1', tn: 'Đỗ Thị Ba' }),
      // email = Hai, mã + họ tên người dự cùng chỉ Nguyễn Thị Một (Hai gửi hộ Một) → người dự là Một
      tihRow(1, { oe: em('gv.hai'), om: 100130, og: 'Tổ 1', obsCol: 'to1', on: 'Nguyễn Thị Một', tm: 100132, tg: 'Tổ 1', teachCol: 'to1', tn: 'Đỗ Thị Ba' }),
    ],
  });
  test('“Của tôi”: người được ghi nhận phiếu ở vai người dự, người gửi không nhận', () => {
    const ids = S.tih.records.map(r => r.id);
    assert.deepEqual(S.relOf('gv.sau'), [`o:${ids[0]}`]);
    assert.deepEqual(S.relOf('gv.hai'), []);
    assert.deepEqual(S.relOf('totruong1'), [`o:${ids[1]}`]);
    assert.deepEqual(S.relOf('gv.ba'), [`t:${ids[0]}`, `t:${ids[1]}`].sort(), 'GV dạy vẫn nhận tiết của mình');
  });
  test('dữ liệu cấp/tổ: op = người được ghi (cùng khóa với danh sách nhân sự), không phải người gửi', () => {
    const k = name => S.scope('L_tih').doc.staff.find(x => x.name === name)?.k;
    assert.deepEqual(S.recsOf('L_tih').sort((a, b) => (a.ts < b.ts ? -1 : 1)).map(r => r.op), [k('Lý Văn Sáu'), k('Nguyễn Thị Một')]);
    assert.ok(k('Lý Văn Sáu') && k('Nguyễn Thị Một') && !S.recsOf('L_tih').some(r => r.op === k('Phạm Văn Hai')));
  });
});

describe('Hồi quy – hai GV TRÙNG họ tên trong cùng tổ không bị gộp ở phạm vi cấp/tổ', () => {
  const S = scenario({
    thcsStaff: [...THCS_STAFF_ROWS,
      [101612, 'Mạc Thị Yến', 'THCS', 'Tổ Ngữ văn THCS', 'Giáo viên Ngữ văn', em('yenmt2')],
      [101228, 'Mạc Thị Yến', 'THCS', 'Tổ Ngữ văn THCS', 'Giáo viên Ngữ văn', em('yenmt3')]],
    thcsRows: [
      thcsRow(0, { oe: em('totruong.van'), om: 101611, og: 'Tổ Ngữ văn', obsCol: 'van', on: 'Nguyễn Thị Văn', tm: 101612, tg: 'Tổ Ngữ văn', teachCol: 'van', tn: 'Mạc Thị Yến' }),
      thcsRow(1, { oe: em('totruong.van'), om: 101611, og: 'Tổ Ngữ văn', obsCol: 'van', on: 'Nguyễn Thị Văn', tm: 101612, tg: 'Tổ Ngữ văn', teachCol: 'van', tn: 'Mạc Thị Yến' }),
      thcsRow(2, { oe: em('totruong.van'), om: 101611, og: 'Tổ Ngữ văn', obsCol: 'van', on: 'Nguyễn Thị Văn', tm: 101228, tg: 'Tổ Ngữ văn', teachCol: 'van', tn: 'Mạc Thị Yến' }),
      thcsRow(3, { oe: em('totruong.van'), om: 101611, og: 'Tổ Ngữ văn', obsCol: 'van', on: 'Nguyễn Thị Văn', tm: null, tg: 'Tổ Ngữ văn', teachCol: 'van', tn: 'Mạc Thị Yến' }),
    ],
  });
  test('phiếu trong L_/T_ mang khóa nhân thân (tp) khác nhau; danh sách nhân sự có khóa k tương ứng; phiếu mơ hồ không có khóa', () => {
    const recs = S.recsOf('L_thcs');
    const tp = recs.map(r => r.tp);
    assert.ok(tp[0] && tp[0] === tp[1] && tp[2] && tp[2] !== tp[0] && tp[3] === '');
    const crit = S.scope('L_thcs').doc.crit;
    const keys = new Set(recs.slice(0, 3).map(r => hydrate(r, crit).tk));
    assert.equal(keys.size, 2, 'dashboard (hydrate) tách thành 2 giáo viên');
    const yen = S.scope('L_thcs').doc.staff.filter(s => s.name === 'Mạc Thị Yến').map(s => s.k).sort();
    assert.deepEqual(yen, [tp[0], tp[2]].sort());
    assert.ok(S.recsOf('T_thcs_to-ngu-van').every(r => 'tp' in r), 'phạm vi tổ cũng có khóa');
  });
  test('phạm vi cá nhân không có tp/op; mỗi người đúng tiết của mình', () => {
    const ids = S.thcs.records.map(r => r.id);
    assert.deepEqual(S.relOf('yenmt2'), [`t:${ids[0]}`, `t:${ids[1]}`].sort());
    assert.deepEqual(S.relOf('yenmt3'), [`t:${ids[2]}`]);
    for (const p of S.res.people) for (const r of S.recsOf(`P_${p.key}`)) assert.ok(!('tp' in r) && !('op' in r));
  });
});

describe('Hồi quy – số liệu đối sánh không cho phép suy ra điểm của MỘT tiết dạy', () => {
  const crit = [{ code: '1.1', d: 1 }, { code: '2.1', d: 2 }, { code: '5.1', d: 5 }];
  let seq = 0;
  const rec = (ts, tn, sc) => ({ id: `r${seq++}`, ts, day: ts.slice(0, 10), tn, tg: 'Tổ 1', sc });
  const W1 = '2026-09-07 08:00:00', W2 = '2026-09-14 08:00:00', W3 = '2026-09-21 08:00:00';
  const base = [
    rec(W1, 'A', [4, 4, 5]), rec(W1, 'B', [3, 4, 4]), rec(W1, 'C', [5, 5, 5]), rec(W1, 'D', [2, 3, 3]), rec(W1, 'E', [4, 3, 4]), rec(W1, 'A', [4, 5, 4]),
  ];
  const cut = d => benchCutoff(Date.parse(d + 'T03:00:00Z')); // 10:00 giờ VN
  const pub = (records, prev, day) => publishBenchmarks({ groups: [{ id: 'g', records, crit }], prev, cutoff: cut(day) });
  test('mốc chốt = 00:00 thứ Hai tuần hiện tại (giờ VN); năm học từ 01/08', () => {
    assert.deepEqual(benchCutoff(Date.parse('2026-10-07T03:00:00Z')), { at: '2026-10-05 00:00:00', sy: 2026, syStart: '2026-08-01' });
    assert.deepEqual(benchCutoff(Date.parse('2026-10-04T18:30:00Z')), { at: '2026-10-05 00:00:00', sy: 2026, syStart: '2026-08-01' }, 'thứ Hai 01:30 giờ VN');
    assert.equal(benchCutoff(Date.parse('2026-08-02T03:00:00Z')).sy, 2025, 'tuần chốt cuối cùng còn thuộc năm học trước');
  });
  test('thêm MỘT phiếu (kể cả sang tuần mới) → số công bố GIỮ NGUYÊN, không suy ra được điểm phiếu đó', () => {
    const p1 = pub(base, {}, '2026-09-16');
    assert.equal(p1.bench.g.n, 6);
    const extra = rec(W2, 'B', [1, 1, 1]);
    const p2 = pub([...base, extra], p1.state, '2026-09-23');
    assert.deepEqual(p2.bench.g, p1.bench.g, 'số liệu không đổi');
    assert.deepEqual(p2.state.g, p1.state.g, 'trạng thái giữ mốc công bố cũ');
    // Kẻ tấn công lấy hiệu hai lần công bố:
    const guess = p2.bench.g.crit.map((a, j) => Math.round(a * 7 - p1.bench.g.crit[j] * 6));
    assert.notDeepEqual(guess, extra.sc);
  });
  test('đủ ≥ 5 phiếu mới của ≥ 3 GV → công bố lại; số liệu làm tròn 0,1, tỷ lệ làm tròn 5 %, không có số đếm từng loại', () => {
    const p1 = pub(base, {}, '2026-09-16');
    const more = [rec(W2, 'B', [5, 5, 5]), rec(W2, 'C', [4, 4, 4]), rec(W2, 'D', [3, 3, 3]), rec(W2, 'B', [5, 4, 5])];
    const p2 = pub([...base, ...more], p1.state, '2026-09-23');
    assert.deepEqual(p2.bench.g, p1.bench.g, '4 phiếu mới → chưa đủ');
    const p3 = pub([...base, ...more, rec(W3, 'E', [4, 4, 4])], p2.state, '2026-09-30');
    assert.notDeepEqual(p3.bench.g, p1.bench.g);
    assert.equal(p3.bench.g.n, 11);
    const b = p3.bench.g;
    for (const x of [b.avg, ...Object.values(b.dom).filter(v => v != null), ...b.crit]) assert.equal(Math.round(x * 10) / 10, x);
    for (const v of Object.values(b.pct)) assert.equal(v % 5, 0);
    assert.ok(!('dist' in b));
    assert.equal(b.asOf, '2026-09-28');
  });
  test('đổi thang xếp loại → số liệu đã chốt theo thang cũ được tính lại ngay (không chờ phiếu mới)', () => {
    const p1 = pub(base, {}, '2026-09-16');
    assert.equal(p1.state.g.lv, LEVELS_SIG);
    const old = { g: { ...p1.state.g, lv: undefined, b: { ...p1.state.g.b, pct: { tot: 100, kha: 0, dat: 0, chua: 0 } } } }; // trạng thái lưu từ bản cũ
    const p2 = pub(base, old, '2026-09-23');
    assert.equal(p2.state.g.lv, LEVELS_SIG);
    assert.deepEqual(Object.keys(p2.bench.g.pct), LEVELS.map(l => l.key));
    assert.equal(p2.bench.g.asOf, '2026-09-21', 'chốt lại ở mốc hiện tại');
    assert.deepEqual(pub(base, p2.state, '2026-09-30').bench.g, p2.bench.g, 'sau đó giữ nguyên như thường');
  });
  test('5 phiếu mới nhưng chỉ của 1–2 GV → chưa công bố lại', () => {
    const p1 = pub(base, {}, '2026-09-16');
    const same = [1, 2, 3, 4, 5].map(i => rec(W2, i % 2 ? 'B' : 'C', [i % 5 + 1, 3, 3]));
    assert.deepEqual(pub([...base, ...same], p1.state, '2026-09-23').bench.g, p1.bench.g);
  });
  test('phiếu của tuần hiện tại (chưa chốt) và của năm học trước không được tính', () => {
    const p = pub([...base, rec('2026-09-16 07:00:00', 'Z', [1, 1, 1]), rec('2026-05-05 07:00:00', 'Y', [1, 1, 1])], {}, '2026-09-16');
    assert.equal(p.bench.g.n, 6);
  });
  test('nhóm < 3 GV hoặc < 5 phiếu → không công bố điểm', () => {
    assert.deepEqual(coarseBench({ n: 4, teachers: 3, avg: 4, dom: {}, crit: [], dist: { tot: 0, dat: 4, chua: 0, nguy: 0 } }), { n: 4, teachers: 3, suppressed: true });
    const p = pub(base.slice(0, 2), {}, '2026-09-16');
    assert.equal(p.bench.g.suppressed, true);
    assert.equal(BENCH_RULES.minRecords, 5);
  });
  describe('tổ theo DS Nhân sự: mỗi phiếu chỉ góp vào số công bố của MỘT tổ trong năm học – không lấy hiệu giữa các tổ', () => {
    // Tổ 1 (theo phiếu) có A, B, C và H; DS chuyển A, B, C sang tổ khác. Nếu tổ mới công bố lại các phiếu đã công bố ở Tổ 1, lấy
    // hiệu với số Tổ 1 đã công bố sẽ ra điểm của H → phiếu đã công bố ở lại Tổ 1 đến hết năm học.
    const T = (to, records) => ({ id: benchGroupId('tih', to), cap: 'tih', to, records, crit });
    const G = to => benchGroupId('tih', to);
    const mv = (r, to) => ({ ...r, tg: to, tgf: r.tg }); // như withKeys khi DS đổi tổ
    const four = [...base.filter(r => r.tn !== 'D' && r.tn !== 'E'), rec(W1, 'C', [4, 4, 4]), rec(W1, 'H', [1, 2, 1]), rec(W1, 'H', [2, 1, 1]), rec(W1, 'B', [4, 4, 5])];
    const isH = r => r.tn === 'H';
    const split = (recs, to) => [T('Tổ 1', recs.filter(isH)), T(to, recs.filter(r => !isH(r)).map(r => mv(r, to)))];
    const fresh = (n, day = '2026-09-22 08:00:00') => ['A', 'B', 'C', 'A', 'B', 'C'].slice(0, n).map(tn => rec(day, tn, [5, 5, 5]));
    const p1 = () => publishBenchmarks({ groups: [T('Tổ 1', four)], cutoff: cut('2026-09-16') });
    const noMoved = b => { const { moved, ...x } = b; return x; }; // eslint-disable-line no-unused-vars
    const ids = recs => recs.map(r => r.id).sort();
    const rid = s => (s.ids || []).filter(k => k[0] !== '~'); // id phiếu trong khóa đã lưu (bỏ khóa ngày dạy)
    test('DS chuyển GV sang tổ MỚI (đổi tên / tách tổ): phiếu đã công bố ở lại tổ cũ – tổ cũ GIỮ số cũ, tổ mới chỉ tính phiếu chưa công bố', () => {
      const a = p1();
      assert.ok(!a.bench[G('Tổ 1')].suppressed);
      assert.deepEqual(rid(a.state[G('Tổ 1')]), ids(four), 'lưu id phiếu đã công bố');
      const b = publishBenchmarks({ groups: split(four, 'Tổ 3'), prev: a.state, cutoff: cut('2026-09-16') });
      assert.deepEqual(b.bench[G('Tổ 1')], a.bench[G('Tổ 1')], 'tổ cũ giữ số cũ');
      assert.deepEqual(rid(b.state[G('Tổ 1')]), ids(four), 'phiếu của A, B, C vẫn tính ở Tổ 1');
      const w = b.bench[G('Tổ 3')];
      assert.deepEqual([w.suppressed, w.moved, w.n, w.avg], [true, true, 0, undefined], 'tổ mới: chưa có phiếu nào chưa công bố');
      // tuần sau: 4 phiếu mới → chưa đủ 5 phiếu; 5 phiếu mới của 3 GV → công bố, CHỈ gồm phiếu mới
      const c = publishBenchmarks({ groups: split([...four, ...fresh(4)], 'Tổ 3'), prev: b.state, cutoff: cut('2026-09-30') });
      assert.deepEqual([c.bench[G('Tổ 3')].suppressed, c.bench[G('Tổ 3')].n], [true, 4]);
      const d = publishBenchmarks({ groups: split([...four, ...fresh(5)], 'Tổ 3'), prev: c.state, cutoff: cut('2026-09-30') });
      const pub3 = d.bench[G('Tổ 3')];
      assert.ok(!pub3.suppressed && pub3.moved && pub3.n === 5 && pub3.avg === 5, JSON.stringify(pub3));
      assert.deepEqual(d.bench[G('Tổ 1')], a.bench[G('Tổ 1')], 'Tổ 1 không đổi');
      assert.ok(!d.state[G('Tổ 3')].ids.some(id => d.state[G('Tổ 1')].ids.includes(id)), 'hai tổ không chung phiếu');
    });
    test('bản lưu từ phiên bản cũ (chưa có ids, nhóm theo tổ GHI TRÊN PHIẾU) → suy ra phiếu đã công bố, giữ ở tổ cũ và lưu lại ids', () => {
      const a = p1();
      const legacy = Object.fromEntries(Object.entries(a.state).map(([k, v]) => { const { ids: _, ...x } = v; return [k, x]; }));
      const b = publishBenchmarks({ groups: split(four, 'Tổ 3'), prev: legacy, cutoff: cut('2026-09-16') });
      assert.deepEqual(b.bench[G('Tổ 1')], a.bench[G('Tổ 1')]);
      assert.deepEqual([b.bench[G('Tổ 3')].suppressed, b.bench[G('Tổ 3')].moved], [true, true]);
      assert.deepEqual(rid(b.state[G('Tổ 1')]), ids(four), 'ids suy ra được lưu cùng trạng thái giữ');
      // phiếu gửi SAU mốc công bố cũ không bị coi là đã công bố
      const late = mv(rec('2026-09-14 08:00:00', 'A', [5, 5, 5]), 'Tổ 3');
      const c = publishBenchmarks({ groups: [T('Tổ 1', four.filter(isH)), T('Tổ 3', [...four.filter(r => !isH(r)).map(r => mv(r, 'Tổ 3')), late])], prev: legacy, cutoff: cut('2026-09-23') });
      assert.ok(!c.state[G('Tổ 1')].ids.includes(late.id));
      assert.equal(c.bench[G('Tổ 3')].n, 1);
    });
    test('đổi tên tổ rồi đổi lại: tên cũ GIỮ số cũ, tên mới không công bố lại phiếu cũ (phiếu đang “giữ” không lộ)', () => {
      const a = p1();
      const held = rec('2026-09-15 08:00:00', 'H', [1, 1, 1]); // chốt ở tuần sau, bị giữ
      const b = publishBenchmarks({ groups: [T('Tổ 1', [...four, held])], prev: a.state, cutoff: cut('2026-09-23') });
      assert.deepEqual(b.bench[G('Tổ 1')], a.bench[G('Tổ 1')]);
      const c = publishBenchmarks({ groups: [T('Tổ 9', [...four, held].map(r => mv(r, 'Tổ 9')))], prev: b.state, cutoff: cut('2026-09-23') });
      assert.deepEqual([c.bench[G('Tổ 9')].suppressed, c.bench[G('Tổ 9')].n, c.bench[G('Tổ 9')].moved], [true, 1, true], 'tên mới chỉ có phiếu chưa công bố');
      assert.deepEqual(c.state[G('Tổ 1')], b.state[G('Tổ 1')], 'tổ không còn trong DS vẫn giữ trạng thái và phiếu đã công bố');
      const d = publishBenchmarks({ groups: [T('Tổ 1', [...four, held])], prev: c.state, cutoff: cut('2026-09-23') });
      assert.deepEqual(d.bench[G('Tổ 1')], a.bench[G('Tổ 1')], 'đổi lại tên cũ → vẫn giữ');
      assert.ok(d.state[G('Tổ 9')], 'trạng thái tên mới (không còn phiếu) vẫn giữ đến hết năm học');
    });
    test('tổ cũ công bố lại sau khi GV chuyển đi, rồi tổ mới đổi tên: tổ mới vẫn KHÔNG công bố phiếu đã công bố ở tổ cũ', () => {
      const a = p1();
      const b = publishBenchmarks({ groups: split(four, 'Tổ 3'), prev: a.state, cutoff: cut('2026-09-16') });
      // Tổ 1 có thêm GV mới và đủ phiếu mới → công bố lại: VẪN gồm phiếu cũ của A, B, C (đã công bố ở Tổ 1) + phiếu mới
      const newT1 = ['X', 'Y', 'Z', 'X', 'Y'].map(tn => rec('2026-09-15 09:00:00', tn, [3, 3, 3]));
      const g2 = [T('Tổ 1', [...four.filter(isH), ...newT1]), T('Tổ 3', four.filter(r => !isH(r)).map(r => mv(r, 'Tổ 3')))];
      const c = publishBenchmarks({ groups: g2, prev: b.state, cutoff: cut('2026-09-23') });
      assert.equal(c.bench[G('Tổ 1')].n, four.length + 5, 'chỉ THÊM phiếu mới');
      assert.deepEqual(rid(c.state[G('Tổ 1')]), ids([...four, ...newT1]));
      assert.equal(c.bench[G('Tổ 3')].suppressed, true);
      // DS đổi tên tổ mới (hoặc chuyển tiếp GV sang tổ khác) → vẫn không công bố các phiếu đó
      const d = publishBenchmarks({ groups: [g2[0], T('Tổ Khối 3', four.filter(r => !isH(r)).map(r => mv(r, 'Tổ Khối 3')))], prev: c.state, cutoff: cut('2026-09-23') });
      assert.deepEqual([d.bench[G('Tổ Khối 3')].suppressed, d.bench[G('Tổ Khối 3')].n], [true, 0]);
      assert.deepEqual(d.bench[G('Tổ 1')], c.bench[G('Tổ 1')]);
    });
    test('tổ mới mà phiếu CHƯA từng được công bố (tổ mới thành lập / tổ trước đó bị ẩn) → công bố ngay như trước', () => {
      const a = publishBenchmarks({ groups: [T('Tổ 5', base.slice(0, 3))], cutoff: cut('2026-09-16') });
      assert.equal(a.bench[G('Tổ 5')].suppressed, true, '< 3 GV → ẩn');
      assert.ok(!a.state[G('Tổ 5')].ids, 'nhóm ẩn không lưu ids');
      const b = publishBenchmarks({ groups: [T('Tổ 5', base)], prev: a.state, cutoff: cut('2026-09-16') });
      assert.ok(!b.bench[G('Tổ 5')].suppressed && !b.bench[G('Tổ 5')].moved);
      // phiếu chuyển từ một tổ đang ẨN (chưa từng công bố) → không có gì để lấy hiệu → công bố ngay
      const hidden = publishBenchmarks({ groups: [T('Tổ 6', base.slice(0, 2))], cutoff: cut('2026-09-16') });
      const c = publishBenchmarks({ groups: [T('Tổ 7', base.map(r => mv(r, 'Tổ 7')))], prev: hidden.state, cutoff: cut('2026-09-16') });
      assert.ok(!c.bench[G('Tổ 7')].suppressed && c.bench[G('Tổ 7')].n === base.length);
    });
    test('năm học mới: trạng thái và phiếu đã công bố của năm học trước không còn tính', () => {
      const a = p1();
      const nx = { ...rec('2027-08-20 08:00:00', 'A', [4, 4, 4]), id: four[0].id }; // (giả định) trùng id phiếu năm trước
      const b = publishBenchmarks({ groups: [T('Tổ 2', [nx])], prev: a.state, cutoff: cut('2027-08-26') });
      assert.deepEqual(Object.keys(b.state), [G('Tổ 2')]);
      assert.ok(!b.bench[G('Tổ 2')].moved);
    });
    test('đổi tên tổ, tên mới công bố phiếu mới, rồi đổi lại tên cũ: mỗi tên giữ đúng phiếu đã công bố của mình', () => {
      const ren = recs => [T('Tổ 9', recs.map(r => mv(r, 'Tổ 9')))];
      const a = p1();
      const f5 = fresh(5);
      const c = publishBenchmarks({ groups: ren([...four, ...f5]), prev: a.state, cutoff: cut('2026-09-30') });
      const p9 = c.bench[G('Tổ 9')];
      assert.ok(!p9.suppressed && p9.n === 5 && p9.moved, JSON.stringify(p9));
      // thêm MỘT phiếu rồi đổi lại tên cũ → Tổ 1 giữ số cũ; Tổ 9 (không còn trong DS) giữ số của mình
      const one = rec('2026-09-29 08:00:00', 'H', [1, 1, 1]);
      const d = publishBenchmarks({ groups: [T('Tổ 1', [...four, ...f5, one])], prev: c.state, cutoff: cut('2026-10-07') });
      assert.deepEqual(noMoved(d.bench[G('Tổ 1')]), a.bench[G('Tổ 1')]);
      assert.deepEqual(d.state[G('Tổ 9')], c.state[G('Tổ 9')]);
      // đủ phiếu mới thật → Tổ 1 công bố lại: phiếu của Tổ 1 + phiếu mới (không gồm phiếu đã công bố ở Tổ 9)
      const more = ['A', 'B', 'C', 'A', 'B'].map(tn => rec('2026-10-06 08:00:00', tn, [3, 3, 3]));
      const e = publishBenchmarks({ groups: [T('Tổ 1', [...four, ...f5, one, ...more])], prev: d.state, cutoff: cut('2026-10-14') });
      assert.equal(e.bench[G('Tổ 1')].n, four.length + 1 + 5);
      assert.deepEqual(rid(e.state[G('Tổ 9')]), ids(f5));
    });
    test('hoán đổi tên hai tổ trong DS: không tổ nào công bố lại phiếu của tổ kia – kể cả sau khi tổ kia công bố lại', () => {
      const t2 = ['U', 'V', 'W', 'U', 'V'].map(tn => ({ ...rec(W1, tn, [3, 4, 3]), tg: 'Tổ 2' }));
      const a = publishBenchmarks({ groups: [T('Tổ 1', four), T('Tổ 2', t2)], cutoff: cut('2026-09-16') });
      const f5 = fresh(5, '2026-09-15 08:00:00');
      const b = publishBenchmarks({ groups: [T('Tổ 1', [...four, ...f5]), T('Tổ 2', t2)], prev: a.state, cutoff: cut('2026-09-23') });
      const s1 = b.bench[G('Tổ 1')], s2 = b.bench[G('Tổ 2')];
      assert.equal(s1.n, four.length + 5, 'Tổ 1 công bố lại (đủ phiếu mới)');
      // thêm MỘT phiếu của A, rồi DS hoán đổi tên hai tổ (A, B, C, H → “Tổ 2”; U, V, W → “Tổ 1”)
      const one = rec('2026-09-22 08:00:00', 'A', [1, 1, 1]);
      const swap = extra => [T('Tổ 2', [...four, ...f5, one].map(r => mv(r, 'Tổ 2'))), T('Tổ 1', [...t2, ...extra].map(r => mv(r, 'Tổ 1')))];
      const c = publishBenchmarks({ groups: swap([]), prev: b.state, cutoff: cut('2026-09-30') });
      assert.deepEqual(noMoved(c.bench[G('Tổ 2')]), s2, 'không công bố thêm phiếu của A – giữ số cũ');
      assert.deepEqual(noMoved(c.bench[G('Tổ 1')]), s1, 'giữ số cũ');
      // U, V, W có 5 phiếu mới → “Tổ 1” công bố lại (thêm đúng 5 phiếu đó); “Tổ 2” VẪN giữ số cũ (chỉ có 1 phiếu mới)
      const uvw = ['U', 'V', 'W', 'U', 'V'].map(tn => ({ ...rec('2026-09-29 08:00:00', tn, [2, 2, 2]), tg: 'Tổ 2' }));
      const d = publishBenchmarks({ groups: swap(uvw), prev: c.state, cutoff: cut('2026-10-07') });
      assert.equal(d.bench[G('Tổ 1')].n, s1.n + 5);
      assert.deepEqual(noMoved(d.bench[G('Tổ 2')]), s2);
      for (const day of ['2026-10-07', '2026-10-14']) {
        const e = publishBenchmarks({ groups: swap(uvw), prev: d.state, cutoff: cut(day) });
        assert.deepEqual(noMoved(e.bench[G('Tổ 2')]), s2, `${day}: Tổ 2 vẫn giữ số cũ`);
      }
    });
    const Lg = records => ({ id: benchGroupId('tih'), cap: 'tih', to: '', records, crit });
    test('SỬA dòng phiếu đã công bố trên Sheet (id phiếu đổi) hoặc GỬI LẠI phiếu (dấu thời gian mới) sau khi DS chuyển GV: phiếu vẫn ở tổ cũ, tổ mới không công bố lại', () => {
      const a = p1();
      const others = four.filter(r => !isH(r));
      // admin sửa tên bài / môn / điểm: id mới, cùng GV, cùng ngày dạy, cùng dấu thời gian
      const edited = others.map(r => ({ ...r, id: r.id + 'e', lesson: 'Bài đã sửa', sc: [r.sc[0], r.sc[1], 5] }));
      const b = publishBenchmarks({ groups: [T('Tổ 1', four.filter(isH)), T('Tổ 9', edited.map(r => mv(r, 'Tổ 9')))], prev: a.state, cutoff: cut('2026-09-23') });
      assert.deepEqual([b.bench[G('Tổ 9')].suppressed, b.bench[G('Tổ 9')].n, b.bench[G('Tổ 9')].moved], [true, 0, true], 'tổ mới không có phiếu nào chưa công bố');
      assert.deepEqual(b.bench[G('Tổ 1')], a.bench[G('Tổ 1')], 'tổ cũ giữ số cũ');
      // người dự sửa câu trả lời trên Google Forms (dấu thời gian mới) + 5 phiếu mới của A, B, C ở tổ mới
      const resent = others.map(r => ({ ...r, id: r.id + 'f', ts: '2026-09-22 09:00:00' }));
      const c = publishBenchmarks({ groups: [T('Tổ 1', four.filter(isH)), T('Tổ 9', [...resent, ...fresh(5)].map(r => mv(r, 'Tổ 9')))], prev: b.state, cutoff: cut('2026-09-30') });
      const t9 = c.bench[G('Tổ 9')];
      assert.ok(!t9.suppressed && t9.n === 5 && t9.avg === 5, `tổ mới chỉ công bố 5 phiếu mới: ${JSON.stringify(t9)}`);
      assert.deepEqual(c.bench[G('Tổ 1')], a.bench[G('Tổ 1')], 'phiếu gửi lại ở lại Tổ 1 và không tính là phiếu mới');
      assert.ok(!c.state[G('Tổ 9')].ids.some(k => c.state[G('Tổ 1')].ids.includes(k)), 'hai tổ không chung khóa');
      assert.ok(resent.every(r => c.state[G('Tổ 1')].ids.includes(r.id)), 'id mới của bản gửi lại được ghi ở Tổ 1');
      // sau đó sửa thêm ngày dạy (id không đổi) → vẫn ở Tổ 1
      const moved = resent.map(r => ({ ...r, day: '2026-09-06' }));
      const d = publishBenchmarks({ groups: [T('Tổ 1', four.filter(isH)), T('Tổ 9', [...moved, ...fresh(5)].map(r => mv(r, 'Tổ 9')))], prev: c.state, cutoff: cut('2026-10-07') });
      assert.deepEqual(d.bench[G('Tổ 9')], t9, 'Tổ 9 giữ số cũ');
      assert.deepEqual(d.bench[G('Tổ 1')], a.bench[G('Tổ 1')]);
    });
    test('GỬI LẠI phiếu đã công bố (dấu thời gian mới) không tính là phiếu mới – cả TB tổ và TB cấp giữ số cũ', () => {
      const a = publishBenchmarks({ groups: [Lg(four), T('Tổ 1', four)], cutoff: cut('2026-09-16') });
      // tuần sau: 1 phiếu thật sự mới của H + 4 phiếu cũ (A, B, C, A) được gửi lại → 5 phiếu “mới” của 4 GV theo dấu thời gian
      const resub = four.slice(0, 4).map(r => ({ ...r, id: r.id + 'r', ts: '2026-09-15 09:00:00' }));
      const recs = [...four.slice(4), ...resub, rec('2026-09-15 10:00:00', 'H', [1, 1, 1])];
      const b = publishBenchmarks({ groups: [Lg(recs), T('Tổ 1', recs)], prev: a.state, cutoff: cut('2026-09-23') });
      assert.deepEqual(b.bench[G('Tổ 1')], a.bench[G('Tổ 1')], 'TB tổ giữ số cũ');
      assert.deepEqual(b.bench[benchGroupId('tih')], a.bench[benchGroupId('tih')], 'TB cấp giữ số cũ');
      // bản lưu cũ của nhóm cấp (chưa có ids): suy ra từ phiếu gửi / dạy trước mốc công bố
      const legacy = Object.fromEntries(Object.entries(a.state).map(([k, v]) => { const { ids: _, ...x } = v; return [k, x]; }));
      const c = publishBenchmarks({ groups: [Lg(recs), T('Tổ 1', recs)], prev: legacy, cutoff: cut('2026-09-23') });
      assert.deepEqual(c.bench[benchGroupId('tih')], a.bench[benchGroupId('tih')], 'TB cấp (bản lưu cũ) giữ số cũ');
      assert.deepEqual(c.bench[G('Tổ 1')], a.bench[G('Tổ 1')], 'TB tổ (bản lưu cũ) giữ số cũ');
      // 5 phiếu thật sự mới của 3 GV → công bố lại, gồm cả phiếu gửi lại (thay bản cũ)
      const d = publishBenchmarks({ groups: [Lg([...recs, ...fresh(5)]), T('Tổ 1', [...recs, ...fresh(5)])], prev: b.state, cutoff: cut('2026-09-30') });
      assert.equal(d.bench[G('Tổ 1')].n, recs.length + 5);
      assert.equal(d.bench[benchGroupId('tih')].n, recs.length + 5);
    });
    test('bản lưu cũ ghi “BGH THCS” / “BGH liên cấp” thành tổ “BGH”: phiếu đã công bố ở đó (nay là Ban Giám Hiệu, DS chuyển sang tổ chuyên môn) không bị tính lại', () => {
      const bgh = ['P', 'Q', 'R', 'P', 'Q', 'R'].map((tn, i) => ({ ...rec(W1, tn, [3, 4, i % 2 ? 4 : 5]), tg: TO_BGH }));
      const old = publishBenchmarks({ groups: [T('BGH', bgh.map(r => ({ ...r, tg: 'BGH' })))], cutoff: cut('2026-09-16') });
      assert.ok(!old.bench['T|tih|BGH'].suppressed);
      const legacy = { 'T|tih|BGH': (({ ids: _, ...x }) => x)(old.state['T|tih|BGH']) };
      const toan = [...bgh.map(r => ({ ...r, tg: 'Tổ 1', tgf: TO_BGH })), rec(W1, 'H', [1, 2, 1]), rec(W1, 'H', [2, 1, 1])];
      const b = publishBenchmarks({ groups: [T('Tổ 1', toan)], prev: legacy, cutoff: cut('2026-09-16') });
      assert.deepEqual([b.bench[G('Tổ 1')].suppressed, b.bench[G('Tổ 1')].n], [true, 2], 'Tổ 1 chỉ có phiếu chưa công bố');
      assert.deepEqual(rid(b.state['T|tih|BGH']), ids(bgh));
    });
    test('phiếu đã công bố mà nay không thuộc tổ nào (DS bỏ GV, phiếu ghi tổ trống / “Khác”) vẫn tính ở tổ đã công bố: lần sau chỉ THÊM phiếu', () => {
      const a = publishBenchmarks({ groups: [Lg(four), T('Tổ 1', four)], cutoff: cut('2026-09-16') });
      const khac = four.map(r => (isH(r) ? { ...r, tg: TO_OTHER } : r));
      const recs = [...khac, ...fresh(5)];
      const b = publishBenchmarks({ groups: [Lg(recs), T('Tổ 1', recs.filter(r => r.tg !== TO_OTHER))], prev: a.state, cutoff: cut('2026-09-30') });
      assert.equal(b.bench[G('Tổ 1')].n, four.length + 5, 'gồm cả phiếu của H');
      assert.deepEqual(rid(b.state[G('Tổ 1')]), ids(recs));
      assert.ok(!b.bench[G('Tổ 1')].moved);
    });
    test('sửa HỌ TÊN GV trên phiếu đã công bố (gõ sai) nhưng giữ mã GV: vẫn nhận ra phiếu – ở lại tổ cũ', () => {
      const withTm = four.map(r => ({ ...r, tm: 'M' + r.tn }));
      const a = publishBenchmarks({ groups: [T('Tổ 1', withTm)], cutoff: cut('2026-09-16') });
      const renamed = withTm.filter(r => !isH(r)).map(r => ({ ...r, id: r.id + 'n', tn: r.tn + ' Sửa' }));
      const b = publishBenchmarks({ groups: [T('Tổ 1', withTm.filter(isH)), T('Tổ 9', renamed.map(r => mv(r, 'Tổ 9')))], prev: a.state, cutoff: cut('2026-09-23') });
      assert.deepEqual([b.bench[G('Tổ 9')].suppressed, b.bench[G('Tổ 9')].n], [true, 0], 'tổ mới không có phiếu nào chưa công bố');
      assert.deepEqual(b.bench[G('Tổ 1')], a.bench[G('Tổ 1')]);
    });
    test('nhóm cấp: phiếu đã công bố được sửa ngày dạy (id không đổi) rồi GỬI LẠI – vẫn không tính là phiếu mới', () => {
      const L = benchGroupId('tih');
      const a = publishBenchmarks({ groups: [Lg(four)], cutoff: cut('2026-09-16') });
      const redated = four.map((r, i) => (i < 4 ? { ...r, day: '2026-09-08' } : r));
      const b = publishBenchmarks({ groups: [Lg(redated)], prev: a.state, cutoff: cut('2026-09-23') });
      assert.deepEqual(b.bench[L], a.bench[L]);
      // 4 phiếu đó gửi lại (id mới, dấu thời gian mới) + 1 phiếu thật sự mới → chỉ 1 phiếu mới → giữ số cũ
      const resent = redated.map((r, i) => (i < 4 ? { ...r, id: r.id + 'r', ts: '2026-09-24 09:00:00' } : r));
      const c = publishBenchmarks({ groups: [Lg([...resent, rec('2026-09-24 10:00:00', 'H', [1, 1, 1])])], prev: b.state, cutoff: cut('2026-09-30') });
      assert.deepEqual(c.bench[L], a.bench[L], 'không công bố lại');
    });
    test('hai tiết cùng GV cùng ngày đã công bố ở HAI tổ, một phiếu bị sửa (id mới): không chắc thuộc tổ nào → không tính vào tổ nào', () => {
      const X = rec(W1, 'H', [1, 2, 1]), Y = { ...rec(W1, 'H', [2, 1, 1]), tg: 'Tổ 2' };
      const t1 = [...base.filter(r => r.tn !== 'D' && r.tn !== 'E'), X];
      const t2 = ['P', 'Q', 'R', 'P'].map(tn => ({ ...rec(W1, tn, [3, 3, 4]), tg: 'Tổ 2' }));
      const a = publishBenchmarks({ groups: [T('Tổ 1', t1), T('Tổ 2', [...t2, Y])], cutoff: cut('2026-09-16') });
      assert.ok(!a.bench[G('Tổ 1')].suppressed && !a.bench[G('Tổ 2')].suppressed);
      // DS xếp H vào Tổ 1; phiếu Y được sửa (id mới) – cùng GV, cùng ngày dạy với X (Tổ 1) và với chính Y cũ (Tổ 2)
      const Y2 = { ...mv(Y, 'Tổ 1'), id: Y.id + 'e', lesson: 'sửa' };
      const b = publishBenchmarks({ groups: [T('Tổ 1', [...t1, Y2]), T('Tổ 2', t2)], prev: a.state, cutoff: cut('2026-09-23') });
      assert.deepEqual(noMoved(b.bench[G('Tổ 1')]), noMoved(a.bench[G('Tổ 1')]));
      assert.equal(b.bench[G('Tổ 1')].moved, true, 'Tổ 1 (theo DS) có phiếu không tính ở tổ mình');
      assert.deepEqual(b.bench[G('Tổ 2')], a.bench[G('Tổ 2')]);
      assert.ok(!b.state[G('Tổ 1')].ids.includes(Y2.id) && !b.state[G('Tổ 2')].ids.includes(Y2.id), 'không ghi vào tổ nào');
      // 5 phiếu mới của Tổ 1 → công bố lại KHÔNG gồm Y2
      const c = publishBenchmarks({ groups: [T('Tổ 1', [...t1, Y2, ...fresh(5)]), T('Tổ 2', t2)], prev: b.state, cutoff: cut('2026-09-30') });
      assert.equal(c.bench[G('Tổ 1')].n, t1.length + 5);
    });
    test('mô phỏng ngẫu nhiên (chuyển GV, đổi tên, tách, gộp, hoán đổi tổ, bỏ GV khỏi DS; sửa / gửi lại phiếu, đổi ngày dạy; bản lưu cũ): hai tổ không bao giờ công bố chung tiết dạy; mỗi lần công bố lại của một tổ / cấp chỉ thêm ≥ 5 tiết mới của ≥ 3 GV', () => {
      const rnd = seed => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
      const fmt = ms => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
      const strip = b => { const { asOf, sy, moved, ...x } = b; return x; }; // eslint-disable-line no-unused-vars
      const LID = benchGroupId('tih'), TOS = ['Tổ 1', 'Tổ 2', 'Tổ 3', 'Tổ 4', 'Tổ 5', 'Tổ 6', 'Tổ 7'];
      const valid = t => !!t && t !== TO_OTHER;
      let pubs = 0, changes = 0, drops = 0;
      for (let seed = 1; seed <= 150; seed++) {
        const R = rnd(seed), pick = a => a[Math.floor(R() * a.length)];
        const teachers = Array.from({ length: 12 }, (_, i) => `GV${i}`);
        const ds = Object.fromEntries(teachers.map((t, i) => [t, TOS[i % 4]]));
        let recs = []; // bản hiện tại của mỗi tiết dạy (lid: tiết dạy – không đổi khi sửa / gửi lại phiếu)
        let now = Date.parse('2026-09-08T03:00:00Z'), n = 0, v = 0, state = {};
        const wall = () => fmt(now + 7 * 3600e3 - Math.floor(R() * 3 * 864e5));
        const score = () => [1 + Math.floor(R() * 4), 1 + Math.floor(R() * 4), 1 + Math.floor(R() * 4)];
        const add = k => { for (let i = 0; i < k; i++) { const tn = pick(teachers), ts = wall(); recs.push({ lid: `L${n}`, id: `s${seed}r${n++}`, ts, day: ts.slice(0, 10), tn, ...(R() < 0.5 ? { tm: 'M' + tn } : {}), form: R() < 0.1 ? TO_OTHER : R() < 0.15 ? pick(TOS.slice(0, 3)) : ds[tn], sc: score() }); } };
        const edit = (r, ch) => { recs = recs.map(x => (x === r ? { ...r, ...ch } : x)); changes++; };
        const groupsNow = toOf => {
          const rs = recs.map(r => { const to = toOf(r); return to === r.form ? { ...r, tg: to } : { ...r, tg: to, tgf: r.form }; });
          const m = new Map();
          for (const r of rs) if (valid(r.tg)) { if (!m.has(r.tg)) m.set(r.tg, []); m.get(r.tg).push(r); }
          return [Lg(rs), ...[...m].sort().map(([to, x]) => T(to, x))];
        };
        const everTD = new Map(); // GV|ngày dạy → các tiết từng có GV + ngày dạy đó
        const noteTD = () => { for (const r of recs) { const k = `${r.tn}|${r.day}`; if (!everTD.has(k)) everTD.set(k, new Set()); everTD.get(k).add(r.lid); } };
        const hist = new Map(); // nhóm → các tập tiết đã công bố (theo thời gian)
        const seen = new Map(); // nhóm → asOf đã ghi nhận
        const record = (out, cutoff, setOf) => {
          for (const [gid, b] of Object.entries(out.bench)) {
            if (b.suppressed || seen.get(gid) === b.asOf) continue;
            seen.set(gid, b.asOf);
            const set = setOf(gid);
            assert.deepEqual(strip(b), coarseBench(benchmark(set, crit, BENCH_RULES.minTeachers), BENCH_RULES), `seed ${seed}: số công bố ${gid} khớp đúng tập phiếu`);
            const lids = new Map(set.map(r => [r.lid, r]));
            const chain = hist.get(gid) || [];
            const last = chain[chain.length - 1];
            if (last) {
              const added = [...lids.values()].filter(r => !last.has(r.lid));
              assert.ok(added.length >= 5 && new Set(added.map(r => r.tn)).size >= 3, `seed ${seed}: ${gid} công bố lại chỉ thêm ${added.length} tiết`);
              // tiết đã công bố chỉ vắng mặt khi phiếu vừa được gửi lại (dấu thời gian mới, chưa chốt), hoặc phiếu đã sửa (id mới) mà
              // GV đó có tiết khác cùng ngày dạy (không còn chắc phiếu thuộc tổ nào → không tính vào tổ nào)
              for (const [l, was] of last) {
                if (lids.has(l)) continue;
                const cur = recs.find(r => r.lid === l);
                const resent = cur.ts >= cutoff.at;
                assert.ok(resent || (cur.id !== was.id && [...everTD.get(`${cur.tn}|${cur.day}`)].some(x => x !== l)), `seed ${seed}: ${gid} bỏ tiết ${l}`);
                if (!resent) drops++;
              }
            }
            chain.push(lids); hist.set(gid, chain); pubs++;
          }
        };
        // bản cũ (HEAD): nhóm tổ theo tổ ghi trên phiếu, không có ids
        add(10 + Math.floor(R() * 10));
        now += 7 * 864e5;
        noteTD();
        {
          const cutoff = benchCutoff(now);
          const out = publishBenchmarks({ groups: groupsNow(r => r.form), cutoff });
          record(out, cutoff, gid => recs.filter(r => r.ts < cutoff.at && (gid === LID || benchGroupId('tih', r.form) === gid)));
          state = Object.fromEntries(Object.entries(out.state).map(([k, x]) => { const { ids: _, ...y } = x; return [k, y]; }));
        }
        for (let step = 0; step < 30; step++) {
          const act = R();
          if (act < 0.2) ds[pick(teachers)] = pick(TOS);
          else if (act < 0.28) { const from = pick(Object.values(ds)), to = pick(TOS); for (const t of teachers) if (ds[t] === from) ds[t] = to; }
          else if (act < 0.35) { const x = pick(Object.values(ds)), y = pick(Object.values(ds)); for (const t of teachers) ds[t] = ds[t] === x ? y : ds[t] === y ? x : ds[t]; }
          else if (act < 0.4) ds[pick(teachers)] = TO_OTHER; // bỏ khỏi DS / không có tổ hợp lệ → theo tổ ghi trên phiếu
          add(Math.floor(R() * 5));
          const e = R();
          if (recs.length && e < 0.2) for (let i = 0; i < 1 + Math.floor(R() * 4); i++) { const r = pick(recs); edit(r, { id: `s${seed}e${v++}`, lesson: 'sửa', ...(R() < 0.5 ? { sc: score() } : {}) }); } // admin sửa dòng
          else if (recs.length && e < 0.35) for (let i = 0; i < 1 + Math.floor(R() * 3); i++) { const r = pick(recs); edit(r, { id: `s${seed}e${v++}`, ts: fmt(now + 7 * 3600e3 - Math.floor(R() * 864e5)), ...(R() < 0.5 ? { sc: score() } : {}) }); } // gửi lại trên Google Forms
          else if (recs.length && e < 0.42) { const r = pick(recs); const d = new Date(Date.parse(r.day + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10); edit(r, { day: d }); } // sửa ngày dạy (id không đổi)
          else if (recs.length && e < 0.47) { const x = pick(TOS); for (const r of recs.filter(r => ds[r.tn] === x)) edit(r, { id: `s${seed}e${v++}`, subject: 'chuẩn hóa' }); } // sửa hàng loạt
          if (R() < 0.6) now += 7 * 864e5; else now += 3600e3;
          noteTD();
          const cutoff = benchCutoff(now);
          const out = publishBenchmarks({ groups: groupsNow(r => (valid(ds[r.tn]) ? ds[r.tn] : r.form)), prev: state, cutoff });
          record(out, cutoff, gid => {
            if (gid === LID) return recs.filter(r => r.ts < cutoff.at);
            const ids = new Set(out.state[gid].ids);
            return recs.filter(r => ids.has(r.id) && r.ts < cutoff.at);
          });
          state = out.state;
        }
        // Bất biến: hai tổ khác nhau không bao giờ công bố chung tiết dạy
        const tos = [...hist].filter(([gid]) => gid !== LID).map(([gid, chain]) => [gid, new Set(chain.flatMap(m => [...m.keys()]))]);
        for (let i = 0; i < tos.length; i++) for (let j = i + 1; j < tos.length; j++) for (const l of tos[i][1]) assert.ok(!tos[j][1].has(l), `seed ${seed}: ${tos[i][0]} và ${tos[j][0]} chung tiết ${l}`);
      }
      assert.ok(pubs > 300 && changes > 500, `đủ số lần công bố / sửa phiếu để kiểm tra (${pubs} / ${changes})`);
      assert.ok(drops <= pubs / 20, `ít khi phải bỏ phiếu không chắc thuộc tổ nào (${drops} / ${pubs})`);
    });
  });
  test('phạm vi cá nhân / tổ chỉ chứa số đã công bố (không có dist)', () => {
    const S = scenario();
    const d = S.pScope('gv.hai').doc;
    for (const B of [d.benchmarks.levels.tih, d.benchmarks.tos.tih['Tổ 1']]) {
      assert.ok(!('dist' in B) && 'pct' in B, JSON.stringify(B));
      for (const x of B.crit) assert.equal(Math.round(x * 10) / 10, x);
    }
  });
});

/* =====================================================================
 * Ngày đi dự giờ (danh sách “Giáo viên chưa đi dự giờ trong kỳ” ở tab Dự giờ & độ phủ)
 * ===================================================================== */
describe('obsDaysOf – ngày đi dự giờ của từng người trong danh sách độ phủ', () => {
  test('theo nhân thân được tính (creditOf); ngày tăng dần, không trùng; ngày không hợp lệ bỏ qua; chỉ người trong danh sách', () => {
    const recs = [
      { day: '2026-12-02', who: ['h1'] },
      { day: '2026-12-01', who: ['h1'] },
      { day: '2026-12-01', who: ['h1'] },
      { day: '2026-11-30', who: ['h2', 'h3'] }, // một phiếu tính cho nhiều người (trùng họ tên)
      { day: 'không rõ', who: ['h1'] },          // ngày không hợp lệ → bỏ
      { day: '2026-10-01', who: ['hX'] },        // không có trong danh sách
      { day: '2026-10-02', who: [] },            // không ai
      { day: '2026-10-03', who: [''] },
    ];
    const staff = [{ name: 'Người A', k: 'h1' }, { name: 'Người B', k: 'h2' }, { name: 'Người C', k: 'h3' }, { name: 'Người D', k: 'h4' }, { name: 'Người E' }];
    assert.deepEqual(obsDaysOf(recs, staff, r => r.who), { h1: ['2026-12-01', '2026-12-02'], h2: ['2026-11-30'], h3: ['2026-11-30'] });
    // mặc định: op – không bao giờ là GV dạy của chính tiết đó
    assert.deepEqual(obsDaysOf([{ day: '2026-12-03', op: 'h1', tp: 'h2' }, { day: '2026-12-04', op: 'h2', tp: 'h2' }], staff), { h1: ['2026-12-03'] });
    assert.equal(staffObsKey({ name: 'X', k: 'h9' }), 'h9');
    assert.equal(staffObsKey({ name: ' Nguyễn  Văn Bê' }), 'n' + hash53(fold('nguyễn văn bê')), 'khóa họ tên như dashboard (fold)');
    assert.deepEqual(obsDaysOf([], staff), {});
  });
});

describe('buildScopes – obsDays ở phạm vi cấp / tổ (GV chưa đi dự giờ)', () => {
  // ngày dạy + dấu thời gian gửi (cùng ngày, sau giờ dạy – ngày dạy sau ngày gửi bị coi là không hợp lệ)
  const dayOn = (r, iso) => {
    const [y, m, d] = iso.split('-').map(Number);
    r.c[13] = { v: `Date(${y},${m - 1},${d})`, f: `${d}/${m}/${y}` };
    r.c[0] = { v: `Date(${y},${m - 1},${d},16,0,0)`, f: `${d}/${m}/${y} 16:00:00` };
    return r;
  };
  const dong = { tm: 101465, tg: 'Tổ Ngữ văn', teachCol: 'van', tn: 'Trần Hai Dòng' };
  const anh = { tm: 100081, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Đỗ Thị Ánh' };
  const S = scenario({ thcsRows: [
    // tổ trưởng Toán CHỈ dự tiết của tổ Ngữ văn
    dayOn(thcsRow(0, { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', ...dong }), '2026-12-08'),
    // GỬI HỘ: tổ trưởng Ngữ văn gửi, ô người dự ghi phó tổ (mã + họ tên) → tính cho phó tổ, không tính cho người gửi
    dayOn(thcsRow(1, { oe: em('totruong.van'), om: 101701, og: 'Tổ Ngữ văn', obsCol: 'van', on: 'Phan Phó Tổ', ...anh }), '2026-12-01'),
    // gửi bằng email của mình, để trống ô họ tên người dự → người gửi
    dayOn(thcsRow(2, { oe: em('gv.su'), om: 101601, og: 'Tổ KHXH', obsCol: 'khxh', on: '', ...anh }), '2026-11-20'),
    dayOn(thcsRow(3, { oe: em('gv.su'), om: 101601, og: 'Tổ KHXH', obsCol: 'khxh', on: 'Trần Thị Sử', ...dong }), '2026-11-20'),
    // BGH và khách mời: không phải người trong danh sách độ phủ
    dayOn(thcsRow(4, { oe: em('pht.thcs'), om: 100193, og: 'Ban Giám Hiệu', obsCol: 'bgh', on: 'Đỗ Thị Thường Trực', ...dong }), '2026-12-03'),
    dayOn(thcsRow(5, { oe: 'khach@gmail.com', om: null, og: 'Tổ Toán', obsCol: 'toan', on: 'Khách Mời Ngoài', ...anh }), '2026-12-04'),
  ] });
  const L = S.scope('L_thcs').doc;
  const kOf = name => L.staff.find(s => s.name === name)?.k;

  test('phạm vi cấp: theo người được ghi ở ô người dự (gửi hộ → người được ghi), mọi tiết của cấp; chỉ người trong danh sách độ phủ', () => {
    assert.deepEqual(L.obsDays, {
      [kOf('Nguyễn Thị Toán')]: ['2026-12-08'],
      [kOf('Phan Phó Tổ')]: ['2026-12-01'],
      [kOf('Trần Thị Sử')]: ['2026-11-20'],
    });
    assert.ok(kOf('Nguyễn Thị Văn') && !(kOf('Nguyễn Thị Văn') in L.obsDays), 'người GỬI HỘ không được tính là đã đi dự');
    const keys = new Set(L.staff.map(staffObsKey));
    assert.ok(Object.keys(L.obsDays).every(k => keys.has(k)), 'không có khóa của BGH / khách mời');
  });

  test('phạm vi tổ: chỉ thành viên của tổ, gồm cả ngày dự tiết của TỔ KHÁC (phiếu của phạm vi tổ không có tiết đó)', () => {
    const T = S.scope(scopeIdTo('thcs', 'Tổ Toán'));
    assert.deepEqual(T.doc.obsDays, { [kOf('Nguyễn Thị Toán')]: ['2026-12-08'] });
    assert.ok(!S.recsOf(T.id).some(r => r.day === '2026-12-08'), 'tiết Ngữ văn không nằm trong phiếu của phạm vi tổ Toán');
    const V = S.scope(scopeIdTo('thcs', 'Tổ Ngữ văn')).doc;
    assert.deepEqual(V.obsDays, { [kOf('Phan Phó Tổ')]: ['2026-12-01'] });
    const vKeys = new Set(V.staff.map(staffObsKey));
    assert.ok(Object.keys(V.obsDays).every(k => vKeys.has(k)));
    assert.ok(Object.values(V.obsDays).flat().every(d => /^\d{4}-\d{2}-\d{2}$/.test(d)), 'chỉ có ngày – không kèm tiết, điểm, người được dự');
  });

  test('phạm vi cá nhân không có obsDays', () => {
    assert.ok(!('obsDays' in S.pScope('gv.su').doc));
  });
});

describe('buildScopes – obsDays: ai được tính đã đi dự (họ tên so khớp như bộ ghép, không bao giờ là GV dạy)', () => {
  const dayOn = (r, iso) => {
    const [y, m, d] = iso.split('-').map(Number);
    r.c[13] = { v: `Date(${y},${m - 1},${d})`, f: `${d}/${m}/${y}` };
    r.c[0] = { v: `Date(${y},${m - 1},${d},16,0,0)`, f: `${d}/${m}/${y} 16:00:00` };
    return r;
  };
  const extra = [
    [101901, 'Nguyễn Thị Thu', 'THCS', 'Tổ Toán THCS', 'Giáo viên Toán', em('thu.toan')],
    [101902, 'Nguyễn Thị Thư', 'THCS', 'Tổ Ngữ văn THCS', 'Giáo viên Ngữ văn', em('thu.van')],
    [101903, 'Nguyễn Thị Thúy', 'THCS', 'Tổ Toán THCS', 'Giáo viên Toán', em('thuy.toan')],
    [101904, 'Nguyễn Thị Thùy', 'THCS', 'Tổ Ngữ văn THCS', 'Giáo viên Ngữ văn', em('thuy.van')],
    [101905, 'Lê Văn Trùng', 'THCS', 'Tổ Toán THCS', 'Giáo viên Toán', em('trung.toan')],
    [101906, 'Lê Văn Trùng', 'THCS', 'Tổ Ngữ văn THCS', 'Giáo viên Ngữ văn', em('trung.van')],
    [101907, 'Đỗ Thị Thượng Trực', 'THCS', 'Tổ Toán THCS', 'Giáo viên Toán', em('thuong.toan')],
  ];
  const anh = { tm: 100081, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Đỗ Thị Ánh' };
  const dong = { tm: 101465, tg: 'Tổ Ngữ văn', teachCol: 'van', tn: 'Trần Hai Dòng' };
  const van = { oe: em('totruong.van'), og: 'Tổ Ngữ văn', obsCol: 'van' };
  const thu = { tm: 101902, tg: 'Tổ Ngữ văn', teachCol: 'van', tn: 'Nguyễn Thị Thư' };
  const S = scenario({ thcsStaff: [...THCS_STAFF_ROWS, ...extra], thcsRows: [
    // gửi hộ, ô mã ghi mã của NGƯỜI GỬI → người được ghi (Thư), không phải người gửi, không phải Thu (khác dấu mũ/móc)
    dayOn(thcsRow(0, { ...van, om: 101611, on: 'Nguyễn Thị Thư', ...anh }), '2026-11-02'),
    // gửi hộ, không ghi mã → Thúy, không phải Thùy (khác dấu thanh)
    dayOn(thcsRow(1, { ...van, om: null, on: 'Nguyễn Thị Thúy', ...anh }), '2026-11-03'),
    // ô người dự điền nhầm họ tên GV dạy, gửi từ email người dự kèm mã của mình → người dự (bộ ghép theo email / mã), không phải GV dạy
    dayOn(thcsRow(2, { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Đỗ Thị Ánh', ...anh }), '2026-11-04'),
    // như trên nhưng gửi bằng gmail, không mã → không ai (không bao giờ là GV dạy)
    dayOn(thcsRow(3, { oe: 'nguoi.du@gmail.com', om: null, og: 'Tổ Toán', obsCol: 'toan', on: 'Đỗ Thị Ánh', ...anh }), '2026-11-05'),
    // GV gửi hộ cho thành viên BGH (mã của người gửi, tổ người dự “Ban Giám Hiệu”) → BGH (không có trong danh sách): không phải
    // người gửi, không phải “Đỗ Thị Thượng Trực” (chỉ khác dấu)
    dayOn(thcsRow(4, { oe: em('gv.anh'), om: 100081, og: 'Ban Giám Hiệu', obsCol: 'bgh', on: 'Đỗ Thị Thường Trực', ...dong }), '2026-11-06'),
    // gửi từ email của mình, ô họ tên trống, mã gõ sai (không của ai) → người gửi
    dayOn(thcsRow(5, { oe: em('gv.su'), om: 10160, og: 'Tổ KHXH', obsCol: 'khxh', on: '', ...anh }), '2026-11-09'),
    // gửi từ email của mình, ô họ tên trống, mã của NGƯỜI KHÁC → không ai
    dayOn(thcsRow(6, { oe: em('gv.toan2'), om: 101601, og: 'Tổ Toán', obsCol: 'toan', on: '', ...dong }), '2026-11-10'),
    // gửi hộ cho người trùng họ tên ở hai tổ, không mã → cả hai
    dayOn(thcsRow(7, { ...van, om: null, on: 'Lê Văn Trùng', ...anh }), '2026-11-11'),
    // gõ không dấu, họ tên chỉ có một cách viết → người đó
    dayOn(thcsRow(8, { ...van, om: null, on: 'Phan Pho To', ...anh }), '2026-11-12'),
    // gõ không dấu, nhiều cách viết (Thu / Thư) → không ai
    dayOn(thcsRow(9, { ...van, om: null, on: 'Nguyen Thi Thu', ...anh }), '2026-11-13'),
    // gmail, ô người dự và ô mã đều là của GV dạy (bộ ghép: người dự = GV dạy) → không ai
    dayOn(thcsRow(10, { oe: 'nguoi.khac@gmail.com', om: 100081, og: 'Tổ Toán', obsCol: 'toan', on: 'Đỗ Thị Ánh', ...anh }), '2026-11-16'),
    // GV dạy “Nguyễn Thị Thư”, gửi hộ cho “Nguyễn Thị Thu” (chỉ khác dấu với GV dạy – KHÔNG phải điền nhầm ô): mã của Thu / không mã /
    // mã của người gửi → Thu
    dayOn(thcsRow(11, { ...van, om: 101901, on: 'Nguyễn Thị Thu', ...thu }), '2026-11-17'),
    dayOn(thcsRow(12, { ...van, om: null, on: 'Nguyễn Thị Thu', ...thu }), '2026-11-18'),
    dayOn(thcsRow(13, { ...van, om: 101611, on: 'Nguyễn Thị Thu', ...thu }), '2026-11-19'),
    // hai người trùng họ tên: GV dạy “Lê Văn Trùng” (Toán) và người dự cùng họ tên (Ngữ văn) ghi mã của mình, người khác gửi → người dự
    dayOn(thcsRow(14, { ...van, om: 101906, on: 'Lê Văn Trùng', tm: 101905, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Lê Văn Trùng' }), '2026-11-20'),
    // ô người dự điền nhầm họ tên GV dạy theo DS, ô GV dạy lại viết khác (“Đỗ Ánh”, ghép theo mã) → người dự theo email / mã
    dayOn(thcsRow(15, { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Đỗ Thị Ánh', ...anh, tn: 'Đỗ Ánh' }), '2026-11-23'),
  ] });
  const L = S.scope('L_thcs').doc;
  const kOf = (name, group) => {
    const hit = L.staff.filter(s => s.name === name && (!group || s.group === group));
    assert.equal(hit.length, 1, `${name} ${group || ''}`);
    return hit[0].k;
  };

  test('phạm vi cấp', () => {
    assert.deepEqual(L.obsDays, {
      [kOf('Nguyễn Thị Thư')]: ['2026-11-02'],
      [kOf('Nguyễn Thị Thu')]: ['2026-11-17', '2026-11-18', '2026-11-19'],
      [kOf('Nguyễn Thị Thúy')]: ['2026-11-03'],
      [kOf('Nguyễn Thị Toán')]: ['2026-11-04', '2026-11-23'],
      [kOf('Trần Thị Sử')]: ['2026-11-09'],
      [kOf('Lê Văn Trùng', 'Tổ Toán')]: ['2026-11-11'],
      [kOf('Lê Văn Trùng', 'Tổ Ngữ văn')]: ['2026-11-11', '2026-11-20'],
      [kOf('Phan Phó Tổ')]: ['2026-11-12'],
    });
    for (const n of ['Nguyễn Thị Thùy', 'Đỗ Thị Ánh', 'Nguyễn Thị Văn', 'Đỗ Thị Thượng Trực', 'Phạm Văn Toán Hai']) {
      assert.ok(!(kOf(n) in L.obsDays), n);
    }
  });

  test('phạm vi tổ: chỉ thành viên; không nhận ngày của người khác chỉ vì họ tên bỏ dấu giống nhau', () => {
    assert.deepEqual(S.scope(scopeIdTo('thcs', 'Tổ Toán')).doc.obsDays, {
      [kOf('Nguyễn Thị Thu')]: ['2026-11-17', '2026-11-18', '2026-11-19'],
      [kOf('Nguyễn Thị Thúy')]: ['2026-11-03'],
      [kOf('Nguyễn Thị Toán')]: ['2026-11-04', '2026-11-23'],
      [kOf('Lê Văn Trùng', 'Tổ Toán')]: ['2026-11-11'],
    });
    assert.deepEqual(S.scope(scopeIdTo('thcs', 'Tổ Ngữ văn')).doc.obsDays, {
      [kOf('Nguyễn Thị Thư')]: ['2026-11-02'],
      [kOf('Lê Văn Trùng', 'Tổ Ngữ văn')]: ['2026-11-11', '2026-11-20'],
      [kOf('Phan Phó Tổ')]: ['2026-11-12'],
    });
  });

  test('khóa obd chỉ ở máy chủ: phiếu trong phạm vi cấp / tổ không có trường mới', () => {
    for (const id of ['L_thcs', scopeIdTo('thcs', 'Tổ Toán')]) {
      assert.ok(S.recsOf(id).every(r => !('obd' in r) && !('obs' in r) && !('oc' in r)), id);
    }
  });

  test('CÙNG quy tắc cho người đi dự ở mọi nơi: op trên phiếu (tab “Giáo viên đi dự giờ”, “Tra cứu”, “Người đi dự giờ nhiều nhất”) = người duy nhất được tính', () => {
    const ids = S.thcs.records.map(r => r.id);
    const byId = new Map(S.recsOf('L_thcs').map(r => [r.id, r]));
    const bgh = L.bgh.find(b => b.name === 'Đỗ Thị Thường Trực')?.k;
    assert.ok(bgh);
    assert.deepEqual(ids.map(id => byId.get(id).op), [
      kOf('Nguyễn Thị Thư'), kOf('Nguyễn Thị Thúy'), kOf('Nguyễn Thị Toán'), '', bgh, kOf('Trần Thị Sử'), '',
      '', // 7: hai người trùng họ tên, không mã → không chọn ai (danh sách chưa đi dự tính cho cả hai)
      kOf('Phan Phó Tổ'), '', '', kOf('Nguyễn Thị Thu'), kOf('Nguyễn Thị Thu'), kOf('Nguyễn Thị Thu'), kOf('Lê Văn Trùng', 'Tổ Ngữ văn'),
      kOf('Nguyễn Thị Toán'),
    ]);
    assert.ok(!S.recsOf('L_thcs').some(r => r.op === kOf('Nguyễn Thị Văn')), 'người GỬI HỘ không phải người đi dự của phiếu nào');
    // tổ người dự theo người đi dự: gửi hộ Thúy (Tổ Toán) – ô tổ người dự ghi Tổ Ngữ văn (tổ người gửi) → Tổ Toán
    assert.deepEqual([byId.get(ids[1]).og, byId.get(ids[1]).ogf], ['Tổ Toán', 'Tổ Ngữ văn']);
    assert.deepEqual([byId.get(ids[7]).og, byId.get(ids[7]).ogf], ['Tổ Ngữ văn', undefined], 'trùng họ tên không mã → giữ tổ ghi trên phiếu');
  });

  test('“Của tôi”: phiếu ở vai người dự thuộc người được ghi (không phải người gửi); trùng họ tên không mã → không ai', () => {
    const ids = S.thcs.records.map(r => r.id);
    const o = (...is) => is.map(i => `o:${ids[i]}`), t = (...is) => is.map(i => `t:${ids[i]}`);
    const want = {
      'totruong.van': [], // gửi hộ 9 phiếu, không tự dự phiếu nào
      'thu.van': [...o(0), ...t(11, 12, 13)],
      'thu.toan': o(11, 12, 13),
      'thuy.toan': o(1),
      'thuy.van': [],
      'totruong.toan': o(2, 15),
      'gv.anh': t(0, 1, 2, 3, 5, 7, 8, 9, 10, 15), // phiếu 3, 10: chính GV dạy ở ô người dự / mã → chỉ là tiết của mình
      'gv.su': o(5),
      'gv.toan2': [], // ô họ tên trống, mã của người khác
      'pht.thcs': o(4),
      'photo': o(8),
      'haidong': t(4, 6),
      'trung.toan': t(14),
      'trung.van': o(14),
    };
    for (const [who, list] of Object.entries(want)) assert.deepEqual(S.relOf(who), list.sort(), who);
  });
});

describe('Hồi quy – người đi dự: tài khoản chỉ có email, họ tên gõ sai kèm mã, mã hiển thị (om/omf), nhãn ở phạm vi tổ, số liệu dry-run', () => {
  const MOI = 'moi@truong.vn';
  const tihRows = [
    // 0: tài khoản chỉ có email (Phân quyền “Giáo viên”, không có trong DS) tự dự – ghi họ tên của mình (không khớp ai trong DS)
    tihRow(0, { oe: MOI, om: null, og: 'Tổ 1', obsCol: 'to1', on: 'Cô Giáo Mới', tm: 100131, tg: 'Tổ 1', teachCol: 'to1', tn: 'Phạm Văn Hai' }),
    // 1: … gửi hộ một người có trong DS → người được ghi
    tihRow(1, { oe: MOI, om: null, og: 'Tổ 1', obsCol: 'to1', on: 'Lý Văn Sáu', tm: 100132, tg: 'Tổ 1', teachCol: 'to1', tn: 'Đỗ Thị Ba' }),
    // 2: … ô người dự trống, ô mã ghi mã của NGƯỜI KHÁC → không ai
    tihRow(2, { oe: MOI, om: 100130, og: 'Tổ 1', obsCol: 'to1', on: '', tm: 100131, tg: 'Tổ 1', teachCol: 'to1', tn: 'Phạm Văn Hai' }),
    // 3: … họ tên lạ + mã của một người có TÊN GỌI khác → không ai (không đoán)
    tihRow(3, { oe: MOI, om: 100131, og: 'Tổ 1', obsCol: 'to1', on: 'Khách Mời Lạ', tm: 100132, tg: 'Tổ 1', teachCol: 'to1', tn: 'Đỗ Thị Ba' }),
    // 4: họ tên gõ sai (Lí ≠ Lý) + mã đúng của Sáu, người gửi là đồng nghiệp có trong DS → Sáu
    tihRow(4, { oe: em('gv.hai'), om: 100136, og: 'Tổ 1', obsCol: 'to1', on: 'Lí Văn Sáu', tm: 100132, tg: 'Tổ 1', teachCol: 'to1', tn: 'Đỗ Thị Ba' }),
    // 5: … người gửi ngoài DS → cũng Sáu (không phụ thuộc người gửi)
    tihRow(5, { oe: 'ai.do@ngoai.vn', om: 100136, og: 'Tổ 1', obsCol: 'to1', on: 'Lí Văn Sáu', tm: 100131, tg: 'Tổ 1', teachCol: 'to1', tn: 'Phạm Văn Hai' }),
    // 6: gửi hộ, ô mã ghi mã CỦA NGƯỜI GỬI (Hai) → tính cho Sáu; mã đó không hiển thị như mã của Sáu
    tihRow(6, { oe: em('gv.hai'), om: 100131, og: 'Tổ 1', obsCol: 'to1', on: 'Lý Văn Sáu', tm: 100130, tg: 'Tổ 1', teachCol: 'to1', tn: 'Nguyễn Thị Một' }),
    // 7: tự dự, mã của mình → giữ mã
    tihRow(7, { oe: em('totruong1'), om: 100130, og: 'Tổ 1', obsCol: 'to1', on: 'Nguyễn Thị Một', tm: 100131, tg: 'Tổ 1', teachCol: 'to1', tn: 'Phạm Văn Hai' }),
    // 8: GV tổ khác (Bốn – Tổ Tiếng Anh) dự tiết của Tổ 1, ô người dự “Không rõ” → người gửi (Bốn)
    tihRow(8, { oe: em('gv.bon'), om: null, og: 'Tổ Tiếng Anh', obsCol: 'ta', on: 'Không rõ', tm: 100131, tg: 'Tổ 1', teachCol: 'to1', tn: 'Phạm Văn Hai' }),
    // 9: BGH dự tiết của Tổ 1
    tihRow(9, { oe: em('pho.tih'), om: 100191, og: 'Ban Giám hiệu', obsCol: 'bgh', on: 'Trần Thị Phó', tm: 100132, tg: 'Tổ 1', teachCol: 'to1', tn: 'Đỗ Thị Ba' }),
  ];
  const thcsRows = [
    // 0: hai người trùng họ tên “Ninh Thị Lan Anh”, phiếu không ghi mã của ai
    thcsRow(0, { oe: em('tv.bgh'), om: null, og: 'Tổ Toán', obsCol: 'toan', on: 'Ninh Thị Lan Anh', tm: 100081, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Đỗ Thị Ánh' }),
  ];
  const S = scenario({ tihRows, thcsRows, roles: [[MOI, 'Giáo viên', 'Tiểu học', '', '']] });
  const ids = S.tih.records.map(r => r.id);
  const L = i => S.recsOf('L_tih').find(r => r.id === ids[i]);
  const o = (...is) => is.map(i => `o:${ids[i]}`);

  test('tài khoản chỉ có email: phiếu tự gửi ghi họ tên không khớp ai trong DS → của họ; gửi hộ người trong DS → người được ghi', () => {
    assert.deepEqual(S.relOf(MOI), o(0));
    assert.ok(S.relOf('gv.sau').includes(o(1)[0]));
    assert.ok(L(0).op && L(0).op !== L(1).op);
  });
  test('ô người dự trống + mã người khác, hoặc họ tên lạ + mã của người có tên gọi khác → không tính cho ai', () => {
    for (const i of [2, 3]) assert.equal(L(i).op, '', `phiếu ${i}`);
    assert.ok(!S.relOf('totruong1').includes(o(2)[0]) && !S.relOf('gv.hai').includes(o(3)[0]));
    assert.ok(!S.relOf(MOI).includes(o(2)[0]) && !S.relOf(MOI).includes(o(3)[0]));
  });
  test('họ tên gõ sai + mã đúng của người có cùng tên gọi → người đó, dù người gửi là đồng nghiệp trong DS hay người ngoài', () => {
    const sau = S.relOf('gv.sau');
    for (const x of o(4, 5)) assert.ok(sau.includes(x), x);
    assert.ok(!S.relOf('gv.hai').some(x => o(4, 5).includes(x)));
    assert.equal(L(4).op, L(5).op);
    assert.equal(L(4).op, L(1).op, 'cùng một người với phiếu ghi đúng họ tên');
  });
  test('mã người dự hiển thị chỉ là mã của người được tính: gửi hộ ghi mã người gửi → om trống + omf (bản gốc); formRecord khôi phục', () => {
    assert.deepEqual([L(6).om, String(L(6).omf)], ['', '100131']);
    assert.equal(String(L(7).om), '100130');
    assert.ok(!('omf' in L(7)));
    assert.equal(String(formRecord(L(6)).om), '100131');
    assert.ok(!('omf' in formRecord(L(6))));
    assert.equal(L(2).om, '', 'không ai được tính → mã cũng không gắn cho ai');
    for (const p of S.res.people) for (const r of S.recsOf(`P_${p.key}`)) assert.ok(!('omf' in r), 'phạm vi cá nhân không có omf');
    const r6 = S.pRecs('gv.sau').find(r => r.id === ids[6]);
    assert.equal(r6.om, '');
    assert.ok(!S.pRecs('gv.hai').some(r => r.id === ids[6]), 'người gửi hộ không nhận phiếu');
  });
  test('phạm vi tổ: người đi dự ở tổ khác / BGH có họ tên + tổ theo DS (ident) – kể cả khi ô người dự ghi “Không rõ”', () => {
    const T = S.scope('T_tih_to-1');
    const ident = T.doc.ident || [];
    const byK = new Map(ident.map(x => [x.k, x]));
    assert.deepEqual(byK.get(L(8).op), { k: L(8).op, name: 'Hoàng Văn Bốn', group: 'Tổ Tiếng Anh' });
    assert.deepEqual(byK.get(L(9).op), { k: L(9).op, name: 'Trần Thị Phó', group: TO_BGH });
    assert.ok(!byK.has(L(7).op), 'thành viên tổ không lặp lại trong ident');
    const own = new Set(T.doc.staff.map(s => s.k));
    assert.ok(ident.every(x => !own.has(x.k)));
    assert.ok(!('ident' in S.scope('L_tih').doc), 'phạm vi cấp đã có DS đầy đủ');
  });
  test('số liệu người đi dự (dry-run) theo người được tính, như dashboard', () => {
    const m = S.res.stats.match;
    assert.equal(m.tih.observed, 8, 'phiếu 0, 1, 4–9');
    assert.deepEqual(m.tih.unmatchedObservers, { 'Không rõ': 1, 'Khách Mời Lạ': 1 });
    assert.deepEqual(m.tih.unmatchedWhy, { 'Không rõ': { code: 1 }, 'Khách Mời Lạ': { code: 1 } }, 'lý do: mã người dự là của người khác');
    assert.deepEqual(m.tih.sharedObservers, {});
    assert.deepEqual([m.thcs.observed, m.thcs.sharedObservers], [0, { 'Ninh Thị Lan Anh': 1 }]);
    assert.deepEqual(m.thcs.unmatchedObservers, {});
    assert.equal(S.recsOf('L_thcs')[0].op, '');
  });
});

describe('Hồi quy – người đi dự: mã phải đi kèm họ tên gần giống, ô ghi GV dạy, tài khoản chỉ có email, onx, lý do không tính, ident', () => {
  const MOI = 'moi@truong.vn';
  const tihStaff = [...TIH_STAFF_ROWS,
    [100701, 'Phan Thị Lan', 'Tiểu học', 'Tổ 1', 'GVCN 1A7', em('gv.lan')],
    [100702, 'Trần Thị Lan', 'Tiểu học', 'Tổ 1', 'GVCN 1A8', em('gv.lan2')],
    [100703, 'Trần Thị Lân', 'Tiểu học', 'Tổ 1', 'GVCN 1A9', em('gv.lan3')]];
  const ba = { tm: 100132, tg: 'Tổ 1', teachCol: 'to1', tn: 'Đỗ Thị Ba' };
  const sau = { tm: 100136, tg: 'Tổ 1', teachCol: 'to1', tn: 'Lý Văn Sáu' };
  const khoa = { tm: 100463, tg: 'Tổ KHCN', teachCol: 'tg', tn: 'Lê Thị Khoa' };
  const to1 = { og: 'Tổ 1', obsCol: 'to1' };
  const tihRows = [
    // 0: gõ sai họ tên của chính mình (Phan → Phạm) + mã của đồng nghiệp cùng tên gọi → không ai (không đoán là đồng nghiệp)
    tihRow(0, { oe: em('gv.lan'), om: 100702, ...to1, on: 'Phạm Thị Lan', ...ba }),
    // 1: gửi hộ, họ tên gõ sai một chữ + mã đúng của người được ghi (cùng tên gọi với người gửi) → người được ghi
    tihRow(1, { oe: em('gv.lan'), om: 100702, ...to1, on: 'Trầnn Thị Lan', ...ba }),
    // 2: người gửi (thư ký) ghi họ tên khách có cùng tên gọi với GV dạy + mã của GV dạy → không ai (không tính cho người gửi)
    tihRow(2, { oe: em('gv.nam'), om: 100136, ...to1, on: 'Vũ Minh Sáu', ...sau }),
    // 3: ô người dự chép họ tên GV dạy → người gửi; ô đó không dùng làm nhãn (onx)
    tihRow(3, { oe: em('gv.hai'), om: null, ...to1, on: 'Lý Văn Sáu', ...sau }),
    // 4: họ tên GV dạy gõ sai một chữ + mã GV dạy → như 3
    tihRow(4, { oe: em('gv.hai'), om: 100136, ...to1, on: 'Lí Văn Sáu', ...sau }),
    // 5: tài khoản chỉ có email, họ tên của mình + mã không của ai → của họ
    tihRow(5, { oe: MOI, om: 999999, ...to1, on: 'Cô Giáo Mới', ...ba }),
    // 6: … họ tên có dấu chỉ khác dấu thanh với một người trong DS (Sấu ≠ Sáu) → của họ (giữ dấu: không phải người trong DS)
    tihRow(6, { oe: MOI, om: null, ...to1, on: 'Lý Văn Sấu', ...ba }),
    // 7: … gõ không dấu, khớp đúng một người trong DS khi bỏ dấu → người đó (gửi hộ)
    tihRow(7, { oe: MOI, om: null, ...to1, on: 'Ly Van Sau', ...ba }),
    // 8, 9: dự tiết của Tổ KHCN – BGH và GV Tổ 1
    tihRow(8, { oe: em('tvbgh.tih'), om: 100935, og: 'Ban Giám hiệu', obsCol: 'bgh', on: 'Võ Thị Thành', ...khoa }),
    tihRow(9, { oe: em('gv.hai'), om: 100131, ...to1, on: 'Phạm Văn Hai', ...khoa }),
    // 10: ô người dự trống, người gửi ngoài DS → không ai (lý do: không xác định được người gửi)
    tihRow(10, { oe: 'ai.do@ngoai.vn', om: null, ...to1, on: '', ...ba }),
    // 11: gõ không dấu, khớp hai cách viết (Lan / Lân) → không ai (lý do: nhiều cách viết)
    tihRow(11, { oe: em('gv.hai'), om: null, ...to1, on: 'Tran Thi Lan', ...ba }),
  ];
  const S = scenario({ tihStaff, tihRows, thcsRows: [], roles: [[MOI, 'Giáo viên', 'Tiểu học', '', '']] });
  const ids = S.tih.records.map(r => r.id);
  const L = i => S.recsOf('L_tih').find(r => r.id === ids[i]);
  const has = (local, rel, i) => S.relOf(local).includes(`${rel}:${ids[i]}`);

  test('họ tên gõ sai + mã: chỉ tính cho người có mã khi họ tên gần giống người đó', () => {
    assert.equal(L(0).op, '');
    assert.ok(!has('gv.lan2', 'o', 0) && !has('gv.lan', 'o', 0), 'không tính cho đồng nghiệp có mã, cũng không cho người gửi');
    assert.ok(has('gv.lan2', 'o', 1) && !has('gv.lan', 'o', 1), 'gửi hộ: tính cho người được ghi');
    assert.equal(L(2).op, '');
    assert.ok(!has('gv.nam', 'o', 2), 'người gửi không nhận phiếu ghi người khác');
    assert.ok(has('gv.sau', 't', 2) && !has('gv.sau', 'to', 2), 'GV dạy không được tính đi dự tiết của mình');
  });
  test('ô người dự ghi GV dạy của tiết (đúng / gõ sai + mã GV dạy) → người gửi, ô đó không phải nhãn (onx)', () => {
    for (const i of [3, 4]) {
      assert.ok(has('gv.hai', 'o', i), `phiếu ${i}`);
      assert.equal(L(i).op, L(9).op, `phiếu ${i}: người đi dự = Hai`);
      assert.equal(L(i).onx, 1, `phiếu ${i}`);
    }
    assert.ok(!('onx' in L(1)) && !('onx' in L(9)), 'ô người dự ghi đúng người được tính → không có onx');
    assert.equal(L(10).onx, 1, 'ô trống');
    assert.ok(!('onx' in formRecord(L(3))), 'formRecord bỏ onx');
    assert.equal(S.pRecs('gv.sau').find(r => r.id === ids[3])?.onx, 1, 'phạm vi cá nhân giữ onx');
    assert.equal(S.pRecs('gv.sau').find(r => r.id === ids[3])?.opn, 'Phạm Văn Hai', 'opn: người được tính đi dự');
  });
  test('tài khoản chỉ có email: họ tên của mình (kể cả chỉ khác dấu thanh với người trong DS) → của họ; gõ không dấu khớp người trong DS → người đó', () => {
    assert.ok(has(MOI, 'o', 5) && has(MOI, 'o', 6));
    assert.ok(!has('gv.sau', 'o', 6));
    assert.ok(has('gv.sau', 'o', 7) && !has(MOI, 'o', 7));
  });
  test('lý do phiếu không tính cho ai (dry-run)', () => {
    const m = S.res.stats.match.tih;
    assert.deepEqual(m.unmatchedWhy, { 'Phạm Thị Lan': { code: 1 }, 'Vũ Minh Sáu': { code: 1 }, 'Không rõ': { sender: 1 }, 'Tran Thi Lan': { spelling: 1 } });
    assert.deepEqual(Object.keys(m.unmatchedObservers).sort(), Object.keys(m.unmatchedWhy).sort());
  });
  test('ident của phạm vi tổ chỉ gồm người ngoài tổ đã dự tiết CỦA TỔ ĐÓ', () => {
    const ta = S.scope('T_tih_to-khcn'), t1 = S.scope('T_tih_to-1');
    assert.ok(ta && t1);
    assert.ok(S.recsOf('T_tih_to-khcn').some(r => r.id === ids[8]), 'tiết của Tổ KHCN');
    const kThanh = L(8).op, kHai = L(9).op;
    assert.ok(kThanh && kHai);
    const byK = new Map((ta.doc.ident || []).map(x => [x.k, x]));
    assert.deepEqual(byK.get(kThanh), { k: kThanh, name: 'Võ Thị Thành', group: TO_BGH });
    assert.deepEqual(byK.get(kHai), { k: kHai, name: 'Phạm Văn Hai', group: 'Tổ 1' });
    assert.ok(!(t1.doc.ident || []).some(x => x.k === kThanh), 'BGH chỉ dự tiết tổ khác → không có trong ident của Tổ 1');
    assert.ok(!(t1.doc.ident || []).some(x => x.k === kHai), 'thành viên tổ không nằm trong ident');
  });
});

describe('Hồi quy – người đi dự chỉ theo chính phiếu (cùng các ô → cùng kết quả dù ai gửi); ô ghi GV dạy; GV tự gửi; nhãn ngoài danh sách (ident, opn)', () => {
  const OUT = 'ai.do@ngoai.vn';
  const tihStaff = [...TIH_STAFF_ROWS,
    [100701, 'Phan Thị Lan', 'Tiểu học', 'Tổ 1', 'GVCN 1A7', em('gv.lan')],
    [100702, 'Trần Thị Lan', 'Tiểu học', 'Tổ 1', 'GVCN 1A8', em('gv.lan2')],
    [100703, 'Trần Thị Lân', 'Tiểu học', 'Tổ 1', 'GVCN 1A9', em('gv.lan3')],
    [100704, 'Đinh Văn Nghỉ', 'Tiểu học', 'Tổ 1', 'GVCN 1A10', em('gv.nghi')],
    [100705, 'Hà Thị Trùng', 'Tiểu học', 'Tổ 1', 'GVCN 1A11', em('gv.trung1')],
    [100706, 'Hà Thị Trùng', 'Tiểu học', 'Tổ 1', 'GVCN 1A12', em('gv.trung2')]];
  const ba = { tm: 100132, tg: 'Tổ 1', teachCol: 'to1', tn: 'Đỗ Thị Ba' };
  const sau = { tm: 100136, tg: 'Tổ 1', teachCol: 'to1', tn: 'Lý Văn Sáu' };
  const to1 = { og: 'Tổ 1', obsCol: 'to1' };
  const tihRows = [
    // 0, 1: họ tên không có trong DS + mã của người cùng tên gọi mà họ tên khác hẳn; người gửi ngoài DS / biểu mẫu không thu email
    tihRow(0, { oe: OUT, om: 100702, ...to1, on: 'Phạm Thị Lan', ...ba }),
    tihRow(1, { oe: null, om: 100702, ...to1, on: 'Phạm Thị Lan', ...ba }),
    // 2: gõ không dấu khớp hai cách viết (Lan / Lân) + mã của người gửi (không phải một trong hai)
    tihRow(2, { oe: em('gv.lan'), om: 100701, ...to1, on: 'Tran Thi Lan', ...ba }),
    // 3, 4: gửi hộ đồng nghiệp, họ tên gõ sai + mã của người gửi (3) – cùng các ô do người khác gửi (4)
    tihRow(3, { oe: em('gv.lan'), om: 100701, ...to1, on: 'Trầnn Thị Lan', ...ba }),
    tihRow(4, { oe: em('gv.hai'), om: 100701, ...to1, on: 'Trầnn Thị Lan', ...ba }),
    // 5: khách mời cùng tên gọi + mã của người gửi
    tihRow(5, { oe: em('gv.lan'), om: 100701, ...to1, on: 'Nguyễn Văn Lan', ...ba }),
    // 6–8: họ tên của chính người gửi gõ sai / ghi phần cuối + mã của mình
    tihRow(6, { oe: em('gv.lan'), om: 100701, ...to1, on: 'Phann Thị Lan', ...ba }),
    tihRow(7, { oe: em('gv.lan'), om: 100701, ...to1, on: 'Thị Lan', ...ba }),
    tihRow(8, { oe: em('gv.hai'), om: 100131, ...to1, on: 'Phạm Văn Hà', ...ba }),
    // 9, 10: một họ tên chép sang cả hai ô, GV dạy ghép theo mã là người khác cùng tổ (Sáu): người gửi ngoài DS (9) / trong DS (10)
    tihRow(9, { oe: OUT, om: null, ...to1, on: 'Phạm Văn Hai', tm: 100136, tg: 'Tổ 1', teachCol: 'to1', tn: 'Phạm Văn Hai' }),
    tihRow(10, { oe: em('gv.ba'), om: null, ...to1, on: 'Phạm Văn Hai', tm: 100136, tg: 'Tổ 1', teachCol: 'to1', tn: 'Phạm Văn Hai' }),
    // 11, 12: GV tự gửi phiếu tiết của mình – ô trống / ghi chính mình + mã của mình
    tihRow(11, { oe: em('gv.sau'), om: null, ...to1, on: '', ...sau }),
    tihRow(12, { oe: em('gv.sau'), om: 100136, ...to1, on: 'Lý Văn Sáu', ...sau }),
    // 13: ô người dự ghi GV dạy, ô GV dạy viết khác (mã GV dạy đúng), người gửi ngoài DS, mã người dự của Nguyễn Thị Một
    tihRow(13, { oe: OUT, om: 100130, ...to1, on: 'Lý Văn Sáu', tm: 100136, tg: 'Tổ 1', teachCol: 'to1', tn: 'Lý Vn Sáu' }),
    // 14: BGH chỉ có trong DS THCS (Liên cấp) tự gửi phiếu Tiểu học, ô người dự chép họ tên GV dạy
    tihRow(14, { oe: em('chuyen.gia'), om: null, og: 'Ban Giám hiệu', obsCol: 'bgh', on: 'Lý Văn Sáu', ...sau }),
    // 15, 16: gửi hộ GV chỉ có trong DS THCS – có mã (15) / không mã (16)
    tihRow(15, { oe: em('gv.hai'), om: 100081, ...to1, on: 'Đỗ Thị Ánh', ...ba }),
    tihRow(16, { oe: em('gv.hai'), om: null, ...to1, on: 'Đỗ Thị Ánh', ...ba }),
    // 17: GV đã nghỉ việc tự gửi, ô người dự trống
    tihRow(17, { oe: em('gv.nghi'), om: null, ...to1, on: '', ...sau }),
    // 18: Hai dự tiết của Sáu, ô người dự chép họ tên Sáu; 19: Hai ghi đúng họ tên mình
    tihRow(18, { oe: em('gv.hai'), om: null, ...to1, on: 'Lý Văn Sáu', ...sau }),
    tihRow(19, { oe: em('gv.hai'), om: 100131, ...to1, on: 'Phạm Văn Hai', ...sau }),
    // 20: GV dạy không có trong DS, ô người dự chép họ tên GV dạy kiểu không dấu → người gửi (onx)
    tihRow(20, { oe: em('gv.hai'), om: null, ...to1, on: 'Nguoi Moi Toanh', tm: 109999, tg: 'Tổ 1', teachCol: 'to1', tn: 'Người Mới Toanh' }),
    // 21–23: hai người trùng họ tên: một trong hai tự gửi, không mã (21); người khác gửi, không mã (22); người kia gửi hộ kèm mã (23)
    tihRow(21, { oe: em('gv.trung1'), om: null, ...to1, on: 'Hà Thị Trùng', ...ba }),
    tihRow(22, { oe: em('gv.hai'), om: null, ...to1, on: 'Hà Thị Trùng', ...ba }),
    tihRow(23, { oe: em('gv.trung2'), om: 100705, ...to1, on: 'Hà Thị Trùng', ...ba }),
  ];
  const S = scenario({ tihStaff, tihRows, thcsRows: [], status: { tih: { 'Đinh Văn Nghỉ': 'Nghỉ việc' } } });
  const ids = S.tih.records.map(r => r.id);
  const L = i => S.recsOf('L_tih').find(r => r.id === ids[i]);
  const has = (local, rel, i) => S.relOf(local).includes(`${rel}:${ids[i]}`);
  const P = (local, i) => S.pRecs(local).find(r => r.id === ids[i]);
  const kHai = () => L(19).op, kLan = () => L(6).op;

  test('mã của người khác + họ tên không gần giống người đó → không ai, dù người gửi ngoài DS hay biểu mẫu không thu email', () => {
    for (const i of [0, 1]) {
      assert.equal(L(i).op, '', `phiếu ${i}`);
      assert.ok(!has('gv.lan2', 'o', i), `phiếu ${i}: không tính cho người có mã`);
    }
  });
  test('cùng các ô → cùng kết quả dù ai gửi: họ tên gõ sai / khách mời + mã của người gửi → không ai', () => {
    for (const i of [2, 3, 4, 5]) assert.equal(L(i).op, '', `phiếu ${i}`);
    for (const i of [2, 3, 5]) assert.ok(!has('gv.lan', 'o', i), `phiếu ${i}: không tính cho người gửi`);
    assert.ok(!has('gv.lan2', 'o', 3) && !has('gv.lan2', 'o', 4) && !has('gv.lan3', 'o', 2));
    assert.equal(L(3).om, '', 'mã của người gửi không hiển thị như mã người đi dự');
    assert.equal(L(3).omf, '100701');
  });
  test('họ tên của chính người gửi gõ sai ≤ 2 ký tự / ghi phần cuối + mã của mình → người gửi', () => {
    for (const i of [6, 7]) { assert.ok(has('gv.lan', 'o', i), `phiếu ${i}`); assert.equal(L(i).op, kLan()); }
    assert.ok(has('gv.hai', 'o', 8));
    assert.equal(L(8).op, kHai());
  });
  test('một họ tên chép sang cả hai ô: người gửi trong DS → người gửi; ngoài DS → không ai (không dùng họ tên đó)', () => {
    assert.equal(L(9).op, '');
    assert.equal(L(9).onx, 1);
    assert.ok(!has('gv.hai', 'o', 9), 'không tính cho người mang họ tên ở ô người dự');
    assert.ok(has('gv.ba', 'o', 10) && !has('gv.hai', 'o', 10));
    assert.equal(L(10).onx, 1);
  });
  test('ô người dự ghi GV dạy (ô GV dạy viết khác), không xác định được người gửi → người có mã ở ô mã người dự', () => {
    assert.ok(has('totruong1', 'o', 13));
    assert.equal(L(13).onx, 1);
    assert.ok(!has('gv.sau', 'o', 13) && !has('gv.sau', 'to', 13));
  });
  test('ô người dự chép họ tên GV dạy (không có trong DS) kiểu không dấu → người gửi, onx', () => {
    assert.ok(has('gv.hai', 'o', 20));
    assert.equal(L(20).onx, 1);
    assert.equal(L(20).op, kHai());
  });
  test('hai người trùng họ tên, không ghi mã: người gửi là một trong hai → người gửi; người khác gửi → không ai trong bảng; có mã → người có mã', () => {
    assert.ok(has('gv.trung1', 'o', 21) && !has('gv.trung2', 'o', 21));
    assert.equal(L(22).op, '');
    assert.ok(!has('gv.trung1', 'o', 22) && !has('gv.trung2', 'o', 22) && !has('gv.hai', 'o', 22));
    assert.deepEqual(S.res.stats.match.tih.sharedObservers, { 'Hà Thị Trùng': 1 });
    assert.ok(has('gv.trung1', 'o', 23) && !has('gv.trung2', 'o', 23));
    assert.equal(L(21).op, L(23).op);
  });
  test('họ tên chỉ có trong DS cấp khác: có mã → người đó; không mã → không ai', () => {
    assert.ok(has('gv.anh', 'o', 15) && !has('gv.hai', 'o', 15));
    assert.equal(L(16).op, '');
    assert.ok(!has('gv.anh', 'o', 16) && !has('gv.hai', 'o', 16));
  });
  test('lý do phiếu không tính cho ai (dry-run): own khi GV dạy tự gửi phiếu tiết của mình', () => {
    const m = S.res.stats.match.tih;
    assert.deepEqual(m.unmatchedWhy, {
      'Phạm Thị Lan': { code: 2 }, 'Tran Thi Lan': { spelling: 1 }, 'Trầnn Thị Lan': { code: 2 }, 'Nguyễn Văn Lan': { code: 1 },
      'Phạm Văn Hai': { teacher: 1 }, 'Không rõ': { own: 1 }, 'Lý Văn Sáu': { own: 1 }, 'Đỗ Thị Ánh': { level: 1 },
    });
    assert.ok(!has('gv.sau', 'o', 11) && !has('gv.sau', 'o', 12) && !has('gv.sau', 'to', 12));
  });
  test('dữ liệu cấp: ident có họ tên theo DS của người đi dự ngoài danh sách cấp (BGH cấp khác, GV cấp khác, người đã nghỉ)', () => {
    const doc = S.scope('L_tih').doc, inList = new Set([...doc.staff, ...doc.bgh].map(x => x.k));
    const byK = new Map((doc.ident || []).map(x => [x.k, x]));
    assert.equal(byK.get(L(14).op)?.name, 'Nguyễn Chuyên Gia');
    assert.equal(byK.get(L(15).op)?.name, 'Đỗ Thị Ánh');
    assert.equal(byK.get(L(17).op)?.name, 'Đinh Văn Nghỉ');
    assert.equal(L(17).onx, 1);
    assert.ok(!inList.has(L(17).op), 'người đã nghỉ không có trong danh sách độ phủ');
    assert.ok((doc.ident || []).every(x => !inList.has(x.k)), 'ident chỉ gồm người ngoài danh sách cấp');
    assert.ok(!byK.has(kHai()), 'GV trong danh sách cấp không lặp lại ở ident');
    assert.ok(has('chuyen.gia', 'o', 14));
  });
  test('dữ liệu tổ: ident có cả người đi dự ở cấp khác / đã nghỉ (họ tên theo DS, không có tổ)', () => {
    const t1 = S.scope('T_tih_to-1');
    assert.ok(t1);
    const byK = new Map((t1.doc.ident || []).map(x => [x.k, x]));
    assert.deepEqual(byK.get(L(14).op), { k: L(14).op, name: 'Nguyễn Chuyên Gia' });
    assert.deepEqual(byK.get(L(15).op), { k: L(15).op, name: 'Đỗ Thị Ánh' });
    assert.deepEqual(byK.get(L(17).op), { k: L(17).op, name: 'Đinh Văn Nghỉ' });
    assert.ok(!byK.has(kHai()), 'thành viên tổ không nằm trong ident');
  });
  test('phạm vi cá nhân: giữ onx; opn = họ tên theo DS của người được tính đi dự khi ô người dự không cho biết / ghi khác', () => {
    const t18 = P('gv.sau', 18), o18 = P('gv.hai', 18), t19 = P('gv.sau', 19), t14 = P('gv.sau', 14), o14 = P('chuyen.gia', 14);
    assert.equal(t18.rel, 't'); assert.equal(t18.onx, 1); assert.equal(t18.opn, 'Phạm Văn Hai');
    assert.equal(o18.rel, 'o'); assert.equal(o18.opn, 'Phạm Văn Hai');
    assert.ok(!('opn' in t19) && !('onx' in t19), 'ô ghi đúng họ tên → không cần opn');
    assert.equal(t14.opn, 'Nguyễn Chuyên Gia');
    assert.equal(o14.opn, 'Nguyễn Chuyên Gia');
    assert.equal(P('gv.lan', 7).opn, 'Phan Thị Lan', 'ghi phần cuối họ tên → opn họ tên đầy đủ');
    const t9 = P('gv.sau', 9);
    assert.ok(t9 && t9.onx === 1 && !('opn' in t9), 'không ai được tính → không có opn');
    for (const p of S.res.people) for (const r of S.recsOf(`P_${p.key}`)) assert.ok(!('op' in r) && !('tp' in r), 'không lộ khóa nhân thân');
    assert.ok(!('opn' in formRecord({ ...t18 })) && !('onx' in formRecord({ ...t18 })), 'formRecord bỏ onx / opn');
  });
});

describe('Hồi quy – người đi dự: trùng họ tên khác cấp + mã, không dấu khớp cả GV dạy, GV tự gửi + mã người khác, họ tên gần hơn, mã dùng chung, họ tên theo DS từng cấp', () => {
  const OUT = 'ai.do@ngoai.vn';
  const tihStaff = [...TIH_STAFF_ROWS,
    [100801, 'Nguyễn Thị Hà', 'Tiểu học', 'Tổ 1', 'GVCN 1A13', em('gv.ha')],
    [100802, 'Nguyễn Thị Hải', 'Tiểu học', 'Tổ 1', 'GVCN 1A14', em('gv.hai2')],
    [100803, 'Trần Thị Lan', 'Tiểu học', 'Tổ 1', 'GVCN 1A8', em('gv.lan2')],
    [100804, 'Trần Thị Lân', 'Tiểu học', 'Tổ 1', 'GVCN 1A9', em('gv.lan3')],
    [100805, 'Hà Thị Trùng', 'Tiểu học', 'Tổ 1', 'GVCN 1A11', em('gv.trung1')],
    [100806, 'Hà Thị Trùng', 'Tiểu học', 'Tổ 1', 'GVCN 1A12', em('gv.trung2')],
    // BGH đã nghỉ có hai dòng (cùng mã + email), dòng sau viết khác → bghOff theo dòng đại diện (dòng sau)
    [101177, 'Lê Thị Đã Nghỉ', 'Tiểu học', 'Ban Giám hiệu Tiểu học', 'Phó Hiệu Trưởng TiH', em('danghi'), '', 'Nghỉ việc từ ngày 6/9/2025']];
  const thcsStaff = [...THCS_STAFF_ROWS.map(r => (r[0] === 100084 ? [r[0], 'Mai Thị Liên Hoa', ...r.slice(2)] : r)), // Liên cấp: họ tên khác ở DS THCS
    [101901, 'Nguyễn Thị Thu', 'THCS', 'Tổ Toán THCS', 'Giáo viên Toán', em('thu.toan')],
    [101902, 'Nguyễn Thị Thư', 'THCS', 'Tổ Ngữ văn THCS', 'Giáo viên Ngữ văn', em('thu.van')],
    [101016, 'Tạ Trí Cao', 'THCS', 'Tổ Toán THCS', 'Giáo viên Toán', em('caott')],
    [101016, 'Kiều Tùng Lâm', 'THCS', 'Tổ KHCN THCS', 'Giáo viên Lý', em('lamkt')]];
  const ba = { tm: 100132, tg: 'Tổ 1', teachCol: 'to1', tn: 'Đỗ Thị Ba' };
  const sau = { tm: 100136, tg: 'Tổ 1', teachCol: 'to1', tn: 'Lý Văn Sáu' };
  const ttvT = { tm: 100555, tg: 'Tổ 2', teachCol: 'to1', tn: 'Trùng Tên Văn' }; // GV dạy: “Trùng Tên Văn” Tiểu học
  const to1 = { og: 'Tổ 1', obsCol: 'to1' };
  const ttv = { og: 'Tổ Tiếng Anh', obsCol: 'ta', on: 'Trùng Tên Văn', om: 200555 }; // mã của “Trùng Tên Văn” THCS
  const tihRows = [
    // 0–2: người dự trùng họ tên với một GV Tiểu học, ghi mã của người THCS: đồng nghiệp gửi (0), người trùng tên TiH gửi (1), ngoài DS (2)
    tihRow(0, { oe: em('gv.hai'), ...ttv, ...ba }),
    tihRow(1, { oe: em('trung.ten.tih'), ...ttv, ...ba }),
    tihRow(2, { oe: OUT, ...ttv, ...ba }),
    // 3, 4: GV dạy là “Trùng Tên Văn” Tiểu học, ô người dự cùng họ tên: mã của người THCS (3) / mã của chính GV dạy (4)
    tihRow(3, { oe: em('gv.hai'), og: 'Tổ 1', obsCol: 'to1', on: 'Trùng Tên Văn', om: 200555, ...ttvT }),
    tihRow(4, { oe: em('gv.hai'), og: 'Tổ 1', obsCol: 'to1', on: 'Trùng Tên Văn', om: 100555, ...ttvT }),
    // 5, 6: GV tự gửi phiếu tiết của mình, ô ghi chính mình + mã của người khác (Năm) / mã gõ nhầm của đồng nghiệp cùng tổ (Ba)
    tihRow(5, { oe: em('gv.sau'), om: 100893, ...to1, on: 'Lý Văn Sáu', ...sau }),
    tihRow(6, { oe: em('gv.sau'), om: 100132, ...to1, on: 'Lý Văn Sáu', ...sau }),
    // 7: cùng các ô như 5, người gửi ngoài DS → người có mã (không xác định được người gửi)
    tihRow(7, { oe: OUT, om: 100893, ...to1, on: 'Lý Văn Sáu', ...sau }),
    // 8, 9: gửi hộ, họ tên đồng nghiệp gõ sai (gần đồng nghiệp hơn người gửi) + mã của người gửi
    tihRow(8, { oe: em('gv.ha'), om: 100801, ...to1, on: 'Ngyễn Thị Hải', ...ba }),
    tihRow(9, { oe: em('gv.lan2'), om: 100803, ...to1, on: 'Trầnn Thị Lân', ...ba }),
    // 10, 11: chính người gửi gõ sai họ tên mình + mã của mình
    tihRow(10, { oe: em('gv.lan2'), om: 100803, ...to1, on: 'Trầnn Thị Lan', ...ba }),
    tihRow(11, { oe: em('gv.ha'), om: 100801, ...to1, on: 'Ngyễn Thị Hà', ...ba }),
    // 12–15: Hai dự tiết của Sáu: sai dấu thanh + mã (12), không dấu (13), chữ thường (14), đúng họ tên (15)
    tihRow(12, { oe: em('gv.hai'), om: 100131, ...to1, on: 'Phạm Văn Hải', ...sau }),
    tihRow(13, { oe: em('gv.hai'), om: null, ...to1, on: 'Pham Van Hai', ...sau }),
    tihRow(14, { oe: em('gv.hai'), om: null, ...to1, on: 'phạm văn hai', ...sau }),
    tihRow(15, { oe: em('gv.hai'), om: 100131, ...to1, on: 'Phạm Văn Hai', ...sau }),
    // 16: BGH đã nghỉ dự tiết của Hai, ô người dự trống
    tihRow(16, { oe: em('danghi'), om: null, og: 'Ban Giám hiệu', obsCol: 'bgh', on: '', tm: 100131, tg: 'Tổ 1', teachCol: 'to1', tn: 'Phạm Văn Hai' }),
    // 17: hai người trùng họ tên chỉ có trong DS THCS, một người gửi phiếu Tiểu học kèm mã của người kia
    tihRow(17, { oe: em('lananh2'), om: 100657, ...to1, on: 'Ninh Thị Lan Anh', ...ba }),
    // 18: GV liên cấp dự tiết Tiểu học, ghi đúng họ tên theo DS Tiểu học
    tihRow(18, { oe: em('lien.cap'), om: 100084, ...to1, on: 'Mai Thị Liên', ...ba }),
    // 19: họ tên GV dạy (Hải) gõ sai – gần GV dạy hơn người gửi – kèm mã của người gửi → như ô ghi GV dạy: người gửi
    tihRow(19, { oe: em('gv.ha'), om: 100801, ...to1, on: 'Ngyễn Thị Hải', tm: 100802, tg: 'Tổ 1', teachCol: 'to1', tn: 'Nguyễn Thị Hải' }),
    // 20: người gửi có người trùng họ tên, gõ sai họ tên mình + mã của mình → người gửi (người trùng tên không “gần hơn”)
    tihRow(20, { oe: em('gv.trung1'), om: 100805, ...to1, on: 'Hà Thị Trùngg', ...ba }),
    // 21: một họ tên chỉ có ở DS THCS chép sang cả hai ô (GV dạy không ghép được) + mã của người đó → ô ghi GV dạy: người gửi
    tihRow(21, { oe: em('gv.hai'), om: 100081, ...to1, on: 'Đỗ Thị Ánh', tm: null, tg: 'Tổ 1', teachCol: 'to1', tn: 'Đỗ Thị Ánh' }),
  ];
  const thu = { tm: 101902, tg: 'Tổ Ngữ văn', teachCol: 'van', tn: 'Nguyễn Thị Thư' };
  const anh = { tm: 100081, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Đỗ Thị Ánh' };
  const toan = { og: 'Tổ Toán', obsCol: 'toan' };
  const thcsRows = [
    // 0–5: GV dạy Thư, ô người dự gõ không dấu / sai dấu khớp cả Thư lẫn Thu
    thcsRow(0, { oe: em('totruong.van'), om: 101901, ...toan, on: 'Nguyen Thi Thu', ...thu }),
    thcsRow(1, { oe: 'ai.do@gmail.com', om: 101901, ...toan, on: 'Nguyen Thi Thu', ...thu }),
    thcsRow(2, { oe: em('totruong.van'), om: null, ...toan, on: 'Nguyen Thi Thu', ...thu }),
    thcsRow(3, { oe: em('totruong.van'), om: 101901, ...toan, on: 'Nguyễn Thị Thũ', ...thu }),
    thcsRow(4, { oe: 'ai.do@gmail.com', om: 100131, ...toan, on: 'Nguyen Thi Thu', ...thu }),
    thcsRow(5, { oe: em('totruong.van'), om: 101902, ...toan, on: 'Nguyen Thi Thu', ...thu }),
    // 6: ô người dự trống + mã dùng chung (Cao – Lâm), người gửi là Cao
    thcsRow(6, { oe: em('caott'), om: 101016, ...toan, on: '', ...anh }),
    // 7: GV liên cấp dự tiết THCS, ghi đúng họ tên theo DS THCS
    thcsRow(7, { oe: em('lien.cap'), om: 100084, ...toan, on: 'Mai Thị Liên Hoa', ...anh }),
  ];
  const S = scenario({ tihStaff, thcsStaff, tihRows, thcsRows });
  const tid = S.tih.records.map(r => r.id), cid = S.thcs.records.map(r => r.id);
  const L = i => S.recsOf('L_tih').find(r => r.id === tid[i]);
  const C = i => S.recsOf('L_thcs').find(r => r.id === cid[i]);
  const hasT = (local, rel, i) => S.relOf(local).includes(`${rel}:${tid[i]}`);
  const hasC = (local, rel, i) => S.relOf(local).includes(`${rel}:${cid[i]}`);
  const P = (local, id) => S.pRecs(local).find(r => r.id === id);
  const kOf = local => S.res.humans.find(h => h.emails.has(em(local))).hid;

  test('trùng họ tên khác cấp: ô mã là mã của người cấp khác → người đó, dù ai gửi (kể cả người trùng họ tên cấp của phiếu)', () => {
    for (const i of [0, 1, 2]) {
      assert.equal(L(i).op, kOf('trung.ten.thcs'), `phiếu ${i}`);
      assert.ok(hasT('trung.ten.thcs', 'o', i) && !hasT('trung.ten.tih', 'o', i) && !hasT('gv.hai', 'o', i), `phiếu ${i}: “Của tôi”`);
      assert.equal(L(i).og, 'Tổ Tiếng Anh', `phiếu ${i}: không đổi tổ người dự theo người trùng tên Tiểu học`);
      assert.equal(L(i).om, '200555', `phiếu ${i}: mã người dự là mã của người được tính`);
    }
    const tt = S.scope('L_tih').doc.staff.find(s => s.name === 'Trùng Tên Văn').k;
    assert.ok(!(tt in (S.scope('L_tih').doc.obsDays || {})), 'người trùng tên Tiểu học không được tính đã đi dự');
    assert.equal(L(17).op, kOf('lananh1'), 'trùng họ tên chỉ có ở DS THCS: mã quyết định, không theo người gửi trùng tên');
  });
  test('GV dạy trùng họ tên với người cấp khác: ô người dự cùng họ tên + mã người kia → người kia; + mã GV dạy → ô ghi GV dạy (người gửi)', () => {
    assert.equal(L(3).op, kOf('trung.ten.thcs'));
    assert.ok(!L(3).onx);
    assert.equal(L(4).op, kOf('gv.hai'));
    assert.equal(L(4).onx, 1);
  });
  test('GV tự gửi phiếu tiết của mình, ô ghi chính mình + mã của người khác → không ai (người có mã không nhận phiếu)', () => {
    for (const i of [5, 6]) {
      assert.equal(L(i).op, '', `phiếu ${i}`);
      assert.equal(L(i).onx, 1);
    }
    assert.ok(!hasT('gv.nam', 'o', 5) && !hasT('gv.ba', 'o', 6) && !hasT('gv.sau', 'o', 5) && !hasT('gv.sau', 'to', 6));
    assert.equal(L(7).op, kOf('gv.nam'), 'người gửi ngoài DS → người có mã ở ô mã');
    assert.ok(hasT('gv.nam', 'o', 7));
  });
  test('họ tên gõ sai gần đồng nghiệp hơn người gửi + mã của người gửi → không ai; gõ sai họ tên của chính mình → người gửi', () => {
    assert.equal(L(8).op, '');
    assert.equal(L(9).op, '');
    assert.ok(!hasT('gv.ha', 'o', 8) && !hasT('gv.hai2', 'o', 8) && !hasT('gv.lan2', 'o', 9) && !hasT('gv.lan3', 'o', 9));
    assert.equal(L(10).op, kOf('gv.lan2'));
    assert.equal(L(11).op, kOf('gv.ha'));
    assert.equal(L(19).op, kOf('gv.ha'), 'gần họ tên GV dạy hơn (GV dạy không bao giờ là người dự) → người gửi');
    assert.equal(L(20).op, kOf('gv.trung1'), 'người trùng họ tên cách đều → vẫn là người gửi (mã của người gửi)');
  });
  test('một họ tên chỉ có ở DS cấp khác chép sang cả hai ô (GV dạy không ghép được) + mã người đó → ô ghi GV dạy: người gửi', () => {
    assert.equal(L(21).op, kOf('gv.hai'));
    assert.equal(L(21).onx, 1);
    assert.ok(!hasT('gv.anh', 'o', 21));
  });
  test('không dấu / sai dấu khớp cả GV dạy (Thư) lẫn Thu: theo quy tắc nhiều cách viết – cùng các ô → cùng kết quả dù ai gửi', () => {
    const kThu = kOf('thu.toan');
    for (const i of [0, 1, 3]) assert.equal(C(i).op, kThu, `phiếu ${i}`);
    assert.equal(C(0).og, 'Tổ Toán', 'tổ người dự theo Thu, không theo người gửi');
    assert.ok(!C(0).onx && hasC('thu.toan', 'o', 0) && !hasC('totruong.van', 'o', 0));
    assert.equal(C(2).op, '', 'không mã, người gửi không phải một trong số đó → không ai');
    assert.equal(C(4).op, '', 'mã của người không mang họ tên đó → không ai');
    assert.equal(C(5).op, kOf('totruong.van'), 'mã GV dạy → ô ghi GV dạy → người gửi');
    assert.equal(C(5).onx, 1);
  });
  test('ô người dự trống + mã dùng chung có người gửi → người gửi (mã của chính người gửi)', () => {
    assert.equal(C(6).op, kOf('caott'));
    assert.ok(hasC('caott', 'o', 6) && !hasC('lamkt', 'o', 6));
  });
  test('phạm vi cá nhân: opn khi ô người dự không ghi đúng y họ tên theo DS (sai dấu, không dấu, chữ thường); đúng y → không opn', () => {
    for (const i of [12, 13, 14]) {
      assert.equal(L(i).op, kOf('gv.hai'), `phiếu ${i}`);
      assert.equal(P('gv.sau', tid[i]).opn, 'Phạm Văn Hai', `phiếu ${i}: “Của tôi” của GV dạy`);
    }
    assert.ok(!('opn' in P('gv.sau', tid[15])));
  });
  test('họ tên theo DS từng cấp: GV liên cấp ghi đúng họ tên ở DS cấp của phiếu → không opn; BGH đã nghỉ theo bghOff (không lặp ở ident)', () => {
    assert.equal(C(7).op, kOf('lien.cap'));
    assert.ok(!('opn' in P('gv.anh', cid[7])), 'THCS: “Mai Thị Liên Hoa” đúng y DS THCS');
    assert.ok(!('opn' in P('gv.ba', tid[18])), 'Tiểu học: “Mai Thị Liên” đúng y DS Tiểu học');
    assert.equal(S.scope('L_thcs').doc.staff.find(s => s.k === kOf('lien.cap'))?.name, 'Mai Thị Liên Hoa');
    const d = S.scope('L_tih').doc, k = L(16).op, off = (d.bghOff || []).find(b => b.k === k);
    assert.equal(k, kOf('danghi'));
    assert.equal(off?.name, 'Lê Thị Đã Nghỉ');
    assert.ok(!(d.ident || []).some(x => x.k === k), 'BGH đã nghỉ có trong bghOff → không lặp lại ở ident');
    const t1 = new Map((S.scope('T_tih_to-1').doc.ident || []).map(x => [x.k, x.name]));
    assert.equal(t1.get(k), off.name, 'phạm vi tổ: cùng họ tên với bghOff của dữ liệu cấp');
    assert.equal(P('gv.hai', tid[16]).opn, off.name, '“Của tôi” của GV dạy: cùng họ tên');
  });
  test('lý do phiếu không tính cho ai (dry-run)', () => {
    assert.deepEqual(S.res.stats.match.tih.unmatchedWhy, { 'Lý Văn Sáu': { own: 2 }, 'Ngyễn Thị Hải': { code: 1 }, 'Trầnn Thị Lân': { code: 1 } });
    assert.deepEqual(S.res.stats.match.thcs.unmatchedWhy, { 'Nguyen Thi Thu': { spelling: 2 } });
  });
});

describe('Hồi quy – người đi dự: chép họ tên GV dạy chưa ghép được / GV dạy cấp khác, ghi tắt họ tên đồng nghiệp, mã dùng chung + gõ sai, lý do GV tự gửi', () => {
  const OUT = 'ai.do@ngoai.vn';
  const tihStaff = [...TIH_STAFF_ROWS,
    [100803, 'Trần Thị Lan', 'Tiểu học', 'Tổ 1', 'GVCN 1A8', em('gv.lan2')],
    [100804, 'Trần Thị Lân', 'Tiểu học', 'Tổ 1', 'GVCN 1A9', em('gv.lan3')],
    [100807, 'Võ Thị Lan', 'Tiểu học', 'Tổ 1', 'GVCN 1A10', em('gv.lan4')],
    [100808, 'Nguyễn Thị Hương', 'Tiểu học', 'Tổ 1', 'GVCN 1A11', em('gv.huong1')],
    [100809, 'Lê Thị Hương', 'Tiểu học', 'Tổ 1', 'GVCN 1A12', em('gv.huong2')]];
  const thcsStaff = [...THCS_STAFF_ROWS,
    [101901, 'Nguyễn Thị Thu', 'THCS', 'Tổ Toán THCS', 'Giáo viên Toán', em('thu.toan')],
    [101902, 'Nguyễn Thị Thư', 'THCS', 'Tổ Ngữ văn THCS', 'Giáo viên Ngữ văn', em('thu.van')],
    [101016, 'Tạ Trí Cao', 'THCS', 'Tổ Toán THCS', 'Giáo viên Toán', em('caott')],
    [101016, 'Kiều Tùng Lâm', 'THCS', 'Tổ KHCN THCS', 'Giáo viên Lý', em('lamkt')]];
  const to1 = { og: 'Tổ 1', obsCol: 'to1' }, toan = { og: 'Tổ Toán', obsCol: 'toan' };
  const ba = { tm: 100132, tg: 'Tổ 1', teachCol: 'to1', tn: 'Đỗ Thị Ba' };
  const anhX = { tm: null, tg: 'Tổ 1', teachCol: 'to1', tn: 'Đỗ Thị Ánh' }; // chỉ có trong DS THCS, không mã → GV dạy chưa ghép được
  const anhC = { tm: 100081, tg: 'Tổ 1', teachCol: 'to1', tn: 'Cô Ánh' };   // ghép được nhờ mã (GV dạy ở DS cấp khác)
  const anh = { tm: 100081, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Đỗ Thị Ánh' };
  const haiX = { tm: null, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Phạm Văn Hai' }; // chỉ có trong DS Tiểu học
  const tihRows = [
    // 0–5: tiết của “Đỗ Thị Ánh” (chưa ghép được) – ô người dự chép họ tên đó: đúng y (0), không dấu + mã của người ở ô GV dạy (1),
    // không dấu không mã (2), sai dấu thanh + mã (3), không dấu + mã của người gửi (4), ghi tắt + mã của người ở ô GV dạy (5)
    tihRow(0, { oe: em('gv.hai'), om: 100081, ...to1, on: 'Đỗ Thị Ánh', ...anhX }),
    tihRow(1, { oe: em('gv.hai'), om: 100081, ...to1, on: 'Do Thi Anh', ...anhX }),
    tihRow(2, { oe: em('gv.hai'), om: null, ...to1, on: 'Do Thi Anh', ...anhX }),
    tihRow(3, { oe: em('gv.hai'), om: 100081, ...to1, on: 'Đỗ Thị Anh', ...anhX }),
    tihRow(4, { oe: em('gv.hai'), om: 100131, ...to1, on: 'Do Thi Anh', ...anhX }),
    tihRow(5, { oe: em('gv.hai'), om: 100081, ...to1, on: 'Đỗ Ánh', ...anhX }),
    // 6, 7: GV dạy ở DS cấp khác, ghép được nhờ mã (ô GV dạy viết khác) – ô người dự ghi họ tên GV dạy, không mã (6) / kèm mã GV dạy (7)
    tihRow(6, { oe: em('gv.hai'), om: null, ...to1, on: 'Đỗ Thị Ánh', ...anhC }),
    tihRow(7, { oe: em('gv.hai'), om: 100081, ...to1, on: 'Đỗ Thị Ánh', ...anhC }),
    // 8–11: cô Lan gửi hộ cô Lân, ghi tắt họ tên cô Lân + mã của cô Lan (8–10); người khác gửi, cùng các ô như 9 (11)
    tihRow(8, { oe: em('gv.lan2'), om: 100803, ...to1, on: 'Lân', ...ba }),
    tihRow(9, { oe: em('gv.lan2'), om: 100803, ...to1, on: 'Thị Lân', ...ba }),
    tihRow(10, { oe: em('gv.lan2'), om: 100803, ...to1, on: 'Trần Lân', ...ba }),
    tihRow(11, { oe: em('gv.hai'), om: 100803, ...to1, on: 'Thị Lân', ...ba }),
    // 12–15: ghi tắt họ tên của chính mình + mã của mình (DS có người cùng tên gọi) → người gửi
    tihRow(12, { oe: em('gv.lan2'), om: 100803, ...to1, on: 'Lan', ...ba }),
    tihRow(13, { oe: em('gv.lan3'), om: 100804, ...to1, on: 'Thị Lân', ...ba }),
    tihRow(14, { oe: em('gv.huong1'), om: 100808, ...to1, on: 'Hương', ...ba }),
    tihRow(15, { oe: em('gv.huong1'), om: 100808, ...to1, on: 'Nguyễn Hương', ...ba }),
    // 16: người khác gửi hộ cô Lân, ghi tắt + mã của cô Lân → cô Lân
    tihRow(16, { oe: em('gv.hai'), om: 100804, ...to1, on: 'Thị Lân', ...ba }),
  ];
  const thcsRows = [
    // 0, 1: tiết của “Phạm Văn Hai” (chỉ có trong DS Tiểu học, chưa ghép được) – ô người dự chép không dấu, kèm mã của Hai (0) / không mã (1)
    thcsRow(0, { oe: em('totruong.toan'), om: 100131, ...toan, on: 'Pham Van Hai', ...haiX }),
    thcsRow(1, { oe: em('totruong.toan'), om: null, ...toan, on: 'Pham Van Hai', ...haiX }),
    // 2–4: cô Thu gửi hộ cô Thư, ghi tắt + mã của cô Thu; 5: cô Thu ghi tắt họ tên mình
    thcsRow(2, { oe: em('thu.toan'), om: 101901, ...toan, on: 'Thư', ...anh }),
    thcsRow(3, { oe: em('thu.toan'), om: 101901, ...toan, on: 'Thị Thư', ...anh }),
    thcsRow(4, { oe: em('thu.toan'), om: 101901, ...toan, on: 'Nguyễn Thư', ...anh }),
    thcsRow(5, { oe: em('thu.toan'), om: 101901, ...toan, on: 'Thu', ...anh }),
    // 6–8: họ tên gõ sai + mã dùng chung (chỉ một người có mã đó cùng tên gọi): chính người đó (6), người kia có mã (7), người khác (8) gửi
    thcsRow(6, { oe: em('caott'), om: 101016, ...toan, on: 'Tạ Tríi Cao', ...anh }),
    thcsRow(7, { oe: em('lamkt'), om: 101016, ...toan, on: 'Tạ Tríi Cao', ...anh }),
    thcsRow(8, { oe: em('totruong.toan'), om: 101016, ...toan, on: 'Tạ Tríi Cao', ...anh }),
    // 9: GV tự gửi phiếu tiết của mình, ô người dự trống + mã của đồng nghiệp
    thcsRow(9, { oe: em('gv.anh'), om: 101608, ...toan, on: '', ...anh }),
  ];
  const S = scenario({ tihStaff, thcsStaff, tihRows, thcsRows });
  const tid = S.tih.records.map(r => r.id), cid = S.thcs.records.map(r => r.id);
  const L = i => S.recsOf('L_tih').find(r => r.id === tid[i]);
  const C = i => S.recsOf('L_thcs').find(r => r.id === cid[i]);
  const kOf = local => S.res.humans.find(h => h.emails.has(em(local))).hid;

  test('ô người dự chép họ tên GV dạy chưa ghép được (đúng y, không dấu, sai dấu thanh, ghi tắt + mã) → người gửi (onx); người ở ô GV dạy không được tính', () => {
    for (const i of [0, 1, 2, 3, 4, 5]) {
      assert.equal(L(i).tp, '', `Tiểu học, phiếu ${i}: GV dạy chưa ghép được`);
      assert.equal(L(i).op, kOf('gv.hai'), `Tiểu học, phiếu ${i}`);
      assert.equal(L(i).onx, 1, `Tiểu học, phiếu ${i}`);
      assert.ok(!S.relOf('gv.anh').includes(`o:${tid[i]}`), `Tiểu học, phiếu ${i}: không nằm trong “Của tôi” của người ở ô GV dạy`);
    }
    for (const i of [0, 1]) {
      assert.equal(C(i).op, kOf('totruong.toan'), `THCS, phiếu ${i}`);
      assert.equal(C(i).onx, 1, `THCS, phiếu ${i}`);
      assert.ok(!S.relOf('gv.hai').includes(`o:${cid[i]}`), `THCS, phiếu ${i}`);
    }
  });
  test('GV dạy ở DS cấp khác ghép được nhờ mã, ô người dự ghi họ tên GV dạy (kể cả kèm mã GV dạy) → người gửi, không phải GV dạy', () => {
    for (const i of [6, 7]) {
      assert.equal(L(i).tp, kOf('gv.anh'), `phiếu ${i}: GV dạy ghép được`);
      assert.equal(L(i).op, kOf('gv.hai'), `phiếu ${i}`);
      assert.equal(L(i).onx, 1, `phiếu ${i}`);
      assert.ok(S.relOf('gv.anh').includes(`t:${tid[i]}`) && !S.relOf('gv.anh').includes(`o:${tid[i]}`), `phiếu ${i}: “Của tôi” của GV dạy`);
    }
  });
  test('ghi tắt họ tên đồng nghiệp (gần đồng nghiệp hơn khi so cả dấu) + mã của người gửi → không ai, không nằm trong “Của tôi” của người gửi', () => {
    for (const i of [8, 9, 10, 11]) {
      assert.equal(L(i).op, '', `Tiểu học, phiếu ${i}`);
      assert.ok(!S.relOf('gv.lan2').includes(`o:${tid[i]}`) && !S.relOf('gv.lan3').includes(`o:${tid[i]}`), `Tiểu học, phiếu ${i}: “Của tôi”`);
    }
    for (const i of [2, 3, 4]) {
      assert.equal(C(i).op, '', `THCS, phiếu ${i}`);
      assert.ok(!S.relOf('thu.toan').includes(`o:${cid[i]}`), `THCS, phiếu ${i}: “Của tôi”`);
    }
  });
  test('ghi tắt họ tên của chính mình + mã của mình → người gửi, kể cả khi DS có người cùng tên gọi; người khác gửi + mã đúng người → người đó', () => {
    assert.equal(L(12).op, kOf('gv.lan2'));
    assert.equal(L(13).op, kOf('gv.lan3'));
    assert.equal(L(14).op, kOf('gv.huong1'));
    assert.equal(L(15).op, kOf('gv.huong1'));
    assert.equal(L(16).op, kOf('gv.lan3'));
    assert.equal(C(5).op, kOf('thu.toan'));
  });
  test('họ tên gõ sai + mã dùng chung mà chỉ một người có mã đó cùng tên gọi → người đó, dù ai gửi', () => {
    for (const i of [6, 7, 8]) assert.equal(C(i).op, kOf('caott'), `phiếu ${i}`);
    assert.ok(!S.relOf('lamkt').some(x => x.startsWith('o:')));
  });
  test('GV tự gửi phiếu tiết của mình, ô người dự trống + mã của người khác → không ai, lý do “own” (như ghi chính mình)', () => {
    assert.equal(C(9).op, '');
    assert.equal(S.res.recKeys.get(S.thcs.records[9]).why, 'own');
    assert.ok(!S.relOf('totruong.toan').includes(`o:${cid[9]}`));
  });
});

describe('Hồi quy – một người có hai dòng DS đang làm việc (cùng mã + email, viết khác): họ tên người đi dự theo dòng đầu ở mọi phạm vi', () => {
  const tihStaff = [...TIH_STAFF_ROWS, [100131, 'Phạm Văn Haii', 'Tiểu học', 'Tổ Ngoại ngữ Tiểu học', 'GV Tiếng Anh', em('gv.hai')]];
  const tihRows = [
    // 0: Hai dự Sáu, ô người dự ghi đúng y dòng đầu + mã; 1: Hai dự tiết Tổ Thể thao (Hai không thuộc tổ đó), ô người dự trống
    tihRow(0, { oe: em('gv.hai'), om: 100131, og: 'Tổ 1', obsCol: 'to1', on: 'Phạm Văn Hai', tm: 100136, tg: 'Tổ 1', teachCol: 'to1', tn: 'Lý Văn Sáu' }),
    tihRow(1, { oe: em('gv.hai'), om: 100131, og: 'Tổ 1', obsCol: 'to1', on: '', tm: 100617, tg: 'Tổ Thể thao', teachCol: 'to1', tn: 'Nguyễn Mạnh Thể' }),
  ];
  const S = scenario({ tihStaff, tihRows, thcsRows: [] });
  const tid = S.tih.records.map(r => r.id);
  test('P_ (opn) và ident của phạm vi tổ dùng cùng họ tên với danh sách cấp (dòng đầu): không có ghi chú “ô người dự ghi khác” giả', () => {
    const k = S.recsOf('L_tih').find(r => r.id === tid[0]).op;
    const names = S.scope('L_tih').doc.staff.filter(x => x.k === k).map(x => x.name);
    assert.deepEqual(names, ['Phạm Văn Hai', 'Phạm Văn Haii']);
    const sau = S.pRecs('gv.sau').find(r => r.id === tid[0]);
    assert.ok(sau && !('opn' in sau) && sau.on === 'Phạm Văn Hai');
    assert.equal(S.pRecs('the.thao').find(r => r.id === tid[1])?.opn, 'Phạm Văn Hai');
    assert.deepEqual(S.scope('T_tih_to-the-thao').doc.ident?.map(x => x.name), ['Phạm Văn Hai']);
  });
});

describe('Hồi quy – người đi dự: ô GV dạy ghi hai người trùng họ tên (chưa biết ai dạy) + mã; GV dạy cấp khác trùng họ tên; ghi tắt không dấu họ tên của mình', () => {
  const OUT = 'ai.do@ngoai.vn';
  const tihStaff = [...TIH_STAFF_ROWS,
    [100803, 'Trần Thị Lan', 'Tiểu học', 'Tổ 1', 'GVCN 1A8', em('gv.lan2')],
    [100804, 'Trần Thị Lân', 'Tiểu học', 'Tổ 1', 'GVCN 1A9', em('gv.lan3')],
    [100805, 'Hà Thị Trùng', 'Tiểu học', 'Tổ 1', 'GVCN 1A13', em('gv.trung1')],
    [100806, 'Hà Thị Trùng', 'Tiểu học', 'Tổ 1', 'GVCN 1A14', em('gv.trung2')],
    [100808, 'Nguyễn Thị Hường', 'Tiểu học', 'Tổ 1', 'GVCN 1A11', em('gv.huong1')],
    [100809, 'Lê Thị Hương', 'Tiểu học', 'Tổ 1', 'GVCN 1A12', em('gv.huong2')]];
  const to1 = { og: 'Tổ 1', obsCol: 'to1' }, toan = { og: 'Tổ Toán', obsCol: 'toan' };
  const ba = { tm: 100132, tg: 'Tổ 1', teachCol: 'to1', tn: 'Đỗ Thị Ba' };
  const trungX = { tm: null, tg: 'Tổ 1', teachCol: 'to1', tn: 'Hà Thị Trùng' };  // hai người trùng họ tên, không mã → chưa biết ai dạy
  const trung1 = { tm: 100805, tg: 'Tổ 1', teachCol: 'to1', tn: 'Hà Thị Trùng' };
  const lanAnhC = { tm: 101210, tg: 'Tổ 1', teachCol: 'to1', tn: 'Ninh Lan Anh' }; // GV THCS dạy tiết Tiểu học, ghép được nhờ mã
  const lanAnhX = { tm: null, tg: 'Tổ 1', teachCol: 'to1', tn: 'Ninh Thị Lan Anh' }; // hai GV THCS trùng họ tên, không mã
  const lanAnhT = { tm: null, tg: 'Tổ KHCN', teachCol: 'khcn', tn: 'Ninh Thị Lan Anh' };
  const lanAnh1 = { tm: 100657, tg: 'Tổ KHCN', teachCol: 'khcn', tn: 'Ninh Thị Lan Anh' };
  const tihRows = [
    // 0–2: tiết của “Hà Thị Trùng” (hai cô trùng họ tên, chưa biết ai dạy) – ô người dự ghi tắt / gõ sai + mã của cô Trùng thứ hai
    tihRow(0, { oe: em('gv.hai'), om: 100806, ...to1, on: 'Thị Trùng', ...trungX }),
    tihRow(1, { oe: em('gv.hai'), om: 100806, ...to1, on: 'Hàa Thị Trùng', ...trungX }),
    tihRow(2, { oe: em('gv.trung1'), om: 100806, ...to1, on: 'Thị Trùng', ...trungX }),
    // 3: GV dạy là cô Trùng thứ nhất (có mã), ô người dự ghi tắt + mã của chính GV dạy → người gửi (ô ghi GV dạy); 4: + mã cô kia → cô kia
    tihRow(3, { oe: em('gv.hai'), om: 100805, ...to1, on: 'Thị Trùng', ...trung1 }),
    tihRow(4, { oe: em('gv.hai'), om: 100806, ...to1, on: 'Thị Trùng', ...trung1 }),
    // 5, 6: GV dạy ở DS cấp khác (ghép nhờ mã) trùng họ tên với người được ghi ở ô người dự + mã người đó
    tihRow(5, { oe: em('gv.hai'), om: 100657, ...to1, on: 'Ninh Thị Lan Anh', ...lanAnhC }),
    tihRow(6, { oe: em('gv.hai'), om: 100657, ...to1, on: 'Ninh Thi Lan Anh', ...lanAnhC }),
    // 7–9: ô GV dạy ghi hai GV THCS trùng họ tên (chưa ghép được) – ô người dự ghi tắt (7) / đúng y (8) + mã một cô; đúng y không mã (9)
    tihRow(7, { oe: em('gv.hai'), om: 100657, ...to1, on: 'Lan Anh', ...lanAnhX }),
    tihRow(8, { oe: em('gv.hai'), om: 100657, ...to1, on: 'Ninh Thị Lan Anh', ...lanAnhX }),
    tihRow(9, { oe: em('gv.hai'), om: null, ...to1, on: 'Ninh Thị Lan Anh', ...lanAnhX }),
    // 10–13: ghi tắt họ tên của chính mình, KHÔNG DẤU, + mã của mình (DS có người cùng tên gọi ít dấu hơn) → người gửi
    tihRow(10, { oe: em('gv.huong1'), om: 100808, ...to1, on: 'Huong', ...ba }),
    tihRow(11, { oe: em('gv.huong1'), om: 100808, ...to1, on: 'Thi Huong', ...ba }),
    tihRow(12, { oe: em('gv.lan3'), om: 100804, ...to1, on: 'Thi Lan', ...ba }),
    tihRow(13, { oe: em('gv.lan3'), om: 100804, ...to1, on: 'Tran Lan', ...ba }),
    // 14: có dấu, đúng họ tên ghi tắt của đồng nghiệp (cô Lan) + mã của mình → không ai (như trước); 15: cô Hương ghi “Huong” → cô Hương
    tihRow(14, { oe: em('gv.lan3'), om: 100804, ...to1, on: 'Thị Lan', ...ba }),
    tihRow(15, { oe: em('gv.huong2'), om: 100809, ...to1, on: 'Huong', ...ba }),
    // 16: không dấu nhưng đúng y tên gọi (không dấu) của cô Lan + mã của mình (cô Lân gửi hộ) → không ai;
    // 17: tiết của cô Lân, tổ trưởng gửi hộ cô Lan, ô người dự “Lan” + nhầm mã GV dạy → không ai (không phải ô ghi GV dạy)
    tihRow(16, { oe: em('gv.lan3'), om: 100804, ...to1, on: 'Lan', ...ba }),
    tihRow(17, { oe: em('totruong1'), om: 100804, ...to1, on: 'Lan', tm: 100804, tg: 'Tổ 1', teachCol: 'to1', tn: 'Trần Thị Lân' }),
  ];
  const thcsRows = [
    // 0–2: tiết của “Ninh Thị Lan Anh” (hai cô trùng họ tên, chưa biết ai dạy) – ô người dự ghi tắt + mã một cô, ai gửi cũng vậy
    thcsRow(0, { oe: em('totruong.toan'), om: 100657, ...toan, on: 'Lan Anh', ...lanAnhT }),
    thcsRow(1, { oe: em('lananh2'), om: 100657, ...toan, on: 'Ninh Lan Anh', ...lanAnhT }),
    thcsRow(2, { oe: OUT, om: 101210, ...toan, on: 'Lan Anh', ...lanAnhT }),
    // 3: GV dạy là cô Lan Anh thứ nhất (có mã), ô người dự ghi tắt + mã của GV dạy → người gửi (ô ghi GV dạy)
    thcsRow(3, { oe: em('totruong.toan'), om: 100657, ...toan, on: 'Lan Anh', ...lanAnh1 }),
  ];
  const S = scenario({ tihStaff, tihRows, thcsRows });
  const tid = S.tih.records.map(r => r.id), cid = S.thcs.records.map(r => r.id);
  const L = i => S.recsOf('L_tih').find(r => r.id === tid[i]);
  const C = i => S.recsOf('L_thcs').find(r => r.id === cid[i]);
  const kOf = local => S.res.humans.find(h => h.emails.has(em(local))).hid;

  test('ô GV dạy ghi hai người trùng họ tên (chưa biết ai dạy), ô người dự ghi tắt / gõ sai họ tên đó + mã một người → người có mã, dù ai gửi', () => {
    for (const i of [0, 1, 2]) {
      assert.equal(L(i).tp, '', `Tiểu học, phiếu ${i}: GV dạy chưa ghép được`);
      assert.equal(L(i).op, kOf('gv.trung2'), `Tiểu học, phiếu ${i}`);
      assert.ok(!L(i).onx, `Tiểu học, phiếu ${i}`);
      assert.ok(S.relOf('gv.trung2').includes(`o:${tid[i]}`), `Tiểu học, phiếu ${i}: “Của tôi” của người có mã`);
    }
    assert.ok(!S.relOf('gv.hai').some(x => [0, 1].some(i => x === `o:${tid[i]}`)), 'người gửi hộ không được tính');
    assert.deepEqual([C(0).op, C(1).op, C(2).op], [kOf('lananh1'), kOf('lananh1'), kOf('lananh2')]);
    for (const i of [0, 1, 2]) assert.ok(C(i).tp === '' && !C(i).onx, `THCS, phiếu ${i}`);
  });
  test('đã biết GV dạy (có mã): ô người dự ghi tắt + mã của chính GV dạy → người gửi (onx); + mã người trùng họ tên kia → người đó', () => {
    assert.deepEqual([L(3).tp, L(3).op, L(3).onx], [kOf('gv.trung1'), kOf('gv.hai'), 1]);
    assert.deepEqual([L(4).op, !L(4).onx], [kOf('gv.trung2'), true]);
    assert.deepEqual([C(3).tp, C(3).op, C(3).onx], [kOf('lananh1'), kOf('totruong.toan'), 1]);
  });
  test('GV dạy ở DS cấp khác (ghép nhờ mã) trùng họ tên với người được ghi ở ô người dự + mã người đó → người đó, như ở cấp của họ', () => {
    for (const i of [5, 6]) {
      assert.equal(L(i).tp, kOf('lananh2'), `phiếu ${i}: GV dạy ghép được nhờ mã`);
      assert.equal(L(i).op, kOf('lananh1'), `phiếu ${i}`);
      assert.ok(!L(i).onx, `phiếu ${i}`);
    }
  });
  test('ô GV dạy ghi hai người trùng họ tên ở DS cấp khác (chưa ghép được): ô người dự ghi họ tên đó + mã một người → người đó; không mã → người gửi (onx)', () => {
    for (const i of [7, 8]) {
      assert.equal(L(i).tp, '', `phiếu ${i}`);
      assert.equal(L(i).op, kOf('lananh1'), `phiếu ${i}`);
    }
    assert.deepEqual([L(9).op, L(9).onx], [kOf('gv.hai'), 1]);
  });
  test('ghi tắt họ tên của chính mình KHÔNG DẤU + mã của mình → người gửi (không so dấu khi gõ không dấu); có dấu ghi đúng họ tên đồng nghiệp → không ai', () => {
    assert.deepEqual([L(10).op, L(11).op], [kOf('gv.huong1'), kOf('gv.huong1')]);
    assert.deepEqual([L(12).op, L(13).op], [kOf('gv.lan3'), kOf('gv.lan3')]);
    assert.equal(L(14).op, '');
    assert.ok(!S.relOf('gv.lan3').includes(`o:${tid[14]}`) && !S.relOf('gv.lan2').includes(`o:${tid[14]}`));
    assert.equal(L(15).op, kOf('gv.huong2'));
  });
  test('gõ không dấu mà đúng y phần họ tên không dấu của đồng nghiệp (“Lan” – cô Lan, không phải cô Lân) + mã của mình / mã GV dạy → không ai', () => {
    assert.deepEqual([L(16).op, S.res.recKeys.get(S.tih.records[16]).why], ['', 'code']);
    assert.ok(!S.relOf('gv.lan3').includes(`o:${tid[16]}`));
    assert.deepEqual([L(17).tp, L(17).op, !L(17).onx], [kOf('gv.lan3'), '', true]);
    assert.ok(!S.relOf('totruong1').includes(`o:${tid[17]}`));
  });
});

describe('Hồi quy – ghi tắt / gõ sai họ tên của chính mình + mã của mình: so với phần họ tên tương ứng, chỉ người có họ tên gần giống mới tranh', () => {
  const tihStaff = [...TIH_STAFF_ROWS,
    [100811, 'Hà Lâm', 'Tiểu học', 'Tổ 1', 'GVCN 1A16', em('gv.halam')],
    [100812, 'Nguyễn Hà Lanh', 'Tiểu học', 'Tổ 1', 'GVCN 1A17', em('gv.halanh')],
    [100813, 'Trần Văn Lân', 'Tiểu học', 'Tổ 1', 'GVCN 1A18', em('gv.vanlan')],
    [100814, 'Nguyễn Trần Lân', 'Tiểu học', 'Tổ 1', 'GVCN 1A19', em('gv.tranlan')]];
  const ba = { tm: 100132, tg: 'Tổ 1', teachCol: 'to1', tn: 'Đỗ Thị Ba' };
  const tihRows = [
    // 0: cô Hà Lâm gõ sai một ký tự họ tên mình (“Hà Lan”) + mã của mình; DS có “Nguyễn Hà Lanh” – phần cuối gần hơn khi so cả dấu
    //    nhưng họ tên không gần giống “Hà Lan” (khác họ, khác tên gọi) → không tranh → người gửi
    tihRow(0, { oe: em('gv.halam'), om: 100811, og: 'Tổ 1', obsCol: 'to1', on: 'Hà Lan', ...ba }),
    // 1: thầy Trần Văn Lân ghi họ + tên gọi (“Trần Lân”) + mã của mình; DS có “Nguyễn Trần Lân” (phần cuối cũng là “Trần Lân”)
    //    → bằng nhau (so họ + tên gọi với phần cuối) → người gửi
    tihRow(1, { oe: em('gv.vanlan'), om: 100813, og: 'Tổ 1', obsCol: 'to1', on: 'Trần Lân', ...ba }),
  ];
  const S = scenario({ tihStaff, tihRows, thcsRows: [] });
  const tid = S.tih.records.map(r => r.id);
  const L = i => S.recsOf('L_tih').find(r => r.id === tid[i]);
  const kOf = local => S.res.humans.find(h => h.emails.has(em(local))).hid;
  test('người có họ tên không gần giống không tranh; họ + tên gọi so với phần họ + tên gọi', () => {
    assert.equal(L(0).op, kOf('gv.halam'));
    assert.equal(L(1).op, kOf('gv.vanlan'));
  });
});

describe('Hồi quy – danh sách BGH theo người (khóa nhân thân): trùng họ tên, đã nghỉ trùng họ tên, một người hai dòng BGH, người vừa ở BGH vừa có tổ', () => {
  test('levelStaff: hai người trùng họ tên là hai thành viên; người đã nghỉ trùng họ tên vẫn vào bghOff; một người hai dòng BGH chỉ một lần', () => {
    const r = levelStaff([
      { ma: '1', name: 'Hà', to: TO_BGH, active: true, caps: [] },
      { ma: '2', name: 'Hà', to: TO_BGH, active: true, caps: [] },
      { ma: '3', name: 'Hà', to: TO_BGH, active: false, caps: [] },
      { ma: '4', name: 'Kim', to: TO_BGH, active: true, caps: [] },
      { ma: '4', name: 'Kim Anh', to: TO_BGH, active: true, caps: [] },
    ], 'tih', x => x.to, x => 'h' + x.ma);
    assert.deepEqual(r.bgh.map(b => `${b.name}:${b.k}`), ['Hà:h1', 'Hà:h2', 'Kim:h4']);
    assert.deepEqual(r.bghOff.map(b => `${b.name}:${b.k}`), ['Hà:h3']);
    // dòng đã nghỉ KHÔNG có khóa trùng họ tên với thành viên đang công tác (có khóa) → không đưa vào bghOff (dashboard ghép theo họ tên)
    const r2 = levelStaff([
      { ma: '1', name: 'Hà Thu', to: TO_BGH, active: true, caps: [] },
      { ma: '2', name: 'Hà Thu', to: TO_BGH, active: false, caps: [] },
    ], 'tih', x => x.to, x => (x.ma === '1' ? 'h1' : ''));
    assert.deepEqual([r2.bgh.map(b => b.k), r2.bghOff], [['h1'], []]);
  });
  const tihStaff = [...TIH_STAFF_ROWS,
    [100999, 'Trần Thị Phó', 'Tiểu học', 'Ban Giám hiệu Tiểu học', 'Phó Hiệu trưởng', em('pho2.tih')],
    [101300, 'Võ Thị Thành', 'Tiểu học', 'Ban Giám hiệu Tiểu học', 'Phó Hiệu trưởng', em('thanh.cu'), '', 'Nghỉ việc từ ngày 1/6/2026'],
    [100935, 'Võ Thị Kim Thành', 'Tiểu học', 'Ban Giám hiệu Tiểu học', 'Thành viên BGH', em('tvbgh.tih')],
    [100500, 'Phan Thị Lan', 'Tiểu học', 'Tổ 2', 'GVCN 2A5', em('lan.pht')],
    [100500, 'Phan Thị Ngọc Lan', 'Tiểu học', 'Ban Giám hiệu Tiểu học', 'Phó Hiệu trưởng', em('lan.pht')],
    [100501, 'Đinh Thị Mai', 'Tiểu học', 'Tổ 1', 'GVCN 1A15', em('mai.pht')],
    [100501, 'Đinh Thị Ngọc Mai', 'Tiểu học', 'Ban Giám hiệu Tiểu học', 'Phó Hiệu trưởng', em('mai.pht')]];
  const bgh = { og: 'Ban Giám hiệu', obsCol: 'bgh' };
  const hai = { tm: 100131, tg: 'Tổ 1', teachCol: 'to1', tn: 'Phạm Văn Hai' }, ba = { tm: 100132, tg: 'Tổ 1', teachCol: 'to1', tn: 'Đỗ Thị Ba' };
  const tihRows = [
    tihRow(0, { oe: em('pho2.tih'), om: 100999, ...bgh, on: 'Trần Thị Phó', ...hai }),
    tihRow(1, { oe: em('pho.tih'), om: 100191, ...bgh, on: 'Trần Thị Phó', ...hai }),
    tihRow(2, { oe: em('thanh.cu'), om: 101300, ...bgh, on: 'Võ Thị Thành', ...ba }),
    tihRow(3, { oe: em('tvbgh.tih'), om: 100935, ...bgh, on: 'Võ Thị Kim Thành', ...ba }),
    tihRow(4, { oe: em('lan.pht'), om: 100500, ...bgh, on: 'Phan Thị Ngọc Lan', ...hai }),
    tihRow(5, { oe: em('mai.pht'), om: 100501, ...bgh, on: 'Đinh Thị Ngọc Mai', ...ba }),
  ];
  const S = scenario({ tihStaff, tihRows, thcsRows: [] });
  const tid = S.tih.records.map(r => r.id);
  const L = i => S.recsOf('L_tih').find(r => r.id === tid[i]);
  const kOf = local => S.res.humans.find(h => h.emails.has(em(local))).hid;
  const doc = S.scope('L_tih').doc;

  test('L_: hai thành viên BGH trùng họ tên – mỗi người một dòng, phiếu của ai tính cho người đó', () => {
    assert.deepEqual(doc.bgh.filter(b => b.name === 'Trần Thị Phó').map(b => b.k).sort(), [kOf('pho.tih'), kOf('pho2.tih')].sort());
    assert.deepEqual([L(0).op, L(1).op], [kOf('pho2.tih'), kOf('pho.tih')]);
    assert.ok(!(doc.ident || []).some(x => x.k === kOf('pho2.tih')), 'đã có trong danh sách BGH → không lặp ở ident');
  });
  test('L_: thành viên BGH đã nghỉ trùng họ tên với người đang công tác → vẫn trong bghOff (gắn nhãn đã nghỉ), phiếu của họ tính cho họ', () => {
    const k = kOf('thanh.cu');
    assert.equal(L(2).op, k);
    assert.deepEqual(doc.bghOff.filter(b => b.k === k).map(b => [b.name, b.role]), [['Võ Thị Thành', 'Phó Hiệu trưởng']]);
    assert.ok(!doc.bgh.some(b => b.k === k) && doc.bgh.some(b => b.k === kOf('tvbgh.tih')));
    assert.ok(!(doc.ident || []).some(x => x.k === k));
  });
  test('L_: một người hai dòng BGH (cùng mã + email, viết khác) → một thành viên (dòng đầu)', () => {
    const k = kOf('tvbgh.tih');
    assert.deepEqual(doc.bgh.filter(b => b.k === k).map(b => b.name), ['Võ Thị Thành']);
    assert.equal(L(3).op, k);
  });
  test('phạm vi tổ: người vừa ở BGH vừa có dòng độ phủ ở một tổ → họ tên + tổ theo dòng độ phủ, ghi bgh: 1 (thành viên tổ và ident); BGH thuần: tổ Ban Giám Hiệu', () => {
    const T = S.scope('T_tih_to-1').doc;
    const lan = kOf('lan.pht'), mai = kOf('mai.pht'), pho = kOf('pho.tih');
    assert.deepEqual([L(4).op, L(5).op], [lan, mai]);
    assert.deepEqual(T.ident.find(x => x.k === lan), { k: lan, name: 'Phan Thị Lan', group: 'Tổ 2', bgh: 1 });
    assert.deepEqual(T.staff.filter(x => x.k === mai).map(x => [x.name, x.bgh]), [['Đinh Thị Mai', 1]]);
    const p = T.ident.find(x => x.k === pho);
    assert.ok(p && p.group === TO_BGH && !('bgh' in p));
    assert.ok(!doc.staff.some(x => 'bgh' in x), 'dữ liệu cấp: danh sách độ phủ không ghi bgh (đã có danh sách BGH)');
    assert.ok(T.staff.filter(x => x.k !== mai).every(x => !('bgh' in x)));
  });
});
