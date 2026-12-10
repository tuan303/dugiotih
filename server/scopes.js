// Ghép phiếu ↔ nhân sự và dựng các “phạm vi dữ liệu” (scope) của v2. THUẦN (không I/O) để kiểm thử offline.
//
// Phạm vi (v2_scopes/{scopeId}, phiếu trong v2_scopes/{scopeId}/chunks/{cNNN}):
//   L_<cap>              – toàn bộ phiếu của một cấp (BGH liên cấp, BGH cấp)
//   T_<cap>_<slug(tổ)>   – phiếu có giáo viên dạy thuộc tổ đó (Tổ trưởng) – tổ theo DS Nhân sự (applyStaffTos)
//   P_<personKey>        – phiếu của MỘT người: tiết người đó dạy (rel 't') + phiếu người đó đi dự (rel 'o'), 'to' = cả hai.
//                          personKey = hash53(email) (không đoán ngược được email).
// Quyền riêng tư:
//  • phạm vi cấp/tổ giữ đủ trường (BGH/tổ trưởng cần email/mã) + khóa nhân sự đã ghép (tp/op);
//  • phạm vi cá nhân XÓA email/mã của người khác (oe chỉ giữ khi là email của chính người đó; om/tm chỉ giữ khi là mã của
//    người đó) và không có tp/op;
//  • số liệu đối sánh (điểm TB tổ/cấp) là số gộp, làm tròn, chỉ tính các tuần ĐÃ KẾT THÚC và chỉ được công bố lại khi nhóm có
//    thêm ≥ BENCH_RULES.minNewRecords phiếu của ≥ BENCH_RULES.minNewTeachers giáo viên (xem publishBenchmarks) – để không ai
//    lấy hiệu hai lần công bố liên tiếp mà suy ra điểm của MỘT tiết dạy; nhóm có < 3 giáo viên được dự thì không công bố.
import { CAPS, CAP_INFO, TO_BGH, TO_OTHER, clean, fold, nameKey, hash53, slug, LEVELS, LEVELS_SIG, levelOf, chunkRecords, SCHOOL_YEAR_START_MONTH } from '../lib/shared.js';

// chunkRecords đo độ dài theo đơn vị UTF-16; mỗi đơn vị ≤ 3 byte UTF-8 → 340 000 × 3 < 1 MiB (giới hạn tài liệu Firestore).
export const CHUNK_OPTS = Object.freeze({ maxBytes: 340_000, maxRecords: 500 });
// Quy tắc công bố số liệu đối sánh ẩn danh.
export const BENCH_RULES = Object.freeze({
  minTeachers: 3,      // nhóm có ít hơn ngần này GV được dự → không công bố điểm
  minRecords: 5,       // … hoặc ít hơn ngần này phiếu
  minNewRecords: 5,    // chỉ công bố lại khi có thêm ≥ ngần này phiếu mới (đã chốt) kể từ lần công bố trước …
  minNewTeachers: 3,   // … của ≥ ngần này giáo viên khác nhau
  decimals: 1,         // điểm TB làm tròn 0,1
  pctStep: 5,          // tỷ lệ xếp loại làm tròn 5 %
});
export const MIN_BENCH_TEACHERS = BENCH_RULES.minTeachers;

export const scopeIdLevel = cap => `L_${cap}`;
export const scopeIdTo = (cap, to) => `T_${cap}_${slug(to)}`;
export const scopeIdPerson = key => `P_${key}`;
export const toLabel = (cap, to) => `${to} – ${CAP_INFO[cap]?.label || cap}`;

/* ---------------- Ghép phiếu ↔ người ---------------- */
const push = (m, k, v) => { if (!k) return; const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };
const uniq = arr => [...new Set(arr)];
const unknownName = f => !f || f === 'khong ro';
// Số ký tự phải thêm / bớt / thay để a thành b (Levenshtein; họ tên ngắn).
function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/**
 * “Nhân thân” (human): một người thật = cụm các dòng DS Nhân sự (mọi Sheet, CẢ dòng đã nghỉ / không email / bị thu hồi) cùng
 * email hoặc cùng (mã + họ tên). Phiếu được ghép với nhân thân; nhân thân chỉ chuyển phiếu cho các tài khoản ĐƯỢC PHÉP của mình
 * (persons). Nhờ vậy người đã nghỉ / bị thu hồi quyền vẫn “giữ” phiếu của mình: phiếu đó KHÔNG rơi sang đồng nghiệp trùng họ tên.
 * @typedef {{ hid:string, emails:Set<string>, mas:Set<string>, names:{f:string,k:string}[], folds:Set<string>, caps:Set<string>,
 *   anyLevel:boolean, rows:{row:object, cap:string}[], persons:object[] }} Human
 */

/**
 * Tạo bộ ghép dùng chung cho mọi phiếu.
 * Họ tên so khớp theo khóa GIỮ dấu thanh (nameKey: Thúy ≠ Thùy); chỉ so khớp kiểu bỏ dấu (fold) khi cách viết bỏ dấu đó ứng với
 * DUY NHẤT một cách viết có dấu trong toàn bộ DS Nhân sự (vd. phiếu gõ “Nguyen Thi Hoa” không dấu).
 * @param {Human[]} humans
 */
export function makeMatcher(humans) {
  const byEmail = new Map(), byMa = new Map(), byKey = new Map(), byFold = new Map(), spell = new Map();
  for (const h of humans) {
    for (const e of h.emails) push(byEmail, e, h);
    for (const ma of h.mas) push(byMa, ma, h);
    for (const { f, k } of h.names) {
      push(byKey, k, h); push(byFold, f, h);
      if (!spell.has(f)) spell.set(f, new Set());
      spell.get(f).add(k);
    }
  }
  for (const m of [byEmail, byMa, byKey, byFold]) for (const [k, v] of m) m.set(k, uniq(v));
  const byName = name => {
    const hit = byKey.get(nameKey(name));
    if (hit) return hit;
    const f = fold(name);
    return spell.get(f)?.size === 1 ? byFold.get(f) || [] : [];
  };
  const inCap = cap => h => h.caps.has(cap) || h.anyLevel;
  /**
   * Nhân thân khớp với (mã, họ tên) trong cấp `cap`:
   *  1) mã khớp VÀ họ tên khớp → người đó (chắc chắn);
   *  2) họ tên khớp DUY NHẤT một nhân thân trong cấp đó (hoặc “Liên cấp”) → người đó, kể cả khi mã ghi sai (họ tên chọn từ danh
   *     sách thả xuống của biểu mẫu nên tin cậy hơn mã gõ tay); ≥ 2 nhân thân trùng họ tên → không ghép (“ambiguous”);
   *  3) họ tên không khớp ai trong cấp, mã thuộc DUY NHẤT một nhân thân có cùng TÊN GỌI (từ cuối) → người đó (họ tên gõ sai);
   *  còn lại → không ghép (thà thiếu còn hơn đưa phiếu cho nhầm người).
   * @returns {{ hs: Human[], how: 'ma+name'|'name'|'ma'|'ambiguous'|'none' }}
   */
  function resolve(cap, ma, name) {
    const fn = fold(name);
    const maH = ma ? byMa.get(ma) || [] : [];
    const nameH = unknownName(fn) ? [] : byName(name);
    const agree = maH.filter(h => nameH.includes(h));
    if (agree.length) return { hs: agree, how: 'ma+name' };
    const nameC = nameH.filter(inCap(cap));
    if (nameC.length === 1) return { hs: nameC, how: 'name' };
    if (nameC.length > 1) return { hs: [], how: 'ambiguous' };
    if (maH.length === 1 && !unknownName(fn)) {
      const given = fn.split(' ').pop();
      if ([...maH[0].folds].some(n => n.split(' ').pop() === given)) return { hs: maH, how: 'ma' };
    }
    return { hs: [], how: 'none' };
  }
  // Mã thuộc DUY NHẤT một nhân thân → nhân thân đó.
  const byMaOnly = ma => { const hs = ma ? byMa.get(ma) || [] : []; return hs.length === 1 ? hs : []; };
  // Nhân thân có dòng DS ở cấp `cap` thuộc tổ `tg` (đối chiếu khi chỉ dựa vào mã).
  const inTo = (h, cap, tg) => !!tg && h.rows.some(x => (x.cap === cap || x.row.lienCap) && x.row.to === tg);

  /**
   * Ghép một phiếu: người dạy (T) và người dự (O).
   *  • Người dự (O – người dự của bộ ghép; người được TÍNH đi dự do applyStaffTos/creditOf quyết định từ chính phiếu, O chỉ dùng
   *    khi recKeys chưa qua applyStaffTos – gọi trực tiếp, vd. kiểm thử): email người gửi phiếu – cộng thêm người được nêu khi
   *    mã + họ tên người dự cùng chỉ một người; không khớp email → theo mã/họ tên người dự (resolve).
   *  • Họ tên người dạy TRÙNG họ tên người dự (điền nhầm một ô): KHÔNG dùng họ tên đó cho cả hai vai trò. Người dự theo
   *    email/mã người dự; người dạy theo mã GV dạy (phải là mã của chính người mang họ tên đó, hoặc người có tổ trong DS khớp
   *    tổ GV dạy trên phiếu). Nếu người dự (theo email/mã) là người khác → họ tên đó là của GV dạy, và ngược lại.
   */
  function matchOne(cap, r) {
    const em = r.oe ? byEmail.get(r.oe) || [] : [];
    const fn = fold(r.tn);
    if (unknownName(fn) || fn !== fold(r.on)) {
      const T = resolve(cap, r.tm, r.tn);
      const o = resolve(cap, r.om, r.on);
      const O = em.length ? uniq([...em, ...(o.how === 'ma+name' ? o.hs : [])]) : o.hs;
      return { T, O };
    }
    const N = byName(r.tn);
    const tMa = byMaOnly(r.tm);
    const obs = em.length ? em : byMaOnly(r.om);
    const obsIsN = obs.some(h => N.includes(h));
    let T;
    if (tMa.length && (N.includes(tMa[0]) || inTo(tMa[0], cap, r.tg))) T = { hs: tMa, how: N.includes(tMa[0]) ? 'ma+name' : 'ma' };
    else if (!tMa.length && obs.length && !obsIsN) T = resolve(cap, '', r.tn);
    else T = { hs: [], how: 'shared-name' };
    let O = obs;
    if (!O.length && T.hs.length && !T.hs.some(h => N.includes(h))) O = resolve(cap, '', r.on).hs;
    return { T, O };
  }
  // Nhân thân có họ tên bỏ dấu `f` (mọi cách viết có dấu); họ tên đúng từng dấu (không khớp bỏ dấu).
  const folded = f => byFold.get(f) || [];
  const exact = name => byKey.get(nameKey(name)) || [];
  return { byEmail, byMa, byName, folded, exact, resolve, matchOne };
}

