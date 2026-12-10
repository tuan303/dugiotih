// Module dùng chung cho máy chủ (Vercel /api/sync) và trình duyệt (index.html).
// Không phụ thuộc thư viện nào. Định nghĩa cấu trúc dữ liệu lưu trong Firestore.
//
// Bản ghi gọn (compact record) – lưu trong v2_scopes/{scopeId}/chunks/{cNNN}.data (chuỗi JSON):
// {
//   id:      string   mã ổn định của phiếu (băm nội dung dòng; có cấp → khác nhau giữa các cấp)
//   cap:     string   'tih' | 'thcs' | 'thpt' – cấp của Sheet chứa phiếu (v2; bản ghi v1 không có)
//   ts:      string   'YYYY-MM-DD HH:mm:ss' – giờ gửi phiếu theo giờ của Sheet (Asia/Ho_Chi_Minh)
//   day:     string   'YYYY-MM-DD' – ngày dạy (nếu hợp lệ), ngược lại là ngày gửi phiếu
//   og, on:  string   tổ (đã chuẩn hóa theo cấp) và họ tên người dự giờ
//   tg, tn:  string   tổ (đã chuẩn hóa theo cấp) và họ tên giáo viên dạy
//   lesson, period, subject, cls: string   tên bài, tiết, môn, lớp
//   sc:      (number|null)[]   điểm từng tiêu chí, cùng thứ tự với crit của cấp
//   pros, cons: string  ưu điểm, cần khắc phục
//   oe:      string   email người gửi phiếu (cột “Địa chỉ email”, viết thường) – v2
//   om, tm:  string   mã nhân viên người dự giờ / giáo viên dạy (đã chuẩn hóa) – v2
//   tp, op:  string   CHỈ trong phạm vi cấp/tổ: khóa (mờ) của nhân sự mà máy chủ đã ghép làm GV dạy / người dự ('' = chưa ghép) –
//                     để hai người TRÙNG HỌ TÊN không bị gộp làm một trên dashboard; trùng với `k` trong danh sách nhân sự (staff)
//   rel:     string   CHỈ trong phạm vi cá nhân: 't' = tiết tôi dạy, 'o' = phiếu tôi đi dự, 'to' = cả hai
// }
// oe/om/tm chỉ dùng để ghép phiếu với nhân sự. Phạm vi cá nhân (P_*) chỉ giữ các giá trị này khi chúng là của chính người đó
// và không có tp/op.

export const SCHEMA_VERSION = 1;    // bố cục v1 (dashboard/*, phieu/*) – giữ cho tương thích
export const SCHEMA_VERSION_V2 = 2; // bố cục v2 (v2_meta, v2_access, v2_scopes)
export const TZ_OFFSET = '+07:00';

// Xếp loại theo điểm trung bình / tiêu chí (thang 5) – thang của nhà trường:
// Tốt 4,2 – 5 (cảnh báo xanh) · Đạt 3,4 – dưới 4,2 (vàng) · Chưa đạt 2,6 – dưới 3,4 (cam) · Nguy hiểm dưới 2,6 (đỏ).
export const LEVELS = [
  { key: 'tot', name: 'Tốt', min: 4.2 },
  { key: 'dat', name: 'Đạt', min: 3.4 },
  { key: 'chua', name: 'Chưa đạt', min: 2.6 },
  { key: 'nguy', name: 'Nguy hiểm', min: -Infinity },
];
// Dấu nhận diện thang xếp loại: đổi thang → số liệu đối sánh đã chốt (v2_config/state.bench) được tính lại ngay.
export const LEVELS_SIG = LEVELS.map(l => l.key + (Number.isFinite(l.min) ? l.min : '')).join(',');
export const LOW_SCORE = 2; // tiêu chí ≤ mức này bị gắn cờ "cần lưu ý"
export const SCHOOL_YEAR_START_MONTH = 8; // năm học bắt đầu từ 01/08
// So trên điểm làm tròn 2 chữ số – đúng con số đang hiển thị (TB 4,1999 hiện “4,20” → Tốt).
export const levelOf = avg => { const a = Math.round(avg * 100) / 100; return LEVELS.find(l => a >= l.min - 1e-9).key; };
export const levelName = key => (LEVELS.find(l => l.key === key) || {}).name || '';

export const DOMAINS = { 1: 'Chuẩn bị bài dạy', 2: 'Nội dung dạy học', 3: 'Phương pháp dạy học', 4: 'Tổ chức hoạt động học tập', 5: 'Hiệu quả đối với học sinh' };
export const CRIT_SHORT = {
  '1.1': 'Mục tiêu bài học rõ ràng, lượng hóa được', '1.2': 'Giáo án chu đáo, chi tiết, đúng quy định', '1.3': 'Phương tiện, học liệu, CNTT phù hợp',
  '2.1': 'Chính xác, logic, làm rõ trọng tâm', '2.2': 'Mức độ phân hóa phù hợp học sinh', '2.3': 'Tích hợp nội dung giáo dục', '2.4': 'Liên hệ thực tế, trải nghiệm',
  '3.1': 'PPDH phù hợp nội dung & đối tượng', '3.2': 'Vận dụng PPDH tích cực', '3.3': 'Câu hỏi, bài tập phân hóa, kích thích tư duy', '3.4': 'Thu thập phản hồi về mức độ đạt mục tiêu', '3.5': 'Đa dạng phong cách học, khuyến khích tự học', '3.6': 'Ôn tập, củng cố hiệu quả',
  '4.1': 'Có “tiêu chí thành công” suốt giờ học', '4.2': 'Hoạt động học phù hợp mục tiêu', '4.3': 'Phân bố thời gian hợp lý', '4.4': 'Môi trường thân thiện, xử lý tình huống linh hoạt', '4.5': 'Tối đa hóa sự tham gia của HS', '4.6': 'HS được nhận xét, sửa lỗi kịp thời', '4.7': 'HS tự đánh giá, hỗ trợ bạn', '4.8': 'HS hiểu rõ nhiệm vụ học tập',
  '5.1': 'HS đạt yêu cầu bài học', '5.2': 'HS vận dụng kiến thức vào thực tế', '5.3': 'HS tự tin, chủ động, tích cực tương tác',
};

/* ---------------- Cấp học ---------------- */
export const CAPS = Object.freeze(['tih', 'thcs', 'thpt']);
// color: màu nhận diện của cấp (do BGH quy định). Chữ trên nền sáng KHÔNG dùng trực tiếp màu này (vd. #ffad00 chỉ ~1,9:1 trên nền trắng).
export const CAP_INFO = Object.freeze({
  tih: Object.freeze({ cap: 'tih', label: 'Tiểu học', short: 'TiH', color: '#ffad00' }),
  thcs: Object.freeze({ cap: 'thcs', label: 'THCS', short: 'THCS', color: '#2da037' }),
  thpt: Object.freeze({ cap: 'thpt', label: 'THPT', short: 'THPT', color: '#23328C' }),
});
export const capLabel = cap => CAP_INFO[cap]?.label || '';

