// Kiểm thử offline cho lib/shared.js: đọc biểu mẫu theo NHÃN cột, chuẩn hóa tổ theo cấp, DS Nhân sự + cờ vai trò, tiện ích.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseFormTable, parseStaffTable, normTo, toRule, normGroup, parseCaps, normMa, emailsIn, normEmail, isLeaveNote,
  staffRoleFlags, hydrate, lessonKey, hash53, fold, nameKey, slug, CAPS, CAP_INFO, TO_BGH, TO_TG, chunkRecords, isLeaveStatus, staffStatusOf, classifyStaffStatus,
  LEVELS, LEVELS_SIG, levelOf, levelName,
} from '../lib/shared.js';
import {
  TIH_FORM_COLS, THCS_FORM_COLS, tihRow, thcsRow, tihStaffTable, thcsStaffTable, em, DOMAIN,
} from './fixtures.mjs';

const table = (cols, rows) => ({ cols: structuredClone(cols), rows, parsedNumHeaders: 1 });

describe('parseFormTable – Tiểu học (nhận diện cột theo nhãn)', () => {
  const t = table(TIH_FORM_COLS, [
    tihRow(0, { oe: ' PHO.TIH@HoangMaiStarSchool.edu.vn ', om: 100191, og: 'Ban Giám hiệu', obsCol: 'bgh', on: 'Trần Thị Phó', tm: 100131, tg: 'Tổ 1', teachCol: 'to1', tn: 'Phạm Văn Hai' }),
    tihRow(1, { oe: 'gmail.sai@gmail.com', om: '0100133', og: 'Tổ Ngoại ngữ', obsCol: 'cot', on: 'Người Cột Tám', tm: null, tg: 'Giáo viên thỉnh giảng', teachCol: 'tg', tn: 'Hà Thỉnh Giảng' }),
    tihRow(2, { og: 'Tổ 1', on: 'X', tg: 'Tổ Tiếng Anh', teachCol: 'ta', tn: 'Hoàng Văn Bốn', sc: [null, null, null] }), // không có điểm → bỏ
  ]);
  const { records, crit } = parseFormTable(t, { cap: 'tih' });

  test('đọc đủ trường, cấp, email người gửi, mã người dự / người dạy', () => {
    assert.equal(records.length, 2);
    assert.deepEqual(crit.map(k => k.code), ['1.1', '2.1', '5.1']);
    const [a, b] = records;
    assert.equal(a.cap, 'tih');
    assert.deepEqual([a.og, a.on, a.tg, a.tn], [TO_BGH, 'Trần Thị Phó', 'Tổ 1', 'Phạm Văn Hai']);
    assert.equal(a.oe, em('pho.tih'), 'email viết thường, bỏ khoảng trắng');
    assert.deepEqual([a.om, a.tm], ['100191', '100131']);
    assert.equal(a.day, '2026-08-31', 'ngày dạy lấy từ cột date không tên (“Cột 14”)');
    assert.equal(a.ts, '2026-09-01 07:00:00');
    assert.deepEqual([b.og, b.on, b.tg, b.tn], ['Tổ Tiếng Anh', 'Người Cột Tám', TO_TG, 'Hà Thỉnh Giảng'], 'cột không tên giữa nhóm người dự và mã GV dạy = người dự; cột thỉnh giảng = GV dạy');
    assert.equal(b.om, '100133', 'mã bỏ số 0 ở đầu');
    assert.equal(b.tm, '');
    assert.equal(b.oe, 'gmail.sai@gmail.com');
  });

  test('mã phiếu khác nhau giữa các cấp; không có cap → giống công thức v1', () => {
    const v1 = parseFormTable(t).records[0];
    const r = records[0];
    assert.ok(!('cap' in v1));
    assert.equal(v1.id, hash53([v1.ts, fold(v1.tn), fold(v1.on), v1.cls, v1.period, v1.subject, v1.lesson, v1.sc.join(',')].join('|')));
    assert.notEqual(r.id, v1.id);
    assert.equal(parseFormTable(t, { cap: 'thcs' }).records[0].id === r.id, false);
  });

  test('thiếu cột bắt buộc → lỗi tiếng Việt', () => {
    const bad = table(TIH_FORM_COLS, []);
    bad.cols[0].label = 'Cột lạ';
    assert.throws(() => parseFormTable(bad), /cấu trúc cột/);
  });
});

describe('parseFormTable – THCS (cột KHXH nằm SAU cột nhận xét)', () => {
  const t = table(THCS_FORM_COLS, [
    thcsRow(0, { oe: em('gv.su'), om: 101601, og: 'Tổ KHXH', obsCol: 'khxh', on: 'Trần Thị Sử', tm: 101602, tg: 'Tổ KHXH', teachCol: 'khxh', tn: 'Lê Phương Địa' }),
    thcsRow(1, { oe: em('totruong.toan'), om: 101608, og: 'Tổ Toán', obsCol: 'toan', on: 'Nguyễn Thị Toán', tm: 100081, tg: 'Tổ Toán', teachCol: 'toan', tn: 'Đỗ Thị Ánh' }),
    thcsRow(2, { og: 'Tổ Ngoại ngữ', obsCol: 'bgh', on: 'Đỗ Thị Thường Trực', tg: 'Tổ Tiếng Anh THCS', teachCol: 'van', tn: 'Ai Đó' }),
  ]);
  const { records } = parseFormTable(t, { cap: 'thcs' });

  test('đọc được họ tên người dự / GV dạy ở cột KHXH cuối bảng (lỗi của bản đọc theo vị trí)', () => {
    const r = records[0];
    assert.deepEqual([r.og, r.on, r.tg, r.tn], ['Tổ KHXH', 'Trần Thị Sử', 'Tổ KHXH', 'Lê Phương Địa']);
    assert.notEqual(r.on, 'Không rõ');
    assert.notEqual(r.tn, 'Không rõ');
  });
  test('“Mã nhân viên … dạy (được dự giờ)” là mã GV dạy, không phải mã người dự', () => {
    assert.deepEqual([records[0].om, records[0].tm], ['101601', '101602']);
    assert.deepEqual([records[1].om, records[1].tm], ['101608', '100081']);
  });
  test('tổ THCS: “Tổ Tiếng Anh THCS” → “Tổ Ngoại ngữ”; ngày dạy từ cột “Ngày dạy”; cột trống cuối bị bỏ qua', () => {
    assert.equal(records[2].tg, 'Tổ Ngoại ngữ');
    assert.equal(records[2].og, 'Tổ Ngoại ngữ');
    assert.equal(records[0].day, '2026-08-30');
    assert.ok(records.every(r => r.cap === 'thcs'));
  });
  test('các cột nhận xét không bị nhầm thành họ tên', () => {
    assert.ok(records.every(r => !/Ưu điểm|Khắc phục/.test(r.on + r.tn)));
    assert.equal(records[1].pros, 'Ưu điểm THCS 1');
  });
});