/**
 * Ghép từng phiếu với nhân thân người dạy / người dự (recKeys). Ai được tính là người đi dự (k.oc / k.obd) và tổ theo DS do
 * applyStaffTos quyết định; phiếu của từng tài khoản (phạm vi cá nhân): personMatches – sau applyStaffTos. stats: số liệu ghép GV
 * dạy; các số liệu người đi dự (observed, both, unmatchedObservers, sharedObservers, heldBack) do observerStats điền – sau
 * applyStaffTos.
 * @param {Human[]} humans
 * @param {Record<string,{records:object[]}>} levels
 * @returns {{ recKeys: Map<object,{tp:string, op:string, ops?:string[]}>, stats: object }}
 *   recKeys: tp/op – nhân thân GV dạy / người dự chính CỦA BỘ GHÉP (người gửi phiếu nếu email khớp); ops – MỌI người dự bộ ghép đã
 *   ghép (chỉ có khi ≥ 2, vd. thư ký gửi hộ: người gửi + người được nêu ở ô người dự), ops[0] = op. KHÔNG phải người đi dự hiển
 *   thị trên dashboard (applyStaffTos chọn người được tính đi dự từ chính phiếu – withKeys ghi op = k.oc); chỉ dùng khi recKeys
 *   chưa qua applyStaffTos.
 */
export function matchRecords(humans, levels) {
  const { matchOne } = makeMatcher(humans);
  const recKeys = new Map();
  const stats = {};
  for (const cap of CAPS) {
    const recs = levels[cap]?.records || [];
    const st = stats[cap] = { records: recs.length, taught: 0, observed: 0, both: 0, taughtHow: {}, unmatchedTeachers: {}, unmatchedObservers: {}, unmatchedWhy: {}, sharedObservers: {}, heldBack: 0 };
    for (const r of recs) {
      const { T, O } = matchOne(cap, r);
      st.taughtHow[T.how] = (st.taughtHow[T.how] || 0) + 1;
      recKeys.set(r, { tp: T.hs.length === 1 ? T.hs[0].hid : '', op: O.length ? O[0].hid : '', ...(O.length > 1 ? { ops: O.map(h => h.hid) } : {}) });
      if (T.hs.length) st.taught++; else st.unmatchedTeachers[r.tn] = (st.unmatchedTeachers[r.tn] || 0) + 1;
    }
  }
  return { recKeys, stats };
}

/**
 * Số liệu người đi dự (in ở dry-run) theo NGƯỜI ĐƯỢC TÍNH đã đi dự (k.oc / k.obd – applyStaffTos), như dashboard – không theo người
 * gửi phiếu. Ghi vào stats[cap] của matchRecords:
 *  • observed – phiếu xác định được đúng một người đi dự; both – xác định được cả GV dạy (tp) lẫn người đi dự;
 *  • sharedObservers – họ tên ghi trên phiếu → số phiếu: ≥ 2 người trùng họ tên mà phiếu không ghi mã của ai (danh sách “GV chưa đi
 *    dự giờ” tính cho cả hai; các bảng và “Của tôi” không tính cho ai);
 *  • unmatchedObservers – họ tên ghi trên phiếu → số phiếu không tính cho ai ở vai người đi dự (khách mời, họ tên không khớp ai, ô
 *    người dự ghi GV dạy mà không xác định được người gửi…) – để sửa trên Sheet; unmatchedWhy – họ tên → { lý do (k.why): số phiếu };
 *  • heldBack – GV dạy hoặc người đi dự đã xác định nhưng không có tài khoản được phép (đã nghỉ, bị thu hồi, không có email…): phiếu
 *    không hiện ở “Của tôi” của người đó.
 * @param {Human[]} humans
 * @param {Map<object,{tp:string, oc?:string, obd?:string[]}>} recKeys  đã qua applyStaffTos
 * @param {Record<string, object>} stats  matchRecords().stats
 */
export function observerStats(humans, recKeys, stats) {
  const byHid = new Map(humans.map(h => [h.hid, h]));
  for (const st of Object.values(stats)) Object.assign(st, { observed: 0, both: 0, unmatchedObservers: {}, unmatchedWhy: {}, sharedObservers: {}, heldBack: 0 });
  for (const [rec, k] of recKeys) {
    const st = stats[rec.cap];
    if (!st) continue;
    const n = rec.on || 'Không rõ';
    if (k.oc) st.observed++;
    else if ((k.obd || []).length > 1) st.sharedObservers[n] = (st.sharedObservers[n] || 0) + 1;
    else {
      st.unmatchedObservers[n] = (st.unmatchedObservers[n] || 0) + 1;
      const w = (st.unmatchedWhy[n] ||= {}), y = k.why || 'none';
      w[y] = (w[y] || 0) + 1;
    }
    if (k.tp && k.oc) st.both++;
    if ([k.tp, k.oc].some(hid => hid && !byHid.get(hid)?.persons.length)) st.heldBack++;
  }
  return stats;
}

// Người đi dự của phiếu trên dữ liệu cấp/tổ (op – withKeys) và ở phạm vi cá nhân (personMatches): người DUY NHẤT được tính đã đi
// dự (k.oc – applyStaffTos; '' khi không ai hoặc ≥ 2 người trùng họ tên). recKeys chưa qua applyStaffTos (gọi trực tiếp, vd. kiểm
// thử) → người dự chính của bộ ghép (k.op).
const obsHid = k => (!k ? '' : 'oc' in k ? k.oc || '' : k.op || '');

/**
 * Phiếu của từng tài khoản được phép (phạm vi cá nhân), sau applyStaffTos: tiết người đó dạy (tp → 't') + phiếu người đó được
 * tính đã đi dự (k.oc → 'o'; 'to' khi cả hai – không xảy ra: không ai được tính đi dự tiết của chính mình).
 * Phiếu GỬI HỘ thuộc về người được ghi ở ô người dự, KHÔNG thuộc người gửi (người gửi chỉ thấy phiếu đó nếu chính họ dạy tiết đó);
 * ô người dự ghi họ tên của ≥ 2 người (trùng họ tên, không ghi mã của ai) hoặc không khớp ai → không ai nhận phiếu ở vai người dự –
 * thà thiếu còn hơn đưa điểm, nhận xét về tiết của đồng nghiệp cho người không dự.
 * @param {Human[]} humans
 * @param {Map<object,{tp:string, op:string, oc?:string}>} recKeys
 * @returns {Map<string, {rec:object, rel:'t'|'o'|'to'}[]>}  khóa tài khoản (person.key) → phiếu, theo thứ tự trong recKeys
 */
export function personMatches(humans, recKeys) {
  const byHid = new Map(humans.map(h => [h.hid, h]));
  const out = new Map();
  for (const h of humans) for (const p of h.persons) out.set(p.key, []);
  for (const [rec, k] of recKeys) {
    const rel = new Map();
    for (const p of byHid.get(k.tp)?.persons || []) rel.set(p.key, 't');
    for (const p of byHid.get(obsHid(k))?.persons || []) rel.set(p.key, rel.get(p.key) === 't' ? 'to' : 'o');
    for (const [key, rl] of rel) out.get(key)?.push({ rec, rel: rl });
  }
  return out;
}

/* ---------------- Tổ của một người trong một cấp ---------------- */
// DS Nhân sự là CHUẨN – kể cả khi biểu mẫu ghi tổ khác (vd. người dự chọn nhầm tổ, hoặc DS vừa chuyển GV sang tổ mới):
//  • có tổ hợp lệ trong DS của cấp đó → tổ của DS; nhiều tổ → tổ được biểu mẫu ghi nhiều nhất khi người đó DẠY (rồi khi
//    ĐI DỰ), biểu mẫu không ghi tổ nào trong số đó → tổ đầu tiên trong DS;
//  • không có tổ hợp lệ trong DS của cấp đó (BGH, “Khác”, không có tên trong DS cấp này) → tổ biểu mẫu ghi nhiều nhất khi
//    DẠY (chưa được dự thì khi ĐI DỰ); không có phiếu → ''.
export const validTo = g => !!g && g !== TO_BGH && g !== TO_OTHER;
export function effectiveTo(matches, cap, staffTos = []) {
  const tally = list => {
    const m = new Map();
    for (const g of list) if (validTo(g)) m.set(g, (m.get(g) || 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'vi'));
  };
  const own = uniq((Array.isArray(staffTos) ? staffTos : [staffTos]).filter(validTo));
  if (own.length === 1) return own[0];
  const inCap = (matches || []).filter(x => x.rec.cap === cap);
  const taught = tally(inCap.filter(x => x.rel !== 'o').map(x => x.rec.tg));
  const observed = tally(inCap.filter(x => x.rel !== 't').map(x => x.rec.og));
  if (own.length) return (taught.find(([g]) => own.includes(g)) || observed.find(([g]) => own.includes(g)) || [own[0]])[0];
  return ((taught.length ? taught : observed)[0] || [''])[0];
}

/**
 * Tổ hợp lệ của một nhân thân trong DS Nhân sự cấp `cap` (theo thứ tự dòng). Chỉ các dòng TÍNH cho cấp đó (rowInCap – dòng ghi
 * cấp khác, vd. “THPT” trong Sheet THCS, không tính, như danh sách độ phủ / quyền). Chọn NHÓM dòng như danh sách độ phủ / quyền:
 * dòng đang làm việc có email → dòng đang làm việc → (người đã nghỉ / chuyển cấp) dòng có email → mọi dòng; nhóm đầu tiên có
 * dòng quyết định – tổ của nhóm đó không hợp lệ (vd. BGH) → [] (không lấy tổ của dòng cũ khác nhóm).
 * @param {Human|undefined} h
 * @param {(row)=>boolean} hasEmail  dòng có email thuộc về người đó
 */
export function staffTosOf(h, cap, hasEmail = r => !!r.email) {
  const rows = (h?.rows || []).filter(x => x.cap === cap && rowInCap(x.row, cap)).map(x => x.row);
  const use = [rows.filter(r => r.active && hasEmail(r)), rows.filter(r => r.active), rows.filter(hasEmail), rows].find(l => l.length) || [];
  return uniq(use.map(r => r.to).filter(validTo));
}