/* ---------------- Chuỗi ---------------- */
export const clean = s => String(s ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
export const fold = s => clean(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd');
// Khóa họ tên GIỮ dấu thanh (Thúy ≠ Thùy ≠ Thủy) nhưng không phụ thuộc vị trí đặt dấu (“hoà” = “hòa”, “Thuý” = “Thúy”):
// mỗi từ = phần chữ (giữ dấu mũ/móc/trăng, đ) + số của thanh điệu (1 sắc, 2 huyền, 3 hỏi, 4 ngã, 5 nặng).
const TONE_RE = /[\u0300\u0301\u0303\u0309\u0323]/g;
const TONE_NUM = { '\u0301': '1', '\u0300': '2', '\u0309': '3', '\u0303': '4', '\u0323': '5' };
export const nameKey = s => clean(s).toLowerCase().split(' ').filter(Boolean).map(w => {
  const d = w.normalize('NFD');
  const t = (d.match(TONE_RE) || []).map(c => TONE_NUM[c]).join('');
  return d.replace(TONE_RE, '').normalize('NFC') + t;
}).join(' ');
// 'Tổ Toán' → 'to-toan' (dùng trong mã phạm vi T_<cấp>_<slug>)
export const slug = s => fold(s).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'khac';

// Email: đúng MỘT dấu '@', hai phía khác rỗng, có dấu chấm ở tên miền, không có '/' (email là mã tài liệu v2_access/{email}). Viết thường.
const EMAIL_RE = /^[^\s@,;/]+@[^\s@,;/]+\.[^\s@,;/]+$/;
export const emailsIn = s => String(s ?? '').split(/[\s,;]+/).map(x => x.trim().toLowerCase()).filter(x => EMAIL_RE.test(x));
export const normEmail = s => emailsIn(s)[0] || '';

// Mã nhân sự: bỏ khoảng trắng/dấu câu, viết hoa; chuỗi toàn số bỏ số 0 ở đầu ('0101506' → '101506').
export function normMa(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? String(Math.round(v)) : '';
  const s = String(v ?? '').normalize('NFC').toUpperCase().replace(/[^0-9A-Z]/g, '');
  return /^\d+$/.test(s) ? s.replace(/^0+(?=\d)/, '') : s;
}

// 'Tiểu học, THCS' → { caps: ['tih','thcs'], lienCap: false };  'Liên cấp' → { caps: [], lienCap: true }
export function parseCaps(s) {
  const set = new Set();
  let lienCap = false;
  for (const part of fold(s).split(/[,;/+&]|\bva\b/)) {
    const p = part.trim();
    if (!p) continue;
    if (/lien cap|toan truong|tat ca/.test(p)) lienCap = true;
    else if (/thcs|trung hoc co so/.test(p)) set.add('thcs');
    else if (/thpt|trung hoc pho thong/.test(p)) set.add('thpt');
    else if (/tieu hoc|\btih\b|^th$/.test(p)) set.add('tih');
  }
  return { caps: CAPS.filter(c => set.has(c)), lienCap };
}

/* ---------------- Chuẩn hóa tên tổ (theo từng cấp) ---------------- */
// Bảng quy tắc (dữ liệu): [biểu thức trên chuỗi đã fold(), tên tổ chuẩn]. Quy tắc đầu tiên khớp được dùng.
// Mục tiêu: tên tổ trong “DS Nhân sự” (vd. 'Tổ Toán THCS', 'Tổ Xã hội', 'Tổ Ngoại ngữ Tiểu học') khớp với giá trị
// cột “Giáo viên dạy thuộc Tổ” của biểu mẫu cùng cấp (vd. 'Tổ Toán', 'Tổ KHXH', 'Tổ Tiếng Anh').
export const TO_BGH = 'Ban Giám Hiệu';
export const TO_TG = 'Giáo viên thỉnh giảng';
export const TO_OTHER = 'Khác';
const HEAD_RULES = [
  // “BGH”, “BGH liên cấp”, “BGH toàn trường”, “BGH THCS”… đều là Ban Giám Hiệu (không phải một tổ chuyên môn tên “BGH”)
  [/giam hieu|lanh dao|^bgh\b/, TO_BGH],
  [/thinh giang/, TO_TG],
];
const SECONDARY_RULES = [
  ...HEAD_RULES,
  [/ngoai ngu|tieng (anh|trung|nhat|han|phap|duc)/, 'Tổ Ngoại ngữ'],
  [/khcn|khoa hoc cong nghe|khoa hoc tu nhien|khtn/, 'Tổ KHCN'],
  [/ngu van|(^|\s)van$/, 'Tổ Ngữ văn'],
  [/khxh|xa hoi/, 'Tổ KHXH'],
  [/\btoan\b(?! truong)/, 'Tổ Toán'],
  [/the thao|the duc/, 'Tổ Thể thao'],
  [/nang khieu/, 'Tổ Năng khiếu'],
  [/cong nghe/, 'Tổ Công nghệ'],
  [/bo mon/, 'Tổ Bộ môn'],
];
export const TO_RULES = Object.freeze({
  tih: [
    ...HEAD_RULES,
    [/ngoai ngu|tieng anh/, 'Tổ Tiếng Anh'], // 'Tổ Ngoại ngữ Tiểu học', 'Tiếng Anh', 'Tổ Toán - Tiếng Anh' (như v1)
    [/khcn|khoa hoc cong nghe/, 'Tổ KHCN'],
    [/the thao|the duc/, 'Tổ Thể thao'],
    [/nang khieu/, 'Tổ Năng khiếu'],
    [/bo mon/, 'Tổ Bộ môn'],
    [/^(?:to\s*)?(\d)\b/, 'Tổ $1'],
  ],
  thcs: SECONDARY_RULES,
  thpt: SECONDARY_RULES,
});
// Bỏ hậu tố cấp ở cuối: 'Tổ Hóa THPT' → 'Tổ Hóa', 'Tổ X (Tiểu học)' → 'Tổ X'
const CAP_SUFFIX_RE = /(?:\s*[-–,(]?\s*(?:tiểu học|tih|thcs|thpt|liên cấp)\s*\)?)+\s*$/iu;

/** Chuẩn hóa tên tổ theo cấp. Trả về { to, known } – known = khớp một quy tắc trong TO_RULES. */
export function toRule(cap, g) {
  const s = clean(g);
  const f = fold(s);
  if (!f) return { to: TO_OTHER, known: false };
  for (const [re, name] of TO_RULES[cap] || TO_RULES.tih) {
    const m = f.match(re);
    if (m) return { to: name.replace(/\$(\d)/g, (_, k) => m[+k] || ''), known: true };
  }
  let out = s.replace(CAP_SUFFIX_RE, '').trim() || s;
  if (/^tổ\s/iu.test(out)) out = 'Tổ' + out.slice(2);
  return { to: out, known: false };
}
export const normTo = (cap, g) => toRule(cap, g).to;
// v1: tổ của Tiểu học
export const normGroup = g => normTo('tih', g);

// Băm 53-bit đồng bộ (cyrb53) → base36. Dùng cho mã phiếu và phát hiện thay đổi.
export function hash53(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/* ---------------- Ngày giờ (giờ “treo tường”, không phụ thuộc múi giờ máy chủ) ---------------- */
const p2 = n => String(n).padStart(2, '0');
// Trả về {y,m,d,h,mi,s} (m: 1–12) hoặc null
export function wallFromCell(c) {
  if (!c || c.v == null) return null;
  if (typeof c.v === 'string') {
    const m = c.v.match(/^Date\((\d+),(\d+),(\d+)(?:,(\d+),(\d+),(\d+))?/);
    if (m) return { y: +m[1], m: +m[2] + 1, d: +m[3], h: +(m[4] || 0), mi: +(m[5] || 0), s: +(m[6] || 0) };
    return wallFromDMY(c.v);
  }
  return c.f ? wallFromDMY(c.f) : null;
}
export function wallFromDMY(s) {
  const m = String(s || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  return m ? { y: +m[3], m: +m[2], d: +m[1], h: +(m[4] || 0), mi: +(m[5] || 0), s: +(m[6] || 0) } : null;
}
export const wallDayStr = w => `${String(w.y).padStart(4, '0')}-${p2(w.m)}-${p2(w.d)}`;
export const wallTsStr = w => `${wallDayStr(w)} ${p2(w.h)}:${p2(w.mi)}:${p2(w.s)}`;
// Số ngày (theo lịch) giữa hai ngày treo tường
const dayNum = w => Date.UTC(w.y, w.m - 1, w.d) / 864e5;
// Chuỗi 'YYYY-MM-DD HH:mm:ss' → Date thực (dùng múi giờ của Sheet)
export const tsToInstant = ts => new Date(ts.replace(' ', 'T') + TZ_OFFSET);
// Chuỗi → Date theo giờ địa phương của trình duyệt (để hiển thị/so sánh ngày)
export function tsToLocal(ts) {
  const m = String(ts).match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) : null;
}

/* ---------------- Đọc bảng Google Visualization ---------------- */
export function cellStr(c) {
  if (!c || c.v == null) return '';
  if (typeof c.v === 'number') return clean(c.f ?? String(c.v));
  return clean(c.v);
}
const maCell = c => (!c || c.v == null ? '' : normMa(typeof c.v === 'number' ? c.v : cellStr(c)));
// Cột không có tiêu đề: gviz đặt nhãn 'Cột 15' (hoặc rỗng)
const isUnnamed = f => /^(?:cot \d+)?$/.test(f);
// Cột họ tên người dự giờ: 'Họ và tên BGH dự giờ', 'Họ và tên giáo viên tổ KHXH dự giờ', 'Họ và tên người dự giờ'
const isObserverLabel = f => /^ho va ten\b/.test(f) && /\bdu gio\b/.test(f) && !/\bday\b/.test(f);
// Cột họ tên giáo viên dạy: 'Họ và tên giáo viên dạy Tổ 1', '… dạy thuộc tổ KHXH', '… thỉnh giảng dạy'
const isTeacherLabel = f => /^ho va ten\b/.test(f) && /\b(day|thinh giang)\b/.test(f) && !isObserverLabel(f);

/**
 * Tab “Câu trả lời biểu mẫu”. table: đối tượng `table` của phản hồi gviz (cols, rows).
 * Nhận diện cột theo NHÃN (không theo vị trí) nên các cột thêm sau (vd. “Họ và tên giáo viên tổ KHXH dự giờ”
 * nằm sau cột nhận xét ở Sheet THCS) vẫn được đọc. Cột không tên (“Cột N”) nằm giữa nhóm người dự giờ và
 * nhóm giáo viên dạy vẫn được tính như v1.
 * @param {object} t
 * @param {{cap?: string}} [opts]  cap: 'tih' | 'thcs' | 'thpt' – chuẩn hóa tổ theo cấp, gắn r.cap, mã phiếu riêng theo cấp
 * @returns {{records: object[], crit: {code:string, d:number, full:string}[]}}
 */
export function parseFormTable(t, { cap = '' } = {}) {
  const L = t.cols.map(c => clean(c.label));
  const F = L.map(fold);
  const T = t.cols.map(c => c.type);
  const idx = re => F.findIndex(l => re.test(l));
  const iTs = idx(/^dau thoi gian/), iEm = idx(/^dia chi email|^email/), iOG = idx(/du gio thuoc to/),
    iTG = F.findIndex(l => /day thuoc to/.test(l) && !/^ho va ten/.test(l)),
    iLs = idx(/^ten bai/), iPe = idx(/^tiet day/), iSu = idx(/^mon day/), iCl = idx(/^lop day/), iPr = idx(/uu diem/), iCo = idx(/khac phuc/),
    iDay = idx(/^ngay day/);
  if (iTs < 0 || iOG < 0 || iTG < 0 || iLs < 0) throw new Error('Không nhận diện được cấu trúc cột của sheet “Câu trả lời biểu mẫu”.');
  const maCols = F.map((l, i) => (/^ma (nhan vien|nhan su|nv|gv|giao vien)\b/.test(l) ? i : -1)).filter(i => i >= 0);
  const iTM = maCols.find(i => /\bday\b/.test(F[i])) ?? -1;
  const iOM = maCols.find(i => i !== iTM && /\bdu gio\b|\bdi du\b/.test(F[i])) ?? -1;

  const crit = [];
  L.forEach((l, i) => {
    const m = l.match(/^(\d)\.(\d{1,2})\.?\s+(.+)$/);
    if (m && T[i] === 'number') crit.push({ i, code: `${m[1]}.${m[2]}`, d: +m[1], full: m[3].trim() });
  });
  if (!crit.length) throw new Error('Không tìm thấy các cột điểm tiêu chí (1.1, 1.2, …).');

  const isStr = i => T[i] === 'string';
  const obsEnd = [iTM, iTG].filter(i => i > iOG).sort((a, b) => a - b)[0] ?? iLs;
  const teachStart = Math.max(iTG, iTM);
  const obsCols = [], teachCols = [], dateCols = [];
  F.forEach((f, i) => {
    if (!isStr(i)) return;
    if (isObserverLabel(f) || (isUnnamed(f) && i > iOG && i < obsEnd)) obsCols.push(i);
    else if (isTeacherLabel(f) || (isUnnamed(f) && i > teachStart && i < iLs)) teachCols.push(i);
  });
  if (iDay >= 0 && (T[iDay] === 'date' || T[iDay] === 'datetime')) dateCols.push(iDay);
  for (let i = teachStart + 1; i < iLs; i++) if ((T[i] === 'date' || T[i] === 'datetime') && i !== iDay) dateCols.push(i);

  const first = (c, cols) => { for (const i of cols) { const v = cellStr(c[i]); if (v) return v; } return ''; };
  const raw = (c, i) => (i >= 0 ? String(c[i]?.v ?? '').trim() : '');
  const capRules = cap || 'tih';

  const records = [], seen = new Map();
  for (const row of t.rows) {
    const c = row.c || [];
    const tw = wallFromCell(c[iTs]); if (!tw) continue;
    const sc = crit.map(k => { const x = c[k.i]; const v = x ? (typeof x.v === 'number' ? x.v : parseFloat(x.v)) : NaN; return Number.isFinite(v) ? v : null; });
    if (!sc.some(v => v != null)) continue;
    let dw = tw;
    for (const i of dateCols) { const lw = wallFromCell(c[i]); if (lw) { const diff = dayNum(tw) - dayNum(lw); if (diff >= -1 && diff <= 120) dw = lw; break; } }
    const r = {
      id: '', ...(cap ? { cap } : {}), ts: wallTsStr(tw), day: wallDayStr(dw),
      og: normTo(capRules, cellStr(c[iOG])), on: first(c, obsCols) || 'Không rõ',
      tg: normTo(capRules, cellStr(c[iTG])), tn: first(c, teachCols) || 'Không rõ',
      lesson: cellStr(c[iLs]), period: iPe >= 0 ? cellStr(c[iPe]) : '', subject: iSu >= 0 ? cellStr(c[iSu]) : '',
      cls: iCl >= 0 ? cellStr(c[iCl]).toUpperCase() : '',
      sc, pros: raw(c, iPr), cons: raw(c, iCo),
      oe: iEm >= 0 ? normEmail(cellStr(c[iEm])) : '',
      om: iOM >= 0 ? maCell(c[iOM]) : '',
      tm: iTM >= 0 ? maCell(c[iTM]) : '',
    };
    const base = hash53((cap ? cap + '|' : '') + [r.ts, fold(r.tn), fold(r.on), r.cls, r.period, r.subject, r.lesson, sc.join(',')].join('|'));
    const n = (seen.get(base) || 0) + 1; seen.set(base, n);
    r.id = n === 1 ? base : `${base}-${n}`;
    records.push(r);
  }
  records.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.id < b.id ? -1 : 1));
  return { records, crit: crit.map(({ code, d, full }) => ({ code, d, full })) };
}

/* ---------------- DS Nhân sự ---------------- */
// Ghi chú nghỉ việc/nghỉ sinh… (không bắt “đề nghị”, “hội nghị”)
export const isLeaveNote = note => /nghỉ/iu.test(clean(note)) || /\bnghi (viec|sinh|huu|thai san|om|phep|khong luong)\b/.test(fold(note));
// Ô “Tình trạng làm việc” / “Trạng thái” → 'left' | 'moved' | 'back' | 'working' | ''.
// Chỉ 'left', 'moved' và 'back' quyết định thay Ghi chú. Nguyên tắc: KHÔNG CHẮC → '' (vẫn tính như trước, lượt đồng bộ cảnh báo) – không
// bao giờ đoán “đã nghỉ / đã chuyển cấp” cho người còn làm, cũng không lặng lẽ coi là “đang làm” khi ô ghi điều khác.
//  • 'back'    – ô BẮT ĐẦU bằng cụm ĐÃ trở lại làm việc: Đã đi làm lại, Đi làm trở lại, Quay lại làm, Hết nghỉ sinh,
//                Hết thai sản, Nghỉ sinh xong, Không còn nghỉ… → tính, kể cả khi Ghi chú / Thâm niên còn ghi “nghỉ” (ghi tiếp
//                “…, chuyển lên THPT” → theo việc chuyển cấp);
//  • 'left'    – có chữ “nghỉ” (như Ghi chú; trừ 'back' và “Sắp / Dự kiến nghỉ…”), ô bắt đầu bằng Chưa / Không / Sắp đi làm
//                (lại)… (không nêu cấp học), hoặc CẢ Ô (có thể kèm “Đã …” và ngày) là một tình trạng thôi việc: Thôi việc, Thai sản,
//                Về hưu, Chuyển công tác, Chuyển trường (khác), Hết (hạn) hợp đồng, Không làm việc… – khớp nguyên ô để “Hết thai sản”,
//                “Chuyển sang chính thức”, “Chuyển 2 tiết sang THPT”… không bị hiểu nhầm;
//  • 'moved'   – CHUYỂN CẤP sang cấp khác trong trường (moveOf): [Đã] [điều] chuyển [lên / xuống / sang / về] cấp …, Chuyển sang THPT,
//                Chuyển lên cấp 3, Chuyển sang dạy THCS, Chuyển (cấp) THCS lên THPT, THCS → THPT, cấp 2 lên 3… mà cấp ĐÍCH (cấp đứng
//                sau lên / xuống / sang / về / mũi tên; không có thì cấp không đứng sau “từ / khỏi”) KHÁC cấp của Sheet (hoặc không ghi
//                cấp: “Chuyển cấp”) → không tính ở cấp này; cấp mới tính theo DS Nhân sự của cấp mới. Chuyển TỚI cấp của Sheet
//                (“Chuyển cấp THCS” trong Sheet THCS, “Chuyển từ THPT”, “Từ THPT chuyển xuống”) → 'working'. Sau cấp đích chỉ được ghi
//                thêm cụm quen (ngày, “dạy Toán”, “tổ Toán”, “theo QĐ…”); tên trường / nơi khác (“Chuyển về THCS Nguyễn Du”), thôi
//                việc, “năm học sau”, hai cấp không rõ chiều, “cấp dưỡng”… → '';
//  • 'working' – Đang làm việc / Đang công tác / Đi làm / Biên chế / Hợp đồng / Chính thức / Sắp nghỉ sinh / Sắp chuyển cấp /
//                Liên cấp / Giám sát / đổi việc trong cấp (internalMove: Chuyển bộ môn, GVBM, tổ, bộ phận, lớp của cấp này, Chuyển
//                sang thỉnh giảng, chính thức… – phần sau chỉ là môn / tổ / bộ phận / ngày…); '' – trống / chưa nhận ra. Hai loại này
//                như nhau: theo Ghi chú / Thâm niên (quy tắc cũ) – người đã nghỉ bị điền nhầm “Đang làm việc” không được tính lại;
//                '' thì lượt đồng bộ cảnh báo.
const ST_BACK = /^(da )?(di (lam|day) (lai|tro lai|sau)|(quay|tro) (lai|ve) (lam|day|cong tac|truong)|het (che do |thoi gian |thoi han |han )?(nghi|thai san)|khong con nghi|nghi (sinh|thai san|om|phep|khong luong|che do)( da)? xong)\b/;
const ST_NOT_YET = /^(chua|khong|sap|chuan bi|du kien|se) (di (lam|day)|(quay|tro) (lai|ve)|lam viec|cong tac|het nghi)\b/;
const ST_SOON = /^(sap|chuan bi|du kien|se) nghi\b/;
const ST_LEFT_WHOLE = new Set(['thoi viec', 'bo viec', 'thai san', 'sinh con', 've huu', 'huu', 'huu tri', 'chuyen', 'chuyen di', 'chuyen cong tac',
  'chuyen truong', 'chuyen cong viec', 'het hop dong', 'het han hop dong', 'het hd', 'het han hd', 'cham dut hop dong', 'cham dut hd',
  'ket thuc hop dong', 'thanh ly hop dong', 'huy hop dong', 'dung hop dong', 'khong gia han hop dong', 'khong con lam viec', 'khong con cong tac',
  'khong con day', 'thoi lam viec', 'thoi cong tac', 'dung lam viec', 'ngung lam viec', 'tam dung lam viec', 'off', 'mat', 'qua doi', 'tu tran',
  'chuyen truong khac', 'chuyen sang truong khac', 'chuyen di truong khac', 'chuyen cong tac khac', 'chuyen don vi', 'chuyen don vi khac',
  'chuyen sang don vi khac', 'chuyen co quan', 'chuyen co quan khac', 'chuyen nganh']);
const ST_DEPART = /\b(het han|het hop dong|het hd|ket thuc|cham dut|thanh ly|thoi viec|thoi lam|thoi cong tac|bo viec|ve huu|huu tri|chuyen cong tac|chuyen truong|chuyen di|ngung|dung lam|tam dung|huy hop dong|khong gia han|khong lam|khong di lam|chua di lam|qua doi|tu tran|thai san|sinh con)\b/;
const ST_WORK = /^(dang (lam|cong tac|day|giang day|hoat dong)|lam viec|(di )?cong tac|di (lam|day)|con (lam|cong tac|day)|chinh thuc|thu viec|tap su|bien che|vien chuc|hop dong|kiem nhiem|thinh giang|binh thuong|hoat dong|active|working|lien cap|giam sat)\b/;
// Chưa / sắp / dự kiến chuyển… → vẫn đang làm ở đây (trừ khi phần sau ghi thôi việc, hết hợp đồng…).
const ST_NOT_MOVED = /^(sap|chuan bi|du kien|se|chua|khong) ((duoc|bi) )?((dieu|luan) )?chuyen\b/;
const ST_GONE = /\b(da mat|mat viec)\b/;
// ---- Ô “Chuyển …”: đọc thành chuỗi từ theo một ngữ pháp nhỏ, CHỈ nhận các cụm quen; gặp từ lạ → không kết luận (null / false → ô
// “chưa nhận ra”: vẫn tính như trước, lượt đồng bộ cảnh báo). Không bao giờ đoán “đã chuyển cấp / đã nghỉ” cho người còn làm. ----
// raw: từ giữ dấu (phân biệt “khối / khỏi”, “đến / Đền”, “làm / Lam”, “ở / Ô”, “tổ / Tô”); w: không dấu. Ô gõ không dấu (plain) thì
// so không dấu. Ngày “1/11/2026”, “1-11”, “2026–2027” thành một từ; mũi tên “->”, “=>”, “→”, “>” → '>'; “<-”, “←” → '<' (không
// nhận); gạch ngang giữa hai cụm → '-' (giữa hai cấp là chỉ hướng: “THCS - THPT”; chỗ khác chỉ là dấu ngắt).
function mvWords(s) {
  const t = clean(s).toLowerCase()
    .replace(/(\d)[/.\-–](?=\d)/g, '$1/')
    .replace(/\s*(?:<-+|<=+|[←⇐⟵⟸])\s*/g, ' < ')
    .replace(/\s*(?:-+>|=+>|[→⇒➔➝⟶⟹>])\s*/g, ' > ')
    .replace(/\s*[-–—]+\s*/g, ' - ')
    .replace(/(\d?)\/(\d?)/g, (m, a, b) => (a && b ? m : `${a} ${b}`))
    .replace(/[^\p{L}\p{M}\p{N}\s/<>-]+/gu, ' ');
  const raw = t.split(/\s+/).filter(Boolean);
  const w = raw.map(x => (/^[<>-]$/.test(x) ? x : fold(x)));
  return { raw, w, plain: raw.every((x, i) => x === w[i]) };
}
const MV_MAX = 40; // ô dài hơn chừng này từ không phải một tình trạng ngắn → không đọc
// Từ ngắn so CÓ dấu (ô gõ không dấu thì không dấu); cụm nhiều từ (môn học, chức vụ…) so không dấu.
const FOLDED = new Map();
const isW = (W, j, x) => (W.plain ? W.w[j] === (FOLDED.get(x) ?? (FOLDED.set(x, fold(x)), FOLDED.get(x))) : W.raw[j] === x);
const phrases = list => list.map(x => x.split(' ')).sort((p, q) => q.length - p.length);
const phraseAt = (w, i, list) => { const p = list.find(q => q.every((v, k) => w[i + k] === v)); return p ? p.length : 0; };
// <cấp>: THCS, THPT, TiH, Tiểu học, Trung học cơ sở / phổ thông, cấp 1 / 2 / 3 (I / II / III, một / hai / ba – “cấp 1/11/2026” là
// ngày, không phải cấp); “TH” chỉ là Tiểu học khi đứng sau từ chỉ hướng / “cấp” / “dạy”… (“Chuyển xuống TH”, “Chuyển sang dạy TH”).
const LV_NUM = new Map([['1', 'tih'], ['2', 'thcs'], ['3', 'thpt'], ['i', 'tih'], ['ii', 'thcs'], ['iii', 'thpt'], ['mot', 'tih'], ['hai', 'thcs'], ['ba', 'thpt']]);
const LV_TH_CTX = new Set(['>', '-', 'len', 'xuong', 'sang', 've', 'qua', 'den', 'toi', 'tu', 'khoi', 'cap', 'chuyen', 'day', 'lam', 'o', 'tai', 'ben']);
function levelAt(w, i) {
  const a = w[i], at = (...x) => x.every((v, k) => w[i + k] === v);
  if (a === 'thcs' || a === 'thpt' || a === 'tih') return { cap: a, n: 1 };
  if (a === 'th' && LV_TH_CTX.has(w[i - 1])) return { cap: 'tih', n: 1 };
  if (at('tieu', 'hoc')) return { cap: 'tih', n: 2 };
  if (at('trung', 'hoc', 'co', 'so')) return { cap: 'thcs', n: 4 };
  if (at('trung', 'hoc', 'pho', 'thong')) return { cap: 'thpt', n: 4 };
  if (a === 'cap' && LV_NUM.has(w[i + 1])) return { cap: LV_NUM.get(w[i + 1]), n: 2, num: true };
  return null;
}
// Cụm thời gian (bỏ qua ở mọi vị trí): [từ / đến] 1/11/2026 | 2026 | 2026–2027 | T11/2026 | ngày 16 | tháng 11 | năm (học) 2026–2027 |
// (học) kỳ 2 / HK2 / HK II | đợt 2 | tuần 3 | đầu / cuối / giữa năm học, kỳ, tháng. Số trơn (“2 tiết”, “50%”, “lên 3”) KHÔNG phải ngày;
// “1/2”, “2/3” (giống phân số / hai cấp) chỉ là ngày khi có “từ / đến / ngày” đứng trước.
const DATE_TOK = /^(?:\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|\d{1,2}\/(?:19|20)\d\d|(?:19|20)\d\d(?:\/(?:19|20)?\d\d)?|t\d{1,2}(?:\/(?:19|20)?\d\d)?)$/;
const FRAC_TOK = /^[1-4]\/[1-4]$/;
const YEAR_TOK = /^(?:19|20)\d\d(?:\/(?:19|20)?\d\d)?$/;
const SMALL_NUM = /^\d{1,2}$/;
const TERM_TOK = /^(?:[12]|i{1,2})$/;
function dateLen(w, i) {
  const k = w[i] === 'tu' || w[i] === 'den' ? i + 1 : i;
  const [a = '', b = '', c = ''] = [w[k], w[k + 1], w[k + 2]];
  let n = 0;
  if (FRAC_TOK.test(a) && k === i) return 0;
  if (DATE_TOK.test(a) || /^hk(?:i{1,2}|[12])$/.test(a)) n = 1;
  else if ((a === 'ngay' || a === 'thang') && (DATE_TOK.test(b) || SMALL_NUM.test(b))) n = 2;
  else if (a === 'nam' && b === 'hoc' && YEAR_TOK.test(c)) n = 3;
  else if (a === 'nam' && YEAR_TOK.test(b)) n = 2;
  else if ((a === 'hk' || a === 'ky' || a === 'ki') && TERM_TOK.test(b)) n = 2;
  else if (a === 'hoc' && (b === 'ky' || b === 'ki') && TERM_TOK.test(c)) n = 3;
  else if ((a === 'dot' || a === 'tuan') && SMALL_NUM.test(b)) n = 2;
  else if (a === 'dau' || a === 'cuoi' || a === 'giua') {
    let m = k + 1;
    if (w[m] === 'nam') { m++; if (w[m] === 'hoc') m++; if (YEAR_TOK.test(w[m] || '')) m++; }
    else if (w[m] === 'hoc' && (w[m + 1] === 'ky' || w[m + 1] === 'ki')) { m += 2; if (TERM_TOK.test(w[m] || '')) m++; }
    else if (w[m] === 'ky' || w[m] === 'ki' || w[m] === 'hk') { m++; if (TERM_TOK.test(w[m] || '')) m++; }
    else if (w[m] === 'thang') { m++; if (SMALL_NUM.test(w[m] || '')) m++; }
    n = m > k + 1 ? m - k : 0;
  }
  return n ? k - i + n : 0;
}
// Môn học / tên tổ (so không dấu, cả cụm, cụm dài trước): “Toán”, “Ngữ văn”, “Tiếng Anh”, “Lý – Hóa – Sinh”, “Văn phòng”…
const SUBJ = phrases(['toan', 'tin', 'tin hoc', 'van', 'ngu van', 'tieng viet', 'anh', 'tieng anh', 'anh van', 'ngoai ngu', 'tieng phap',
  'tieng trung', 'tieng nhat', 'tieng han', 'tieng duc', 'tieng nga', 'ly', 'li', 'vat ly', 'vat li', 'hoa', 'hoa hoc', 'sinh', 'sinh hoc', 'su',
  'lich su', 'dia', 'dia ly', 'dia li', 'gdcd', 'giao duc cong dan', 'gdktpl', 'giao duc kinh te va phap luat', 'kinh te va phap luat',
  'kinh te', 'phap luat', 'cong nghe', 'the duc', 'gdtc', 'giao duc the chat', 'the chat', 'am nhac', 'nhac', 'my thuat', 'mi thuat',
  'nghe thuat', 'khtn', 'khoa hoc tu nhien', 'khxh', 'khoa hoc xa hoi', 'khoa hoc', 'tu nhien', 'xa hoi', 'tu nhien va xa hoi', 'tnxh',
  'dao duc', 'hdtn', 'hdtnhn', 'hoat dong trai nghiem', 'trai nghiem', 'huong nghiep', 'gdqp', 'gdqpan', 'giao duc quoc phong', 'quoc phong',
  'an ninh', 'stem', 'steam', 'ky nang song', 'ki nang song', 'nang khieu', 'van phong', 'thu vien', 'thiet bi', 'y te', 'ke toan',
  'hanh chinh', 'tong hop', 'tuyen sinh', 'dao tao', 'truyen thong', 'cntt', 'cong nghe thong tin', 'nhan su', 'hanh chinh nhan su', 'quan tri',
  'giao vu', 'hoc vu', 'cong tac hoc sinh', 'ban tru', 'online', 'truc tuyen']);
const ROLE = phrases(['giao vien bo mon', 'giao vien chu nhiem', 'giao vien', 'gvbm', 'gvcn', 'gv', 'to truong', 'to pho', 'nhom truong',
  'truong nhom', 'truong bo mon', 'chu nhiem', 'pho hieu truong', 'hieu truong', 'tro giang']);
const CONTRACT = phrases(['thinh giang', 'chinh thuc', 'bien che', 'vien chuc', 'hop dong', 'hop dong lao dong', 'hop dong khong xac dinh thoi han',
  'hop dong xac dinh thoi han', 'hop dong co thoi han', 'hop dong khong thoi han', 'hop dong dai han', 'hop dong ngan han', 'co huu',
  'toan thoi gian', 'ban thoi gian', 'part time', 'full time']);
const UNIT = phrases(['bo phan', 'vi tri', 'vi tri cong tac', 'vi tri viec lam', 'nhiem vu', 'cong viec']);
const RANK_TOK = /^(?:i{1,3}|iv|[1-4])$/;
const QD = phrases(['qd', 'quyet dinh']);
const QD_REST = /^(?:\d[\d/]*|so|qd|nshm|hdqt|ht)$/;
const gradeLv = t => { const m = /^(\d{1,2})[a-z]?\d{0,2}$/.exec(t || ''), g = m ? +m[1] : 0; return g >= 1 && g <= 12 ? (g <= 5 ? 'tih' : g <= 9 ? 'thcs' : 'thpt') : ''; };
/**
 * Phần ghi thêm (từ vị trí i tới hết ô) chỉ gồm các cụm quen: ngày; “-”; “đã”, “rồi”; “chính thức / thỉnh giảng / biên chế / hợp đồng…”;
 * “theo / có QĐ (số …)”; “dạy / giảng dạy [môn]”; “[làm] GV / GVBM / tổ trưởng / chủ nhiệm… [môn]”; “tổ / môn / bộ môn / nhóm <môn>”;
 * “khối / lớp <lớp của cấp `grade`>”; một cấp đúng bằng `level`. `internal` (đổi việc trong cấp – “Chuyển bộ môn”…): thêm “tổ / bộ môn
 * (khác)”, “bộ phận / vị trí / nhiệm vụ (khác)”, “lớp / khối (khác)” và phải có ít nhất một cụm. Từ khác (tên trường, nơi khác, thôi
 * việc, năm sau, kiêm nhiệm, vẫn…) → false.
 */
function restOK(W, i, { internal = false, grade = '', level = '', none = false } = {}) {
  const { w } = W, n = w.length, is = (j, x) => isW(W, j, x);
  const subjRun = j => {
    let k = j;
    for (let m; (m = phraseAt(w, k, SUBJ));) {
      k += m;
      if ((w[k] === '-' || is(k, 'và')) && phraseAt(w, k + 1, SUBJ)) k++;
    }
    return k - j;
  };
  const classRun = j => {
    let k = j;
    while (gradeLv(w[k]) && (grade === '*' || gradeLv(w[k]) === grade)) { k++; if (w[k] === '-' && gradeLv(w[k + 1])) k++; }
    return k - j;
  };
  let items = 0;
  for (let k; i < n;) {
    if ((k = dateLen(w, i))) { i += k; continue; }
    if (w[i] === '-' || is(i, 'đã') || is(i, 'rồi')) { i++; continue; }
    if (none) return false;
    items++;
    if ((k = phraseAt(w, i, CONTRACT))) { i += k; continue; }
    if (is(i, 'hạng') || is(i, 'ngạch')) { i++; if (RANK_TOK.test(w[i] || '')) i++; continue; }
    if ((k = phraseAt(w, i, QD)) || ((is(i, 'theo') || is(i, 'có')) && phraseAt(w, i + 1, QD) && (k = 1 + phraseAt(w, i + 1, QD)))) {
      for (i += k; i < n;) { if (QD_REST.test(w[i]) || w[i] === '-') i++; else if ((k = dateLen(w, i))) i += k; else break; }
      continue;
    }
    if (is(i, 'dạy') || (k = phraseAt(w, i, [['giang', 'day']]))) { i += k || 1; i += subjRun(i); i += grade ? classRun(i) : 0; continue; }
    if ((is(i, 'làm') && (k = phraseAt(w, i + 1, ROLE)) && ++k) || (k = phraseAt(w, i, ROLE))) {
      i += k; i += subjRun(i); i += grade ? classRun(i) : 0; continue;
    }
    if (internal && is(i, 'làm') && (k = subjRun(i + 1))) { i += 1 + k; continue; }
    if (internal && (k = subjRun(i))) { i += k; i += grade ? classRun(i) : 0; continue; }
    if (is(i, 'tổ') || is(i, 'môn') || is(i, 'nhóm') || (internal && (is(i, 'phòng') || is(i, 'ban'))) || (k = phraseAt(w, i, [['bo', 'mon']]))) {
      i += k || 1;
      if ((k = subjRun(i))) { i += k; continue; }
      if (!internal) return false;
      if (is(i, 'khác')) i++;
      continue;
    }
    if (internal && (k = phraseAt(w, i, UNIT))) { i += k; if ((k = subjRun(i))) i += k; else if (is(i, 'khác')) i++; continue; }
    if (grade && (is(i, 'khối') || is(i, 'lớp'))) {
      i++;
      if ((k = classRun(i))) { i += k; continue; }
      if (!internal) return false;
      if (is(i, 'khác')) i++;
      continue;
    }
    const L = level && levelAt(w, i);
    if (L && L.cap === level) { i += L.n; items--; continue; }
    return false;
  }
  return !internal || items > 0;
}
const MV_LEAD = ['đã', 'được', 'vừa', 'mới'];
const MV_DIR = ['lên', 'xuống', 'sang', 'về', 'qua', 'đến', 'tới'];
// Từ nối đứng TRƯỚC một cấp (“Chuyển sang dạy THPT”, “Chuyển lên làm GV THPT”, “Chuyển sang khối THPT”, “dạy ở THPT”).
const MV_LINK = [['giảng', 'dạy'], ['giáo', 'viên'], ['làm', 'việc'], ['dạy'], ['làm'], ['ở'], ['tại'], ['khối'], ['bên'], ['gv']];
/**
 * Ô ghi chuyển cấp → { st: 'moved', to } (to: cấp đích, '' = không ghi) | { st: 'working' } (chuyển TỚI cấp `own`, hoặc chỉ nêu cấp
 * nguồn khác `own`) | null (không phải chuyển cấp, hoặc không chắc). Dạng: [Đã / Được…] [Từ <cấp>] [Điều / Luân] chuyển … với:
 *  • <cấp> sau “từ / khỏi” (“từ cấp”) là cấp NGUỒN; “Chuyển (cấp) THCS lên THPT”, “THCS → THPT”, “THCS - THPT”, “cấp 2 lên 3”: cấp
 *    trước là NGUỒN, cấp sau là ĐÍCH; hai cấp không rõ chiều (“THCS THPT”, “lên THPT - THCS”) → null; từ chỉ hướng (lên / sang / → …)
 *    mà sau đó không có cấp (“Chuyển THPT xuống”, “Chuyển THCS sang trường khác”) → null, trừ khi đứng sau cấp nguồn (“Từ THPT chuyển xuống”);
 *  • “công tác” chỉ là từ nối khi ngay sau đó là từ chỉ hướng (“Chuyển công tác sang THPT”); “Chuyển công tác 1/11 (THCS)” → null;
 *  • phần ghi thêm sau cấp đích phải qua restOK (“dạy Toán”, “tổ Toán”, “từ HK2”, “theo QĐ…”); tên riêng (“THCS Nguyễn Du”: trường khác),
 *    thôi việc, “năm học sau”… → null.
 */
function moveOf(s, own) {
  const W = mvWords(s), { w } = W, n = w.length;
  if (n > MV_MAX) return null;
  const is = (j, x) => isW(W, j, x), isDir = j => w[j] === '>' || MV_DIR.some(x => is(j, x));
  const srcAt = j => {
    if (!is(j, 'từ') && !(is(j, 'khỏi') && !W.plain)) return null;
    let k = j + 1, L = levelAt(w, k);
    if (!L && w[k] === 'cap' && (L = levelAt(w, k + 1))) k++;
    return L ? { cap: L.cap, end: k + L.n, num: !!L.num } : null;
  };
  const linkLen = j => { const p = MV_LINK.find(q => q.every((x, k) => is(j + k, x))); return p ? p.length : 0; };
  // Từ nối chỉ được bỏ qua khi dẫn tới một cấp / “cấp” / từ chỉ hướng / cấp nguồn.
  const leads = j => {
    for (let k; j < n;) { if ((k = linkLen(j) || dateLen(w, j))) j += k; else if (w[j] === '-') j++; else break; }
    return j < n && !!(levelAt(w, j) || srcAt(j) || isDir(j) || w[j] === 'cap');
  };
  let i = 0;
  const skipSep = () => { for (let k; i < n;) { if (w[i] === '-' || w[i] === '>') i++; else if ((k = dateLen(w, i))) i += k; else break; } };
  const lead = () => { while (i < n && MV_LEAD.some(x => is(i, x))) i++; };
  const ments = [];
  let numForm = false;
  skipSep(); lead(); skipSep();
  const from = srcAt(i);
  if (from) { ments.push({ cap: from.cap, src: true }); numForm = from.num; i = from.end; skipSep(); lead(); }
  if (is(i, 'điều') || is(i, 'luân')) i++;
  if (!is(i, 'chuyển')) return null;
  const head = ++i;
  let sawCap = false, dir = false, dash = false, tail = n;
  for (let k; i < n;) {
    if ((k = dateLen(w, i))) { i += k; continue; }
    if (w[i] === '<') return null;
    if (w[i] === '-') { dash = true; i++; continue; }
    if (W.plain && w[i] === 'khoi') { if (!dir) return null; i++; continue; } // không dấu: “khối” (sau từ chỉ hướng) hay “khỏi”?
    if (isDir(i)) { dir = true; i++; continue; }
    const S = srcAt(i);
    if (S) { ments.push({ cap: S.cap, src: true }); numForm ||= S.num; dir = dash = false; i = S.end; continue; }
    let L = levelAt(w, i);
    // “cấp 2 lên 3”, “cấp II - III”: số trơn sau từ chỉ hướng / gạch, khi cấp trước đã viết dạng “cấp <số>”
    if (!L && (dir || dash) && numForm && LV_NUM.has(w[i])) L = { cap: LV_NUM.get(w[i]), n: 1, num: true };
    if (L) {
      ments.push({ cap: L.cap, src: false, dir: dir || (dash && ments.some(m => !m.src)) });
      numForm ||= !!L.num; dir = dash = false; i += L.n; continue;
    }
    if (w[i] === 'cap') { sawCap = true; i += w[i + 1] === 'hoc' ? 2 : 1; continue; }
    if (i === head && is(i, 'công') && is(i + 1, 'tác')) {
      let j = i + 2;
      while ((k = dateLen(w, j))) j += k;
      if (!isDir(j)) return null;
      i += 2; continue;
    }
    if ((k = linkLen(i)) && leads(i + k)) { i += k; continue; }
    tail = i; break;
  }
  if (!ments.length && !sawCap) return null;
  if (dir && !ments[ments.length - 1]?.src) return null; // hướng mà không có cấp đích theo sau
  const src = new Set(ments.filter(m => m.src).map(m => m.cap));
  const dests = ments.filter(m => !m.src), caps = [...new Set(dests.map(m => m.cap))];
  let to = caps.length === 1 ? caps[0] : '';
  if (caps.length > 2) return null;
  if (caps.length === 2) {
    const j = dests.findIndex(m => m.cap !== dests[0].cap);
    if (dests[0].dir || !dests[j].dir || dests.slice(j).some(m => m.cap !== dests[j].cap)) return null;
    src.add(dests[0].cap); to = dests[j].cap;
  }
  if (to && src.has(to)) return null;
  // Không nêu cấp nào (“Chuyển cấp”): sau đó chỉ được có ngày – “Chuyển cấp tổ trưởng”, “Chuyển cấp 2/3” → không kết luận
  if (!restOK(W, tail, ments.length ? { grade: to, level: to } : { none: true })) return null;
  if (to) return own && to === own ? { st: 'working' } : { st: 'moved', to };
  if (src.size) return own && src.has(own) ? { st: 'moved', to: '' } : { st: 'working' };
  return { st: 'moved', to: '' };
}
// “Chuyển …” đổi việc NGAY TRONG cấp này: [Đã] [Điều / Luân] chuyển [sang / qua / về / lên / xuống] <bộ môn / môn / tổ / GVBM / GV / dạy /
// thỉnh giảng / chính thức / biên chế / hợp đồng / bộ phận / vị trí / khối / lớp …> (+ môn, “khác”, khối / lớp của cấp này, ngày, theo
// QĐ…). Ô nêu cấp học, trường hay bất kỳ từ lạ nào → false (chưa nhận ra).
function internalMove(s, own) {
  const W = mvWords(s), n = W.w.length, is = j => x => isW(W, j, x);
  if (n > MV_MAX) return false;
  let i = 0;
  while (i < n && MV_LEAD.some(is(i))) i++;
  if (is(i)('điều') || is(i)('luân')) i++;
  if (!is(i)('chuyển')) return false;
  i++;
  if (MV_DIR.some(is(i))) i++;
  return restOK(W, i, { internal: true, grade: own || '*' });
}
const stText = s => fold(s).replace(/[()[\]{},;:.!?"“”'’/\\–—-]+/g, ' ').replace(/\s+/g, ' ').trim();
// Cụm ngày ở cuối (bỏ đi trước khi so nguyên ô): “từ 01/10/2026”, “tháng 10”, “10/2026”, “2026”… – KHÔNG cắt ở số trơn (“Chuyển 2 tiết …”).
const TRAIL_DATE = / (?:(?:tu ngay|tu thang|tu nam|den ngay|tu|ngay|thang|nam|den|ky|hk) \d|\d{1,2} \d{1,4}\b|(?:19|20)\d\d\b).*$/;
// Ô “Chuyển …”: chỉ bỏ cụm ngày ĐỨNG CUỐI (“Chuyển công tác từ 1/11/2026”) – phần ghi sau ngày (“Chuyển 1/2 sang THPT”) vẫn giữ.
const TRAIL_RUN = /(?: (?:tu|den|ngay|thang|nam|hoc|ky|ki|hk|hki|hkii|hk1|hk2|dot|tuan|dau|cuoi|giua|t\d{1,2}|\d+))+$/;
const stripTrail = c => { const m = TRAIL_RUN.exec(c); return m && /\d/.test(m[0]) ? c.slice(0, m.index) : c; };
const namesLevel = s => { const { w } = mvWords(s); return w.length <= MV_MAX && w.some((_, i) => levelAt(w, i)); };
// Phần “chuyển …” trong một ô (sau “Đã đi làm lại, …”).
const CHUYEN_AT = /(?:^|[^\p{L}\p{M}])((?:điều |luân |dieu |luan )?chuy[eể]n)(?![\p{L}\p{M}])/u;
/**
 * @param {string} s    ô “Tình trạng làm việc”
 * @param {string} [cap] cấp của Sheet chứa ô – để phân biệt chuyển ĐI (không tính) với chuyển TỚI cấp này (vẫn tính)
 * @returns {{ st: 'left'|'moved'|'back'|'working'|'', to?: string }}  to: cấp đích khi st = 'moved' ('' = không rõ)
 */
export function classifyStaffStatus(s, cap = '') {
  const f = stText(s);
  if (!f) return { st: '' };
  if (ST_BACK.test(f)) {
    // “Đã đi làm lại, chuyển lên THPT” → chuyển cấp; “…, chuyển bộ môn” → đã đi làm lại; “…, chuyển …” khác → chưa nhận ra
    const t = clean(s).toLowerCase(), m = CHUYEN_AT.exec(t);
    if (!m) return { st: 'back' };
    const rest = t.slice(m.index + m[0].length - m[1].length), mv = moveOf(rest, cap);
    if (mv) return mv.st === 'moved' ? mv : { st: 'back' };
    return { st: internalMove(rest, cap) ? 'back' : '' };
  }
  if (ST_NOT_YET.test(f)) return { st: namesLevel(s) ? '' : 'left' }; // “Sẽ công tác tại THPT từ HK2”: có thể vẫn đang làm ở cấp khác
  if (ST_SOON.test(f)) return { st: 'working' };
  if (isLeaveNote(s)) return { st: 'left' };
  const nm = ST_NOT_MOVED.exec(f);
  if (nm) { const rest = f.slice(nm[0].length); return { st: ST_DEPART.test(rest) || ST_GONE.test(rest) ? '' : 'working' }; }
  const mv = moveOf(s, cap);
  if (mv) return mv;
  // “Đang chuyển …” (đang trong quá trình chuyển) không phải đã thôi việc
  const c0 = /^dang chuyen\b/.test(f) ? f : f.replace(/^(?:da|dang) /, '');
  const core = (/^chuyen\b/.test(c0) ? stripTrail(c0) : c0.replace(TRAIL_DATE, '')).trim();
  if (ST_LEFT_WHOLE.has(core)) return { st: 'left' };
  if (ST_DEPART.test(f) || ST_GONE.test(f)) return { st: '' };
  if (ST_WORK.test(f.replace(/^da /, ''))) return { st: 'working' };
  return { st: internalMove(s, cap) ? 'working' : '' };
}
export const staffStatusOf = (s, cap = '') => classifyStaffStatus(s, cap).st;
export const isLeaveStatus = s => staffStatusOf(s) === 'left';

/**
 * Cờ vai trò TỰ ĐỘNG của một dòng nhân sự (so sánh không dấu, không phân biệt hoa thường).
 *  • bghAll  – Tổ/Bộ phận ~ “Ban lãnh đạo” hoặc Chức danh ~ “Tổng hiệu trưởng”, hoặc Tổ/Bộ phận / Chức danh ghi
 *              “BGH / Ban giám hiệu” kèm “liên cấp / toàn trường” (vd. Tổ/Bộ phận “BGH liên cấp”)
 *  • bghCap  – Tổ/Bộ phận ~ “Ban giám hiệu” hoặc Chức danh ~ “hiệu trưởng”, “BGH”, “Thành viên BGH”, “TV BGH”
 *  • toTruong – tên tổ (đã chuẩn hóa) nếu Chức danh có “Tổ trưởng” (không tính “tổ phó”, “phó tổ trưởng”,
 *              “nhóm trưởng”, “tổ trưởng khối”, “tổ trưởng công đoàn”); tổ lấy từ tên ghi trong chức danh
 *              (vd. “TV BGH - Tổ trưởng tổ KHCN THCS”) nếu nhận ra được, ngược lại lấy cột Tổ/Bộ phận.
 *  Không cấp vai trò lãnh đạo cho: chức danh “nguyên …” (đã thôi giữ chức – vd. “Nguyên Tổ trưởng Tổ 3”, “Nguyên Hiệu trưởng”)
 *  và chức danh hành chính/phục vụ (văn thư, thư ký, trợ lý, nhân viên, kế toán, lái xe, bảo vệ… – kể cả khi thuộc bộ phận BGH).
 * @param {{toRaw:string, role:string, to:string}} row
 * @param {string} cap  cấp của Sheet
 * @param {Set<string>} [knownTos]  các tổ (đã fold) có trong Sheet – để nhận tên tổ ghi trong chức danh
 */
const FORMER_RE = /(^|[,;\-–(/]\s*)nguyen\s+(?:to truong|to pho|pho hieu truong|hieu truong|tong hieu truong|tv bgh|thanh vien bgh|pho tong)[^,;\-–(/]*/g;
const NON_LEAD_RE = /\b(?:tro ly|thu ky|giup viec|van thu|nhan vien|ke toan|thu quy|lai xe|bao ve|tap vu|y te)\b/;
export function staffRoleFlags({ toRaw = '', role = '', to = '' }, cap, knownTos = new Set()) {
  const g = fold(toRaw), r = fold(role).replace(FORMER_RE, '$1').trim();
  const clerical = NON_LEAD_RE.test(r);
  const lienCapBgh = s => /\bbgh\b|giam hieu/.test(s) && /lien cap|toan truong/.test(s); // “BGH liên cấp”, “Ban giám hiệu toàn trường”
  const bghAll = !clerical && (/lanh dao/.test(g) || /tong hieu truong/.test(r) || lienCapBgh(g) || lienCapBgh(r));
  const bghCap = !clerical && (/giam hieu/.test(g) || /hieu truong|\bbgh\b/.test(r));
  let toTruong = '';
  for (const m of r.matchAll(/(?<![a-z])(?<!pho )to truong\b/g)) {
    const rest = r.slice(m.index + m[0].length);
    if (/^\s*(?:khoi\b|(?:to\s+)?(?:cong doan|doan\b))/.test(rest)) continue; // tổ trưởng khối / công đoàn
    const named = rest.split(/\s[-–]\s|[-–,;(/]|\bgv\b|\bgiao vien\b|\bgvcn\b/)[0].trim();
    if (named) {
      const cand = toRule(cap, named);
      if (cand.known || knownTos.has(fold(cand.to))) toTruong = cand.to;
    }
    if (!toTruong) toTruong = to;
    if (toTruong === TO_BGH || toTruong === TO_OTHER) toTruong = '';
    break;
  }
  return { bghAll, bghCap, toTruong };
}

/**
 * Tab “DS Nhân sự” (Mã nhân sự | Họ và tên Nhân sự | Cấp | Tổ/Bộ phận | Chức danh | Email | Thâm niên | Ghi chú | Tình trạng làm việc …).
 * Đang làm việc (active) – mỗi dòng, theo cột “Tình trạng làm việc” / “Trạng thái” (classifyStaffStatus, theo cấp của Sheet):
 *  • ghi đã nghỉ ('left') hoặc chuyển sang cấp khác ('moved') → không tính; ghi đã đi làm lại ('back') → tính;
 *  • còn lại (trống, “Đang làm việc”, chưa nhận ra…) → như trước: Ghi chú / Thâm niên / cột tình trạng khác có chữ “nghỉ” → không tính.
 * Theo người (cùng mã + họ tên, mã khác rỗng, ≥ 2 dòng): tình trạng theo các dòng CÓ EMAIL (không có thì mọi dòng) – một dòng
 * ghi đã nghỉ / chuyển cấp → cả người không tính (dòng tổ cũ / dòng điền sẵn “Đang làm việc” không giữ lại người đó), trừ khi có
 * dòng ghi đã đi làm lại; mọi dòng có email bị loại vì Ghi chú → các dòng còn lại cũng không tính. Ghi chú cũ ở dòng KHÔNG email
 * không làm mất người đang làm. Dòng không có mã: xét riêng từng dòng (tránh gộp hai người trùng tên).
 * Người không còn làm việc ở cấp này không được tính vào độ phủ, danh sách BGH và không được tự cấp quyền từ dòng đó; phiếu cũ vẫn
 * giữ trong thống kê. Dòng không tính có `out`: 'moved' (chuyển cấp; `moveTo` = cấp đích nếu ghi – người nhiều dòng: cấp đích của cả
người, gán cho mọi dòng khi chỉ ghi một cấp đích) hoặc 'left' (đã nghỉ…).
 * @param {object} t  `table` của gviz
 * @param {{cap?: string}} [opts]  cap của Sheet – để chuẩn hóa tổ, gán vai trò BGH cấp và nhận chuyển cấp đi / tới
 * @returns {{
 *   teach: {name, group, role}[],                      // v1: giáo viên/nhân viên đang làm việc (không gồm BGH)
 *   bgh: {name, group, role, email}[],                 // v1: Ban Giám hiệu
 *   allEmails: string[],                               // v1: email mọi nhân sự đang làm việc
 *   rows: {ma, name, email, emails, capCell, caps, lienCap, to, toRaw, role, note, status, active, out?, moveTo?, bghAll, bghCap, toTruong}[],
 *   recognized: boolean,                               // false: bảng không phải DS Nhân sự (vd. gviz trả về tab đầu tiên vì sai tên tab)
 *   statusCol: string,                                 // tiêu đề cột tình trạng ('' = không có)
 *   issues: {                                          // để lượt đồng bộ cảnh báo
 *     unknownStatus: [string, number][],               //   giá trị cột tình trạng chưa nhận ra (× số dòng)
 *     statusVsNote: string[],                          //   cột tình trạng ghi đang làm nhưng Ghi chú có “nghỉ” → không tính
 *     mixed: {name: string, counted: boolean}[] }      //   một người, các dòng ghi tình trạng khác nhau
 * }}
 */
export function parseStaffTable(t, { cap = '' } = {}) {
  const F = t.cols.map(c => fold(c.label));
  const find = re => F.findIndex(l => re.test(l));
  const iN = find(/^ho va ten/), iG = find(/^to\b|bo phan/), iR = find(/chuc danh|chuc vu/), iE = find(/email/),
    iMa = find(/^ma (nhan su|nhan vien|nv|gv|giao vien)\b|^ma$/), iCap = find(/^cap\b/);
  // Cột tình trạng: ưu tiên cột ghi rõ “làm việc / công tác” nếu có nhiều cột khớp; bỏ cột không liên quan (hôn nhân, sức khỏe…).
  const statusAll = F.map((l, i) => (/tinh trang|trang thai/.test(l) && !/hon nhan|suc khoe|ho so|gia dinh/.test(l) ? i : -1)).filter(i => i >= 0);
  const statusWork = statusAll.filter(i => /(tinh trang|trang thai) (lam viec|cong tac|nhan su|hop dong)/.test(F[i]));
  const statusCols = statusWork.length ? statusWork : statusAll;
  // Ghi chú / Thâm niên và các cột “tình trạng / trạng thái” còn lại: như trước – có chữ “nghỉ” → không tính.
  const noteCols = F.map((l, i) => (/ghi chu|tham nien|trang thai|tinh trang/.test(l) && !statusCols.includes(i) ? i : -1)).filter(i => i >= 0);
  const formLike = F.some(l => /^dau thoi gian/.test(l));
  if (iN < 0 || iG < 0 || formLike) return { teach: [], bgh: [], allEmails: [], rows: [], recognized: false };
  const capRules = cap || 'tih';

  const rows = [], meta = [];
  for (const r of t.rows) {
    const c = r.c || [];
    const name = cellStr(c[iN]);
    if (!name) continue;
    const toRaw = cellStr(c[iG]);
    const status = statusCols.map(i => cellStr(c[i])).filter(Boolean).join(' · ');
    const remark = noteCols.map(i => cellStr(c[i])).filter(Boolean).join(' · ');
    const note = [status, remark].filter(Boolean).join(' · ');
    const emails = iE >= 0 ? emailsIn(cellStr(c[iE])) : [];
    const capCell = iCap >= 0 ? cellStr(c[iCap]) : '';
    const { caps, lienCap } = parseCaps(capCell);
    rows.push({
      ma: iMa >= 0 ? maCell(c[iMa]) : '', name, email: emails[0] || '', emails, capCell, caps, lienCap,
      to: normTo(capRules, toRaw), toRaw, role: iR >= 0 ? cellStr(c[iR]) : '', note, status, active: true,
    });
    const { st, to: moveTo = '' } = classifyStaffStatus(status, cap), leave = isLeaveNote(remark);
    rows[rows.length - 1].active = st === 'back' || (st !== 'left' && st !== 'moved' && !leave);
    meta.push({ st, leave, moveTo, why: '' });
  }
  // Theo người (cùng mã + họ tên như khi ghép nhân thân; dòng KHÔNG có mã xét riêng – tránh gộp hai người trùng tên).
  const personKey = r => (r.ma ? `${r.ma}|${fold(r.name)}` : '');
  const byPerson = new Map();
  rows.forEach((r, i) => { const k = personKey(r); if (!k) return; if (!byPerson.has(k)) byPerson.set(k, []); byPerson.get(k).push(i); });
  const mixed = [], countedPersons = new Set();
  const stOf = i => meta[i].st, says = i => stOf(i) === 'back' || stOf(i) === 'working';
  const out = i => stOf(i) === 'left' || stOf(i) === 'moved'; // ghi rõ không còn làm ở cấp này (đã nghỉ / chuyển cấp)
  for (const [k, idx] of byPerson) {
    if (idx.length > 1) {
      // Các dòng “đại diện” cho người: dòng có email (không có thì mọi dòng). Thứ tự ưu tiên khi ghi khác nhau:
      // “Đã đi làm lại” > “Đã nghỉ…” / “Chuyển cấp…” > “Đang làm việc” / trống (ô điền sẵn, dòng cũ chưa sửa).
      const mail = idx.filter(i => rows[i].email), prim = mail.length ? mail : idx;
      let gone;
      if (prim.some(i => stOf(i) === 'back')) gone = false;
      else if (prim.some(out)) gone = mail.length > 0 || !idx.some(i => stOf(i) === 'working');
      // dòng email chỉ bị loại vì Ghi chú: cả người không tính, trừ khi dòng KHÔNG email ghi rõ đang làm (tuyển lại, dòng mới
      // chưa có email…) → mỗi dòng giữ của mình như trước
      else gone = mail.length > 0 && mail.every(i => !rows[i].active) && !idx.some(i => !rows[i].email && says(i));
      if (gone) {
        // lý do của cả người: chuyển cấp khi dòng đại diện ghi chuyển cấp và không dòng đại diện nào ghi đã nghỉ
        const why = prim.some(i => stOf(i) === 'moved') && !prim.some(i => stOf(i) === 'left') ? 'moved' : 'left';
        for (const i of idx) { rows[i].active = false; meta[i].why = why; }
        // cấp đích của cả người (dòng đại diện ghi; không có thì dòng khác ghi) → gán cho mọi dòng nếu chỉ có một cấp đích
        if (why === 'moved') {
          const named = rs => new Set(rs.filter(i => stOf(i) === 'moved' && meta[i].moveTo).map(i => meta[i].moveTo));
          let tg = named(prim);
          if (!tg.size) tg = named(idx);
          if (tg.size === 1) { const [to] = tg; for (const i of idx) meta[i].moveTo = to; }
        }
      }
      const counted = idx.some(i => rows[i].active);
      if (idx.some(out) && (counted || idx.some(says))) mixed.push({ name: rows[idx[0]].name, counted });
    }
    if (idx.some(i => rows[i].active)) countedPersons.add(k);
  }
  // Lý do không tính của từng dòng: out 'moved' (chuyển cấp – moveTo: cấp đích nếu ghi) | 'left' (đã nghỉ / Ghi chú có “nghỉ”).
  rows.forEach((r, i) => {
    if (r.active) return;
    r.out = meta[i].why || (stOf(i) === 'moved' ? 'moved' : 'left');
    if (r.out === 'moved' && meta[i].moveTo) r.moveTo = meta[i].moveTo;
  });
  const unknown = new Map(), statusVsNote = [];
  rows.forEach((r, i) => {
    if (r.status && !meta[i].st) unknown.set(r.status, (unknown.get(r.status) || 0) + 1);
    // ghi đang làm nhưng Ghi chú có “nghỉ” → không tính (trừ khi người đó vẫn được tính nhờ dòng khác)
    if (meta[i].st === 'working' && meta[i].leave && !countedPersons.has(personKey(r)) && !statusVsNote.includes(r.name)) statusVsNote.push(r.name);
  });
  const knownTos = new Set(rows.map(r => fold(r.to)));
  for (const r of rows) Object.assign(r, staffRoleFlags(r, capRules, knownTos));

  const act = rows.filter(r => r.active);
  return {
    teach: act.filter(s => s.to !== TO_BGH).map(s => ({ name: s.name, group: s.to, role: s.role })),
    bgh: act.filter(s => s.to === TO_BGH).map(s => ({ name: s.name, group: s.to, role: s.role, email: s.email })),
    allEmails: act.flatMap(s => s.emails),
    rows,
    recognized: true,
    statusCol: statusCols.length ? clean(t.cols[statusCols[0]].label) : '',
    issues: { unknownStatus: [...unknown].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'vi')), statusVsNote, mixed },
  };
}

// Khối lớp từ tên lớp: '3A5' → 'Khối 3', '10A1' → 'Khối 10' (1–12), còn lại → 'Khác'.
// Dùng chung cho dashboard (hydrate) và máy chủ để hai nơi luôn khớp nhau.
export function gradeOf(cls) {
  const m = String(cls || '').match(/^(\d{1,2})(?!\d)/);
  return m && +m[1] >= 1 && +m[1] <= 12 ? 'Khối ' + +m[1] : 'Khác';
}

// Khóa TIẾT DẠY thực tế: cùng cấp + GV dạy + ngày dạy + lớp + tiết = MỘT tiết. Một tiết có nhiều người dự → nhiều phiếu
// nhưng chỉ một tiết (số tiết phản ánh độ phủ; số phiếu phản ánh mức độ tham gia dự giờ).
// GV: khóa nhân thân máy chủ đã ghép (tp). Phạm vi cá nhân không có tp, nhưng phiếu rel 't' luôn là tiết của CHÍNH người
// xem (máy chủ ghép được cả khi người dự gõ sai họ tên, nhờ mã) → không dùng họ tên ghi trên phiếu. Còn lại: họ tên chuẩn hóa.
// Lớp bỏ chữ “Lớp” và khoảng trắng (“Lớp 5A1” = “5a1” = “5 A1”). Không dùng tổ: hai người dự ghi tổ khác nhau cho cùng một
// tiết vẫn là một tiết. Phiếu thiếu lớp hoặc tiết (hay ngày không đọc được): không đủ căn cứ để gộp → mỗi phiếu tính là một
// tiết riêng (khóa theo mã phiếu). Lưu ý: ô “Ngày dạy” trống/không hợp lệ thì máy chủ đã thay bằng ngày gửi phiếu (parseFormTable).
// r.day: Date (giờ địa phương, sau hydrate) hoặc chuỗi 'YYYY-MM-DD…' (bản ghi gọn).
export function lessonKey(r) {
  const d = r.day instanceof Date ? (isNaN(r.day) ? '' : `${r.day.getFullYear()}-${p2(r.day.getMonth() + 1)}-${p2(r.day.getDate())}`) : String(r.day ?? '').slice(0, 10);
  const cls = fold(r.cls).replace(/^lop\s*/, '').replace(/\s+/g, ''), per = fold(r.period);
  const who = r.tp ? '#' + r.tp : String(r.rel || '').includes('t') ? '#me' : 'n:' + fold(r.tn);
  if (!d || !cls || !per) return ['?', r.cap || '', r.id || `${+r.ts || r.ts}|${fold(r.on)}`, who].join('|');
  return [r.cap || '', who, d, cls, per].join('|');
}

/* ---------------- Dùng ở trình duyệt: bản ghi gọn → bản ghi đầy đủ cho dashboard ---------------- */
// crit: danh sách tiêu chí CỦA CẤP chứa bản ghi (phạm vi cá nhân: doc.crit[r.cap]).
// Khóa tk/ok có tiền tố cấp khi bản ghi có cap, để giáo viên trùng tên ở hai cấp không bị gộp; trong phạm vi cấp/tổ khóa dùng
// tp/op (nhân sự máy chủ đã ghép) thay cho họ tên, để hai giáo viên TRÙNG HỌ TÊN trong cùng tổ không bị gộp.
export function hydrate(r, crit) {
  const ts = tsToLocal(r.ts), day = tsToLocal(r.day);
  const sc = r.sc || [];
  const valid = sc.filter(v => v != null);
  const total = valid.reduce((a, b) => a + b, 0), avg = valid.length ? total / valid.length : 0;
  const dom = {};
  for (let d = 1; d <= 5; d++) { const v = crit.map((k, j) => (k.d === d ? sc[j] : null)).filter(v => v != null); dom[d] = v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; }
  const cap = r.cap || '';
  const pre = cap ? cap + ':' : '';
  const out = {
    id: r.id, cap, rel: r.rel || '', ts, day,
    og: r.og, on: r.on, ok: pre + r.og + '|' + (r.op ? '#' + r.op : fold(r.on)), isBGH: r.og === TO_BGH,
    tg: r.tg, tn: r.tn, tk: pre + r.tg + '|' + (r.tp ? '#' + r.tp : fold(r.tn)),
    lesson: r.lesson || '', period: r.period || '', subject: r.subject || '', cls: r.cls || '',
    grade: gradeOf(r.cls),
    scores: sc, total, max: valid.length * 5, avg, level: levelOf(avg), dom,
    lowCodes: crit.filter((k, j) => sc[j] != null && sc[j] <= LOW_SCORE).map(k => k.code),
    pros: r.pros || '', cons: r.cons || '',
    oe: r.oe || '', om: r.om || '', tm: r.tm || '', tp: r.tp || '', op: r.op || '',
    onx: !!r.onx, // máy chủ: ô người dự không cho biết người dự (trống / “không rõ” / ghi GV dạy của tiết) – xem withKeys
    opn: typeof r.opn === 'string' ? r.opn : '', // phạm vi cá nhân: họ tên theo DS của người được tính đi dự (personRecord)
  };
  out.search = fold([out.tn, out.on, out.opn, out.lesson, out.cls, out.subject, out.tg].join(' '));
  out.lk = lessonKey(out); // dashboard gắn lại sau khi biết cấp của phạm vi (bản ghi cấp/tổ có thể không ghi cap)
  return out;
}

// Chia bản ghi (đã sắp theo ts) thành các khối ≤ maxBytes (JSON) và ≤ maxRecords.
export function chunkRecords(records, { maxBytes = 600_000, maxRecords = 500 } = {}) {
  const chunks = []; let cur = [], size = 2;
  for (const r of records) {
    const len = JSON.stringify(r).length + 1;
    if (cur.length && (size + len > maxBytes || cur.length >= maxRecords)) { chunks.push(cur); cur = []; size = 2; }
    cur.push(r); size += len;
  }
  if (cur.length) chunks.push(cur);
  return chunks.map((recs, i) => { const data = JSON.stringify(recs); return { id: 'c' + String(i).padStart(3, '0'), i, n: recs.length, data, hash: hash53(data) }; });
}