describe('Chuẩn hóa tổ theo cấp (dữ liệu hai Sheet thật)', () => {
  // Các giá trị tổ xuất hiện trong hai Sheet thật (DS Nhân sự và biểu mẫu) – chỉ là tên tổ, không phải dữ liệu cá nhân.
  const TIH_STAFF = ['Ban Lãnh đạo', 'Ban Giám hiệu Tiểu học', 'Tổ 1', 'Tổ 2', 'Tổ 3', 'Tổ 4', 'Tổ 5', 'Tổ Ngoại ngữ Tiểu học', 'Tiếng Anh', 'Tổ Toán - Tiếng Anh', 'Tổ KHCN Tiểu học', 'Tổ KHCN', 'Tổ Thể thao', 'Thể thao', 'Tổ Năng khiếu', 'Năng khiếu', 'Thỉnh giảng'];
  const TIH_FORM = ['Tổ 1', 'Tổ 2', 'Tổ 3', 'Tổ 4', 'Tổ 5', 'Tổ Tiếng Anh', 'Tổ KHCN', 'Tổ Năng khiếu', 'Tổ Thể thao', 'Tổ Bộ môn', 'Giáo viên thỉnh giảng', 'Ban Giám Hiệu'];
  const THCS_STAFF = ['Ban Giám hiệu THCS', 'Tổ Ngoại ngữ THCS', 'Tổ Ngoại ngữ', 'Tổ Toán THCS', 'Tổ Toán THPT', 'Tổ KHCN THCS', 'Tổ Xã hội THCS', 'Tổ Xã hội', 'Tổ Ngữ văn THCS', 'Tổ Thể thao', 'Tổ Năng khiếu', 'Tổ Công nghệ'];
  const THCS_FORM = ['Tổ KHCN', 'Tổ Ngữ văn', 'Tổ Năng khiếu', 'Tổ KHXH', 'Tổ Toán', 'Tổ Ngoại ngữ', 'Tổ Tiếng Anh THCS', 'Ban Giám Hiệu'];

  test('Tiểu học giữ tên tổ của v1', () => {
    const want = {
      'Ban Lãnh đạo': TO_BGH, 'Ban Giám hiệu Tiểu học': TO_BGH, 'Tổ Ngoại ngữ Tiểu học': 'Tổ Tiếng Anh', 'Tiếng Anh': 'Tổ Tiếng Anh',
      'Tổ Toán - Tiếng Anh': 'Tổ Tiếng Anh', 'Tổ KHCN Tiểu học': 'Tổ KHCN', 'Thể thao': 'Tổ Thể thao', 'Năng khiếu': 'Tổ Năng khiếu',
      'Thỉnh giảng': TO_TG, 'tổ 3': 'Tổ 3', 'Tổ Bộ môn': 'Tổ Bộ môn', '': 'Khác',
    };
    for (const [k, v] of Object.entries(want)) assert.equal(normTo('tih', k), v, k);
    assert.equal(normGroup('Tổ Ngoại ngữ'), 'Tổ Tiếng Anh', 'normGroup (v1) = quy tắc Tiểu học');
  });
  test('THCS/THPT dùng tên tổ riêng', () => {
    const want = {
      'Tổ Ngoại ngữ THCS': 'Tổ Ngoại ngữ', 'Tổ Tiếng Anh THCS': 'Tổ Ngoại ngữ', 'Tổ Toán THCS': 'Tổ Toán', 'Tổ Toán THPT': 'Tổ Toán',
      'Tổ Xã hội THCS': 'Tổ KHXH', 'Tổ Xã hội': 'Tổ KHXH', 'Tổ KHCN THCS': 'Tổ KHCN', 'Tổ Ngữ văn THCS': 'Tổ Ngữ văn',
      'Ban Giám hiệu THCS': TO_BGH, 'Tổ Công nghệ': 'Tổ Công nghệ', 'Tổ Thể thao': 'Tổ Thể thao',
    };
    for (const [k, v] of Object.entries(want)) assert.equal(normTo('thcs', k), v, k);
    assert.equal(normTo('thpt', 'Tổ Toán THPT'), 'Tổ Toán');
  });
  test('mọi tổ trong DS Nhân sự đều khớp một tổ của biểu mẫu cùng cấp (trừ tổ chưa có phiếu)', () => {
    for (const [cap, staff, form, noRecords] of [['tih', TIH_STAFF, TIH_FORM, []], ['thcs', THCS_STAFF, THCS_FORM, ['Tổ Thể thao', 'Tổ Công nghệ']]]) {
      const formSet = new Set(form.map(g => normTo(cap, g)));
      for (const g of staff) {
        const n = normTo(cap, g);
        assert.ok(formSet.has(n) || noRecords.includes(n), `${cap}: “${g}” → “${n}” không khớp tổ nào của biểu mẫu`);
      }
      // không có hậu tố cấp trong tên đã chuẩn hóa
      for (const g of [...staff, ...form]) assert.ok(!/THCS|THPT|Tiểu học|TiH/.test(normTo(cap, g)), g);
    }
  });
  test('tổ lạ: bỏ hậu tố cấp, giữ tên; known = false', () => {
    assert.deepEqual(toRule('thpt', 'Tổ Hóa học THPT'), { to: 'Tổ Hóa học', known: false });
    assert.deepEqual(toRule('tih', 'tổ Văn phòng (Tiểu học)'), { to: 'Tổ Văn phòng', known: false });
    assert.equal(toRule('thcs', 'Tổ Toán').known, true);
  });
  test('slug cho mã phạm vi', () => {
    assert.equal(slug('Tổ Toán'), 'to-toan');
    assert.equal(slug('Tổ 1'), 'to-1');
    assert.equal(slug('Giáo viên thỉnh giảng'), 'giao-vien-thinh-giang');
    assert.equal(slug(''), 'khac');
  });
});