/**
 * Tổ theo DS Nhân sự (DS là chuẩn) – của từng nhân thân (toOf) và trên từng phiếu (k.tg / k.og).
 * Đồng thời chọn NGƯỜI ĐI DỰ của từng phiếu (creditOf bên dưới) – một quy tắc cho mọi nơi: tab “Giáo viên đi dự giờ”, “Tra cứu
 * giáo viên”, “Người đi dự giờ nhiều nhất”, “Lượt đi dự” theo tổ, “Của tôi” và danh sách “GV chưa đi dự giờ”. Phiếu GỬI HỘ tính
 * cho người được ghi ở ô người dự, không tính cho người gửi.
 * Tổ ghi trên phiếu được đổi sang tổ của người đó trong DS khi ĐỦ cả ba điều kiện:
 *  • đã xác định được người ở ô đó: GV dạy = tp – THEO ĐÚNG kết quả ghép (matchRecords; kể cả ghép theo họ tên khi mã gõ sai –
 *    phiếu đó đã thuộc về người này ở phạm vi cá nhân và độ phủ, nên tổ cũng theo người này); người dự = người DUY NHẤT được tính
 *    đã đi dự nhờ phiếu (k.oc – creditOf): người được ghi ở ô người dự (gửi hộ → người được ghi, kể cả khi ô mã ghi mã của người
 *    gửi hoặc để trống), ô người dự để trống / ghi chính người gửi → người gửi; khách mời, họ tên không khớp ai, họ tên của ≥ 2
 *    người trùng họ tên mà không ghi mã của ai (người gửi không phải một trong số đó) → giữ;
 *  • người đó có tổ hợp lệ trong DS của cấp phiếu (không phải BGH / “Khác” / không có tên hoặc chỉ có dòng ghi cấp khác) và KHÔNG
 *    được danh sách độ phủ chỉ xếp vào Ban Giám Hiệu (bghListed – vd. chức danh “Phó Tổng hiệu trưởng” ở dòng Tổ Toán);
 *  • tổ ghi trên phiếu KHÔNG phải một trong các tổ đó → tổ của người đó (effectiveTo).
 * Người dự ghi “Ban Giám Hiệu” → giữ (lượt dự của BGH tính riêng).
 * Ghi vào recKeys:
 *  • k.tg / k.og – CHỈ khi khác tổ ghi trên phiếu (phiếu gốc không bị sửa; dùng withKeys để lấy phiếu đã áp tổ);
 *  • k.oc – người DUY NHẤT được tính đã đi dự ('' khi không ai, hoặc ≥ 2 người trùng họ tên): người đi dự trên dữ liệu cấp/tổ
 *    (withKeys → op) và ở phạm vi cá nhân (personMatches);
 *  • k.obd – MỌI nhân thân được tính “đã đi dự” (kể cả hai người trùng họ tên – phiếu không ghi mã của ai), chỉ cho danh sách “GV
 *    chưa đi dự giờ” (obsDaysOf). Chỉ dùng ở máy chủ;
 *  • k.omx – ô mã người dự có giá trị nhưng không phải mã của người được tính đi dự (vd. người gửi hộ gõ mã của mình): dữ liệu
 *    cấp/tổ để trống om, giữ mã gốc ở omf (withKeys) – dashboard không hiện mã của người gửi như mã của người đi dự.
 *  • k.onx / k.why – ô người dự không cho biết người dự; lý do không tính cho ai (creditOf).
 * Người đi dự chỉ dựa vào chính phiếu và GV dạy đã ghép (tp) – không dùng người dự của bộ ghép (op/ops). Gọi lại trên cùng recKeys
 * cho cùng kết quả (chỉ đọc tp của bộ ghép).
 * @param {Human[]} humans
 * @param {Map<object,{tp:string, op:string, ops?:string[], tg?:string, og?:string, oc?:string, obd?:string[]}>} recKeys  matchRecords().recKeys
 * @param {(row)=>boolean} [hasEmail]
 * @returns {{ count: Record<string, {tg:number, og:number}>, toOf: (hid:string, cap:string) => {own:string[], to:string, bgh:boolean} }}
 *   count: số phiếu đã đổi tổ GV dạy / tổ người dự, theo cấp;
 *   toOf: tổ của nhân thân trong cấp – own: tổ hợp lệ trong DS; to: effectiveTo (tổ trong DS; không có → tổ biểu mẫu ghi nhiều
 *   nhất; '' khi không có gì); bgh: danh sách độ phủ xếp người đó vào BGH (phiếu của họ giữ tổ ghi trên phiếu). Cùng một nguồn
 *   cho tổ trên phiếu, tổ trong độ phủ và tổ của phạm vi cá nhân.
 */
