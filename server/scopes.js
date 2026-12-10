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
import { CAPS, CAP_INFO, TO_BGH, TO_OTHER, fold, nameKey, hash53, slug, LEVELS, LEVELS_SIG, levelOf, chunkRecords, SCHOOL_YEAR_START_MONTH } from '../lib/shared.js';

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
   *  • Người dự: email người gửi phiếu (mạnh nhất) – cộng thêm người được nêu khi mã + họ tên người dự cùng chỉ một người;
   *    không khớp email → theo mã/họ tên người dự (resolve).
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
  // Nhân thân có họ tên bỏ dấu `f` (mọi cách viết có dấu).
  const folded = f => byFold.get(f) || [];
  return { byEmail, byMa, byName, folded, resolve, matchOne };
}

/**
 * Ghép từng phiếu với nhân thân người dạy / người dự, rồi chuyển cho các tài khoản được phép của nhân thân đó.
 * @param {Human[]} humans
 * @param {Record<string,{records:object[]}>} levels
 * @returns {{ byPerson: Map<string, {rec:object, rel:'t'|'o'|'to'}[]>, recKeys: Map<object,{tp:string, op:string, ops?:string[]}>, stats: object }}
 *   recKeys: tp/op – nhân thân GV dạy / người dự chính (người gửi phiếu nếu email khớp); ops – MỌI người dự đã ghép (chỉ có khi ≥ 2,
 *   vd. thư ký gửi hộ: người gửi + người được nêu ở ô người dự), ops[0] = op.
 */