describe('parseStaffTable – DS Nhân sự + cờ vai trò tự động', () => {
  const tih = parseStaffTable(tihStaffTable(), { cap: 'tih' });
  const thcs = parseStaffTable(thcsStaffTable(), { cap: 'thcs' });
  const row = (s, email) => s.rows.find(r => r.email === em(email));

  test('cột mã, email, cấp, chức danh; dòng trống bị bỏ', () => {
    assert.equal(tih.recognized, true);
    const r = row(tih, 'gv.hai');
    assert.deepEqual([r.ma, r.name, r.to, r.role, r.capCell, r.caps, r.lienCap, r.active], ['100131', 'Phạm Văn Hai', 'Tổ 1', 'GVCN 1A1', 'Tiểu học', ['tih'], false, true]);
    assert.equal(thcs.rows.length, 25, 'ba dòng trống cuối bảng bị bỏ');
    assert.ok(!thcs.rows.some(r => !r.name));
  });
  test('“nghỉ” ở Ghi chú (TiH) hoặc Thâm niên (THCS) → không còn làm việc; “Đề nghị …” vẫn làm việc', () => {
    assert.equal(row(tih, 'danghi').active, false);
    assert.equal(row(thcs, 'nghi.thcs').active, false);
    assert.equal(row(tih, 'denghi').active, true);
    assert.equal(isLeaveNote('Nghỉ sinh từ tháng 9/2026'), true);
    assert.equal(isLeaveNote('GV đang nghỉ thai sản'), true);
    assert.equal(isLeaveNote('Hội nghị'), false);
  });
  test('cột “Tình trạng làm việc” / “Trạng thái”: ghi đã nghỉ → không tính; đã đi làm lại → tính; còn lại → Ghi chú như trước', () => {
    const cols = ['Mã nhân sự', 'Họ và tên Nhân sự', 'Cấp', 'Tổ/Bộ phận', 'Chức danh', 'Email', 'Ghi chú', 'Tình trạng làm việc'];
    const data = [
      ['A', 'Ban giám hiệu THCS', 'Phó Hiệu trưởng', '', 'Đã nghỉ việc'],
      ['B', 'Ban giám hiệu THCS', 'TV BGH', '', ''],
      ['C', 'Tổ Toán', 'GV Toán', '', 'Nghỉ sinh'],
      ['D', 'Tổ Toán', 'GV Toán', '', 'Thai sản'],
      ['E', 'Tổ Toán', 'GV Toán', '', 'Thôi việc'],
      ['G', 'Tổ Toán', 'GV Toán', '', 'Chuyển công tác'],
      ['H', 'Tổ Toán', 'GV Toán', 'Nghỉ sinh từ 9/2026', ''],             // Tình trạng trống → Ghi chú như trước
      ['I', 'Tổ Toán', 'GV Toán', 'Đề nghị khen thưởng', 'Thử việc'],
      ['K', 'Tổ Toán', 'GV Toán', '', 'Nghỉ hưu'],
      ['T', 'Tổ Toán', 'GV Toán', '', 'Hết hạn hợp đồng'],
      // Tình trạng chưa nhận ra → xét Ghi chú (không xóa mất dấu “nghỉ việc” đã ghi)
      ['L', 'Tổ Toán', 'GV Toán', 'Nghỉ việc từ ngày 6/9/2025', 'Biệt phái'],
      ['M', 'Tổ Toán', 'GV Toán', 'nghỉ việc', 'FALSE'],
      ['N', 'Tổ Toán', 'GV Toán', '', '-'],
      ['V', 'Tổ Toán', 'GV Toán', '', 'Chuyển sang chính thức'],
      // “Đang làm việc / Biên chế…” KHÔNG xóa dấu “nghỉ” ở Ghi chú (người đã nghỉ bị điền nhầm không được tính lại) – có cảnh báo
      ['F', 'Tổ Toán', 'GV Toán', 'Nghỉ phép 2 ngày', 'Đang làm việc'],
      ['Q', 'Tổ Toán', 'GV Toán', 'Nghỉ việc từ 1/2025', 'Đang làm việc'],
      ['S', 'Tổ Toán', 'GV Toán', 'Nghỉ việc từ ngày 6/9/2025', 'Biên chế'],
      // đã đi làm lại → tính, kể cả khi Ghi chú còn ghi nghỉ sinh; sắp nghỉ → vẫn đang làm
      ['O', 'Tổ Toán', 'GV Toán', '', 'Đã đi làm lại sau nghỉ sinh'],
      ['R', 'Tổ Toán', 'GV Toán', 'Nghỉ sinh 3/2026 – 9/2026', 'Đã đi làm lại'],
      ['U', 'Tổ Toán', 'GV Toán', 'Nghỉ thai sản', 'Hết thai sản'],
      ['P', 'Tổ Toán', 'GV Toán', '', 'Sắp nghỉ sinh'],
      // chuyển sang cấp khác → không tính ở cấp này (kể cả BGH); chuyển TỚI cấp này / Liên cấp → như đang làm
      ['W', 'Tổ Toán', 'GV Toán', '', 'Chuyển lên cấp THPT'],
      ['Y', 'Ban giám hiệu THCS', 'Phó Hiệu trưởng', '', 'Đã chuyển sang THPT từ 01/11/2026'],
      ['X', 'Tổ Toán', 'GV Toán', '', 'Chuyển cấp THCS'],
      ['Z', 'Tổ Toán', 'GV Toán', '', 'Liên cấp'],
    ];
    const t = { cols: cols.map(label => ({ label, type: 'string' })), rows: data.map(([n, to, role, note, st], i) => ({ c: [100 + i, n, 'THCS', to, role, `${n.toLowerCase()}@x.vn`, note, st].map(v => (v === '' ? null : { v })) })) };
    const p = parseStaffTable(t, { cap: 'thcs' });
    const act = Object.fromEntries(p.rows.map(r => [r.name, r.active]));
    assert.deepEqual(act, { A: false, B: true, C: false, D: false, E: false, G: false, H: false, I: true, K: false, T: false, L: false, M: false, N: true, V: true,
      F: false, Q: false, S: false, O: true, R: true, U: true, P: true, W: false, Y: false, X: true, Z: true });
    // lý do không tính: chuyển cấp (kèm cấp đích nếu ghi) / đã nghỉ (kể cả chỉ theo Ghi chú); dòng đang làm không có out
    const why = Object.fromEntries(p.rows.filter(r => !r.active).map(r => [r.name, r.out + (r.moveTo ? '→' + r.moveTo : '')]));
    assert.deepEqual(why, { A: 'left', C: 'left', D: 'left', E: 'left', G: 'left', H: 'left', K: 'left', T: 'left', L: 'left', M: 'left',
      F: 'left', Q: 'left', S: 'left', W: 'moved→thpt', Y: 'moved→thpt' });
    assert.ok(p.rows.filter(r => r.active).every(r => !('out' in r) && !('moveTo' in r)));
    assert.equal(p.rows.find(r => r.name === 'A').status, 'Đã nghỉ việc');
    assert.deepEqual(p.bgh.map(b => b.name), ['B'], 'BGH đã nghỉ việc / chuyển cấp không còn trong danh sách BGH');
    assert.deepEqual(p.teach.map(x => x.name).sort(), ['I', 'N', 'O', 'P', 'R', 'U', 'V', 'X', 'Z']);
    assert.equal(p.statusCol, 'Tình trạng làm việc');
    assert.deepEqual(p.issues.unknownStatus.map(([v]) => v).sort(), ['-', 'Biệt phái', 'FALSE'].sort());
    assert.deepEqual(p.issues.statusVsNote, ['F', 'Q', 'S']);
    assert.deepEqual(p.issues.mixed, []);
    // tiêu đề “Trạng thái” cũng được nhận
    const t2 = { ...t, cols: t.cols.map(c => (c.label === 'Tình trạng làm việc' ? { ...c, label: 'Trạng thái' } : c)) };
    assert.equal(parseStaffTable(t2, { cap: 'thcs' }).rows.find(r => r.name === 'C').active, false);
  });
  test('staffStatusOf: đã nghỉ / chuyển cấp / đã đi làm lại / đang làm / chưa nhận ra', () => {
    for (const s of ['Đã nghỉ việc', 'Đã nghỉ', 'da nghi viec', 'Nghỉ sinh', 'Đang nghỉ sinh', 'Nghỉ thai sản', 'Thai sản', 'Thôi việc', 'Đã thôi việc',
      'Thôi việc từ 01/10/2026', 'Nghỉ hưu', 'Về hưu', 'Chuyển công tác', 'Chuyển trường', 'Đã chuyển', 'Hết hợp đồng', 'Hết HĐ', 'Hết hạn hợp đồng',
      'Chấm dứt hợp đồng', 'Kết thúc hợp đồng', 'Không gia hạn hợp đồng', 'Tạm nghỉ', 'Nghỉ không lương', 'Không còn làm việc', 'Không làm việc',
      'Không đi làm', 'Dừng làm việc từ 1/10/2026', 'Off', 'Chưa đi làm lại', 'Sắp đi làm lại', 'Dự kiến đi làm lại 01/03/2027',
      'Nghỉ sinh, dự kiến đi làm lại 01/03/2027', 'Nghỉ sinh, chưa đi làm lại', 'Chưa hết nghỉ sinh', 'Nghỉ việc, không quay lại làm',
      'Đang nghỉ sinh (dự kiến nghỉ đến hết 2/2027)', 'Chuyển trường khác', 'Chuyển sang trường khác', 'Đã chuyển đơn vị khác', 'Thôi việc – 2026',
      'Chuyển cấp (nghỉ sinh)'])
      assert.equal(staffStatusOf(s), 'left', s);
    for (const s of ['Đã đi làm lại sau nghỉ sinh', 'Đi làm trở lại sau nghỉ sinh', 'Đã đi làm sau nghỉ sinh', 'Nghỉ sinh xong, đi làm từ 1/9/2026',
      'Hết nghỉ sinh', 'Hết thời gian nghỉ sinh', 'Hết thai sản', 'Hết chế độ thai sản', 'Quay lại làm việc', 'Đã đi làm lại'])
      assert.equal(staffStatusOf(s), 'back', s);
    for (const s of ['Đang làm việc', 'Làm việc', 'đang công tác', 'Chính thức', 'Thử việc', 'Đang dạy', 'Biên chế', 'Hợp đồng', 'Đi công tác', 'Đi làm',
      'Sắp nghỉ sinh', 'Dự kiến nghỉ việc từ 1/1/2027', 'Đang làm việc (không còn kiêm nhiệm)', 'Chuyển sang chính thức', 'Chuyển sang biên chế',
      // giá trị thật trong DS Nhân sự: vẫn làm ở cấp này
      'Liên cấp', 'Giám sát', 'Chuyển bộ môn', 'Chuyển GVBM từ 16/11', 'Chuyển sang thỉnh giảng', 'Chuyển tổ Toán', 'Chuyển lớp', 'Chuyển sang dạy',
      'Sắp chuyển cấp', 'Dự kiến chuyển lên THPT từ HK2', 'Chưa chuyển cấp', 'Sắp chuyển công tác'])
      assert.equal(staffStatusOf(s), 'working', s);
    for (const s of ['', '-', 'x', 'TRUE', 'FALSE', 'Biệt phái', 'TS', 'Đề nghị khen thưởng', 'Hội nghị', 'Hợp đồng đã hết hạn', 'Hợp đồng (hưu trí)',
      'Chuyển về trường', 'Chuyên viên',
      // “Chuyển …” nêu cấp học / trường khác mà không rõ là chuyển cấp → chưa nhận ra (vẫn tính, có cảnh báo), không coi là đang làm
      'Chuyển GVBM THPT', 'Chuyển tổ sang THPT', 'Chuyển sang dạy trường khác', 'Chuyển sang GV trường khác', 'Chuyển sang cấp dưỡng', 'Chuyển lên cấp phó'])
      assert.equal(staffStatusOf(s), '', s);
    assert.equal(isLeaveStatus('Nghỉ sinh'), true);
    assert.equal(isLeaveStatus('Biệt phái'), false);
    assert.equal(isLeaveStatus('Hết thai sản'), false);
    assert.equal(isLeaveStatus('Chuyển lên cấp THPT'), false, 'chuyển cấp không phải đã nghỉ');
  });
  test('classifyStaffStatus: chuyển ĐI cấp khác → moved (kèm cấp đích); chuyển TỚI cấp của Sheet → đang làm', () => {
    const c = (s, cap) => { const x = classifyStaffStatus(s, cap); return x.st === 'moved' ? `moved→${x.to || '?'}` : x.st; };
    const cases = [
      // giá trị thật: Sheet THCS ghi “Chuyển lên cấp THPT”, Sheet THPT ghi “Chuyển cấp THCS”
      ['Chuyển lên cấp THPT', 'thcs', 'moved→thpt'], ['Chuyển cấp THCS', 'thpt', 'moved→thcs'],
      ['Chuyển cấp THCS', 'thcs', 'working'], ['Chuyển cấp', 'thcs', 'moved→?'], ['Đã chuyển cấp', 'thpt', 'moved→?'],
      ['Chuyển sang THPT', 'thcs', 'moved→thpt'], ['Đã chuyển sang THPT từ 01/11/2026', 'thcs', 'moved→thpt'], ['Chuyển xuống Tiểu học', 'thcs', 'moved→tih'],
      ['Chuyển xuống TH', 'thcs', 'moved→tih'], ['Chuyển sang dạy THPT', 'thcs', 'moved→thpt'], ['Chuyển công tác sang THPT', 'thcs', 'moved→thpt'],
      ['Điều chuyển sang THCS', 'thpt', 'moved→thcs'], ['Chuyển sang Trung học cơ sở', 'tih', 'moved→thcs'],
      // cấp 1 / 2 / 3 – nhưng “cấp 1/11/2026” là ngày, không phải cấp
      ['Chuyển lên cấp 3', 'thcs', 'moved→thpt'], ['Chuyển cấp 2', 'thpt', 'moved→thcs'], ['Chuyển cấp 2', 'thcs', 'working'], ['Chuyển cấp 1/11/2026', 'thcs', 'moved→?'],
      // nguồn – đích
      ['Chuyển từ THPT', 'thcs', 'working'], ['Chuyển từ THPT', 'thpt', 'moved→?'], ['Từ THPT chuyển xuống', 'thcs', 'working'],
      ['Từ THPT chuyển xuống THCS', 'thpt', 'moved→thcs'], ['Chuyển từ THCS sang THPT', 'thcs', 'moved→thpt'], ['Chuyển từ THCS sang THPT', 'thpt', 'working'],
      ['Chuyển từ cấp 2 lên cấp 3', 'thcs', 'moved→thpt'],
      // không phải chuyển cấp
      ['Chuyển GVBM từ 16/11', 'tih', 'working'], ['Chuyển sang thỉnh giảng', 'thcs', 'working'], ['Chuyển bộ môn', 'tih', 'working'],
      ['Chuyển công tác', 'thcs', 'left'], ['Chuyển trường', 'thcs', 'left'], ['Chuyển', 'thcs', 'left'], ['Sắp chuyển lên THPT', 'thcs', 'working'],
      ['Chuyển cấp THPT (nghỉ sinh)', 'thcs', 'left'], ['Đã đi làm lại', 'thcs', 'back'],
      // không rõ cấp của Sheet: chuyển tới cấp nêu tên → moved; chỉ nêu cấp nguồn → đang làm
      ['Chuyển lên cấp THPT', '', 'moved→thpt'], ['Chuyển từ THPT', '', 'working'],
      // ghi cả cấp cũ (không có “từ”): cấp đứng sau lên / xuống / sang / về / mũi tên / gạch nối là cấp ĐÍCH
      ['Chuyển cấp THCS lên THPT', 'thcs', 'moved→thpt'], ['Chuyển cấp THCS lên THPT', 'thpt', 'working'], ['Chuyển THCS sang THPT', 'thcs', 'moved→thpt'],
      ['Chuyển cấp 2 lên cấp 3', 'thcs', 'moved→thpt'], ['Chuyển cấp THPT sang THCS', 'thpt', 'moved→thcs'], ['Chuyển cấp TH lên THCS', 'tih', 'moved→thcs'],
      ['Chuyển cấp TH lên THCS', 'thcs', 'working'], ['Chuyển lên THPT từ THCS', 'thcs', 'moved→thpt'],
      ['Chuyển cấp THCS - THPT', 'thcs', 'moved→thpt'], ['Chuyển cấp THCS → THPT', 'thcs', 'moved→thpt'], ['Chuyển cấp THCS->THPT', 'thpt', 'working'],
      ['Chuyển cấp THCS→THPT', 'thpt', 'working'], ['Chuyển cấp THCS=>THPT', 'thcs', 'moved→thpt'], ['Chuyển THPT -> THCS', 'thpt', 'moved→thcs'],
      // hai cấp không rõ chiều / cấp thứ hai ở phần ghi thêm → không kết luận
      ['Chuyển sang THCS THPT', 'thcs', ''], ['Chuyển sang THCS và THPT', 'thpt', ''], ['Chuyển lên THPT (trước dạy THCS)', 'thcs', ''],
      ['Chuyển sang THPT kiêm nhiệm THCS', 'thcs', ''],
      // từ nối trước cấp: khối, bên, làm GV, dạy…
      ['Chuyển sang khối THPT', 'thcs', 'moved→thpt'], ['Chuyển sang dạy bên THPT', 'thcs', 'moved→thpt'], ['Chuyển lên làm GV THPT', 'thcs', 'moved→thpt'],
      ['Chuyển về khối Tiểu học', 'thcs', 'moved→tih'], ['Chuyển xuống dạy TH', 'tih', 'working'], ['Chuyển xuống dạy TH', 'thcs', 'moved→tih'],
      // cấp kèm ngày trong ngoặc / sau dấu phẩy, gạch; ngày đứng trước cấp đích
      ['Chuyển cấp 2 (16/11)', 'thcs', 'working'], ['Chuyển cấp 2 (16/11)', 'thpt', 'moved→thcs'], ['Chuyển lên cấp 3 (01/11/2026)', 'thpt', 'working'],
      ['Chuyển cấp 2, 01/11/2026', 'thpt', 'moved→thcs'], ['Chuyển lên cấp 3 - 2026', 'thcs', 'moved→thpt'],
      ['Chuyển từ 1/11/2026 lên THPT', 'thcs', 'moved→thpt'], ['Chuyển từ 1/11/2026 lên THPT', 'thpt', 'working'], ['Chuyển kỳ 2 lên THPT', 'thcs', 'moved→thpt'],
      ['Từ 1/11/2026 chuyển lên THPT', 'thcs', 'moved→thpt'], ['Chuyển công tác từ 1/11/2026', 'thcs', 'left'],
      // cấp viết số La Mã / bằng chữ
      ['Chuyển lên cấp III', 'thpt', 'working'], ['Chuyển lên cấp ba', 'thcs', 'moved→thpt'], ['Chuyển cấp II', 'thcs', 'working'], ['Chuyển cấp hai', 'thpt', 'moved→thcs'],
      // ghi thêm sau cấp đích
      ['Chuyển lên THPT dạy Toán', 'thcs', 'moved→thpt'], ['Chuyển sang THPT (tổ Toán)', 'thcs', 'moved→thpt'], ['Chuyển sang THPT - tổ Toán', 'thcs', 'moved→thpt'],
      ['Chuyển lên THPT năm học 2026-2027', 'thcs', 'moved→thpt'], ['Chuyển lên THPT từ HK II', 'thcs', 'moved→thpt'], ['Chuyển lên THPT theo QĐ số 12', 'thcs', 'moved→thpt'],
      // trường khác mang tên cấp học (“THCS Nguyễn Du”) – không phải chuyển cấp trong trường → chưa nhận ra
      ['Chuyển công tác về THCS Nguyễn Du', 'thcs', ''], ['Chuyển công tác về THCS Nguyễn Du', 'tih', ''], ['Chuyển công tác sang THPT Việt Đức', 'thcs', ''],
      ['Chuyển về THCS Tân Mai', 'thcs', ''], ['Chuyển sang TH Kim Đồng', 'tih', ''], ['Chuyển về THCS Nam Từ Liêm', 'thcs', ''], ['Chuyển về THCS Tô Hoàng', 'thcs', ''],
      ['Chuyển công tác (THCS Nguyễn Du)', 'thpt', ''], ['Chuyển công tác về Tiểu học Tân Mai', 'thcs', ''],
      // “cấp” không phải cấp học; “cấp” không kèm cấp nào mà còn ghi thêm → không kết luận
      ['Chuyển sang cấp dưỡng', 'thcs', ''], ['Chuyển lên cấp phó', 'thpt', ''], ['Chuyển cấp tổ trưởng', 'thcs', ''], ['Chuyển cấp dạy Toán', 'thcs', ''],
      ['Chuyển cấp học', 'thcs', 'moved→?'], ['Chuyển cấp 2/3', 'thpt', ''],
      // cấp đích viết số trơn sau từ chỉ hướng (“cấp 2 lên 3”); từ chỉ hướng mà không có cấp đích → không kết luận
      ['Chuyển cấp 2 lên 3', 'thcs', 'moved→thpt'], ['Chuyển cấp 2 lên 3', 'thpt', 'working'], ['Chuyển cấp 2 - 3', 'thpt', 'working'],
      ['Chuyển cấp II lên III', 'thcs', 'moved→thpt'], ['Chuyển cấp hai lên ba', 'thpt', 'working'], ['Chuyển cấp 3 xuống 2', 'thpt', 'moved→thcs'],
      ['Từ cấp 3 chuyển xuống 2', 'thcs', 'working'], ['Chuyển THPT xuống', 'thcs', ''], ['Chuyển lên THPT 50%', 'thcs', ''], ['Chuyển lên THPT 1 lớp', 'thcs', ''],
      ['Chuyển lên THPT - THCS', 'thcs', ''],
      // “khỏi” = rời khỏi (cấp NGUỒN), khác “khối”; mũi tên ngược → không kết luận
      ['Chuyển khỏi THCS', 'thcs', 'moved→?'], ['Chuyển khỏi THCS', 'thpt', 'working'], ['Đã chuyển khỏi cấp 2', 'thcs', 'moved→?'],
      ['Chuyen khoi THCS', 'thpt', ''], ['Chuyen sang khoi THPT', 'thcs', 'moved→thpt'], ['Chuyển cấp THPT <- THCS', 'thpt', ''], ['Chuyển cấp THPT ← THCS', 'thcs', ''],
      // trường / nơi khác ghi sau cấp – cả khi chữ đầu trùng từ nối, từ chỉ hướng hay từ chỉ thời gian (Đền, Ô, Lam, Giảng, Kỳ, Từ, Bến…)
      ['Chuyển công tác về THCS Đền Lừ', 'thcs', ''], ['Chuyen ve THCS Den Lu', 'thcs', ''], ['Chuyển về THCS Ô Chợ Dừa', 'thcs', ''],
      ['Chuyen ve THCS O Cho Dua', 'thcs', ''], ['Chuyển về THPT Lam Sơn', 'thpt', ''], ['Chuyen ve THPT Lam Son', 'thcs', ''],
      ['Chuyển công tác về THCS Giảng Võ', 'thcs', ''], ['Chuyển về THCS Kỳ Anh', 'thcs', ''], ['Chuyển sang THPT Từ Sơn', 'thpt', ''],
      ['Chuyển sang THPT bên Long Biên', 'thpt', ''], ['Chuyển về THCS ở quê', 'thcs', ''], ['Chuyển công tác về THCS tại Bắc Ninh', 'thcs', ''],
      ['Chuyển sang dạy THCS ở trường khác', 'thcs', ''], ['Chuyển lên THPT ở trường khác', 'thcs', ''],
      // thôi việc / tương lai ghi sau việc chuyển → không kết luận (không “đang làm”, không “chuyển cấp”)
      ['Chuyển từ THCS lên, đã thôi việc', 'thpt', ''], ['Chuyển lên THPT, đã thôi việc', 'thcs', ''], ['Chuyển lên THPT rồi chuyển trường', 'thpt', ''],
      ['Chuyển lên THPT, về hưu', 'thcs', ''], ['Chuyển lên THPT từ năm học sau', 'thcs', ''], ['Chuyển lên THPT sang năm', 'thcs', ''],
      ['Chuyển lên THPT dạy, vẫn chủ nhiệm lớp 9', 'thcs', ''],
      // ghi thêm quen sau cấp đích: T11/2026, đầu năm học, lớp của cấp đích, cùng cấp đích
      ['Chuyển lên cấp THPT từ T11/2026', 'thcs', 'moved→thpt'], ['Chuyển lên cấp THPT từ đầu năm học', 'thcs', 'moved→thpt'],
      ['Chuyển lên THPT dạy Toán 10', 'thcs', 'moved→thpt'], ['Chuyển lên THPT dạy Toán 6', 'thcs', ''], ['Chuyển lên THPT dạy Toán THPT', 'thcs', 'moved→thpt'],
      ['Chuyển lên THPT làm GVCN lớp 10A1', 'thcs', 'moved→thpt'],
      // “Chuyển công tác <ngày> (<cấp>)”: không đoán là chuyển cấp
      ['Chuyển công tác 1/11/2026 (THCS)', 'thcs', ''], ['Chuyển công tác 1/11/2026 (THCS)', 'thpt', ''], ['Chuyển công tác (THCS)', 'thcs', ''],
      // chuyển một phần (số tiết / lớp) – không phải thôi việc
      ['Chuyển 2 tiết sang THPT', 'thcs', ''], ['Chuyển 2 lớp sang THPT', 'thpt', ''], ['Chuyển 1/2 sang THPT', 'thcs', ''], ['Chuyển 2 lớp cho GV khác', 'thcs', ''],
      // đổi việc trong cấp: chỉ khi phần sau là môn / tổ / bộ phận / lớp CỦA CẤP NÀY…; nơi khác, lớp của cấp khác → không kết luận
      ['Chuyển sang dạy Toán 6', 'thcs', 'working'], ['Chuyển sang dạy Toán 6', 'tih', ''], ['Chuyển sang khối 6', 'thcs', 'working'], ['Chuyển sang khối 6', 'thpt', ''],
      ['Chuyển lên khối 10', 'thcs', ''], ['Chuyển sang lớp 10A1', 'thcs', ''], ['Chuyển xuống khối 5', 'thpt', ''], ['Chuyển GVCN lớp 7A', 'thcs', 'working'],
      ['Chuyển sang dạy chỗ khác', 'thcs', ''], ['Chuyển sang dạy nơi khác', 'thcs', ''], ['Chuyen sang day truong khac', 'thcs', ''],
      ['Chuyển sang dạy ở Vinschool', 'thcs', ''], ['Chuyển về làm GV ở quê', 'thcs', ''], ['Chuyển GV sang Ngôi Sao Hà Nội', 'thcs', ''],
      ['Chuyển sang bộ phận văn phòng', 'thcs', 'working'], ['Chuyển vị trí công tác', 'thcs', 'working'], ['Chuyển hạng', 'thcs', 'working'],
      ['Chuyển ngạch', 'thcs', 'working'], ['Chuyển sang hợp đồng không xác định thời hạn', 'thcs', 'working'], ['Được chuyển sang biên chế', 'thcs', 'working'],
      ['Chuyển sang văn phòng', 'thcs', 'working'], ['Chuyển sang dạy online', 'thcs', 'working'],
      // “Chưa / Không / Sắp chuyển” kèm thôi việc → không kết luận; “Sẽ công tác tại <cấp>” → không kết luận (có thể vẫn làm ở cấp khác)
      ['Không chuyển cấp, thôi việc', 'thcs', ''], ['Chưa chuyển, hết hợp đồng', 'thcs', ''], ['Sắp chuyển trường, đã thôi việc từ 1/12', 'thcs', ''],
      ['Không chuyển cấp – về hưu', 'thcs', ''], ['Sắp chuyển trường', 'thcs', 'working'], ['Sẽ công tác tại THPT từ HK2', 'thcs', ''],
      // đã đi làm lại rồi chuyển cấp
      ['Đã đi làm lại, chuyển lên THPT', 'thcs', 'moved→thpt'], ['Đã đi làm lại, chuyển lên THPT', 'thpt', 'back'], ['Đã đi làm lại, chuyển bộ môn', 'thcs', 'back'],
      ['Hết nghỉ sinh, chuyển công tác', 'thcs', ''],
    ];
    for (const [s, cap, want] of cases) assert.equal(c(s, cap), want, `${s} (${cap || '-'})`);
    assert.equal(staffStatusOf('Chuyển lên cấp THPT', 'thcs'), 'moved');
    // ô rất dài / nhiều “từ” liên tiếp: không lỗi (không tràn ngăn xếp), không đoán
    for (const v of ['Chuyển ' + 'từ '.repeat(8000), 'chuyển '.repeat(9000) + 'THPT', 'THCS - '.repeat(7000), 'Chuyển lên THPT ' + 'dạy Toán '.repeat(5000)])
      assert.equal(classifyStaffStatus(v, 'thcs').st, '');
  });
  test('một người nhiều dòng: theo dòng có email; đã đi làm lại > đã nghỉ > đang làm / trống; người trùng tên không mã xét riêng', () => {
    const cols = ['Mã nhân sự', 'Họ và tên Nhân sự', 'Cấp', 'Tổ/Bộ phận', 'Email', 'Ghi chú', 'Tình trạng làm việc'];
    const data = [
      [1, 'An', 'Tổ Xã hội', '', '', ''], [1, 'An', 'Tổ Ngữ văn', 'an@x.vn', '', 'Đã nghỉ việc'],              // dòng cũ trống → cả người nghỉ
      [2, 'Bình', 'Tổ Toán', '', '', 'Đang làm việc'], [2, 'Bình', 'Tổ Toán', 'binh@x.vn', '', 'Nghỉ sinh'],   // điền sẵn ở dòng cũ → theo dòng email
      [3, 'Chi', 'Tổ Toán', '', 'Nghỉ sinh năm 2023', ''], [3, 'Chi', 'Tổ Toán', 'chi@x.vn', '', ''],          // ghi chú cũ ở dòng cũ → vẫn tính
      [4, 'Dũng', 'Tổ Toán', 'dung@x.vn', 'Nghỉ việc 2024', ''], [4, 'Dũng', 'Tổ Lý', '', '', 'Đang làm việc'], // tuyển lại, dòng mới chưa email
      [5, 'Chi', 'Tổ Toán', '', '', ''],                                                                       // trùng tên, khác mã
      ['', 'Giang', 'Tổ Toán', 'giang1@x.vn', '', 'Đã nghỉ việc'], ['', 'Giang', 'Tổ Lý', 'giang2@x.vn', '', ''], // trùng tên, không mã
      [8, 'Hà', 'Tổ Toán', '', '', 'Nghỉ sinh'], [8, 'Hà', 'Tổ Lý', '', '', ''],                              // không email: ghi rõ nghỉ
      [9, 'Khoa', 'Tổ Toán', '', '', 'Đã nghỉ việc'], [9, 'Khoa', 'Tổ Lý', '', '', 'Đang làm việc'],          // không email: mâu thuẫn
      [10, 'Lan', 'Tổ Toán', 'lan@x.vn', '', 'Nghỉ sinh'], [10, 'Lan', 'Tổ Lý', 'lan@x.vn', '', ''],          // hai dòng email: một dòng ghi nghỉ
      [11, 'Minh', 'Tổ Toán', '', 'Nghỉ sinh 2023', ''], [11, 'Minh', 'Tổ Toán', 'minh@x.vn', 'Nghỉ sinh 3/2026', 'Đã đi làm lại'],
      [12, 'Nam', 'Tổ Toán', 'nam@x.vn', '', 'Đang làm việc'], [12, 'Nam', 'Tổ Lý', 'nam@x.vn', '', 'Đã nghỉ việc'], // điền sẵn, sửa một dòng
      [13, 'Oanh', 'Tổ Toán', 'oanh@x.vn', '', 'Nghỉ sinh'], [13, 'Oanh', 'Tổ Lý', 'oanh@x.vn', '', 'Đã đi làm lại'], // đi làm lại thắng
      [14, 'Phúc', 'Tổ Toán', 'phuc@x.vn', 'Nghỉ sinh 2025', 'Đang làm việc'], [14, 'Phúc', 'Tổ Lý', 'phuc@x.vn', '', 'Đã đi làm lại'],
      [15, 'Quân', 'Tổ Toán', 'quan@x.vn', '', 'Chuyển lên cấp THPT'], [15, 'Quân', 'Tổ Lý', '', '', 'Đang làm việc'], // chuyển cấp: như đã nghỉ
      [16, 'Sơn', 'Tổ Toán', 'son@x.vn', '', 'Chuyển cấp THPT'], [16, 'Sơn', 'Tổ Lý', 'son@x.vn', '', 'Nghỉ sinh'],    // vừa chuyển vừa nghỉ → đã nghỉ
    ];
    const t = { cols: cols.map(label => ({ label, type: 'string' })), rows: data.map(([ma, n, to, e, note, st]) => ({ c: [ma, n, 'THCS', to, e, note, st].map(v => (v === '' ? null : { v })) })) };
    const p = parseStaffTable(t, { cap: 'thcs' });
    assert.deepEqual(p.rows.map(r => `${r.name}${r.ma}:${r.active ? 1 : 0}`), ['An1:0', 'An1:0', 'Bình2:0', 'Bình2:0', 'Chi3:0', 'Chi3:1', 'Dũng4:0', 'Dũng4:1',
      'Chi5:1', 'Giang:0', 'Giang:1', 'Hà8:0', 'Hà8:0', 'Khoa9:0', 'Khoa9:1', 'Lan10:0', 'Lan10:0', 'Minh11:0', 'Minh11:1', 'Nam12:0', 'Nam12:0',
      'Oanh13:0', 'Oanh13:1', 'Phúc14:0', 'Phúc14:1', 'Quân15:0', 'Quân15:0', 'Sơn16:0', 'Sơn16:0']);
    assert.deepEqual(p.rows.filter(r => r.ma === '15' || r.ma === '16').map(r => `${r.name}:${r.out}${r.moveTo ? '→' + r.moveTo : ''}`),
      ['Quân:moved→thpt', 'Quân:moved→thpt', 'Sơn:left', 'Sơn:left'], 'cả người theo dòng đại diện; cấp đích của người gán cho mọi dòng');
    assert.deepEqual(p.issues.mixed, [{ name: 'Bình', counted: false }, { name: 'Khoa', counted: true }, { name: 'Nam', counted: false }, { name: 'Oanh', counted: true },
      { name: 'Quân', counted: false }]);
    assert.deepEqual(p.issues.statusVsNote, [], 'Phúc vẫn được tính nhờ dòng “Đã đi làm lại” → không cảnh báo “không tính”');
  });
  test('nhiều cột “Tình trạng…”: ưu tiên cột làm việc; cột tình trạng khác vẫn xét như Ghi chú', () => {
    const cols = ['Mã nhân sự', 'Họ và tên Nhân sự', 'Tổ/Bộ phận', 'Tình trạng hôn nhân', 'Tình trạng làm việc'];
    const t = { cols: cols.map(label => ({ label, type: 'string' })), rows: [{ c: [{ v: 1 }, { v: 'An' }, { v: 'Tổ Toán' }, { v: 'Bình thường' }, { v: 'Đã nghỉ việc' }] }] };
    const p = parseStaffTable(t, { cap: 'thcs' });
    assert.deepEqual([p.rows[0].active, p.rows[0].status, p.statusCol], [false, 'Đã nghỉ việc', 'Tình trạng làm việc']);
    const t2 = { cols: ['Mã nhân sự', 'Họ và tên Nhân sự', 'Tổ/Bộ phận', 'Tình trạng hôn nhân'].map(label => ({ label, type: 'string' })), rows: [{ c: [{ v: 1 }, { v: 'An' }, { v: 'Tổ Toán' }, { v: 'Đã kết hôn' }] }] };
    const p2 = parseStaffTable(t2, { cap: 'thcs' });
    assert.deepEqual([p2.rows[0].active, p2.statusCol, p2.issues.unknownStatus], [true, '', []]);
    // cột “Trạng thái” thứ hai (không phải cột tình trạng làm việc) ghi nghỉ → như Ghi chú: không tính
    const t3 = { cols: ['Mã nhân sự', 'Họ và tên Nhân sự', 'Tổ/Bộ phận', 'Tình trạng làm việc', 'Trạng thái'].map(label => ({ label, type: 'string' })), rows: [{ c: [{ v: 1 }, { v: 'An' }, { v: 'Tổ Toán' }, { v: 'Đang làm việc' }, { v: 'Nghỉ sinh' }] }] };
    const p3 = parseStaffTable(t3, { cap: 'thcs' });
    assert.deepEqual([p3.rows[0].active, p3.statusCol, p3.issues.statusVsNote], [false, 'Tình trạng làm việc', ['An']]);
  });
  test('cấp của dòng: Liên cấp, THPT trong Sheet THCS', () => {
    assert.deepEqual([row(thcs, 'lien.cap').lienCap, row(thcs, 'lien.cap').caps], [true, []]);
    assert.deepEqual(row(thcs, 'capba').caps, ['thpt']);
  });
  test('BGH liên cấp / BGH cấp', () => {
    const t = row(tih, 'tonght');
    assert.deepEqual([t.bghAll, t.bghCap, t.to], [true, true, TO_BGH]);
    assert.deepEqual([row(tih, 'pho.tih').bghAll, row(tih, 'pho.tih').bghCap], [false, true]);
    assert.equal(row(tih, 'tvbgh.tih').bghCap, true, 'Thành viên BGH');
    assert.equal(row(thcs, 'tv.bgh').bghCap, true, 'TV BGH');
    assert.equal(row(thcs, 'chuyen.gia').bghCap, true, 'dòng thuộc “Ban Giám hiệu THCS” (kể cả Liên cấp) → BGH cấp của Sheet');
    assert.equal(row(thcs, 'troly').bghCap, false, 'Trợ lý Hiệu trưởng không phải BGH');
    assert.equal(row(tih, 'gv.hai').bghCap, false);
  });
  test('Tổ trưởng: tổ trong chức danh hoặc cột Tổ; không tính tổ phó / nhóm trưởng / tổ trưởng khối / phó tổ trưởng', () => {
    assert.equal(row(tih, 'totruong1').toTruong, 'Tổ 1');
    assert.equal(row(tih, 'totruong.khcn').toTruong, 'Tổ KHCN', '“Tổ trưởng Tổ KHCN TiH - GV Toán - Tiếng Anh” → KHCN (không phải Tiếng Anh)');
    assert.equal(row(tih, 'the.thao').toTruong, 'Tổ Thể thao');
    assert.equal(row(thcs, 'tv.bgh').toTruong, 'Tổ KHCN', '“TV BGH - Tổ trưởng tổ KHCN THCS” (cột Tổ là BGH)');
    assert.equal(row(thcs, 'totruong.toan').toTruong, 'Tổ Toán');
    assert.equal(row(thcs, 'totruong.van').toTruong, 'Tổ Ngữ văn');
    for (const e of ['gv.ba', 'gv.bon']) assert.equal(row(tih, e).toTruong, '', e);
    for (const e of ['khoi', 'photo', 'gv.anh']) assert.equal(row(thcs, e).toTruong, '', e);
    assert.deepEqual(staffRoleFlags({ toRaw: 'Ban Giám hiệu', role: 'Tổ trưởng' }, 'tih'), { bghAll: false, bghCap: true, toTruong: '' }, 'tổ trưởng của “Ban Giám Hiệu” không phải tổ');
  });
  test('tương thích v1: teach/bgh/allEmails', () => {
    assert.ok(tih.teach.some(t => t.name === 'Phạm Văn Hai' && t.group === 'Tổ 1'));
    assert.ok(tih.teach.every(t => !('email' in t)));
    assert.deepEqual(tih.bgh.map(b => b.name), ['Nguyễn Văn Tổng', 'Trần Thị Phó', 'Võ Thị Thành']);
    assert.ok(!tih.allEmails.includes(em('danghi')));
  });
  test('bảng không phải DS Nhân sự (gviz trả tab đầu tiên khi sai tên tab) → recognized:false', () => {
    const r = parseStaffTable({ cols: structuredClone(TIH_FORM_COLS), rows: [] });
    assert.deepEqual([r.recognized, r.rows.length], [false, 0]);
    assert.equal(parseStaffTable({ cols: [{ label: 'X' }], rows: [] }).recognized, false);
  });
});