export function applyStaffTos(humans, recKeys, hasEmail = r => !!r.email) {
  const byHid = new Map(humans.map(h => [h.hid, h]));
  const { byEmail, byName, folded, exact, byMa } = makeMatcher(humans);
  // Họ tên gõ GẦN GIỐNG họ tên của h (bỏ dấu): khác ≤ 2 ký tự, cùng họ và tên gọi (“Phan Lan”, “Phan T. Lan”), hoặc chỉ ghi phần cuối
  // họ tên (“Lan”, “Thị Lan”) – không mâu thuẫn với họ tên của h. Một chuẩn cho mọi phiếu ghi họ tên không khớp ai trong DS kèm mã
  // của h, dù người gửi là h hay người khác (họ tên khác hẳn – khách trùng tên gọi – kèm mã của h → không phải h).
  const nearName = (h, f) => {
    const w = f.split(' ');
    return [...h.folds].some(n => { const v = n.split(' '); return editDistance(n, f) <= 2 || (v[0] === w[0] && v[v.length - 1] === w[w.length - 1]) || n.endsWith(' ' + f); });
  };
  // … và GẦN GIỐNG NHẤT: không có người khác trong DS Nhân sự (trừ GV dạy của tiết – isT) mà họ tên gõ cũng gần giống (nearName) và
  // gần hơn – so với phần họ tên tương ứng (cả họ tên; gõ ít từ hơn → phần cuối cùng số từ; gõ 2 từ → cả họ + tên gọi): ít ký tự
  // khác hơn khi bỏ dấu; bằng nhau → so cả dấu (nameKey). “Ngyễn Thị Hải” gần Hải hơn Hà; “Trầnn Thị Lân”, “Thị Lân”, “Lân” gần Lân
  // hơn Lan: phiếu gửi hộ ghi (gõ sai / ghi tắt) họ tên đồng nghiệp kèm mã của người gửi không tính cho người gửi. “Hương” kèm mã
  // của cô Nguyễn Thị Hương vẫn là cô ấy dù DS có cô Lê Thị Hương (bằng nhau – không ai gần hơn).
  const closer = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
  const parts = (s, w) => {
    const v = s.split(' ');
    return w >= v.length ? [s] : [s, v.slice(-w).join(' '), ...(w === 2 ? [`${v[0]} ${v[v.length - 1]}`] : [])];
  };
  // Gõ hoàn toàn không dấu (q = f): chỉ phân biệt phần họ tên trong DS viết đúng y như vậy (cũng không dấu – “Lan” là cô Lan, không
  // phải cô Lân; “Thu” là cô Thu, không phải cô Thư) với mọi cách viết có dấu (như nhau – “Huong” kèm mã của cô Nguyễn Thị Hường vẫn
  // là cô ấy dù DS có cô Lê Thị Hương: không có thông tin dấu để so).
  const gap = (h, f, q) => {
    const w = f.split(' ').length, plain = q === f;
    return h.names.reduce((b, n) => {
      const ks = parts(n.k, w); // nameKey giữ số từ như fold (dấu thanh ghi sau từng từ)
      return parts(n.f, w).reduce((c, x, i) => { const d = [editDistance(x, f), plain ? +(ks[i] !== q) : editDistance(ks[i], q)]; return closer(d, c) ? d : c; }, b);
    }, [Infinity, Infinity]);
  };
  const nearest = (h, on, isT) => {
    const f = fold(on);
    if (!nearName(h, f)) return false;
    const q = nameKey(on), mine = gap(h, f, q);
    return !humans.some(p => p !== h && !isT(p) && nearName(p, f) && closer(gap(p, f, q), mine));
  };
  /**
   * Người được tính “đã đi dự” nhờ phiếu (k.obd; đúng một người → k.oc), kể cả phiếu ghi người dự thuộc BGH – chỉ dựa vào chính
   * phiếu: người gửi (email trong DS), ô người dự, ô mã người dự và GV dạy đã ghép (tp). Cùng các ô thì cùng kết quả dù ai gửi,
   * trừ khi chính các ô đó trỏ về người gửi (ô trống, họ tên / mã của người gửi). Họ tên so khớp như bộ ghép (byName: giữ dấu –
   * Thu ≠ Thư, Thúy ≠ Thùy; không khớp đúng từng dấu thì chỉ nhận khi bỏ dấu ứng với đúng một cách viết trong DS). KHÔNG BAO GIỜ là
   * GV dạy của chính tiết đó.
   *  1) ô trống / “không rõ” → người gửi; ô mã là mã của người khác (không phải mã của người gửi – mã dùng chung có người gửi vẫn là
   *     mã của người gửi) → không ai;
   *  2) họ tên có trong DS cấp của phiếu (hoặc là của GV dạy đã ghép – kể cả GV dạy ở DS cấp khác –, hoặc của ≥ 2 người trùng họ tên
   *     ghi ở ô GV dạy chưa ghép được), người mang họ tên đó có mã đúng bằng ô mã → người đó (gửi hộ ghi đủ; hai người trùng họ tên
   *     – kể cả trùng với GV dạy, kể cả người ở DS cấp khác trùng họ tên với người trong DS cấp của phiếu – phân biệt bằng mã);
   *  3) ô ghi GV dạy của tiết (họ tên khớp GV dạy đã ghép – kể cả khi ô GV dạy viết khác, kể cả GV dạy chỉ có trong DS cấp khác mà
   *     ghép được nhờ mã –, giống hệt ô GV dạy – một họ tên chép sang cả hai ô –, hoặc giống ô GV dạy khi bỏ dấu, chỉ khi bỏ dấu không
   *     ứng với ai khác GV dạy trong DS hoặc ô mã là mã GV dạy: “Nguyen Thi Thu” khi DS có cả Thu và GV dạy Thư → 8). GV dạy chưa ghép
   *     được (vd. chỉ có trong DS cấp khác, không ghi mã) → người mang họ tên ở ô GV dạy (isT): “Do Thi Anh” ở tiết của “Đỗ Thị Ánh”
   *     như chép sang cả hai ô) → người gửi; không xác định được người gửi → người có mã ở ô mã; người gửi là GV dạy (tự gửi phiếu
   *     tiết của mình – kể cả khi ô mã là mã của người khác) hoặc không có ai → không ai;
   *  4) họ tên chỉ có trong DS cấp khác, người mang họ tên đó có mã đúng bằng ô mã → người đó;
   *  5) người gửi là tài khoản chỉ có email (không có họ tên trong DS – vd. giáo viên thỉnh giảng được cấp quyền “Giáo viên” ở trang
   *     Phân quyền): họ tên không khớp ĐÚNG ai trong DS (có dấu mà không khớp đúng từng dấu – kể cả chỉ khác dấu thanh –, hoặc gõ không
   *     dấu mà bỏ dấu cũng không khớp ai) → người gửi, trừ khi ô mã là mã của người khác;
   *  6) họ tên là của người gửi (kể cả khi có người trùng họ tên mà phiếu không ghi mã của ai) → người gửi;
   *  7) còn lại → những người mang họ tên đó trong DS cấp của phiếu (gửi hộ – kể cả khi ô mã là mã của người gửi; trùng họ tên mà
   *     không ghi mã → mọi người đó, k.oc = '');
   *  8) họ tên chỉ có trong DS cấp khác (ô mã không phải mã của ai trong số đó) → không ai; gõ không dấu / sai dấu khớp nhiều cách viết
   *     → người có mã ở ô mã trong số đó, người gửi nếu là một trong số đó, không thì không ai;
   *  9) họ tên không khớp ai trong DS (gõ sai, ghi tắt, khách mời) – GẦN GIỐNG NHẤT (nearest: gần giống và không ai khác trong DS –
   *     trừ GV dạy – mà họ tên gõ cũng gần giống lại gần hơn): gần giống nhất họ tên người gửi kèm mã của người gửi → người gửi; ô mã
   *     là mã của DUY NHẤT một người có cùng TÊN GỌI (kể cả mã dùng chung – chỉ xét những người có mã đó) mà họ tên gõ gần giống nhất
   *     họ tên người đó → người đó, dù ai gửi (người đó là GV dạy → như 3; ô GV dạy chưa ghép được ghi họ tên của ≥ 2 người trùng
   *     họ tên – chưa biết ai dạy – → mã phân biệt, như 2); còn lại → không ai.
   * @returns {{ hids: string[], onx?: boolean, why?: string }}  onx – ô người dự không cho biết người dự (1, 3); why – lý do không tính
   *   cho ai (số liệu dry-run): sender (ô trống, không xác định được người gửi) | own (GV dạy tự gửi phiếu tiết của mình, ô trống / ghi
   *   chính mình, kể cả kèm mã của người khác) | teacher (ô ghi GV dạy, không xác định được người gửi, ô mã không giúp được) | code (mã của người khác) | spelling
   *   (khớp nhiều cách viết khi bỏ dấu) | level (chỉ có trong DS cấp khác) | none (không có trong DS)
   */
  const creditOf = (rec, k) => {
    const tp = k.tp, f = fold(rec.on);
    const ok = h => !!h && h.hid !== tp && byHid.has(h.hid);
    const em = rec.oe ? byEmail.get(rec.oe) || [] : [];
    const s = em.length === 1 ? em[0] : null; // người gửi phiếu
    const maH = rec.om ? byMa.get(rec.om) || [] : [];
    const otherCode = maH.length > 0 && !maH.includes(s); // ô mã là mã của người khác, không phải (cũng không dùng chung với) người gửi
    const withCode = hs => hs.filter(h => ok(h) && !!rec.om && h.mas.has(rec.om));
    const ids = hs => ({ hids: hs.map(h => h.hid) });
    const none = why => ({ hids: [], why: s && s.hid === tp ? 'own' : why });
    // GV dạy của tiết: người đã ghép (tp); chưa ghép được (vd. chỉ có trong DS cấp khác, không ghi mã) → người mang họ tên ở ô GV dạy
    // (khớp như bộ ghép). Chỉ dùng để nhận ra ô người dự ghi GV dạy (3, 9) – người được tính vẫn theo ok (khác tp).
    const tH = tp ? [byHid.get(tp)] : byName(rec.tn);
    const isT = h => tH.includes(h);
    // ô GV dạy chưa ghép được, ghi họ tên của ≥ 2 người trùng họ tên (bộ ghép: chưa biết ai dạy): ô người dự ghi họ tên đó (kể cả ghi
    // tắt / gõ sai) kèm mã của một người trong số đó → người đó – mã phân biệt (2, 9), như khi ô GV dạy ghi người khác
    const sameT = !tp && tH.length > 1;
    // 1)
    if (unknownName(f)) {
      if (otherCode) return { ...none('code'), onx: true };
      return { ...(ok(s) ? ids([s]) : none('sender')), onx: true };
    }
    const all = byName(rec.on).filter(h => byHid.has(h.hid)), named = all.filter(h => h.caps.has(rec.cap) || h.anyLevel);
    const coded = withCode(all);
    // 2)
    if (coded.length && (named.length || (all.some(isT) && (!!tp || sameT)))) return ids(coded);
    // 3)
    const teacherCell = () => ({ ...(ok(s) ? ids([s]) : !s && maH.length === 1 && ok(maH[0]) ? ids(maH) : none('teacher')), onx: true });
    const foldsToTeacher = !named.length && f === fold(rec.tn) && (folded(f).every(isT) || (maH.length === 1 && isT(maH[0])));
    // họ tên khớp GV dạy đã ghép – trong DS cấp của phiếu; không ai trong DS cấp đó mang họ tên này → cả DS cấp khác (GV dạy ở cấp
    // khác ghép được nhờ mã)
    if ((named.length ? named : all).some(h => h.hid === tp) || nameKey(rec.on) === nameKey(rec.tn) || foldsToTeacher) return teacherCell();
    // 4)
    if (coded.length) return ids(coded);
    // 5)
    if (ok(s) && !s.folds.size && !exact(rec.on).length && !(nameKey(rec.on) === f && folded(f).length) && !otherCode) return ids([s]);
    // 6)
    if (ok(s) && all.includes(s)) return ids([s]);
    // 7)
    if (named.length) return ids(named.filter(ok));
    // 8)
    if (all.length) return { hids: [], why: 'level' };
    const same = folded(f).filter(h => byHid.has(h.hid));
    if (same.length) {
      if (withCode(same).length) return ids(withCode(same));
      return ok(s) && same.includes(s) ? ids([s]) : { hids: [], why: 'spelling' };
    }
    // 9)
    if (ok(s) && !!rec.om && s.mas.has(rec.om) && nearest(s, rec.on, isT)) return ids([s]);
    const given = f.split(' ').pop();
    const byCode = maH.filter(h => [...h.folds].some(n => n.split(' ').pop() === given)); // người có mã đó, cùng tên gọi
    if (byCode.length === 1 && nearest(byCode[0], rec.on, isT)) return isT(byCode[0]) && !sameT ? teacherCell() : ids(byCode.filter(ok));
    return { hids: [], why: maH.length ? 'code' : 'none' };
  };
  // 1) Người đi dự của từng phiếu – trước khi tính tổ: tổ của một người (toOf) dựa cả vào các phiếu người đó đi dự.
  for (const [rec, k] of recKeys) {
    const c = creditOf(rec, k);
    k.obd = c.hids;
    k.oc = k.obd.length === 1 ? k.obd[0] : '';
    if (c.onx) k.onx = true; else delete k.onx;
    if (!k.obd.length) k.why = c.why || 'none'; else delete k.why;
    // Ô mã người dự không phải mã của người được tính đi dự (người gửi hộ quen tay gõ mã của mình, mã của người khác, mã gõ sai)
    // → không hiển thị như mã của người đi dự (withKeys: om trống, mã gốc ở omf).
    if (rec.om && !k.obd.some(hid => byHid.get(hid)?.mas.has(rec.om))) k.omx = true;
    else delete k.omx;
  }
  // 2) Tổ của từng nhân thân: hid → [{rec, rel}] – như phạm vi cá nhân (personMatches): GV dạy 't', người đi dự (k.oc) 'o'.
  const matches = new Map();
  for (const [rec, k] of recKeys) {
    if (k.tp) push(matches, k.tp, { rec, rel: k.oc === k.tp ? 'to' : 't' });
    if (k.oc && k.oc !== k.tp) push(matches, k.oc, { rec, rel: 'o' });
  }
  const memo = new Map();
  const toOf = (hid, cap) => {
    const key = `${hid}|${cap}`;
    if (!memo.has(key)) {
      const own = staffTosOf(byHid.get(hid), cap, hasEmail);
      memo.set(key, { own, to: effectiveTo(matches.get(hid) || [], cap, own), bgh: bghListed(byHid.get(hid), cap) });
    }
    return memo.get(key);
  };
  const fix = (hid, cap, onForm) => {
    if (!hid) return '';
    const { own, to, bgh } = toOf(hid, cap);
    return own.length && !bgh && !own.includes(onForm) ? to : '';
  };
  // 3) Tổ trên phiếu: GV dạy theo tp, người dự theo người đi dự (k.oc).
  const count = {};
  for (const [rec, k] of recKeys) {
    const c = (count[rec.cap] ||= { tg: 0, og: 0 });
    const tg = fix(k.tp, rec.cap, rec.tg);
    const og = rec.og === TO_BGH ? '' : fix(k.oc, rec.cap, rec.og);
    delete k.tg; delete k.og;
    if (tg) { k.tg = tg; c.tg++; }
    if (og) { k.og = og; c.og++; }
  }
  return { count, toOf: (hid, cap) => (hid ? toOf(hid, cap) : { own: [], to: '' }) };
}

// Phiếu kèm khóa nhân thân (tp: GV dạy đã ghép; op: người đi dự – người duy nhất được tính đã đi dự, k.oc, xem obsHid) và tổ theo
// DS Nhân sự (applyStaffTos). Tổ đã đổi → tổ ghi trên phiếu giữ ở tgf / ogf; mã ở ô người dự không phải của người đi dự (k.omx) →
// om trống, mã gốc ở omf (để “phiếu được sửa” chỉ tính khi chính phiếu đổi, và để dùng lại phiếu đã lưu khi Sheet lỗi – xem
// formRecord); onx: 1 = ô người dự không cho biết người dự (trống / “không rõ” / ghi GV dạy của tiết – dashboard gom phiếu op = ''
// thành “Không rõ”, không lấy ô đó làm nhãn). Không có khóa → phiếu gốc.
export const withKeys = (r, k) => (k ? { ...r, tp: k.tp, op: obsHid(k), ...(k.onx ? { onx: 1 } : {}), ...(k.omx ? { om: '', omf: r.om } : {}), ...(k.tg ? { tg: k.tg, tgf: r.tg } : {}), ...(k.og ? { og: k.og, ogf: r.og } : {}) } : r);
// Ngược lại của withKeys: phiếu như trên biểu mẫu (bỏ khóa nhân thân, trả lại tổ và mã người dự ghi trên phiếu).
export function formRecord(r) {
  const { tp, op, tgf, ogf, omf, onx, opn, ...x } = r; // eslint-disable-line no-unused-vars
  if (tgf !== undefined) x.tg = tgf;
  if (ogf !== undefined) x.og = ogf;
  if (omf !== undefined) x.om = omf;
  return x;
}

/* ---------------- Số liệu đối sánh ẩn danh ---------------- */
const r3 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);
const mean = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
// Khóa giáo viên của phiếu: nhân thân đã ghép (tp) nếu có, ngược lại họ tên bỏ dấu.
const teacherKeyOf = r => (r.tp ? '#' + r.tp : fold(r.tn));