export function matchRecords(humans, levels) {
  const { matchOne } = makeMatcher(humans);
  const byPerson = new Map();
  for (const h of humans) for (const p of h.persons) byPerson.set(p.key, []);
  const recKeys = new Map();
  const stats = {};
  for (const cap of CAPS) {
    const recs = levels[cap]?.records || [];
    const st = stats[cap] = { records: recs.length, taught: 0, observed: 0, both: 0, taughtHow: {}, unmatchedTeachers: {}, unmatchedObservers: {}, heldBack: 0 };
    for (const r of recs) {
      const { T, O } = matchOne(cap, r);
      st.taughtHow[T.how] = (st.taughtHow[T.how] || 0) + 1;
      recKeys.set(r, { tp: T.hs.length === 1 ? T.hs[0].hid : '', op: O.length ? O[0].hid : '', ...(O.length > 1 ? { ops: O.map(h => h.hid) } : {}) });
      const rel = new Map();
      for (const h of T.hs) for (const p of h.persons) rel.set(p.key, 't');
      for (const h of O) for (const p of h.persons) rel.set(p.key, rel.get(p.key) === 't' ? 'to' : 'o');
      if (T.hs.length) st.taught++; else st.unmatchedTeachers[r.tn] = (st.unmatchedTeachers[r.tn] || 0) + 1;
      if (O.length) st.observed++; else st.unmatchedObservers[r.on] = (st.unmatchedObservers[r.on] || 0) + 1;
      if (T.hs.length && O.length) st.both++;
      if ([...T.hs, ...O].some(h => !h.persons.length)) st.heldBack++; // ghép được người nhưng người đó không có tài khoản được phép
      for (const [key, rl] of rel) byPerson.get(key)?.push({ rec: r, rel: rl });
    }
  }
  return { byPerson, recKeys, stats };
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
 * Tổ ghi trên phiếu được đổi sang tổ của người đó trong DS khi ĐỦ cả ba điều kiện:
 *  • phiếu đã ghép được người ở ô đó – THEO ĐÚNG kết quả ghép (matchRecords): GV dạy = tp (kể cả ghép theo họ tên khi mã gõ
 *    sai – phiếu đó đã thuộc về người này ở phạm vi cá nhân và độ phủ, nên tổ cũng theo người này); người dự = người được nêu ở
 *    ô người dự mà bộ ghép đã ghép (mã + họ tên khi có email người gửi – phiếu GỬI HỘ, kể cả giữa hai người trùng họ tên; theo
 *    mã / họ tên khi email không khớp ai), không có thì người gửi phiếu (email) nếu ô người dự ghi chính họ (họ tên so khớp như bộ
 *    ghép – giữ dấu thanh; gõ không dấu trùng nhiều người → theo mã / người gửi; họ tên không khớp ai → chỉ khi là họ tên gõ sai
 *    của chính họ kèm mã của họ – xem writesSelf) hoặc để trống; ô họ tên ghi người khác mà không ghép được (vd. mã của người gửi
 *    + họ tên người khác, khách mời) / không xác định được → giữ;
 *  • người đó có tổ hợp lệ trong DS của cấp phiếu (không phải BGH / “Khác” / không có tên hoặc chỉ có dòng ghi cấp khác) và KHÔNG
 *    được danh sách độ phủ chỉ xếp vào Ban Giám Hiệu (bghListed – vd. chức danh “Phó Tổng hiệu trưởng” ở dòng Tổ Toán);
 *  • tổ ghi trên phiếu KHÔNG phải một trong các tổ đó → tổ của người đó (effectiveTo).
 * Người dự ghi “Ban Giám Hiệu” → giữ (lượt dự của BGH tính riêng).
 * Ghi vào recKeys: k.tg / k.og – CHỈ khi khác tổ ghi trên phiếu (phiếu gốc không bị sửa; dùng withKeys để lấy phiếu đã áp tổ);
 * k.obd – các nhân thân được tính “đã đi dự” nhờ phiếu, cho danh sách “GV chưa đi dự giờ” (obsDaysOf; xem creditOf bên dưới). Hai
 * trường này chỉ dùng ở máy chủ: withKeys chỉ chép tp/op/tg/og vào phiếu.
 * @param {Human[]} humans
 * @param {Map<object,{tp:string, op:string, ops?:string[], tg?:string, og?:string, obd?:string[]}>} recKeys  matchRecords().recKeys
 * @param {(row)=>boolean} [hasEmail]
 * @returns {{ count: Record<string, {tg:number, og:number}>, toOf: (hid:string, cap:string) => {own:string[], to:string, bgh:boolean} }}
 *   count: số phiếu đã đổi tổ GV dạy / tổ người dự, theo cấp;
 *   toOf: tổ của nhân thân trong cấp – own: tổ hợp lệ trong DS; to: effectiveTo (tổ trong DS; không có → tổ biểu mẫu ghi nhiều
 *   nhất; '' khi không có gì); bgh: danh sách độ phủ xếp người đó vào BGH (phiếu của họ giữ tổ ghi trên phiếu). Cùng một nguồn
 *   cho tổ trên phiếu, tổ trong độ phủ và tổ của phạm vi cá nhân.
 */
export function applyStaffTos(humans, recKeys, hasEmail = r => !!r.email) {
  const byHid = new Map(humans.map(h => [h.hid, h]));
  const { byName, folded, byMa } = makeMatcher(humans);
  // Ô người dự ghi chính người gửi phiếu h: họ tên của h (so khớp như bộ ghép – giữ dấu thanh: Thúy ≠ Thủy). Họ tên khớp NGƯỜI KHÁC →
  // không phải tự dự, kể cả khi mã là của h (thói quen gõ mã của mình khi gửi hộ) – không xác định được người dự. Họ tên gõ không dấu
  // trùng nhiều người: mã của một trong số họ → người đó; không thì h có phải một trong số họ không (họ tên đó chỉ của người khác →
  // không phải h, kể cả khi mã là của h). Họ tên không khớp ai trong DS: để trống / “không rõ” → h; gõ sai họ tên của CHÍNH h (cùng
  // tên gọi – từ cuối – hoặc khác ≤ 2 ký tự khi bỏ dấu) kèm mã của h → h; còn lại (khách mời, gõ sai họ tên người khác) → không.
  const likeSelf = (h, f) => [...h.folds].some(n => n.split(' ').pop() === f.split(' ').pop() || editDistance(n, f) <= 2);
  const writesSelf = (h, ma, name) => {
    const named = byName(name);
    if (named.length) return named.includes(h);
    const f = fold(name), same = folded(f);
    if (same.length) return ma && same.some(x => x.mas.has(ma)) ? h.mas.has(ma) : same.includes(h);
    return ma ? h.mas.has(ma) && (unknownName(f) || likeSelf(h, f)) : unknownName(f);
  };
  const opsOf = k => k.ops || (k.op ? [k.op] : []);
  const matches = new Map(); // hid → [{rec, rel}] – như phạm vi cá nhân: GV dạy 't' ('to' khi cũng là người dự), người dự 'o'
  for (const [rec, k] of recKeys) {
    const ops = opsOf(k);
    if (k.tp) push(matches, k.tp, { rec, rel: ops.includes(k.tp) ? 'to' : 't' });
    for (const o of ops) if (o !== k.tp) push(matches, o, { rec, rel: 'o' });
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
  // Nhân thân được ghi ở ô người dự (xem trên): người bộ ghép đã ghép theo ô người dự (không phải theo email người gửi) trước; không
  // có thì người gửi phiếu khi ô người dự ghi chính họ / để trống. Không xác định được → ''.
  const observerOf = (rec, k) => {
    const ops = opsOf(k).filter(hid => byHid.has(hid));
    const sender = hid => !!rec.oe && byHid.get(hid).emails.has(rec.oe);
    return ops.find(hid => !sender(hid)) || ops.find(hid => writesSelf(byHid.get(hid), rec.om, rec.on)) || '';
  };
  // Người được tính “đã đi dự” nhờ phiếu (k.obd – danh sách “GV chưa đi dự giờ”, obsDaysOf), kể cả phiếu ghi người dự thuộc BGH.
  // KHÔNG BAO GIỜ là GV dạy của chính tiết đó (tp):
  //  1) người đi dự như trên (observerOf): người được ghi ở ô người dự mà bộ ghép đã ghép (gửi hộ), người gửi ghi chính mình / để trống;
  //  Ô người dự ghi họ tên mà bộ ghép không nhận là người dự (gửi hộ không ghi mã / ghi mã của người gửi, hoặc ô đó trùng họ tên GV
  //  dạy – xem matchOne): so khớp họ tên NHƯ BỘ GHÉP (byName: giữ dấu – Thu ≠ Thư, Thúy ≠ Thùy; gõ không dấu chỉ khi họ tên đó chỉ có
  //  một cách viết; trùng họ tên → mọi người mang họ tên đó), trong DS cấp của phiếu:
  //  2) người mang họ tên đó (không phải GV dạy) có mã đúng bằng ô mã người dự → người đó (vd. hai người trùng họ tên: người dự và GV dạy);
  //  3) họ tên đó là của GV dạy đã ghép (điền nhầm ô; kể cả khi ô GV dạy viết khác) – hoặc không khớp ai mà giống hệt ô GV dạy → người
  //     dự bộ ghép đã chọn (theo email / mã người dự);
  //  4) còn lại → những người mang họ tên đó (không có ai: khách mời, họ tên không khớp ai → không ai);
  //  5) ô người dự để trống / “không rõ”, mã người dự không phải của người khác (trống, hoặc gõ sai – không của ai) → người gửi phiếu.
  const creditOf = (rec, k, obs) => {
    const ok = hid => !!hid && hid !== k.tp && byHid.has(hid);
    if (ok(obs)) return [obs];
    const ops = opsOf(k).filter(ok), f = fold(rec.on);
    if (!unknownName(f)) {
      const named = byName(rec.on).filter(h => byHid.has(h.hid) && (h.caps.has(rec.cap) || h.anyLevel));
      const others = named.filter(h => ok(h.hid)), viaMa = others.filter(h => !!rec.om && h.mas.has(rec.om));
      if (viaMa.length) return viaMa.map(h => h.hid);
      if (named.some(h => h.hid === k.tp) || (!named.length && f === fold(rec.tn))) return ops;
      return others.map(h => h.hid);
    }
    const s = ops.find(hid => !!rec.oe && byHid.get(hid).emails.has(rec.oe));
    return s && !(byMa.get(rec.om) || []).some(h => h.hid !== s) ? [s] : [];
  };
  const count = {};
  for (const [rec, k] of recKeys) {
    const c = (count[rec.cap] ||= { tg: 0, og: 0 });
    const tg = fix(k.tp, rec.cap, rec.tg);
    const obs = observerOf(rec, k);
    const og = rec.og === TO_BGH ? '' : fix(obs, rec.cap, rec.og);
    k.obd = creditOf(rec, k, obs);
    delete k.tg; delete k.og;
    if (tg) { k.tg = tg; c.tg++; }
    if (og) { k.og = og; c.og++; }
  }
  return { count, toOf: (hid, cap) => (hid ? toOf(hid, cap) : { own: [], to: '' }) };
}

// Phiếu kèm khóa nhân thân đã ghép (tp/op) và tổ theo DS Nhân sự (applyStaffTos). Tổ đã đổi → tổ ghi trên phiếu giữ ở tgf / ogf
// (để “phiếu được sửa” chỉ tính khi chính phiếu đổi, và để dùng lại phiếu đã lưu khi Sheet lỗi – xem formRecord). Không có khóa →
// phiếu gốc.
export const withKeys = (r, k) => (k ? { ...r, tp: k.tp, op: k.op, ...(k.tg ? { tg: k.tg, tgf: r.tg } : {}), ...(k.og ? { og: k.og, ogf: r.og } : {}) } : r);
// Ngược lại của withKeys: phiếu như trên biểu mẫu (bỏ khóa nhân thân, trả lại tổ ghi trên phiếu).
export function formRecord(r) {
  const { tp, op, tgf, ogf, ...x } = r; // eslint-disable-line no-unused-vars
  if (tgf !== undefined) x.tg = tgf;
  if (ogf !== undefined) x.og = ogf;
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
  const staff = [], bgh = [], seenBgh = new Set();
  for (const r of pick.values()) {
    const k = keyOf(r) || '';
    if (isBghRow(r)) {
      if (!seenBgh.has(fold(r.name))) { seenBgh.add(fold(r.name)); bgh.push({ name: r.name, role: r.role, ...(k ? { k } : {}) }); }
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
  for (const list of gone.values()) {
    const rep = repRow(list);
    const mv = rep.out === 'moved';
    if (isBghRow(rep)) {
      const f = fold(rep.name), k = keyOf(rep) || '';
      // trùng họ tên với thành viên BGH đang công tác → không đưa vào (dashboard ghép theo họ tên, tránh gắn nhầm “đã nghỉ”)
      if (!seenOffB.has(f) && !seenBgh.has(f)) { seenOffB.add(f); bghOff.push({ name: rep.name, role: rep.role, ...(k ? { k } : {}), ...(mv ? { moved: true } : {}) }); }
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
 * dự (phiếu GỬI HỘ tính cho người được ghi, không phải người gửi – như tổ người dự / “Lượt đi dự”), so khớp họ tên như bộ ghép (giữ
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
// Phạm vi cá nhân: chỉ giữ email/mã của CHÍNH người đó; bỏ khóa nhân thân (tp/op) và tổ gốc trên phiếu (tgf/ogf – xem withKeys).
export function personRecord(rec, rel, person) {
  const { tp, op, tgf, ogf, ...r } = rec; // eslint-disable-line no-unused-vars
  return {
    ...r,
    oe: rec.oe && rec.oe === person.email ? rec.oe : '',
    om: rec.om && person.mas.has(rec.om) ? rec.om : '',
    tm: rec.tm && person.mas.has(rec.tm) ? rec.tm : '',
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
      if (k.tp) add(k.tp, { rec, rel: k.tp === k.op ? 'to' : 't' });
      if (k.op && k.op !== k.tp) add(k.op, { rec, rel: 'o' });
    }
    return m;
  };
  const offTo = (cap, list, rep) => {
    const hid = rowKey(rep);
    if (!hid || !rep.email) return rep.to;
    return effectiveTo(matchesOfHid(cap).get(hid) || [], cap, [...new Set(list.filter(r => r.email).map(r => r.to))]);
  };
  const staffOf = {}, offOf = {}, movedOf = {}, keyedRecs = {}, obsOf = {};
  // Người được tính đã đi dự nhờ phiếu (obsDaysOf): recKeys.obd (applyStaffTos); recKeys chưa qua applyStaffTos → op (trừ GV dạy).
  const creditOf = r => { const k = recKeys?.get(r); return !k ? [] : Array.isArray(k.obd) ? k.obd : k.op && k.op !== k.tp ? [k.op] : []; };
  for (const cap of enabled) {
    const L = levels[cap];
    const map = groupByRow.get(cap);
    const { staff, bgh, off, moved, bghOff } = levelStaff(L.staffRows, cap, r => rowTo?.(r, cap) || map.get(staffKey(r)) || r.to, rowKey,
      (list, rep) => rowTo?.(rep, cap) || offTo(cap, list, rep));
    staffOf[cap] = staff; offOf[cap] = off; movedOf[cap] = moved;
    keyedRecs[cap] = L.records.map(keyed);
    obsOf[cap] = obsDaysOf(L.records, staff, creditOf);
    out.push(finalize(scopeIdLevel(cap), {
      kind: 'level', cap, label: CAP_INFO[cap].label, color: CAP_INFO[cap].color,
      crit: L.crit, staff, bgh, sheetUrl: L.sheetUrl || '',
      obsDays: obsOf[cap],                                         // ngày đi dự giờ của từng người trong danh sách độ phủ
      ...(Object.keys(off).length ? { staffOff: off } : {}),     // số GV/nhân viên đã nghỉ theo tổ (không tính vào độ phủ)
      ...(Object.keys(moved).length ? { staffMoved: moved } : {}), // số GV/nhân viên đã chuyển sang cấp khác theo tổ (không tính)
      ...(bghOff.length ? { bghOff } : {}),                        // thành viên BGH đã nghỉ / chuyển cấp (không còn trong danh sách BGH)
    }, keyedRecs[cap]));
  }
  const seenT = new Set();
  for (const { cap, to } of tos) {
    const id = scopeIdTo(cap, to);
    if (!levels[cap]?.enabled || seenT.has(id)) continue;
    seenT.add(id);
    const L = levels[cap];
    const recs = keyedRecs[cap].filter(r => r.tg === to);
    const staff = staffOf[cap].filter(s => s.group === to);
    out.push(finalize(id, {
      kind: 'to', cap, to, label: toLabel(cap, to), color: CAP_INFO[cap].color,
      crit: L.crit,
      staff,
      // chỉ thành viên của tổ: ngày đi dự trên MỌI phiếu của cấp (recs chỉ gồm các tiết của tổ)
      obsDays: Object.fromEntries(staff.map(staffObsKey).filter(k => obsOf[cap][k]).map(k => [k, obsOf[cap][k]])),
      ...(offOf[cap]?.[to] ? { staffOff: { [to]: offOf[cap][to] } } : {}),
      ...(movedOf[cap]?.[to] ? { staffMoved: { [to]: movedOf[cap][to] } } : {}),
      benchmarks: { levels: { [cap]: benchOf(cap) }, tos: { [cap]: { [to]: benchOf(cap, to) } } },
    }, recs));
  }
  for (const p of people) {
    const recs = (p.matches || []).map(({ rec, rel }) => personRecord(keyed(rec), rel, p)).sort(byTs);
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