describe('Tiện ích', () => {
  test('parseCaps', () => {
    assert.deepEqual(parseCaps('Tiểu học'), { caps: ['tih'], lienCap: false });
    assert.deepEqual(parseCaps('THCS, THPT'), { caps: ['thcs', 'thpt'], lienCap: false });
    assert.deepEqual(parseCaps('TiH; thcs'), { caps: ['tih', 'thcs'], lienCap: false });
    assert.deepEqual(parseCaps('Liên cấp'), { caps: [], lienCap: true });
    assert.deepEqual(parseCaps(''), { caps: [], lienCap: false });
  });
  test('normMa / emailsIn / normEmail', () => {
    assert.equal(normMa(101506), '101506');
    assert.equal(normMa('0101506 '), '101506');
    assert.equal(normMa('gv-001'), 'GV001');
    assert.equal(normMa(''), '');
    assert.deepEqual(emailsIn(`A@${DOMAIN}; b@x.vn, sai, a@b@c.vn, x/y@z.vn`), [`a@${DOMAIN}`, 'b@x.vn']);
    assert.equal(normEmail('  '), '');
  });
  test('CAP_INFO: nhãn và màu nhận diện', () => {
    assert.deepEqual(CAPS, ['tih', 'thcs', 'thpt']);
    assert.deepEqual(CAPS.map(c => CAP_INFO[c].color), ['#ffad00', '#2da037', '#23328C']);
    assert.deepEqual(CAPS.map(c => CAP_INFO[c].label), ['Tiểu học', 'THCS', 'THPT']);
  });
  test('hydrate: trường v2 (cap, rel, oe/om/tm), khóa giáo viên có tiền tố cấp; bản ghi v1 giữ khóa cũ', () => {
    const crit = [{ code: '1.1', d: 1 }, { code: '5.1', d: 5 }];
    const base = { id: 'x', ts: '2026-10-01 08:00:00', day: '2026-10-01', og: TO_BGH, on: 'A', tg: 'Tổ Toán', tn: 'Bé Bê', cls: '6B01', sc: [4, 2] };
    const h = hydrate({ ...base, cap: 'thcs', rel: 't', tm: '123' }, crit);
    assert.deepEqual([h.cap, h.rel, h.tm, h.oe, h.grade, h.isBGH], ['thcs', 't', '123', '', 'Khối 6', true]);
    assert.equal(h.tk, 'thcs:Tổ Toán|be be');
    assert.deepEqual(h.lowCodes, ['5.1']);
    assert.equal(hydrate(base, crit).tk, 'Tổ Toán|be be');
    const k = hydrate({ ...base, cap: 'thcs', tp: 'h1', op: 'h2' }, crit);
    assert.deepEqual([k.tk, k.ok, k.tp, k.op], ['thcs:Tổ Toán|#h1', 'thcs:Ban Giám Hiệu|#h2', 'h1', 'h2'], 'khóa nhân thân (phạm vi cấp/tổ) thay cho họ tên');
  });
  test('lessonKey: các phiếu cùng GV dạy + ngày dạy + lớp + tiết là MỘT tiết (đếm tiết ≠ đếm phiếu)', () => {
    const crit = [{ code: '1.1', d: 1 }];
    const base = { id: 'p1', ts: '2026-10-01 08:00:00', day: '2026-10-01', og: 'Tổ 1', on: 'Người A', tg: 'Tổ 2', tn: 'Bé Bê', cls: '5A1', period: 'Tiết 2', sc: [4], cap: 'tih', tp: 'h1' };
    const k = r => hydrate(r, crit).lk;
    const k0 = k(base);
    assert.equal(k0, lessonKey({ ...base, day: new Date(2026, 9, 1) }), 'bản ghi đã hydrate = ngày dạy dạng Date');
    assert.equal(lessonKey(base), lessonKey({ ...base, day: new Date(2026, 9, 1) }), 'ngày dạy dạng chuỗi YYYY-MM-DD = dạng Date');
    assert.equal(lessonKey({ ...base, day: '2026-10-01 00:00:00' }), lessonKey(base), 'chuỗi có giờ: chỉ lấy phần ngày');
    // cùng tiết: người dự khác, giờ gửi khác, tổ ghi khác, lớp viết khác kiểu
    assert.equal(k({ ...base, id: 'p2', on: 'Người B', og: TO_BGH, ts: '2026-10-01 15:30:00' }), k0, 'người dự khác → cùng tiết');
    assert.equal(k({ ...base, id: 'p3', cls: 'Lớp 5a1' }), k0, '“Lớp 5a1” = “5A1”');
    assert.equal(k({ ...base, id: 'p4', cls: ' 5 A1 ' }), k0, 'khoảng trắng trong tên lớp');
    assert.equal(k({ ...base, id: 'p5', tg: 'Tổ 3', tn: 'Tên ghi nhầm' }), k0, 'cùng khóa nhân thân tp → cùng GV dù họ tên/tổ ghi khác');
    // tiết khác
    assert.notEqual(k({ ...base, period: 'Tiết 3' }), k0, 'cùng GV, ngày, lớp nhưng khác tiết');
    assert.notEqual(k({ ...base, cls: '5A2' }), k0, 'khác lớp');
    assert.notEqual(k({ ...base, day: '2026-10-02' }), k0, 'khác ngày dạy');
    assert.notEqual(k({ ...base, tp: 'h9' }), k0, 'khác giáo viên (khóa nhân thân)');
    assert.notEqual(k({ ...base, cap: 'thcs' }), k0, 'khác cấp');
    // chưa ghép được nhân sự → theo họ tên chuẩn hóa
    const nb = { ...base, tp: '' };
    assert.equal(k({ ...nb, tn: '  bé  BÊ ' }), k(nb), 'họ tên chuẩn hóa (hoa/thường, khoảng trắng)');
    assert.notEqual(k({ ...nb, tn: 'Bé Bi' }), k(nb));
    // đếm: 3 phiếu của 2 tiết
    const recs = [base, { ...base, id: 'p2', on: 'Người B' }, { ...base, id: 'p3', period: 'Tiết 3' }].map(r => hydrate(r, crit));
    assert.equal(new Set(recs.map(r => r.lk)).size, 2);
    // phạm vi cá nhân: máy chủ bỏ tp; phiếu 't' là tiết của chính người xem → họ tên người dự gõ khác nhau vẫn là một tiết
    const me = { ...base, tp: '', rel: 't' };
    assert.equal(k({ ...me, id: 'm2', tn: 'Bé B.' }), k(me), 'rel t: không phụ thuộc họ tên GV ghi trên phiếu');
    assert.equal(k({ ...me, id: 'm3', rel: 'to', tn: '' }), k(me), 'rel to cũng là tiết của mình');
    assert.notEqual(k({ ...me, period: 'Tiết 3' }), k(me), 'rel t: khác tiết vẫn là tiết khác');
    assert.notEqual(k({ ...me, rel: 'o', tn: 'Bé B.' }), k({ ...me, rel: 'o' }), 'rel o (tiết người khác dạy): vẫn theo họ tên');
    // thiếu lớp / tiết (hay ngày không đọc được) → không gộp: mỗi phiếu một tiết, khóa theo mã phiếu
    for (const miss of [{ period: '' }, { cls: '' }, { day: 'không rõ' }]) {
      const a = { ...base, ...miss };
      assert.notEqual(k(a), k({ ...a, id: 'p2' }), 'thiếu ' + Object.keys(miss)[0] + ': hai phiếu (chỉ khác mã) là hai tiết');
      assert.equal(k({ ...a, on: 'Người khác', ts: '2026-10-02 09:00:00' }), k(a), 'thiếu ' + Object.keys(miss)[0] + ': khóa theo mã phiếu');
      assert.notEqual(k(a), k0, 'không trùng khóa của tiết đủ thông tin');
    }
    assert.notEqual(lessonKey({ ...base, id: '', period: '', on: 'A' }), lessonKey({ ...base, id: '', period: '', on: 'B' }), 'không có mã phiếu: phân biệt theo giờ gửi + người dự');
  });
  test('nameKey: giữ dấu thanh, không phụ thuộc vị trí đặt dấu', () => {
    assert.notEqual(nameKey('Vương Thị Thúy'), nameKey('Vương Thị Thùy'));
    assert.notEqual(nameKey('Vương Thị Thúy'), nameKey('Vương Thị Thủy'));
    assert.equal(nameKey('Vương Thị Thuý'), nameKey('Vương Thị Thúy'));
    assert.equal(nameKey('Lê Thị Hoà'), nameKey('lê  thị hòa '));
    assert.equal(fold('Vương Thị Thúy'), fold('Vương Thị Thùy'), 'fold() bỏ dấu → chỉ dùng khi cách viết bỏ dấu là duy nhất');
    assert.notEqual(nameKey('Đỗ Văn A'), nameKey('Do Van A'));
  });
  test('staffRoleFlags: Tổ/Bộ phận hoặc Chức danh “BGH liên cấp / toàn trường” → BGH liên cấp (trừ chức danh hành chính)', () => {
    const f = (toRaw, role, cap = 'tih') => staffRoleFlags({ toRaw, role, to: normTo(cap, toRaw) }, cap);
    const none = { bghAll: false, bghCap: false, toTruong: '' };
    assert.deepEqual(f('BGH liên cấp', 'CV Nhân sự'), { ...none, bghAll: true }, 'chuyên viên nhân sự giám sát – ghi Tổ/Bộ phận “BGH liên cấp”');
    assert.deepEqual(f('Ban Giám hiệu toàn trường', 'Chuyên gia'), { ...none, bghAll: true, bghCap: true });
    assert.deepEqual(f('Văn phòng', 'TV BGH liên cấp'), { ...none, bghAll: true, bghCap: true });
    assert.deepEqual(f('BGH liên cấp', 'Thư ký'), none, 'chức danh hành chính không được quyền lãnh đạo');
    assert.deepEqual(f('BGH liên cấp', 'Nhân viên văn phòng'), none);
    assert.deepEqual(f('Ban Giám hiệu', 'Phó hiệu trưởng'), { ...none, bghCap: true }, 'không ghi liên cấp → vẫn chỉ BGH cấp');
    assert.deepEqual(f('Tổ Liên cấp Năng khiếu', 'GV'), none, '“liên cấp” không kèm BGH → không phải lãnh đạo');
  });
  test('staffRoleFlags: công đoàn, “nguyên …”, chức danh hành chính → không có quyền lãnh đạo', () => {
    const f = (toRaw, role, cap = 'thcs') => staffRoleFlags({ toRaw, role, to: normTo(cap, toRaw) }, cap);
    const none = { bghAll: false, bghCap: false, toTruong: '' };
    assert.deepEqual(f('Tổ Toán THCS', 'Tổ trưởng công đoàn - GV Toán'), none);
    assert.deepEqual(f('Tổ 3', 'GVCN 3A2, Tổ trưởng Công đoàn', 'tih'), none);
    assert.deepEqual(f('Tổ 3', 'Nguyên Tổ trưởng Tổ 3', 'tih'), none);
    assert.deepEqual(f('Văn phòng', 'Nguyên Hiệu trưởng'), none);
    assert.deepEqual(f('Văn phòng', 'Văn thư BGH'), none);
    assert.deepEqual(f('Ban Giám hiệu THCS', 'Văn thư'), none, 'thuộc bộ phận BGH nhưng là văn thư');
    assert.deepEqual(f('Ban Lãnh đạo', 'Thư ký Tổng hiệu trưởng', 'tih'), none);
    assert.deepEqual(f('Tổ 3', 'Tổ trưởng công đoàn, Tổ trưởng Tổ 3', 'tih'), { ...none, toTruong: 'Tổ 3' });
    assert.deepEqual(f('Tổ 3', 'Nguyên Tổ trưởng Tổ 2, Tổ trưởng Tổ 3', 'tih'), { ...none, toTruong: 'Tổ 3' });
    assert.deepEqual(f('Ban Giám hiệu THCS', 'Chuyên gia'), { ...none, bghCap: true });
    assert.deepEqual(f('Ban Giám hiệu THCS', 'TV BGH - Tổ trưởng tổ KHCN THCS'), { ...none, bghCap: true, toTruong: 'Tổ KHCN' });
  });
  test('chunkRecords: giới hạn kích thước & số bản ghi', () => {
    const recs = Array.from({ length: 1200 }, (_, i) => ({ id: String(i), x: 'y'.repeat(100) }));
    const ch = chunkRecords(recs, { maxBytes: 340_000, maxRecords: 500 });
    assert.deepEqual(ch.map(c => c.n), [500, 500, 200]);
    assert.deepEqual(ch.map(c => c.id), ['c000', 'c001', 'c002']);
    assert.equal(ch[0].hash, hash53(ch[0].data));
  });
});