/**
 * Điểm TB gộp (CHÍNH XÁC) của một nhóm phiếu (cùng một cấp → cùng crit). Dùng nội bộ; số công bố đi qua coarseBench().
 * @returns {{n, teachers, avg, dom:{1..5}, crit:number[], dist:{tot,dat,chua,nguy}} | {n, teachers, suppressed:true}}  (dist: khóa theo LEVELS)
 */
export function benchmark(records, crit, minTeachers = BENCH_RULES.minTeachers, keyOf = teacherKeyOf) {
  const recs = records.filter(r => (r.sc || []).some(v => v != null));
  const teachers = new Set(recs.map(keyOf)).size;
  if (teachers < minTeachers) return { n: recs.length, teachers, suppressed: true };
  const recAvg = r => mean(r.sc.filter(v => v != null));
  const dom = {};
  for (let d = 1; d <= 5; d++) {
    const cols = crit.map((k, j) => (k.d === d ? j : -1)).filter(j => j >= 0);
    dom[d] = r3(mean(recs.map(r => mean(cols.map(j => r.sc[j]).filter(v => v != null))).filter(v => v != null)));
  }
  const dist = Object.fromEntries(LEVELS.map(l => [l.key, 0]));
  const avgs = recs.map(recAvg);
  for (const a of avgs) dist[levelOf(a)]++;
  return {
    n: recs.length, teachers,
    avg: r3(mean(avgs)),
    dom,
    crit: crit.map((k, j) => r3(mean(recs.map(r => r.sc[j]).filter(v => v != null)))),
    dist,
  };
}

/**
 * Số liệu đối sánh ĐỂ CÔNG BỐ: điểm làm tròn 0,1; tỷ lệ xếp loại (%) làm tròn 5 %; không có số đếm từng loại.
 * Nhóm có < minTeachers GV hoặc < minRecords phiếu → { n, teachers, suppressed: true }.
 */
export function coarseBench(b, rules = BENCH_RULES) {
  if (!b || b.suppressed || b.n < rules.minRecords) return { n: b?.n || 0, teachers: b?.teachers || 0, suppressed: true };
  const f = 10 ** rules.decimals;
  const rd = x => (x == null ? null : Math.round(x * f) / f);
  const pc = k => Math.round((100 * b.dist[k]) / b.n / rules.pctStep) * rules.pctStep;
  const dom = {};
  for (const [d, v] of Object.entries(b.dom)) dom[d] = rd(v);
  return { n: b.n, teachers: b.teachers, avg: rd(b.avg), dom, crit: b.crit.map(rd), pct: Object.fromEntries(LEVELS.map(l => [l.key, pc(l.key)])) };
}

/**
 * Mốc chốt số liệu đối sánh: 00:00 thứ Hai của tuần hiện tại (giờ Việt Nam) – chỉ phiếu GỬI trước mốc này được tính; năm học
 * (từ ngày 01/08) chứa ngày trước mốc → chỉ phiếu có ngày dạy trong năm học đó.
 * @returns {{ at: string, sy: number, syStart: string }}  at: 'YYYY-MM-DD 00:00:00' (giờ treo tường)
 */
export function benchCutoff(nowMs) {
  const d = new Date(nowMs + 7 * 3600e3); // giờ Việt Nam đọc bằng các hàm UTC
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7)));
  const last = new Date(monday.getTime() - 864e5); // ngày cuối cùng đã chốt (Chủ nhật)
  const sy = last.getUTCMonth() + 1 >= SCHOOL_YEAR_START_MONTH ? last.getUTCFullYear() : last.getUTCFullYear() - 1;
  const p2 = n => String(n).padStart(2, '0');
  return { at: `${monday.getUTCFullYear()}-${p2(monday.getUTCMonth() + 1)}-${p2(monday.getUTCDate())} 00:00:00`, sy, syStart: `${sy}-${p2(SCHOOL_YEAR_START_MONTH)}-01` };
}
// Mốc “mọi phiếu” (khi không có đồng hồ – vd. kiểm thử trực tiếp buildScopes).
export const ALL_TIME = Object.freeze({ at: '9999-12-31 00:00:00', sy: 0, syStart: '' });
export const benchGroupId = (cap, to = '') => (to ? `T|${cap}|${to}` : `L|${cap}`);

/**
 * Khóa nhận ra một phiếu đã công bố, kể cả khi dòng phiếu được SỬA trên Sheet (id phiếu là băm nội dung nên đổi theo):
 *  • id phiếu – không đổi khi sửa ngày dạy;
 *  • ngày dạy của GV ('~…'): cấp + GV (họ tên bỏ dấu; mã GV nếu có) + ngày dạy – không đổi khi sửa tên bài, môn, lớp, tiết, điểm,
 *    nhận xét, người dự, hay GỬI LẠI phiếu (Google Forms “chỉnh sửa câu trả lời” đổi dấu thời gian). Mọi phiếu của cùng GV cùng
 *    ngày dạy (vd. nhiều người dự một tiết) chung khóa này.
 * @returns {string[]}  [id, ...khóa ngày dạy]
 */
export function benchKeys(r) {
  const keys = [r.id];
  const day = String(r.day ?? '').slice(0, 10);
  if (!day) return keys;
  const fn = fold(r.tn);
  if (!unknownName(fn)) keys.push('~' + hash53(`${r.cap || ''}|n|${fn}|${day}`));
  if (r.tm) keys.push('~' + hash53(`${r.cap || ''}|m|${r.tm}|${day}`));
  return keys;
}

/**
 * Công bố số liệu đối sánh cho các nhóm (cấp, tổ) – có “giữ” để không lộ điểm của từng tiết:
 *  • chỉ tính phiếu của năm học hiện tại, gửi trước mốc chốt (tuần đã kết thúc);
 *  • nhóm đã công bố → GIỮ NGUYÊN số cũ cho đến khi có thêm ≥ minNewRecords phiếu MỚI đã chốt của ≥ minNewTeachers GV
 *    (chênh lệch giữa hai lần công bố luôn gộp nhiều tiết của nhiều người). Phiếu mới = gửi từ lần công bố trước và không phải bản
 *    sửa / gửi lại của phiếu đã công bố (benchKeys: cùng GV, cùng ngày dạy, hoặc cùng id); sửa/xóa phiếu cũ chỉ thể hiện ở lần
 *    công bố sau;
 *  • nhóm chưa đủ điều kiện (bị ẩn) → tính lại mỗi tuần; năm học mới / bộ tiêu chí đổi → tính lại từ đầu;
 *  • nhóm TỔ: mỗi phiếu chỉ góp vào số công bố của MỘT tổ trong năm học. Phiếu đã nằm trong số công bố của một tổ – nhận ra theo
 *    benchKeys, nên cả bản sửa / gửi lại của nó – ở lại tổ đó đến hết năm học, kể cả khi DS Nhân sự chuyển GV sang tổ khác, đổi tên
 *    / tách / gộp / hoán đổi tên tổ, kể cả tổ không còn trong DS và phiếu nay không thuộc tổ nào (tổ trống / “Khác”); phiếu chưa
 *    công bố theo tổ hiện tại (tổ theo DS Nhân sự). Nhờ vậy số công bố của hai tổ không bao giờ chung tiết dạy, và các lần công bố
 *    của cùng một tổ chỉ THÊM phiếu: lấy hiệu hai lần công bố bất kỳ – của một hay hai tổ, kể cả số đã thấy từ trước – không suy ra
 *    được điểm của một GV. Trạng thái lưu từ bản cũ chưa có ids (nhóm theo tổ GHI TRÊN PHIẾU, “BGH THCS”… thành tổ “BGH”) → suy
 *    ra từ tổ ghi trên phiếu (tgf) và mốc công bố. bench[id].moved: tổ (theo DS) có phiếu đang được tính ở tổ khác;
 *  • nhóm không còn phiếu (vd. tổ đổi tên trong DS) vẫn giữ trạng thái đến hết năm học.
 * @param {object} p
 * @param {{id:string, cap?:string, to?:string, records:object[], crit:object[]}[]} p.groups
 * @param {Record<string, {at:string, sy:number, nc:number, lv:string, b:object, ids?:string[]}>} [p.prev]  trạng thái lần trước
 *   (v2_config/state.bench); lv = LEVELS_SIG lúc chốt – khác thang hiện tại → tính lại; ids: khóa (benchKeys) các phiếu nhóm đã
 *   công bố trong năm học (cả bản sửa / gửi lại đã nhận ra) – nhóm tổ: để giữ phiếu ở tổ; nhóm cấp: để nhận ra phiếu mới
 * @param {{at:string, sy:number, syStart:string}} p.cutoff
 * @returns {{ bench: Record<string, object>, state: Record<string, object> }}  bench[id] = coarseBench(…) + { asOf, sy, moved? }
 */
export function publishBenchmarks({ groups, prev = {}, cutoff = ALL_TIME, rules = BENCH_RULES }) {
  const bench = {}, state = {};
  const scored = r => (r.sc || []).some(v => v != null);
  const inYear = r => !cutoff.syStart || r.day >= cutoff.syStart;
  const year = p => !!p && p.sy === cutoff.sy;
  // Trạng thái còn hiệu lực (cùng năm học, bộ tiêu chí, thang xếp loại) / đang công bố số liệu.
  const live = (p, nc) => year(p) && p.nc === nc && p.lv === LEVELS_SIG && p.at <= cutoff.at;
  const shown = (p, nc) => live(p, nc) && !!p.b && !p.b.suppressed;
  const enough = list => list.length >= rules.minNewRecords && new Set(list.map(teacherKeyOf)).size >= rules.minNewTeachers;
  const memo = new Map();
  const keysOf = r => { let k = memo.get(r); if (!k) memo.set(r, (k = benchKeys(r))); return k; };
  const dayKeysOf = r => keysOf(r).slice(1);
  // Nhóm TỔ: khóa phiếu đã nằm trong số công bố của (các) nhóm nào trong năm học – khóa → tập id nhóm (phiếu của cùng GV cùng ngày
  // dạy có thể đã công bố ở hai tổ, vd. bản cũ nhóm theo tổ ghi trên phiếu).
  const pins = new Map();
  const pinTo = (k, gid) => { const s = pins.get(k); if (!s) pins.set(k, new Set([gid])); else if (!s.has(gid)) s.add(gid); else return false; return true; };
  const claim = (r, gid) => { for (const k of keysOf(r)) pinTo(k, gid); };
  for (const [gid, p] of Object.entries(prev)) if (gid.startsWith('T|') && year(p) && Array.isArray(p.ids)) for (const k of p.ids) pinTo(k, gid);
  // Tổ (cùng cấp) đã công bố phiếu: theo id phiếu; phiếu đã sửa / gửi lại (id mới) → tổ có nhiều khóa ngày dạy của phiếu nhất;
  // hòa (cùng GV cùng ngày đã công bố ở hai tổ) → AMBIG: không chắc phiếu ở tổ nào → không tính vào tổ nào. '' = chưa công bố.
  const AMBIG = '?';
  const pinOf = (r, cap) => {
    const pre = `T|${cap}|`;
    const inCap = k => [...(pins.get(k) || [])].filter(gid => gid.startsWith(pre));
    const own = inCap(r.id);
    if (own.length === 1) return own[0];
    const score = new Map();
    for (const k of own.length ? keysOf(r) : dayKeysOf(r)) for (const gid of inCap(k)) score.set(gid, (score.get(gid) || 0) + 1);
    let best = '', top = 0, tie = false;
    for (const [gid, n] of score) if (n > top) { best = gid; top = n; tie = false; } else if (n === top) tie = true;
    return tie ? AMBIG : best;
  };
  // Mọi phiếu (mỗi phiếu một lần): nhóm tổ hiện tại (theo DS) – phiếu không thuộc nhóm tổ nào (tổ trống / “Khác”) vẫn được xét
  // để phiếu đã công bố ở lại tổ cũ.
  const tGroups = groups.filter(g => g.to);
  const all = [], seen = new Set();
  const take = (r, g, home) => { if (!seen.has(r.id)) { seen.add(r.id); all.push({ r, g, home }); } };
  for (const g of tGroups) for (const r of g.records) take(r, g, g.id);
  for (const g of groups) if (!g.to) for (const r of g.records) take(r, g, '');
  // Bản cũ (trạng thái chưa có ids – nhóm tổ theo tổ GHI TRÊN PHIẾU; “BGH THCS”, “BGH liên cấp”… là tổ “BGH”): phiếu có điểm, gửi
  // HOẶC dạy trước mốc đã công bố (phiếu gửi lại sau mốc – dấu thời gian mới – của tiết đã công bố; thừa còn hơn sót).
  const before = (r, at) => r.ts < at || r.day < at.slice(0, 10);
  const legacyIds = (cap, ft) => {
    const own = benchGroupId(cap, ft), pre = `T|${cap}|`;
    if (ft !== TO_BGH) return [own];
    return [own, ...Object.keys(prev).filter(id => id.startsWith(pre) && /^bgh\b/.test(fold(id.slice(pre.length)))).sort()];
  };
  for (const { r, g } of all) {
    const ft = r.tgf !== undefined ? r.tgf : r.tg;
    if (!g.cap || !ft || ft === TO_OTHER || pins.has(r.id) || !scored(r) || !inYear(r)) continue;
    const lid = legacyIds(g.cap, ft).find(id => { const lp = prev[id]; return year(lp) && !lp.ids && lp.b && !lp.b.suppressed && before(r, lp.at); });
    if (lid) claim(r, lid);
  }
  // Phiếu nhận ra là của một tổ (bản sửa / gửi lại có id mới, phiếu đã sửa ngày dạy…) → ghi mọi khóa hiện tại của nó vào tổ đó,
  // để lần sửa sau (đổi khóa khác) vẫn nhận ra. Lặp đến khi không đổi, theo thứ tự id (không phụ thuộc thứ tự phiếu).
  const pinIn = ({ r, g }) => pinOf(r, g.cap);
  const byRid = [...all].sort((a, b) => (a.r.id < b.r.id ? -1 : a.r.id > b.r.id ? 1 : 0));
  for (let more = true; more; ) {
    more = false;
    for (const x of byRid) { const pg = pinIn(x); if (pg && pg !== AMBIG) for (const k of keysOf(x.r)) if (pinTo(k, pg)) more = true; }
  }
  // Nhóm để tính: phiếu đã công bố ở tổ nào thì tính ở tổ đó; phiếu khác theo tổ hiện tại.
  const calc = [], byId = new Map(), movedOut = new Set(), viaPin = new Set();
  for (const g of groups) { const x = g.to ? { ...g, records: [] } : g; calc.push(x); byId.set(g.id, x); }
  for (const x0 of all) {
    const { r, g, home } = x0, pg = pinIn(x0);
    if (pg === AMBIG) { if (home) movedOut.add(home); continue; }
    const gid = pg || home;
    if (!gid) continue;
    let x = byId.get(gid);
    if (!x) { x = { id: gid, cap: g.cap, to: gid.slice(`T|${g.cap}|`.length), records: [], crit: g.crit }; calc.push(x); byId.set(gid, x); }
    x.records.push(r);
    if (pg) viaPin.add(r);
    if (home && gid !== home) movedOut.add(home);
  }
  for (const g of calc) {
    const nc = g.crit.length;
    const closed = g.records.filter(r => r.ts < cutoff.at && inYear(r));
    const p = prev[g.id];
    // Nhóm cấp: khóa các phiếu đã công bố (bản cũ chưa có ids: phiếu có điểm gửi hoặc dạy trước mốc công bố), thêm mọi khóa hiện
    // tại của phiếu nhận ra theo một khóa trong đó (bản sửa / gửi lại, phiếu đã sửa ngày dạy) – như nhóm tổ.
    const known = g.to ? null : new Set(!year(p) ? [] : Array.isArray(p.ids) ? p.ids : shown(p, nc) ? g.records.filter(r => before(r, p.at) && inYear(r) && scored(r)).flatMap(keysOf) : []);
    for (let more = !!known?.size; more; ) {
      more = false;
      for (const r of g.records) { const ks = keysOf(r); if (ks.some(k => known.has(k)) && ks.some(k => !known.has(k))) { for (const k of ks) known.add(k); more = true; } }
    }
    // phiếu mới (đã chốt, có điểm) gửi từ lần công bố trước, không phải bản sửa / gửi lại của phiếu đã công bố ở nhóm này (nhóm tổ:
    // đi theo khóa đã công bố – viaPin)
    const isNew = r => r.ts >= p.at && scored(r) && (g.to ? !viaPin.has(r) : !keysOf(r).some(k => known.has(k)));
    let rec;
    if (shown(p, nc) && (p.at === cutoff.at || !enough(closed.filter(isNew)))) rec = p;
    else {
      const b = coarseBench(benchmark(closed, g.crit, rules.minTeachers), rules);
      rec = { at: cutoff.at, sy: cutoff.sy, nc, lv: LEVELS_SIG, b };
      if (g.to && !b.suppressed) for (const r of closed) if (scored(r)) claim(r, g.id);
    }
    if (!g.to) {
      const { ids, ...x } = rec; // eslint-disable-line no-unused-vars
      const add = rec !== p && !rec.b.suppressed ? closed.filter(scored).flatMap(keysOf) : [];
      const all2 = [...new Set([...known, ...add])].sort();
      rec = all2.length ? { ...x, ids: all2 } : x;
    }
    state[g.id] = rec;
    bench[g.id] = { ...rec.b, asOf: rec.at === ALL_TIME.at ? '' : rec.at.slice(0, 10), sy: rec.sy || null, ...(movedOut.has(g.id) ? { moved: true } : {}) };
  }
  // ids của nhóm tổ: khóa mọi phiếu nhóm đã công bố trong năm học (cả các lần trước, cả phiếu suy ra từ bản cũ).
  const idsOf = new Map();
  for (const [k, set] of pins) for (const gid of set) if (gid in state) push(idsOf, gid, k);
  for (const g of calc) {
    if (!g.to) continue;
    const { ids, ...rec } = state[g.id]; // eslint-disable-line no-unused-vars
    const mine = (idsOf.get(g.id) || []).sort();
    state[g.id] = mine.length ? { ...rec, ids: mine } : rec;
  }
  for (const [gid, p] of Object.entries(prev)) if (!(gid in state) && year(p)) state[gid] = p;
  return { bench, state };
}

/* ---------------- Danh sách nhân sự cho “độ phủ” ---------------- */
const staffKey = r => `${r.ma || ''}|${fold(r.name)}`;
// Dòng nhân sự thuộc cấp: ô Cấp trống, đúng cấp, hoặc “Liên cấp” (dòng ghi cấp khác – vd. THPT trong Sheet THCS – không tính).
export const rowInCap = (r, cap) => !r.caps?.length || r.caps.includes(cap) || r.lienCap;
// Dòng thuộc Ban Giám Hiệu trong danh sách độ phủ: Tổ/Bộ phận BGH, hoặc Tổ/Bộ phận / chức danh BGH liên cấp (bghAll – Tổng hiệu
// trưởng, Ban lãnh đạo, “BGH liên cấp”…), kể cả khi Tổ/Bộ phận là một tổ chuyên môn.
const isBghRow = r => r.to === TO_BGH || !!r.bghAll;
// Dòng đại diện của mỗi người (mã + họ tên) đang làm việc ở cấp `cap`: ưu tiên dòng có email, rồi dòng sau.
function pickRows(rows, cap) {
  const pick = new Map();
  for (const r of rows || []) {
    if (!r.active || !rowInCap(r, cap)) continue;
    const k = staffKey(r);
    const cur = pick.get(k);
    if (!cur || r.email || !cur.email) pick.set(k, r);
  }
  return pick;
}
// Dòng đại diện của người không còn tính (đã nghỉ / chuyển cấp): ưu tiên dòng có email, rồi dòng sau.
const repRow = list => list.reduce((cur, r) => (!cur || r.email || !cur.email ? r : cur), null);
/**
 * Danh sách độ phủ cấp `cap` (levelStaff) CHỈ xếp nhân thân này vào Ban Giám Hiệu: mọi dòng đại diện (mỗi mã + họ tên một dòng)
 * là dòng BGH (isBghRow); người đã nghỉ / chuyển cấp – dòng đại diện của các dòng cũ (như bghOff). Phiếu của họ giữ tổ ghi trên
 * phiếu (applyStaffTos). Người vừa ở BGH vừa có dòng độ phủ ở một tổ (hai dòng DS khác mã / họ tên) → không: phiếu theo tổ của dòng
 * độ phủ đó, như mọi GV.
 * @param {Human|undefined} h
 */
export function bghListed(h, cap) {
  const rows = (h?.rows || []).filter(x => x.cap === cap && rowInCap(x.row, cap)).map(x => x.row);
  const reps = [...pickRows(rows, cap).values()];
  const list = reps.length ? reps : rows.length ? [repRow(rows)] : [];
  return list.length > 0 && list.every(isBghRow);
}

/**
 * @param {object[]} rows  parseStaffTable().rows của Sheet cấp `cap`
 * @param {string} cap
 * @param {(row)=>string} [groupOf]  tổ hiển thị (mặc định row.to)
 * @param {(row)=>string} [keyOf]    khóa nhân thân (k) – trùng với tp/op của phiếu
 * @param {(rows: object[], rep: object)=>string} [offGroupOf]  tổ thực tế của một người không còn tính (mặc định groupOf(rep))
 * @returns {{ staff: {name, group, role, k?}[], bgh: {name, role, k?}[], off: Record<string, number>, moved: Record<string, number>,
 *   bghOff: {name, role, k?, moved?}[] }}
 *   off: số giáo viên/nhân viên KHÔNG còn làm việc (đã nghỉ việc, nghỉ sinh…) theo tổ – không tính vào độ phủ;
 *   moved: số giáo viên/nhân viên đã CHUYỂN sang cấp khác (dòng ghi `out: 'moved'`) theo tổ – không tính vào độ phủ cấp này;
 *   bghOff: thành viên BGH không còn làm việc / đã chuyển cấp (moved: true) – không còn trong danh sách BGH (phiếu cũ vẫn giữ).
 */