describe('Thang xếp loại (Tốt ≥ 4,2 · Đạt ≥ 3,4 · Chưa đạt ≥ 2,6 · Nguy hiểm < 2,6)', () => {
  test('bốn mức theo đúng thứ tự, tên tiếng Việt', () => {
    assert.deepEqual(LEVELS.map(l => [l.key, l.name]), [['tot', 'Tốt'], ['dat', 'Đạt'], ['chua', 'Chưa đạt'], ['nguy', 'Nguy hiểm']]);
    assert.equal(LEVELS_SIG, 'tot4.2,dat3.4,chua2.6,nguy');
    assert.equal(levelName('nguy'), 'Nguy hiểm');
  });
  test('ranh giới: “từ” là gồm, “dưới” là không gồm', () => {
    const cases = [[5, 'tot'], [4.2, 'tot'], [4.19, 'dat'], [3.4, 'dat'], [3.39, 'chua'], [2.6, 'chua'], [2.59, 'nguy'], [1, 'nguy'], [0, 'nguy']];
    for (const [v, k] of cases) assert.equal(levelOf(v), k, `TB ${v}`);
  });
  test('trung bình phiếu 24 tiêu chí (số lẻ dấu phẩy động)', () => {
    assert.equal(levelOf(101 / 24), 'tot'); // 4,21
    assert.equal(levelOf(100 / 24), 'dat'); // 4,17
    assert.equal(levelOf(82 / 24), 'dat'); //  3,42
    assert.equal(levelOf(81 / 24), 'chua'); // 3,38
    assert.equal(levelOf(63 / 24), 'chua'); // 2,63
    assert.equal(levelOf(62 / 24), 'nguy'); // 2,58
    assert.equal(levelOf((4.2 * 3 + 4.2 * 4) / 7), 'tot', 'sai số cộng dồn quanh 4,2 vẫn là Tốt');
  });
  test('so trên số làm tròn 2 chữ số như đang hiển thị: 4,1999 (hiện “4,20”) → Tốt; 4,194 (hiện “4,19”) → Đạt', () => {
    assert.equal(levelOf(4.1999), 'tot');
    assert.equal(levelOf(4.194), 'dat');
    assert.equal(levelOf(2.5999), 'chua');
  });
});