export function levelStaff(rows, cap, groupOf = r => r.to, keyOf = () => '', offGroupOf = null) {
  const pick = pickRows(rows, cap);
  // Danh sách BGH: mỗi NGƯỜI một lần – theo khóa nhân thân k (dashboard ghép thành viên theo k: hai người trùng họ tên là hai thành
  // viên; một người có hai dòng BGH viết khác chỉ một thành viên – dòng đầu); không có k → theo họ tên.
  const bghId = (name, k) => (k ? '#' + k : 'n:' + fold(name));
  const staff = [], bgh = [], seenBgh = new Set();
  for (const r of pick.values()) {
    const k = keyOf(r) || '';
    if (isBghRow(r)) {
      const id = bghId(r.name, k);
      if (!seenBgh.has(id)) { seenBgh.add(id); bgh.push({ name: r.name, role: r.role, ...(k ? { k } : {}) }); }
    } else {
      staff.push({ name: r.name, group: groupOf(r) || r.to, role: r.role, ...(k ? { k } : {}) });
    }
  }
  // Người không còn tính (đã nghỉ / chuyển cấp): gom theo người (nhân thân nếu có, không thì mã + họ tên), mỗi người một lần;
  // bỏ người vẫn còn một dòng đang làm việc trong cấp này. Dòng đại diện chọn như trên (ưu tiên dòng có email) – lý do theo
  // dòng đại diện (`out`; bản lưu cũ không có `out` → đã nghỉ).
  const liveIds = new Set([...pick.values()].map(r => keyOf(r)).filter(Boolean));
  const gone = new Map();
  for (const r of rows || []) {
    if (r.active || !rowInCap(r, cap)) continue;
    const id = keyOf(r) || '';
    if (pick.has(staffKey(r)) || (id && liveIds.has(id))) continue;
    const k = id ? '#' + id : staffKey(r);
    if (!gone.has(k)) gone.set(k, []);
    gone.get(k).push(r);
  }
  const off = {}, moved = {}, bghOff = [], seenOffB = new Set();
  const bghNames = new Set([...pick.values()].filter(isBghRow).map(r => fold(r.name))); // họ tên thành viên BGH đang công tác
  for (const list of gone.values()) {
    const rep = repRow(list);
    const mv = rep.out === 'moved';
    if (isBghRow(rep)) {
      const k = keyOf(rep) || '', id = bghId(rep.name, k);
      // không có khóa nhân thân mà trùng họ tên với một thành viên BGH đang công tác (có hay không có khóa) → không đưa vào (dashboard ghép
      // người không có khóa theo họ tên, tránh gắn nhầm “đã nghỉ”); có khóa → ghép theo khóa, người đã nghỉ trùng họ tên vẫn là người khác
      if (!seenOffB.has(id) && !seenBgh.has(id) && (k || !bghNames.has(fold(rep.name)))) { seenOffB.add(id); bghOff.push({ name: rep.name, role: rep.role, ...(k ? { k } : {}), ...(mv ? { moved: true } : {}) }); }
    } else {
      const g = (offGroupOf && offGroupOf(list, rep)) || groupOf(rep) || rep.to || TO_OTHER;
      const m = mv ? moved : off;
      m[g] = (m[g] || 0) + 1;
    }
  }
  return { staff, bgh, off, moved, bghOff };
}

// Khóa của một người trong danh sách độ phủ ở obsDays: khóa nhân thân k; không có k → 'n' + hash53 của họ tên đã chuẩn hóa.
// Dashboard dùng đúng công thức này (obsKeyOfStaff ở index.html).
export const staffObsKey = s => s.k || 'n' + hash53(fold(s.name));

/**
 * Ngày đi dự giờ của từng người trong danh sách độ phủ `staff` (levelStaff().staff) – để dashboard liệt kê “Giáo viên chưa đi dự
 * giờ trong kỳ”, lọc theo kỳ ở trình duyệt.
 * Người được tính đã đi dự nhờ một phiếu: creditOf(phiếu) – recKeys.obd (xem creditOf trong applyStaffTos): người được ghi ở ô người
 * dự (phiếu GỬI HỘ tính cho người được ghi, không phải người gửi – như mọi nơi khác), so khớp họ tên như bộ ghép (giữ
 * dấu); không bao giờ là GV dạy của chính tiết đó. Chỉ tính theo khóa nhân thân k (mọi dòng DS Nhân sự đều có k – rowKey).
 * Mọi phiếu của cấp đều tính: tiết của mọi tổ, cả phiếu ghi người dự thuộc Ban Giám Hiệu.
 * Chỉ có NGÀY DẠY – không kèm tiết, điểm hay người được dự: phạm vi tổ nhận bản này cho thành viên của tổ, vì phiếu của phạm vi
 * tổ chỉ gồm các tiết của tổ (người chỉ dự tiết tổ khác sẽ bị coi là chưa đi dự nếu tính từ các phiếu đó).
 * @param {object[]} records  phiếu của cấp (bản ghi gọn: day 'YYYY-MM-DD')
 * @param {{name:string, k?:string}[]} staff
 * @param {(rec:object)=>string[]} [creditOf]  các nhân thân được tính đã đi dự nhờ phiếu (mặc định: op, trừ GV dạy tp)
 * @returns {Record<string, string[]>}  staffObsKey(người) → các ngày dạy 'YYYY-MM-DD' tăng dần, không trùng; người chưa đi dự
 *   lần nào không có khóa
 */
export function obsDaysOf(records, staff, creditOf = r => (r.op && r.op !== r.tp ? [r.op] : [])) {
  const byHid = new Map();
  for (const r of records || []) {
    const d = String(r.day ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    for (const hid of creditOf(r) || []) {
      if (!hid) continue;
      let set = byHid.get(hid);
      if (!set) byHid.set(hid, (set = new Set()));
      set.add(d);
    }
  }
  const out = {};
  for (const s of staff || []) {
    const days = s.k ? byHid.get(s.k) : null;
    if (days?.size) out[staffObsKey(s)] = [...days].sort();
  }
  return out;
}

/* ---------------- Dựng phạm vi ---------------- */
// Phạm vi cá nhân: chỉ giữ email/mã của CHÍNH người đó; bỏ khóa nhân thân (tp/op), tổ gốc (tgf/ogf) và mã người dự gốc (omf) trên
// phiếu – xem withKeys. Giữ onx; opn = họ tên theo DS của người được tính đi dự (nameOf(op, cấp của phiếu)) khi ô người dự không cho
// biết người đó (onx) hoặc không ghi ĐÚNG Y họ tên đó (gõ sai, ghi tắt – kể cả gõ không dấu, sai dấu thanh, khác hoa / thường) –
// dashboard hiển thị người được tính đi dự như ở phạm vi cấp/tổ.
export function personRecord(rec, rel, person, nameOf = () => '') {
  const { tp, op, tgf, ogf, omf, ...r } = rec; // eslint-disable-line no-unused-vars
  const opn = op ? nameOf(op, rec.cap) || '' : '';
  return {
    ...r,
    oe: rec.oe && rec.oe === person.email ? rec.oe : '',
    om: rec.om && person.mas.has(rec.om) ? rec.om : '',
    tm: rec.tm && person.mas.has(rec.tm) ? rec.tm : '',
    ...(opn && (rec.onx || clean(opn) !== clean(rec.on)) ? { opn } : {}),
    rel,
  };
}
const byTs = (a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Các nhóm cần số liệu đối sánh: mỗi cấp đang bật + mỗi tổ (GV dạy) của cấp đó.
 * @returns {{id, cap, to, records, crit}[]}
 */
export function benchGroups(levels, keyed = r => r) {
  const out = [];
  for (const cap of CAPS) {
    const L = levels[cap];
    if (!L?.enabled) continue;
    const recs = (L.records || []).map(keyed);
    out.push({ id: benchGroupId(cap), cap, to: '', records: recs, crit: L.crit || [] });
    for (const to of uniq(recs.map(r => r.tg)).filter(t => t && t !== TO_OTHER).sort()) {
      out.push({ id: benchGroupId(cap, to), cap, to, records: recs.filter(r => r.tg === to), crit: L.crit || [] });
    }
  }
  return out;
}

/**
 * Dựng toàn bộ phạm vi. Trả về [{ id, doc, chunks }] – doc chưa có syncedAtMs (máy chủ gán khi ghi), có hash nội dung.
 * @param {object} p
 * @param {Record<string, {cap, enabled, records, crit, staffRows, sheetUrl?}>} p.levels
 * @param {object[]} p.people   resolveAccess().people (có matches, tos)
 * @param {{cap:string, to:string}[]} p.tos  các tổ cần phạm vi T_ (tổ trưởng ở cấp đang bật)
 * @param {Map<object,{tp,op}>} [p.recKeys]  khóa nhân thân của từng phiếu (resolveAccess().recKeys)
 * @param {(row)=>string} [p.rowKey]          khóa nhân thân của một dòng DS Nhân sự (resolveAccess().rowKey)
 * @param {(row, cap:string)=>string} [p.rowTo]  tổ (trong cấp `cap`) của người có dòng DS này – resolveAccess().rowTo, CÙNG nguồn
 *   (toOf/effectiveTo) với tổ trên phiếu đã ghép (applyStaffTos): người có đúng một tổ trong DS → độ phủ, số “đã nghỉ / chuyển
 *   cấp” theo tổ và các tiết của họ cùng tổ đó. Tiết vẫn có thể ở tổ khác dòng độ phủ khi: phiếu chưa ghép được người; người có
 *   nhiều tổ trong DS (phiếu ghi một trong các tổ đó giữ nguyên); người không có tổ/bộ phận trong DS (phiếu giữ tổ ghi trên
 *   phiếu, độ phủ theo tổ ghi nhiều nhất). Thiếu / '' → tổ của người (p.tos), rồi tổ ghi ở dòng
 * @param {Record<string, object>} [p.bench]  số liệu đối sánh đã công bố (publishBenchmarks().bench); thiếu → tính trên mọi phiếu
 */
export function buildScopes({ levels, people = [], tos = [], recKeys = null, rowKey = () => '', rowTo = null, bench = null }) {
  const out = [];
  const enabled = CAPS.filter(c => levels[c]?.enabled);
  const keyed = r => withKeys(r, recKeys?.get(r));
  const B = bench || publishBenchmarks({ groups: benchGroups(levels, keyed) }).bench;
  const benchOf = (cap, to = '') => B[benchGroupId(cap, to)] || { n: 0, teachers: 0, suppressed: true };
  const groupByRow = new Map(); // cap → Map(staffKey → tổ thực tế)
  for (const cap of enabled) groupByRow.set(cap, new Map());
  for (const p of people) {
    for (const cap of enabled) {
      for (const row of p.rowsByCap?.[cap] || []) groupByRow.get(cap).set(staffKey(row), p.tos?.[cap]?.[0] || row.to);
    }
  }
  // Tổ của người ĐÃ NGHỈ / CHUYỂN CẤP: rowTo (như lúc họ còn làm và như tiết họ được dự). Không có rowTo (gọi trực tiếp, vd. kiểm
  // thử) → có dòng email: effectiveTo theo phiếu và tổ của các dòng email; không email → tổ trong DS của dòng đại diện.
  const hidMatches = new Map(); // cap → Map(hid → [{rec, rel}])
  const matchesOfHid = cap => {
    let m = hidMatches.get(cap);
    if (m) return m;
    hidMatches.set(cap, m = new Map());
    const add = (hid, x) => { if (!m.has(hid)) m.set(hid, []); m.get(hid).push(x); };
    for (const rec of levels[cap]?.records || []) {
      const k = recKeys?.get(rec);
      if (!k) continue;
      const o = obsHid(k); // người đi dự (như personMatches)
      if (k.tp) add(k.tp, { rec, rel: k.tp === o ? 'to' : 't' });
      if (o && o !== k.tp) add(o, { rec, rel: 'o' });
    }
    return m;
  };
  const offTo = (cap, list, rep) => {
    const hid = rowKey(rep);
    if (!hid || !rep.email) return rep.to;
    return effectiveTo(matchesOfHid(cap).get(hid) || [], cap, [...new Set(list.filter(r => r.email).map(r => r.to))]);
  };
  const staffOf = {}, bghOf = {}, offOf = {}, movedOf = {}, keyedRecs = {}, obsOf = {};
  // Họ tên theo DS Nhân sự của từng nhân thân (k – khóa trùng tp/op của phiếu): nhãn người đi dự không có trong danh sách của phạm vi
  // (ident – người ở cấp khác, BGH liên cấp, người đã nghỉ / chuyển cấp) và opn ở phạm vi cá nhân. Theo cấp của phiếu: cách viết của
  // danh sách cấp đó (độ phủ, BGH, BGH đã nghỉ – listName, điền khi dựng phạm vi cấp) → dòng DS cấp đó → dòng DS cấp khác; dòng đang
  // làm việc trước. Một người (vd. liên cấp) ghi họ tên khác nhau ở hai Sheet → mỗi cấp hiển thị đúng cách viết của cấp đó.
  const anyName = new Map(), capName = new Map(CAPS.map(c => [c, new Map()])), listName = new Map();
  for (const live of [true, false]) for (const cap of CAPS) for (const row of levels[cap]?.staffRows || []) {
    const k = !!row.active === live && row.name ? rowKey(row) : '';
    if (!k) continue;
    if (!anyName.has(k)) anyName.set(k, row.name);
    if (!capName.get(cap).has(k)) capName.get(cap).set(k, row.name);
  }
  const dsName = (k, cap) => listName.get(cap)?.get(k) || capName.get(cap)?.get(k) || anyName.get(k) || '';
  // khóa → giá trị của mục ĐẦU TIÊN có khóa đó (bỏ mục không có khóa)
  const firstByK = (list, val) => { const m = new Map(); for (const x of list) if (x.k && !m.has(x.k)) m.set(x.k, val(x)); return m; };
  // Người đi dự (op) của các phiếu cấp `cap` không có trong `have` (danh sách của phạm vi) → {k, name, group?}: known (DS cấp – có
  // tổ) trước, không thì họ tên theo DS (tổ để trống – dashboard lấy tổ người dự trên phiếu, đã theo DS: applyStaffTos).
  const identOf = (recs, have, cap, known = new Map()) => [...new Set(recs.map(r => r.op).filter(k => k && !have.has(k)))].sort()
    .map(k => known.get(k) || (dsName(k, cap) ? { k, name: dsName(k, cap) } : null)).filter(Boolean);
  // Người được tính đã đi dự nhờ phiếu (obsDaysOf): recKeys.obd (applyStaffTos); recKeys chưa qua applyStaffTos → op (trừ GV dạy).
  const creditOf = r => { const k = recKeys?.get(r); return !k ? [] : Array.isArray(k.obd) ? k.obd : k.op && k.op !== k.tp ? [k.op] : []; };
  for (const cap of enabled) {
    const L = levels[cap];
    const map = groupByRow.get(cap);
    const { staff, bgh, off, moved, bghOff } = levelStaff(L.staffRows, cap, r => rowTo?.(r, cap) || map.get(staffKey(r)) || r.to, rowKey,
      (list, rep) => rowTo?.(rep, cap) || offTo(cap, list, rep));
    staffOf[cap] = staff; bghOf[cap] = bgh; offOf[cap] = off; movedOf[cap] = moved;
    keyedRecs[cap] = L.records.map(keyed);
    obsOf[cap] = obsDaysOf(L.records, staff, creditOf);
    // Một người có ≥ 2 dòng trong danh sách (vd. hai dòng DS ghi khác nhau) → dòng ĐẦU TIÊN, theo thứ tự dashboard tìm (identByK):
    // độ phủ → BGH → BGH đã nghỉ.
    listName.set(cap, firstByK([...staff, ...bgh, ...bghOff], x => x.name));
    // BGH đã nghỉ / chuyển cấp có trong bghOff (dashboard ghi họ tên theo bghOff) → không lặp lại ở ident
    const ident = identOf(keyedRecs[cap], new Set([...staff, ...bgh, ...bghOff].map(x => x.k).filter(Boolean)), cap);
    out.push(finalize(scopeIdLevel(cap), {
      kind: 'level', cap, label: CAP_INFO[cap].label, color: CAP_INFO[cap].color,
      crit: L.crit, staff, bgh, sheetUrl: L.sheetUrl || '',
      obsDays: obsOf[cap],                                         // ngày đi dự giờ của từng người trong danh sách độ phủ
      ...(Object.keys(off).length ? { staffOff: off } : {}),     // số GV/nhân viên đã nghỉ theo tổ (không tính vào độ phủ)
      ...(Object.keys(moved).length ? { staffMoved: moved } : {}), // số GV/nhân viên đã chuyển sang cấp khác theo tổ (không tính)
      ...(bghOff.length ? { bghOff } : {}),                        // thành viên BGH đã nghỉ / chuyển cấp (không còn trong danh sách BGH)
      ...(ident.length ? { ident } : {}),                          // họ tên theo DS của người đi dự ngoài danh sách cấp (cấp khác, đã nghỉ)
    }, keyedRecs[cap]));
  }
  const seenT = new Set();
  for (const { cap, to } of tos) {
    const id = scopeIdTo(cap, to);
    if (!levels[cap]?.enabled || seenT.has(id)) continue;
    seenT.add(id);
    const L = levels[cap];
    const recs = keyedRecs[cap].filter(r => r.tg === to);
    // thành viên tổ; bgh: 1 – người cũng trong danh sách BGH của cấp (thẻ “Ban Giám hiệu dự giờ” của phạm vi tổ – không có danh sách
    // BGH – vẫn coi là thành viên BGH)
    const bghK = new Set(bghOf[cap].map(b => b.k).filter(Boolean));
    const staff = staffOf[cap].filter(s => s.group === to).map(s => (bghK.has(s.k) ? { ...s, bgh: 1 } : s));
    // Người đi dự ở tổ khác / BGH / cấp khác / đã nghỉ đã dự tiết của tổ (op – người được tính đi dự, kể cả khi ô người dự ghi
    // “Không rõ” mà người được tính là người gửi phiếu): họ tên (+ tổ) theo DS – chỉ để gắn nhãn người đi dự (DS của phạm vi tổ chỉ
    // có thành viên tổ).
    const own = new Set(staff.map(s => s.k).filter(Boolean));
    // họ tên + tổ theo dòng độ phủ trước (như mọi giáo viên), BGH sau (group: Ban Giám Hiệu); bgh: 1 – người có dòng độ phủ ở một tổ mà
    // cũng trong danh sách BGH của cấp (như staff)
    const known = firstByK([...staffOf[cap].map(s => ({ k: s.k, name: s.name, group: s.group })), ...bghOf[cap].map(b => ({ k: b.k, name: b.name, group: TO_BGH }))],
      x => (x.group !== TO_BGH && bghK.has(x.k) ? { ...x, bgh: 1 } : x));
    const ident = identOf(recs, own, cap, known);
    out.push(finalize(id, {
      kind: 'to', cap, to, label: toLabel(cap, to), color: CAP_INFO[cap].color,
      crit: L.crit,
      staff,
      ...(ident.length ? { ident } : {}),
      // chỉ thành viên của tổ: ngày đi dự trên MỌI phiếu của cấp (recs chỉ gồm các tiết của tổ)
      obsDays: Object.fromEntries(staff.map(staffObsKey).filter(k => obsOf[cap][k]).map(k => [k, obsOf[cap][k]])),
      ...(offOf[cap]?.[to] ? { staffOff: { [to]: offOf[cap][to] } } : {}),
      ...(movedOf[cap]?.[to] ? { staffMoved: { [to]: movedOf[cap][to] } } : {}),
      benchmarks: { levels: { [cap]: benchOf(cap) }, tos: { [cap]: { [to]: benchOf(cap, to) } } },
    }, recs));
  }
  for (const p of people) {
    const recs = (p.matches || []).map(({ rec, rel }) => personRecord(keyed(rec), rel, p, dsName)).sort(byTs);
    const caps = enabled.filter(c => p.caps.has(c) || recs.some(r => r.cap === c));
    const crit = {}, levelsB = {}, tosB = {}, tosOf = {};
    for (const cap of caps) {
      crit[cap] = levels[cap].crit;
      levelsB[cap] = benchOf(cap);
      const myTos = (p.tos?.[cap] || []).filter(t => t && t !== TO_BGH && t !== TO_OTHER);
      tosOf[cap] = myTos;
      tosB[cap] = Object.fromEntries(myTos.map(t => [t, benchOf(cap, t)]));
    }
    out.push(finalize(scopeIdPerson(p.key), {
      kind: 'person', label: p.name || p.email, caps, tos: tosOf, crit,
      benchmarks: { levels: levelsB, tos: tosB },
    }, recs));
  }
  return out;
}

function finalize(id, fields, records) {
  const chunks = chunkRecords(records, CHUNK_OPTS);
  const doc = { ...fields, count: records.length, chunkIds: chunks.map(c => c.id) };
  doc.hash = hash53(JSON.stringify({ doc, chunks: chunks.map(c => c.hash) }));
  return { id, doc, chunks };
}
