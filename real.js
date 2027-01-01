/* ============================================================================
   GYMK Coach — real backend layer (Supabase)
   Master (Eslam) approves every coach account and every extra coach
   device. New coaches sign up with a one-time master invite code plus
   username+password; their real email is stored for confirmation/contact/
   recovery only and no email is sent, so email rate limits cannot block
   signup. Coach login is username+password, with the existing master/
   existing-coach email magic link and email+password as fallback. A new
   coach stays pending (no coach data) until master approval, with one
   approved device by default. Master may also work as a coach.
   Trainee login: username+password ONLY, no trainee magic link. Coach either
   issues username + temporary password (forced change first login) or sends
   a one-time GYMT invite code; trainee then chooses own username+password
   and is linked automatically to the inviting coach. Internally a username maps to
   username@trainee.gymkcoach.local for signInWithPassword — that internal
   email is never shown in the UI. Each browser keeps a persistent device
   UUID (localStorage gymk_device_id) sent as the x-device-id header; a
   trainee's data loads only from a coach-approved device. WhatsApp is
   profile contact data for wa.me buttons only — never a login credential.
   ============================================================================ */
(function(){
'use strict';
const cfg = window.GYMK_CONFIG || {};
const configured = !!(cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY &&
  cfg.SUPABASE_URL.indexOf('PASTE_') !== 0 && cfg.SUPABASE_ANON_KEY.indexOf('PASTE_') !== 0);
const REAL = {
  configured, sb:null, user:null, profile:null, coach:null,
  inviteToken: parseInviteToken(), needsProfile:false, needsInvite:false,
  authRole: null, authMode:'magic', traineeAuthMode:'login', authDraft:{}, passwordMsg:'', passwordError:'',
  mfaFactorId:null, mfaQr:'', mfaSecret:'', mfaMsg:'', mfaError:'', mfaVerified:false,
  passkeys:null, passkeyMsg:'', passkeyError:'', passkeyBusy:false, passkeySupported:null,
  biometricUnlockedFor:null, recoveryCodes:[], recoveryMsg:'', showFallback:false,
  busy:false, loadingFor:null, inviteConflict:false,
  programmeIdByTrainee:{}, versionByTrainee:{}, persistTimers:{}, customSignedUrls:{}, customDraft:null,
  deviceId: getDeviceId(), deviceLabel: deviceLabel(), deviceStatus:null,
  gate:null, gateMsg:'', passwordChangedPendingComplete:false,
  devicesByTrainee:{}, pendingDevices:[], devicesError:'',
  credDraft:{}, credSuccess:null, credError:'', adminBusy:'', adminError:'',
  resetFor:null, resetDraft:{},
  masterCoaches:[], masterError:'', masterResetFor:null, masterResetDraft:{},
  masterLimitDraft:{}, masterCredSuccess:null,
  masterInviteDraft:{name:'', whatsapp:''}, masterInviteError:'',
  masterInviteCode:null, masterInviteBusy:false,
  traineeInviteDraft:{name:'', whatsapp:''}, traineeInviteError:'',
  traineeInviteCode:null, traineeInviteBusy:false,
  dashboardSearch:'', dashboardData:{logs:[],checkins:[],programmes:[],nutrition:[],links:[]},
  subscriptions:[], subscriptionsReady:false, subscriptionsError:'',
  masterSubSummary:[], subDrafts:{}, subOpenFor:null, subBusy:'', lockInfo:null,
  workoutAiDecisions:[], workoutAiDrafts:{}, workoutAiBusy:'', workoutAiError:''
};
REAL.authRole = REAL.inviteToken ? 'trainee' : 'coach';

/* ---------- in-page confirmation modal ---------- */
/* Native browser dialogs are intentionally not used: this Arabic RTL modal
   works the same on phones and in embedded/automated browsers. Identical
   pending requests share one promise, so a double tap cannot run an action
   twice. Distinct requests queue and are shown one at a time. */
const confirmQueue = [];
const confirmPendingByKey = new Map();
let confirmModalOpen = false;
let confirmModalSeq = 0;
function askConfirm(message, options){
  const opts = options || {};
  const text = String(message || '');
  const confirmLabel = String(opts.confirmLabel || 'تأكيد');
  const cancelLabel = String(opts.cancelLabel || 'إلغاء');
  const danger = !!opts.danger;
  const key = [text, confirmLabel, cancelLabel, danger ? 'danger' : 'normal'].join('\u0000');
  if(confirmPendingByKey.has(key)) return confirmPendingByKey.get(key);
  const promise = new Promise(resolve => {
    confirmQueue.push({message:text, title:String(opts.title || 'تأكد قبل ما تكمل'),
      confirmLabel, cancelLabel, danger, resolve});
    showNextConfirmModal();
  });
  confirmPendingByKey.set(key, promise);
  promise.then(() => {
    if(confirmPendingByKey.get(key) === promise) confirmPendingByKey.delete(key);
  });
  return promise;
}
function showNextConfirmModal(){
  if(confirmModalOpen || !confirmQueue.length) return;
  confirmModalOpen = true;
  const req = confirmQueue.shift();
  const seq = ++confirmModalSeq;
  const previousFocus = document.activeElement;
  const previousOverflow = document.body.style.overflow;

  const backdrop = document.createElement('div');
  backdrop.className = 'gymkConfirmBackdrop';
  const dialog = document.createElement('section');
  dialog.className = 'gymkConfirmDialog' + (req.danger ? ' danger' : '');
  dialog.setAttribute('role', 'alertdialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'gymkConfirmTitle-' + seq);
  dialog.setAttribute('aria-describedby', 'gymkConfirmMessage-' + seq);
  dialog.setAttribute('dir', 'rtl');
  dialog.setAttribute('lang', 'ar');

  const icon = document.createElement('div');
  icon.className = 'gymkConfirmIcon';
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = '!';
  const title = document.createElement('h2');
  title.className = 'gymkConfirmTitle';
  title.id = 'gymkConfirmTitle-' + seq;
  title.textContent = req.title;
  const message = document.createElement('p');
  message.className = 'gymkConfirmMessage';
  message.id = 'gymkConfirmMessage-' + seq;
  message.textContent = req.message;

  const actions = document.createElement('div');
  actions.className = 'gymkConfirmActions';
  const confirmBtn = document.createElement('button');
  confirmBtn.type = 'button';
  confirmBtn.className = 'btn ' + (req.danger ? 'dangerAction' : 'pri');
  confirmBtn.textContent = req.confirmLabel;
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn ghost';
  cancelBtn.textContent = req.cancelLabel;
  actions.appendChild(confirmBtn);
  actions.appendChild(cancelBtn);
  dialog.appendChild(icon);
  dialog.appendChild(title);
  dialog.appendChild(message);
  dialog.appendChild(actions);
  backdrop.appendChild(dialog);

  let settled = false;
  function finish(value){
    if(settled) return;
    settled = true;
    confirmBtn.disabled = true;
    cancelBtn.disabled = true;
    document.removeEventListener('keydown', onKeyDown, true);
    backdrop.remove();
    document.body.classList.remove('gymkConfirmOpen');
    document.body.style.overflow = previousOverflow;
    confirmModalOpen = false;
    if(previousFocus && document.body.contains(previousFocus) &&
       typeof previousFocus.focus === 'function'){
      try{ previousFocus.focus({preventScroll:true}); }catch(e){ previousFocus.focus(); }
    }
    req.resolve(!!value);
    showNextConfirmModal();
  }
  function onKeyDown(event){
    if(event.key === 'Escape'){
      event.preventDefault();
      event.stopPropagation();
      finish(false);
      return;
    }
    if(event.key !== 'Tab') return;
    const focusable = [confirmBtn, cancelBtn].filter(btn => !btn.disabled);
    if(!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if(event.shiftKey && document.activeElement === first){
      event.preventDefault(); last.focus();
    }else if(!event.shiftKey && document.activeElement === last){
      event.preventDefault(); first.focus();
    }else if(focusable.indexOf(document.activeElement) < 0){
      event.preventDefault(); (req.danger ? cancelBtn : confirmBtn).focus();
    }
  }
  confirmBtn.addEventListener('click', () => finish(true));
  cancelBtn.addEventListener('click', () => finish(false));
  backdrop.addEventListener('pointerdown', event => {
    if(event.target === backdrop) finish(false);
  });
  document.addEventListener('keydown', onKeyDown, true);
  document.body.classList.add('gymkConfirmOpen');
  document.body.style.overflow = 'hidden';
  document.body.appendChild(backdrop);
  const initialFocus = req.danger ? cancelBtn : confirmBtn;
  if(typeof requestAnimationFrame === 'function') requestAnimationFrame(() => initialFocus.focus());
  else setTimeout(() => initialFocus.focus(), 0);
}
/* ---------- end in-page confirmation modal ---------- */

/* ---------- device identity (persistent per browser) ---------- */
function newUuid(){
  try{ if(window.crypto && crypto.randomUUID) return crypto.randomUUID(); }catch(e){}
  const b = new Uint8Array(16);
  try{ crypto.getRandomValues(b); }
  catch(e){ for(let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256); }
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return h.slice(0,8) + '-' + h.slice(8,12) + '-' + h.slice(12,16) + '-' + h.slice(16,20) + '-' + h.slice(20);
}
function getDeviceId(){
  let id = null;
  try{ id = localStorage.getItem('gymk_device_id'); }catch(e){}
  if(!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)){
    id = newUuid();
    try{ localStorage.setItem('gymk_device_id', id); }catch(e){}
  }
  return id;
}
function deviceLabel(){
  const ua = String(navigator.userAgent || '');
  let os = '';
  if(/android/i.test(ua)) os = 'Android';
  else if(/iphone/i.test(ua)) os = 'iPhone';
  else if(/ipad/i.test(ua)) os = 'iPad';
  else if(/windows/i.test(ua)) os = 'Windows';
  else if(/macintosh|mac os/i.test(ua)) os = 'Mac';
  else if(/linux/i.test(ua)) os = 'Linux';
  let br = '';
  if(/samsungbrowser/i.test(ua)) br = 'Samsung Internet';
  else if(/edg\//i.test(ua)) br = 'Edge';
  else if(/firefox/i.test(ua)) br = 'Firefox';
  else if(/chrome|crios/i.test(ua)) br = 'Chrome';
  else if(/safari/i.test(ua)) br = 'Safari';
  const kind = /ipad/i.test(ua) ? 'تابلت'
    : /android|iphone|mobile/i.test(ua) ? 'موبايل'
    : /windows|macintosh|mac os|linux/i.test(ua) ? 'لاب/كمبيوتر' : 'جهاز';
  const label = [kind, [os, br].filter(Boolean).join(' — ')].filter(Boolean).join(' — ');
  return label || String(navigator.platform || 'جهاز').slice(0, 40);
}
/* ---------- trainee username ---------- */
function normalizeUsername(raw){ return String(raw || '').trim().toLowerCase(); }
function usernameError(raw){
  const u = normalizeUsername(raw);
  if(!u) return 'اكتب اسم المستخدم الأول.';
  if(u.length < 3 || u.length > 32 || !/^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$/.test(u))
    return 'اسم المستخدم لازم يبقى من 3 لـ 32 حرف، وحروف إنجليزي صغيرة وأرقام و . أو _ أو - بس، من غير مسافات.';
  return '';
}
function internalEmail(username){ return normalizeUsername(username) + '@trainee.gymkcoach.local'; }
function isInternalEmail(email){ return /@(trainee|coach)\.gymkcoach\.local$/i.test(String(email || '')); }
/* ---------- coach invite code + username login ---------- */
function normalizeCoachInviteCode(raw){
  return String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
}
function coachInviteCodeError(raw){
  const code = normalizeCoachInviteCode(raw);
  if(!code) return 'اكتب كود الدعوة اللي الماستر بعته لك الأول.';
  if(!/^GYMK-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/.test(code))
    return 'كود الدعوة مش بصيغة صح — انسخه زي ما وصلك بالظبط: GYMK-XXXX-XXXX-XXXX.';
  return '';
}
function normalizeTraineeInviteCode(raw){
  // Accept the code alone, or a pasted WhatsApp message containing it.
  const text = String(raw || '').toUpperCase();
  const m = text.match(/GYMT-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}/);
  return m ? m[0] : text.trim().replace(/\s+/g, '');
}
function traineeInviteCodeError(raw){
  const code = normalizeTraineeInviteCode(raw);
  if(!code) return 'اكتب كود الدعوة اللي مدربك بعته لك الأول.';
  if(!/^GYMT-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/.test(code))
    return 'كود الدعوة مش بصيغة صح — انسخه زي ما وصلك بالظبط: GYMT-XXXX-XXXX-XXXX.';
  return '';
}
function coachLoginIdentifier(raw){
  const v = String(raw || '').trim();
  if(v.indexOf('@') >= 0) return {kind:'email', value:v.toLowerCase()};
  return {kind:'username', value:normalizeUsername(v)};
}
/* ---------- temporary password + strength ---------- */
function generateTempPassword(){
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789', '!@#$%*?-_'];
  const all = sets.join('');
  const rnd = n => {
    const b = new Uint32Array(1);
    try{ crypto.getRandomValues(b); return b[0] % n; }
    catch(e){ return Math.floor(Math.random() * n); }
  };
  const chars = sets.map(set => set[rnd(set.length)]);
  while(chars.length < 14) chars.push(all[rnd(all.length)]);
  for(let i = chars.length - 1; i > 0; i--){ const j = rnd(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('');
}
function passwordStrength(pw){
  const v = String(pw || '');
  let score = 0;
  if(v.length >= 8) score++;
  if(v.length >= 12) score++;
  if(/[a-z]/.test(v) && /[A-Z]/.test(v)) score++;
  if(/[0-9]/.test(v)) score++;
  if(/[^A-Za-z0-9]/.test(v)) score++;
  const label = !v ? '' : score <= 2 ? 'ضعيفة' : score <= 3 ? 'متوسطة' : 'قوية';
  return {score, pct: Math.min(100, score * 20), label};
}
function deviceGateState(status){
  const st = String(status || '').toLowerCase();
  if(st === 'approved') return 'approved';
  if(st === 'pending') return 'pending';
  if(st === 'rejected') return 'rejected';
  if(st === 'revoked') return 'revoked';
  return 'unknown';
}
function isMasterProfile(profile){ return !!(profile && profile.role === 'master'); }
function isCoachLikeProfile(profile){ return !!(profile && (profile.role === 'coach' || profile.role === 'master')); }
function roleLabelAr(role){ return role === 'master' ? 'ماستر' : role === 'coach' ? 'مدرب' : 'متدرب'; }
function coachGateState(profile, gate){
  if(!profile) return 'deviceError';
  if(profile.access_disabled || profile.coach_status === 'disabled')
    return profile.role === 'coach' ? 'coachDisabled' : 'disabled';
  if(profile.role === 'coach' && profile.coach_status === 'pending') return 'coachPending';
  if(profile.role === 'coach' && profile.coach_status === 'rejected') return 'coachRejected';
  if(profile.must_change_password) return 'mustChange';
  const g = String(gate || '').toLowerCase();
  if(g === 'approved') return 'approved';
  if(profile.role === 'coach' && g === 'pending') return 'coachDevicePending';
  if(profile.role === 'coach' && g === 'rejected') return 'coachDeviceRejected';
  if(profile.role === 'coach' && g === 'revoked') return 'coachDeviceRevoked';
  return deviceGateState(g);
}
function masterPendingCounts(coaches){
  const list = Array.isArray(coaches) ? coaches : [];
  return {
    pendingCoaches: list.filter(c => c.role === 'coach' && c.coach_status === 'pending').length,
    pendingDevices: list.reduce((n,c) => n + ((c.devices || []).filter(d => d.status === 'pending').length), 0),
    coaches: list.filter(c => c.role === 'coach').length
  };
}
/* ---------- subscriptions: pure date/state helpers ---------- */
function subDateKey(value){
  if(!value) return '';
  if(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  const d = value instanceof Date ? value : new Date(value);
  if(isNaN(d.getTime())) return '';
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}
function subParseDate(value){
  const key = subDateKey(value);
  if(!key) return null;
  const p = key.split('-').map(Number);
  const d = new Date(p[0], p[1] - 1, p[2], 12, 0, 0, 0);
  return subDateKey(d) === key ? d : null;
}
function subAddDays(value, days){
  const d = subParseDate(value);
  if(!d || !isFinite(Number(days))) return '';
  d.setDate(d.getDate() + Math.trunc(Number(days)));
  return subDateKey(d);
}
function subDiffDays(from, to){
  const a = subParseDate(from), b = subParseDate(to);
  if(!a || !b) return null;
  return Math.round((b - a) / 864e5);
}
function subPeriod(startsOn, durationDays){
  const start = subDateKey(startsOn);
  const days = Math.trunc(Number(durationDays));
  if(!subParseDate(start) || !isFinite(days) || days < 1 || days > 3650) return null;
  return {starts_on:start, ends_on:subAddDays(start, days - 1), duration_days:days};
}
function subInfo(sub, now){
  if(!sub) return {state:'none', label:'لسه مفيش اشتراك محدد', remaining:null,
    elapsed:null, total:null, progress:0, startsOn:'', endsOn:'', urgent:false, soon:false};
  const today = subDateKey(now || new Date());
  const startsOn = subDateKey(sub.starts_on), endsOn = subDateKey(sub.ends_on);
  const total = Number(sub.duration_days) || ((subDiffDays(startsOn, endsOn) || 0) + 1);
  if(sub.status === 'closed'){
    return {state:'expired', label:'الاشتراك منتهي', remaining:0,
      elapsed:total, total, progress:100, startsOn, endsOn,
      expiredDays:Math.max(1, Math.abs((subDiffDays(today, endsOn) || 0) + 1)),
      urgent:true, soon:false};
  }
  if(sub.status === 'paused'){
    const pausedAt = subDateKey(sub.paused_at) || today;
    const remaining = Math.max(0, (subDiffDays(pausedAt, endsOn) || 0) + 1);
    return {state:'paused', label:'موقوف مؤقتًا', remaining, elapsed:Math.max(0, total - remaining),
      total, progress:total ? Math.min(100, Math.round(100 * (total - remaining) / total)) : 0,
      startsOn, endsOn, urgent:false, soon:false};
  }
  const untilStart = subDiffDays(today, startsOn);
  const remaining = (subDiffDays(today, endsOn) || 0) + 1;
  if(untilStart > 0) return {state:'upcoming', label:'لسه هيبدأ', remaining:total,
    elapsed:0, total, progress:0, startsOn, endsOn, untilStart, urgent:false, soon:untilStart <= 7};
  if(remaining <= 0) return {state:'expired', label:'الاشتراك منتهي', remaining:0,
    elapsed:total, total, progress:100, startsOn, endsOn,
    expiredDays:Math.abs(remaining) + 1, urgent:true, soon:false};
  const soon = remaining <= 7;
  return {state:soon ? 'expiring' : 'active',
    label:soon ? 'قرب ينتهي' : 'اشتراك نشط', remaining,
    elapsed:Math.max(0, total - remaining), total,
    progress:total ? Math.min(100, Math.round(100 * (total - remaining) / total)) : 0,
    startsOn, endsOn, urgent:remaining <= 3, soon};
}
function subRenewal(sub, addDays, mode, now){
  const days = Math.trunc(Number(addDays));
  if(!isFinite(days) || days < 1 || days > 3650) return null;
  const today = subDateKey(now || new Date());
  if(mode === 'today' || !sub) return subPeriod(today, days);
  const info = subInfo(sub, now);
  if(info.state === 'paused'){
    const ends = subAddDays(sub.ends_on, days);
    return {starts_on:subDateKey(sub.starts_on), ends_on:ends,
      duration_days:(subDiffDays(sub.starts_on, ends) || 0) + 1, status:'paused',
      paused_at:subDateKey(sub.paused_at)};
  }
  if(info.state === 'expired') return subPeriod(today, days);
  const ends = subAddDays(sub.ends_on, days);
  return {starts_on:subDateKey(sub.starts_on), ends_on:ends,
    duration_days:(subDiffDays(sub.starts_on, ends) || 0) + 1, status:'active', paused_at:null};
}
function subPausePeriod(sub, now){
  if(!sub || sub.status === 'paused') return null;
  const today = subDateKey(now || new Date());
  if(subInfo(sub, now).state === 'expired') return null;
  return {status:'paused', paused_at:today < subDateKey(sub.starts_on) ? subDateKey(sub.starts_on) : today};
}
function subResumePeriod(sub, now){
  if(!sub || sub.status !== 'paused') return null;
  const today = subDateKey(now || new Date());
  const pausedDays = Math.max(0, subDiffDays(sub.paused_at, today) || 0);
  const starts = subAddDays(sub.starts_on, pausedDays);
  const ends = subAddDays(sub.ends_on, pausedDays);
  return {starts_on:starts, ends_on:ends,
    duration_days:(subDiffDays(starts, ends) || 0) + 1,
    status:'active', paused_at:null, pausedDays};
}
function fmtSubDate(value){
  const d = subParseDate(value);
  return d ? d.toLocaleDateString('ar-EG', {day:'numeric', month:'long', year:'numeric'}) : '—';
}
function currentSubscription(subjectType, subjectId){
  const rows = (REAL.subscriptions || []).filter(s =>
    s.subject_type === subjectType && s.subject_id === subjectId);
  if(!rows.length) return null;
  return rows.slice().sort((a, b) => {
    const openA = a.status === 'active' || a.status === 'paused' ? 0 : 1;
    const openB = b.status === 'active' || b.status === 'paused' ? 0 : 1;
    if(openA !== openB) return openA - openB;
    return String(b.ends_on || '').localeCompare(String(a.ends_on || '')) ||
      String(b.created_at || '').localeCompare(String(a.created_at || ''));
  })[0];
}
function subscriptionMissingTable(err){
  const text = [err && err.code, err && err.message, err && err.details, err && err.hint]
    .join(' ').toLowerCase();
  return text.indexOf('42p01') >= 0 || text.indexOf('pgrst205') >= 0 ||
    text.indexOf('subscriptions') >= 0 &&
      (text.indexOf('does not exist') >= 0 || text.indexOf('not found') >= 0 ||
       text.indexOf('schema cache') >= 0 || text.indexOf('could not find') >= 0);
}
async function loadSubscriptions(){
  REAL.subscriptions = []; REAL.subscriptionsReady = false;
  REAL.subscriptionsError = ''; REAL.masterSubSummary = []; REAL.lockInfo = null;
  if(!REAL.sb || !REAL.profile) return;
  try{
    const res = await REAL.sb.from('subscriptions').select('*')
      .order('ends_on', {ascending:false});
    if(res.error) throw res.error;
    REAL.subscriptions = res.data || [];
    REAL.subscriptionsReady = true;
    try{
      const lock = await REAL.sb.rpc('subscription_lock_info');
      if(!lock.error) REAL.lockInfo = lock.data || null;
    }catch(e){ REAL.lockInfo = null; }
  }catch(err){
    REAL.subscriptionsReady = false;
    REAL.subscriptionsError = subscriptionMissingTable(err)
      ? 'الاشتراكات لسه محتاجة تفعيل قاعدة البيانات عند الرفع — الشكل والتنبيهات جاهزين محليًا، ومفيش حفظ هيتم قبل تشغيل subscriptions.sql.'
      : 'الاشتراكات ما اتحمّلتش دلوقتي، وباقي التطبيق شغال عادي. حدّث البيانات وجرب تاني.';
    return;
  }
  if(isMasterProfile(REAL.profile)){
    try{
      const res = await REAL.sb.rpc('master_trainee_subscription_summary');
      if(!res.error) REAL.masterSubSummary = res.data || [];
    }catch(e){ REAL.masterSubSummary = []; }
  }
}
function ownSubscriptionLock(){
  if(!REAL.profile || isMasterProfile(REAL.profile)) return null;
  const type = REAL.profile.role === 'coach' ? 'coach' : 'trainee';
  const sub = (REAL.lockInfo && REAL.lockInfo.subscription) ||
    currentSubscription(type, REAL.profile.id);
  if(!sub) return null;
  const info = subInfo(sub);
  const locked = REAL.lockInfo && typeof REAL.lockInfo.locked === 'boolean'
    ? REAL.lockInfo.locked
    : ['expired','paused','upcoming'].includes(info.state);
  return locked ? {sub, info, managerName:REAL.lockInfo && REAL.lockInfo.manager_name,
    managerWhatsapp:REAL.lockInfo && REAL.lockInfo.manager_whatsapp} : null;
}
function credMessage(opts){
  const o = opts || {};
  const lines = ['أهلًا ' + (o.name || '') + '، ده حسابك على GYMK Coach:', o.link || appBase()];
  if(o.username){ lines.push('اسم المستخدم:', o.username); }
  lines.push(o.reset ? 'كلمة السر المؤقتة الجديدة:' : 'كلمة السر المؤقتة:', o.tempPassword || '');
  lines.push('ادخل من «دخول المتدرب» باسم المستخدم وكلمة السر المؤقتة، وأول مرة هتغيّر كلمة السر لواحدة من اختيارك.');
  lines.push('لو دخلت من موبايل جديد، استنى موافقة المدرب على الجهاز قبل ما برنامجك يظهر.');
  if(!o.username) lines.push('الحساب ده قديم ومن غير اسم مستخدم — كلّم مدربك يأكد لك هتدخل بإيه بالظبط.');
  return lines.join('\n');
}

function isValidInviteToken(token){
  // create_invite() issues gymk_ + 16 random bytes as hex (32 hex chars).
  // Anything else (fake/test/typo tokens) must never be persisted as a
  // pending invite, or it traps the browser in trainee-locked state.
  return /^gymk_[0-9a-f]{32}$/i.test(String(token || '').trim());
}
function parseInviteToken(){
  try{
    const q = new URLSearchParams(location.search).get('invite');
    if(q) return isValidInviteToken(q) ? q.trim() : null;
    const h = location.hash.replace(/^#/, '');
    const hp = new URLSearchParams(h.indexOf('=') >= 0 ? h : '');
    const t = (hp.get('invite') || '').trim();
    return isValidInviteToken(t) ? t : null;
  }catch(e){ return null; }
}
function urlHadInvalidInvite(){
  try{
    const q = new URLSearchParams(location.search).get('invite');
    if(q) return !isValidInviteToken(q);
    const h = location.hash.replace(/^#/, '');
    const hp = new URLSearchParams(h.indexOf('=') >= 0 ? h : '');
    const t = (hp.get('invite') || '').trim();
    return !!t && !isValidInviteToken(t);
  }catch(e){ return false; }
}
function extractInviteToken(value){
  const v = String(value || '').trim();
  if(!v) return null;
  // Whole WhatsApp message pasted: token may appear in the link and/or alone
  // on its own line. Prefer the gymk_ token anywhere in the text.
  const gymk = v.match(/gymk_[A-Za-z0-9_-]+/);
  if(gymk) return isValidInviteToken(gymk[0]) ? gymk[0] : null;
  try{
    const u = new URL(v);
    const q = u.searchParams.get('invite');
    if(q) return isValidInviteToken(q) ? q.trim() : null;
    const hp = new URLSearchParams(u.hash.replace(/^#/, ''));
    if(hp.get('invite')){ const t = hp.get('invite').trim(); return isValidInviteToken(t) ? t : null; }
  }catch(e){}
  const m = v.match(/[?&#]invite=([A-Za-z0-9_-]+)/);
  if(m) return isValidInviteToken(m[1]) ? m[1] : null;
  // Single pasted code only; never send a whole message as a token.
  if(!/\s/.test(v)){ const t = v.replace(/^[<("']+|[>)"'.,;:!?]+$/g, ''); return isValidInviteToken(t) ? t : null; }
  return null;
}
function appBase(){
  if(cfg.APP_BASE_URL) return cfg.APP_BASE_URL;
  return location.origin + location.pathname;
}
function inviteLink(token){
  const base = appBase();
  return base + (base.indexOf('?') >= 0 ? '&' : '?') + 'invite=' + encodeURIComponent(token);
}
const PENDING_INVITE_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // matches invite validity
function pendingInvite(){
  let saved = null;
  try{ saved = JSON.parse(localStorage.getItem('gymk_pending_invite') || sessionStorage.getItem('gymk_pending_invite') || 'null'); }catch(e){ saved = null; }
  if(!saved || !isValidInviteToken(saved.token) ||
     !saved.savedAt || (Date.now() - saved.savedAt) > PENDING_INVITE_MAX_AGE){
    if(saved) clearPendingInvite(); // fake/stale pending invite must not trap the browser
    return null;
  }
  return saved;
}
function savePendingInvite(patch){
  const cur = pendingInvite() || {};
  const next = Object.assign({}, cur, patch || {});
  if(!isValidInviteToken(next.token)){ clearPendingInvite(); return; }
  // Preserve the original savedAt for the same token so reloads cannot
  // extend a pending invite forever.
  next.savedAt = (cur.token === next.token && cur.savedAt) ? cur.savedAt : Date.now();
  try{ localStorage.setItem('gymk_pending_invite', JSON.stringify(next)); }catch(e){}
  try{ sessionStorage.setItem('gymk_pending_invite', JSON.stringify(next)); }catch(e){}
}
function clearPendingInvite(){
  try{ localStorage.removeItem('gymk_pending_invite'); }catch(e){}
  try{ sessionStorage.removeItem('gymk_pending_invite'); }catch(e){}
}
REAL.inviteFromStorage = false;
REAL.inviteInvalid = urlHadInvalidInvite();
(function restorePendingInvite(){
  const saved = pendingInvite();
  if(REAL.inviteToken) savePendingInvite({token: REAL.inviteToken, role:'trainee'});
  else if(saved && saved.token){ REAL.inviteToken = saved.token; REAL.inviteFromStorage = true; }
  // A legacy invite link lands on the trainee tab with a notice; it never
  // creates an account by itself anymore.
  if(REAL.inviteToken) REAL.authRole = 'trainee';
})();
function syncAuthRole(){
  if(REAL.authRole !== 'coach' && REAL.authRole !== 'trainee')
    REAL.authRole = REAL.inviteToken ? 'trainee' : 'coach';
  return REAL.authRole;
}
function cancelPendingInvite(){
  REAL.inviteToken = null; REAL.inviteFromStorage = false; REAL.inviteInvalid = false;
  REAL.inviteConflict = false; REAL.needsInvite = false;
  clearPendingInvite();
  const p = pendingProfile();
  if(p) savePending(Object.assign({}, p, {role:'coach', invite:null}));
  REAL.authRole = 'coach'; S.mode = 'coach'; S.authError = '';
  REAL.authMsg = 'اتشال لينك الدعوة القديم من الجهاز ده ✓ تقدر تدخل كمدرب من هنا، والمتدرب بيدخل باسم المستخدم وكلمة السر اللي مدربه عملهاله.';
  try{ history.replaceState(null, '', appBase()); }catch(e){}
  render();
}
function waE164(raw){
  const d = waNum(raw || '');
  return d ? '+' + d : null;
}
function errAr(err, ctx){
  const code = String((err && err.code) || '');
  const m = code + ' ' + String((err && (err.message || err.code)) || err || '');
  if(/COACH_PENDING_APPROVAL|coachPending/i.test(m)) return 'حساب المدرب لسه مستني موافقة الماستر — أول ما يوافق على حسابك وجهازك هتقدر تدخل لوحتك.';
  if(/COACH_REJECTED|coachRejected/i.test(m)) return 'طلب حساب المدرب اترفض من الماستر — كلّم إدارة GYMK Coach لو ده غلط.';
  if(/COACH_NOT_APPROVED/i.test(m)) return 'حساب المدرب لسه مش معتمد من الماستر، فالعملية دي مش متاحة دلوقتي.';
  if(/MASTER_ONLY/i.test(m)) return 'العملية دي للماستر بس — المدرب ما يقدرش يوافق على حسابه أو جهاز إضافي بنفسه.';
  if(/profiles_coach_whatsapp_unique|coach_whatsapp.*unique/i.test(m)) return 'رقم الواتساب ده مستخدم في حساب مدرب تاني — كل مدرب له حساب واحد. ادخل بحسابك الأصلي أو كلّم الماستر.';
  if(/COACH_INVITE_NOT_FOUND/i.test(m)) return 'كود الدعوة ده مش موجود — راجعه زي ما وصلك، أو اطلب من الماستر كود جديد.';
  if(/COACH_INVITE_USED/i.test(m)) return 'كود الدعوة ده اتستخدم خلاص — كل كود بيشتغل مرة واحدة. اطلب من الماستر كود جديد.';
  if(/COACH_INVITE_EXPIRED/i.test(m)) return 'كود الدعوة ده صلاحيته خلصت — اطلب من الماستر كود جديد.';
  if(/COACH_INVITE_REVOKED/i.test(m)) return 'كود الدعوة ده اتلغى من الماستر — اطلب منه كود جديد.';
  if(/COACH_INVITE_WHATSAPP_MISMATCH/i.test(m)) return 'كود الدعوة ده مربوط برقم واتساب تاني — سجل بنفس الرقم اللي الدعوة اتبعتت عليه، أو اطلب من الماستر دعوة جديدة.';
  if(/COACH_INVITE_INVALID/i.test(m)) return 'كود الدعوة مش بصيغة صح — انسخه زي ما وصلك بالظبط: GYMK-XXXX-XXXX-XXXX.';
  if(/COACH_INVITE_CLAIMED/i.test(m)) return 'الكود ده بيتم استخدامه دلوقتي — استنى دقيقة وجرب تاني، أو اطلب من الماستر كود جديد.';
  if(/EMAIL_TAKEN/i.test(m)) return 'الإيميل ده له حساب بالفعل — ادخل باسم المستخدم أو الإيميل وكلمة السر، أو كلّم الماستر.';
  if(/WHATSAPP_TAKEN/i.test(m)) return 'رقم الواتساب ده مستخدم في حساب مدرب تاني — كل مدرب له حساب واحد. ادخل بحسابك الأصلي أو كلّم الماستر.';
  if(/USERNAME_RESERVED/i.test(m)) return 'اسم المستخدم ده محجوز — اختار اسم تاني.';
  if(/USERNAME_TAKEN|username.*(taken|exists|already)/i.test(m))
    return ctx === 'coach'
      ? 'اسم المستخدم ده مستخدم قبل كده — اختار اسم مستخدم تاني.'
      : 'اسم المستخدم ده مستخدم قبل كده — اختار اسم مستخدم تاني للمتدرب.';
  if(/USERNAME_INVALID|INVALID_USERNAME/i.test(m)) return 'اسم المستخدم مش مظبوط — لازم يبقى من 3 لـ 32 حرف، حروف إنجليزي صغيرة وأرقام و . أو _ أو - بس.';
  if(/ACCESS_DISABLED|ACCOUNT_DISABLED|access_disabled/i.test(m))
    return ctx === 'coach'
      ? 'حساب المدرب ده موقوف من الماستر — كلّم إدارة GYMK Coach عشان يفعّله تاني.'
      : 'حساب المتدرب ده موقوف من المدرب — كلّم مدربك عشان يفعّله تاني.';
  if(/DEVICE_PENDING/i.test(m)) return 'الجهاز ده لسه مستني موافقة المدرب — أول ما يوافق هتقدر تدخل وتشوف برنامجك.';
  if(/DEVICE_REJECTED/i.test(m)) return 'المدرب رفض الجهاز ده — كلّمه لو ده موبايلك فعلًا عشان يوافق عليه.';
  if(/DEVICE_REVOKED/i.test(m)) return 'موافقة الجهاز ده اتلغت من المدرب — كلّمه عشان يوافق على جهازك تاني.';
  if(/DEVICE_NOT_APPROVED|device.*not approved/i.test(m))
    return ctx === 'coach'
      ? 'الجهاز ده مش معتمد لسه — كل مدرب له جهاز واحد، وأي جهاز إضافي لازم موافقة الماستر.'
      : 'الجهاز ده مش معتمد لسه — استنى موافقة المدرب أو كلّمه يوافق عليه.';
  if(/MUST_CHANGE_PASSWORD/i.test(m)) return 'لازم تغيّر كلمة السر المؤقتة الأول قبل ما تكمل.';
  if(/TRAINEE_NOT_FOUND/i.test(m)) return 'المتدرب ده مش موجود أو مش مرتبط بيك — حدّث الصفحة وجرب تاني.';
  if(/NOT_COACH|COACH_REQUIRED|FORBIDDEN/i.test(m)) return 'العملية دي للمدرب بس، وحسابك الحالي مش مسجل كمدرب على المتدرب ده.';
  if(/DEVICE_NOT_FOUND/i.test(m)) return 'الجهاز ده مش موجود في الطلبات — حدّث الصفحة، ممكن يكون اتوافق عليه أو اترفض خلاص.';
  if(m.indexOf('TRAINEE_INVITE_NOT_FOUND') >= 0) return 'كود دعوة المتدرب ده مش موجود — راجعه زي ما وصلك، أو اطلب من مدربك كود جديد.';
  if(m.indexOf('TRAINEE_INVITE_USED') >= 0) return 'كود دعوة المتدرب ده اتستخدم خلاص — كل كود بيشتغل مرة واحدة. اطلب من مدربك كود جديد.';
  if(m.indexOf('TRAINEE_INVITE_EXPIRED') >= 0) return 'كود دعوة المتدرب ده صلاحيته خلصت — اطلب من مدربك كود جديد.';
  if(m.indexOf('TRAINEE_INVITE_REVOKED') >= 0) return 'كود دعوة المتدرب ده اتلغى من مدربك — اطلب منه كود جديد.';
  if(m.indexOf('TRAINEE_INVITE_WHATSAPP_MISMATCH') >= 0) return 'كود الدعوة ده مربوط برقم واتساب تاني — سجل بنفس الرقم اللي الدعوة اتبعتت عليه، أو اطلب من مدربك دعوة جديدة.';
  if(m.indexOf('TRAINEE_INVITE_CLAIMED') >= 0) return 'الكود ده بيتم استخدامه دلوقتي — استنى دقيقة وجرب تاني، أو اطلب من مدربك كود جديد.';
  if(m.indexOf('COACH_SUBSCRIPTION_LOCKED') >= 0) return 'اشتراك المدرب صاحب الدعوة موقوف أو منتهي دلوقتي — كلّم مدربك يجدد اشتراكه وبعدين سجل بنفس الكود لو لسه صالح.';
  if(m.indexOf('COACH_NOT_AVAILABLE') >= 0) return 'حساب المدرب صاحب الدعوة مش متاح دلوقتي — كلّم مدربك يراجع حسابه أو يبعت دعوة جديدة.';
  if(m.indexOf('INVITE_NOT_FOUND') >= 0) return 'لينك الدعوة مش صح أو اتكتب غلط — اطلب من مدربك يبعتلك اللينك من جديد.';
  if(m.indexOf('INVITE_USED') >= 0) return 'الدعوة دي اتفعّلت قبل كده بحساب تاني — اطلب من مدربك دعوة جديدة.';
  if(m.indexOf('INVITE_EXPIRED') >= 0) return 'الدعوة دي صلاحيتها خلصت — اطلب من مدربك لينك دعوة جديد.';
  if(m.indexOf('INVITE_REVOKED') >= 0) return 'الدعوة دي اتلغت من المدرب — كلمه يبعتلك واحدة جديدة.';
  if(m.indexOf('ALREADY_LINKED') >= 0) return 'حسابك مرتبط بمدرب تاني بالفعل — كلم مدربك الحالي أو الدعم قبل ما تربط حسابك بمدرب جديد.';
  if(m.indexOf('COACH_ONLY') >= 0) return 'الدعوات بيعملها حساب المدرب بس.';
  if(m.indexOf('TRAINEE_ONLY') >= 0) return 'انت داخل دلوقتي بحساب مدرب. عشان تفعّل دعوة متدرب سجل خروج وادخل بإيميل المتدرب، أو افتح لينك الدعوة في متصفح خاص/موبايل تاني.';
  if(m.indexOf('WHATSAPP_INVALID') >= 0) return 'رقم الواتساب مش مظبوط — اكتبه بصيغة 0100…';
  if(/invalid login credentials|invalid.*credentials|wrong password/i.test(m))
    return ctx === 'trainee'
      ? 'اسم المستخدم أو كلمة السر مش صح — راجعهم زي ما المدرب بعتهم لك بالظبط وجرب تاني. لو نسيت كلمة السر، كلّم مدربك يعملك كلمة سر مؤقتة جديدة.'
      : 'الإيميل أو كلمة السر مش صح — راجعهم وجرب تاني. لو لسه ما عملتش كلمة سر لحسابك، ادخل بلينك الإيميل الأول وبعدين اعمل كلمة سر من إعدادات حسابك.';
  if(/email not confirmed|confirm your email|not confirmed/i.test(m)) return 'الإيميل لسه ما اتأكدش — افتح إيميل التأكيد اللي وصلك ودوس اللينك، وبعدين ارجع ادخل بكلمة السر أو بلينك الدخول.';
  if(/user already registered|already registered|already exists/i.test(m)) return 'الإيميل ده له حساب بالفعل — ادخل بكلمة السر لو كنت عملتها، أو اطلب لينك دخول على الإيميل. نفس الإيميل ما ينفعش يبقى مدرب ومتدرب في نفس الوقت.';
  if(/weak password|password.*(short|weak|least|characters)|should be at least/i.test(m)) return 'كلمة السر ضعيفة أو قصيرة — اعمل كلمة سر 8 حروف على الأقل وفيها حروف وأرقام.';
  if(/same password|different from.*old|new password.*different/i.test(m)) return 'كلمة السر الجديدة لازم تبقى مختلفة عن كلمة السر الحالية.';
  if(/signups? not allowed|signup.*disabled|sign ups are disabled/i.test(m)) return 'إنشاء حسابات جديدة مقفول من إعدادات المشروع دلوقتي — ادخل بلينك الإيميل أو كلم مسؤول التطبيق يفعّل إنشاء الحسابات.';
  if(/auth session missing|session.*missing|not authenticated|jwt.*expired/i.test(m))
    return ctx === 'trainee'
      ? 'جلسة الدخول خلصت — سجل دخولك تاني باسم المستخدم وكلمة السر.'
      : 'جلسة الدخول خلصت — سجل دخولك تاني بالإيميل وكلمة السر أو بلينك الإيميل.';
  if(/rate limit|too many|email rate/i.test(m)) return 'طلبات إيميلات الدخول وصلت لحد الإرسال المجاني مؤقتًا — لو عامل كلمة سر لحسابك ادخل بيها دلوقتي، أو استنى شوية واطلب لينك جديد.';
  if(/invalid.*email|email.*invalid/i.test(m)) return 'الإيميل مش مظبوط — راجعه واكتبه صح.';
  if(/token.*expired|otp.*expired|expired/i.test(m)) return 'كود/لينك الدخول صلاحيته خلصت — اطلب واحد جديد.';
  if(/failed to fetch|network/i.test(m)) return 'مفيش اتصال بالسيرفر — اتأكد من النت وجرب تاني.';
  return 'حصلت مشكلة: ' + m;
}
function pendingProfile(){
  try{ return JSON.parse(localStorage.getItem('gymk_pending_profile') || 'null'); }catch(e){ return null; }
}
function savePending(p){
  try{ localStorage.setItem('gymk_pending_profile', JSON.stringify(p)); }catch(e){}
}
function clearPending(){ try{ localStorage.removeItem('gymk_pending_profile'); }catch(e){} }

/* ---------- email + password helpers ---------- */
function captureAuthDraft(){
  const d = Object.assign({}, REAL.authDraft || {});
  const map = {realName:'name', realWhats:'whatsapp', realEmail:'email', traineeUsername:'username',
    coachInviteCode:'inviteCode', coachUsername:'coachUsername', realLoginId:'loginId',
    traineeInviteCode:'traineeInviteCode', traineeInviteName:'traineeInviteName',
    traineeInviteWhats:'traineeInviteWhats', traineeInviteUsername:'traineeInviteUsername'};
  Object.keys(map).forEach(id => {
    const el = document.getElementById(id);
    if(el) d[map[id]] = el.value;
  });
  REAL.authDraft = d;
  return d;
}
function authDraftValue(key, fallback){
  const d = REAL.authDraft || {};
  return d[key] != null && d[key] !== '' ? d[key] : (fallback || '');
}
function passwordField(id, label, autocomplete, half, withStrength){
  return '<div class="field' + (half ? ' half' : '') + '"><label class="f" for="' + id + '">' + label + '</label>' +
    '<div class="passWrap"><input class="inp" id="' + id + '" type="password" dir="ltr" placeholder="••••••••" value="" autocomplete="' + autocomplete + '"' +
    (withStrength ? AIn('realStrength', id) : '') + '>' +
    '<button type="button" class="btn sm ghost passToggle" aria-label="إظهار أو إخفاء كلمة السر" ' + A('realTogglePassword', id) + '>إظهار</button></div>' +
    (withStrength ? '<div class="strength" id="' + id + 'Strength" aria-live="polite"></div>' : '') + '</div>';
}
function strengthHtml(pw){
  const st = passwordStrength(pw);
  if(!pw) return '';
  const cls = st.score <= 2 ? 'weak' : st.score <= 3 ? 'mid' : 'strong';
  return '<div class="strengthBar"><i class="' + cls + '" style="width:' + st.pct + '%"></i></div>' +
    '<span class="small">قوة كلمة السر: <b>' + st.label + '</b></span>';
}
function validateNewPassword(password, confirm){
  if(!password) return 'اكتب كلمة السر الأول.';
  if(password.length < 8 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password))
    return 'كلمة السر لازم تبقى 8 حروف على الأقل وفيها حروف وأرقام. مثال للشكل بس: Gymk2026 — ما تستخدمش المثال نفسه.';
  if(confirm != null && password !== confirm) return 'كلمة السر وتأكيدها مش زي بعض — اكتبهم تاني بنفس الشكل.';
  return '';
}
function collectAuthForm(mode){
  // Legacy coach email form (magic link / email+password fallback for the
  // master and existing coaches). New-coach signup is code-first and uses
  // collectCoachCodeSignup(); trainee accounts are issued by the coach.
  captureAuthDraft();
  const email = fieldVal('realEmail').toLowerCase();
  const name = fieldVal('realName'), whats = fieldVal('realWhats');
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || isInternalEmail(email)){
    S.authError = 'اكتب إيميلك الصح كمدرب عشان تقدر تدخل حسابك.'; render(); return null;
  }
  if(mode === 'signup' && name.length < 2){ S.authError = 'اكتب اسمك الأول عشان ملف المدرب يتعمل صح.'; render(); return null; }
  if(mode === 'signup' && !waE164(whats)){ S.authError = 'اكتب رقم واتسابك الصح — كل مدرب له حساب واحد، والماستر بيراجع الطلب برقم الواتساب.'; render(); return null; }
  if(whats && !waE164(whats)){ S.authError = 'رقم الواتساب مش مظبوط — اكتبه بصيغة 0100… أو سيبه فاضي دلوقتي وضيفه في ملفك بعد الدخول.'; render(); return null; }
  const pending = {role:'coach', name, whatsapp: whats, email, invite: null};
  savePending(pending);
  REAL.authDraft = Object.assign({}, REAL.authDraft, {name, whatsapp: whats, email});
  return {email, name, whats, pending};
}

function clearPasswordInputs(){
  ['realPassword','realPassword2','setPassword','setPassword2','traineePassword','traineeInvitePassword','traineeInvitePassword2','forcePassword','forcePassword2'].forEach(id => {
    const el = document.getElementById(id);
    if(el) el.value = '';
  });
}

/* ---------- banner / journey ---------- */
const _journeyHtml = journeyHtml;
journeyHtml = function(){ return ''; };
pilotBanner = function(){
  if(!REAL.configured)
    return '<div class="noteBox" style="margin-bottom:12px"><b>لسه محتاج إعداد قاعدة البيانات</b> — التطبيق مش هيشتغل كحسابات حقيقية غير لما يتحط رابط مشروع Supabase والمفتاح العام في config.js وتتظبط إعدادات الدخول. مفيش مزامنة شغالة دلوقتي.</div>';
  if(REAL.profile && REAL.inviteConflict && REAL.inviteToken)
    return '<div class="errBox" style="margin-bottom:12px"><b>انت داخل دلوقتي بحساب مدرب، وفتحت لينك دعوة قديم.</b> لينكات الدعوة القديمة ما بقتش تعمل حساب متدرب. لو معاك كود دعوة جديد بيبدأ بـ GYMT، سجل خروج وادخل «دخول المتدرب» ثم «عندي كود دعوة من المدرب». ولو مدربك عملك حساب بنفسه، ادخل باسم المستخدم وكلمة السر المؤقتة.' +
      '<div class="row" style="margin-top:10px"><button class="btn sm gold" ' + A('realLogoutInvite') + '>تسجيل خروج ودخول المتدرب</button>' +
      '<button class="btn sm" ' + A('realCopyInviteLink') + '>انسخ لينك الدعوة القديم</button>' +
      '<button class="btn sm ghost" ' + A('realDismissInvite') + '>تجاهل اللينك ده</button></div></div>';
  if(REAL.profile && S.account)
    return '<div class="okBox" style="margin-bottom:12px"><div class="row"><span style="flex:1;min-width:0"><b>حساب حقيقي متزامن ✓</b> ' +
      esc(REAL.profile.display_name) + ' (' + roleLabelAr(REAL.profile.role) + ')' +
      (isCoachLikeProfile(REAL.profile) && REAL.user && REAL.user.email && !isInternalEmail(REAL.user.email)
        ? ' • <span dir="ltr">' + esc(REAL.user.email) + '</span>' : '') +
      (REAL.profile.username
        ? ' • اسم المستخدم: <span dir="ltr">' + esc(REAL.profile.username) + '</span>' : '') +
      '</span>' +
      '<button class="btn sm" ' + A('realRefresh') + '>تحديث البيانات</button>' +
      '<button class="btn sm ghost" ' + A('realLogout') + '>تسجيل خروج</button></div></div>';
  return '<div class="noteBox" style="margin-bottom:12px"><b>GYMK Coach</b> — المدرب الجديد يسجل بكود دعوة من الماستر ويدخل باسم المستخدم وكلمة السر بعد موافقة الماستر على حسابه وجهازه، والمتدرب إما يسجل بكود دعوة من مدربه ويعمل اسم مستخدم وكلمة سر، أو يدخل باسم المستخدم وكلمة السر المؤقتة اللي مدربه عملهم له. الإيميل للتأكيد واستعادة الحساب بس.</div>';
};

/* ---------- auth UI ---------- */
function authTabBtn(tab, label, desc){
  const on = REAL.authRole === tab;
  return '<button type="button" role="tab" aria-selected="' + (on ? 'true' : 'false') +
    '" class="card selCard ' + (on ? 'on' : '') + '" style="text-align:right;width:100%" ' + A('realRole', tab) + '>' +
    '<span class="checkDot">✓</span><h3 style="margin:4px 0 2px">' + label + '</h3><span class="small">' + desc + '</span></button>';
}

/* ---------- biometric second factor (WebAuthn passkey) ---------- */
function passkeyHint(){
  try{ return JSON.parse(localStorage.getItem('gymk_passkey_hint') || 'null'); }catch(e){ return null; }
}
function savePasskeyHint(hint){
  try{
    if(hint) localStorage.setItem('gymk_passkey_hint', JSON.stringify(hint));
    else localStorage.removeItem('gymk_passkey_hint');
  }catch(e){}
}
function b64urlToBytes(value){
  const str = String(value || '').replace(/-/g,'+').replace(/_/g,'/');
  const pad = str.length % 4 ? '='.repeat(4 - (str.length % 4)) : '';
  const bin = atob(str + pad);
  const out = new Uint8Array(bin.length);
  for(let i=0;i<bin.length;i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64url(buffer){
  const bytes = new Uint8Array(buffer);
  let bin = '';
  bytes.forEach(b => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
async function passkeyPlatformAvailable(){
  if(REAL.passkeySupported !== null) return REAL.passkeySupported;
  try{
    REAL.passkeySupported = !!(window.isSecureContext && window.PublicKeyCredential &&
      PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable &&
      await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
  }catch(e){ REAL.passkeySupported = false; }
  return REAL.passkeySupported;
}
function passkeyErrorAr(err){
  const name = err && err.name, code = err && err.code;
  if(code === 'DEVICE_NOT_APPROVED') return 'لازم الجهاز ده يكون معتمد الأول قبل تفعيل البصمة عليه.';
  if(code === 'NO_PASSKEY') return 'مفيش بصمة مفعّلة للحساب ده على النطاق ده — استخدم كود الاسترداد أو كود Authenticator.';
  if(code === 'RECOVERY_INVALID') return 'كود الاسترداد مش صح أو اتستخدم قبل كده — جرّب كود تاني من اللي حفظتهم.';
  if(name === 'NotAllowedError') return 'التحقق بالبصمة اتلغى أو ما كملش — دوس وحاول تاني، أو استخدم البديل تحت.';
  if(name === 'InvalidStateError') return 'البصمة مفعّلة بالفعل على الجهاز ده.';
  if(name === 'NotSupportedError') return 'الجهاز أو المتصفح ده مش بيدعم بصمة اليد/الوش هنا — استخدم البديل.';
  if(name === 'SecurityError') return 'البصمة لازم تتفعّل من لينك البرنامج الرسمي في Chrome — افتح اللينك الرسمي وحاول تاني.';
  if(code === 'AUTH_REQUIRED') return 'جلستك انتهت — سجل خروج ودخول تاني وبعدها فعّل البصمة.';
  return 'التحقق بالبصمة ما كملش — اتأكد من النت وحاول تاني، أو استخدم البديل.' + (code ? ' (كود الخطأ: ' + code + ')' : '');
}
async function refreshPasskeys(){
  if(!REAL.sb || !REAL.user) return;
  try{
    const data = await invokeFunction('passkey-auth', {action:'list'});
    REAL.passkeys = data.credentials || [];
  }catch(e){ REAL.passkeys = REAL.passkeys || []; }
  await passkeyPlatformAvailable();
}
function hasPasskeyForThisOrigin(){
  return !!(REAL.passkeys && REAL.passkeys.some(c => c.rp_id === location.hostname));
}
async function biometricGateNeeded(){
  if(!REAL.user || REAL.biometricUnlockedFor === REAL.user.id) return false;
  await refreshPasskeys();
  return hasPasskeyForThisOrigin();
}
function serializeCredential(cred){
  const r = cred.response;
  const out = {id: cred.id, rawId: bytesToB64url(cred.rawId), type: cred.type, response:{
    clientDataJSON: bytesToB64url(r.clientDataJSON)
  }};
  if(r.attestationObject) out.response.attestationObject = bytesToB64url(r.attestationObject);
  if(r.authenticatorData) out.response.authenticatorData = bytesToB64url(r.authenticatorData);
  if(r.signature) out.response.signature = bytesToB64url(r.signature);
  if(r.userHandle) out.response.userHandle = bytesToB64url(r.userHandle);
  if(r.getTransports){ try{ out.response.transports = r.getTransports(); }catch(e){} }
  return out;
}
async function registerPasskey(){
  if(REAL.passkeyBusy) return;
  REAL.passkeyBusy = true; REAL.passkeyError = ''; REAL.passkeyMsg = 'جاري تفعيل البصمة… هيظهر لك طلب بصمة الإيد أو الوش.'; render();
  try{
    if(!await passkeyPlatformAvailable()) throw {name:'NotSupportedError'};
    const data = await invokeFunction('passkey-auth', {action:'register-options'});
    const pk = data.publicKey;
    pk.challenge = b64urlToBytes(pk.challenge);
    pk.user.id = b64urlToBytes(pk.user.id);
    pk.excludeCredentials = (pk.excludeCredentials || []).map(c => Object.assign({}, c, {id:b64urlToBytes(c.id)}));
    const cred = await navigator.credentials.create({publicKey: pk});
    if(!cred) throw {name:'NotAllowedError'};
    const verified = await invokeFunction('passkey-auth', {
      action:'register-verify', credential: serializeCredential(cred), label: REAL.deviceLabel
    });
    savePasskeyHint({userId: REAL.user.id, credentialId: verified.credentialId, rpId: location.hostname});
    REAL.biometricUnlockedFor = REAL.user.id;
    REAL.recoveryCodes = verified.recoveryCodes || [];
    REAL.passkeyMsg = 'اتفعّلت البصمة كعامل تاني ✓ بعد اليوزر وكلمة السر هتفتح ببصمة إيدك أو وشك بدل كود الأرقام.';
    await refreshPasskeys();
  }catch(err){ REAL.passkeyError = passkeyErrorAr(err); REAL.passkeyMsg = ''; }
  REAL.passkeyBusy = false; render();
}
async function unlockWithBiometric(){
  if(REAL.passkeyBusy) return;
  REAL.passkeyBusy = true; REAL.passkeyError = ''; REAL.passkeyMsg = 'حط بصمتك أو بص للكاميرا…'; render();
  try{
    const data = await invokeFunction('passkey-auth', {action:'unlock-options'});
    const pk = data.publicKey;
    pk.challenge = b64urlToBytes(pk.challenge);
    pk.allowCredentials = (pk.allowCredentials || []).map(c => Object.assign({}, c, {id:b64urlToBytes(c.id)}));
    const cred = await navigator.credentials.get({publicKey: pk});
    if(!cred) throw {name:'NotAllowedError'};
    await invokeFunction('passkey-auth', {action:'unlock-verify', credential: serializeCredential(cred)});
    REAL.biometricUnlockedFor = REAL.user.id;
    REAL.gate = null; REAL.passkeyMsg = ''; REAL.passkeyBusy = false;
    // Master TOTP remains a fallback, not a second numeric prompt after
    // a successful biometric when biometric was chosen instead of the code.
    if(isMasterProfile(REAL.profile)) REAL.mfaVerified = true;
    await loadAccount(true);
    return;
  }catch(err){ REAL.passkeyError = passkeyErrorAr(err); REAL.passkeyMsg = ''; REAL.showFallback = true; }
  REAL.passkeyBusy = false; render();
}
async function unlockWithRecovery(){
  const el = document.getElementById('recoveryCode');
  const code = el ? el.value.trim() : '';
  if(!code){ REAL.passkeyError = 'اكتب كود استرداد من اللي حفظتهم وقت تفعيل البصمة.'; render(); return; }
  REAL.passkeyBusy = true; REAL.passkeyError = ''; render();
  try{
    await invokeFunction('passkey-auth', {action:'recovery-verify', code});
    REAL.biometricUnlockedFor = REAL.user.id;
    REAL.gate = null; REAL.passkeyBusy = false; REAL.showFallback = false;
    if(isMasterProfile(REAL.profile)) REAL.mfaVerified = true;
    await loadAccount(true);
    return;
  }catch(err){ REAL.passkeyError = passkeyErrorAr(err); }
  REAL.passkeyBusy = false; render();
}
async function regenerateRecoveryCodes(){
  const ok = await askConfirm('هنعمل 8 أكواد استرداد جديدة، والأكواد القديمة اللي ما اتستخدمتش هتتلغي. أكمل؟',
    {confirmLabel:'اعمل أكواد جديدة'});
  if(!ok) return;
  REAL.passkeyBusy = true; REAL.passkeyError = ''; render();
  try{
    const data = await invokeFunction('passkey-auth', {action:'recovery-generate'});
    REAL.recoveryCodes = data.recoveryCodes || [];
    REAL.passkeyMsg = 'دي أكواد الاسترداد الجديدة — احفظها في مكان آمن، كل كود بيشتغل مرة واحدة.';
  }catch(err){ REAL.passkeyError = passkeyErrorAr(err); }
  REAL.passkeyBusy = false; render();
}
async function deletePasskey(credentialId){
  const ok = await askConfirm('هنلغي البصمة دي من الحساب. بعدها الدخول هيبقى باليوزر وكلمة السر، والماستر يقدر يستخدم كود Authenticator لو مفعّله. أكمل؟',
    {confirmLabel:'إلغاء البصمة', danger:true});
  if(!ok) return;
  REAL.passkeyBusy = true; REAL.passkeyError = ''; render();
  try{
    await invokeFunction('passkey-auth', {action:'delete', credentialId});
    const hint = passkeyHint();
    if(hint && hint.credentialId === credentialId) savePasskeyHint(null);
    REAL.passkeyMsg = 'اتلغت البصمة من الجهاز ده ✓';
    await refreshPasskeys();
  }catch(err){ REAL.passkeyError = passkeyErrorAr(err); }
  REAL.passkeyBusy = false; render();
}
function passkeySettingsHtml(){
  const hint = passkeyHint();
  const list = REAL.passkeys || [];
  const mine = list.filter(c => c.rp_id === location.hostname);
  let h = '<div class="appUpdateRow"><div><b>التحقق الثنائي بالبصمة</b>' +
    '<p class="small" style="margin:3px 0 0">بعد اليوزر وكلمة السر، افتح ببصمة إيدك أو وشك بدل كود الأرقام. الدعوات وطريقة الدخول زي ما هي، ولو البصمة مش متاحة هتستخدم كود استرداد' +
    (isMasterProfile(REAL.profile) ? ' أو كود Authenticator' : '') + '.</p>' +
    (REAL.passkeyError ? '<div class="errBox">' + esc(REAL.passkeyError) + '</div>' : '') +
    (REAL.passkeyMsg ? '<div class="okBox">' + esc(REAL.passkeyMsg) + '</div>' : '') +
    (REAL.passkeySupported === false ? '<p class="small">المتصفح/الجهاز ده مش ظاهر له بصمة متاحة هنا. جرّب من Chrome على موبايلك ومن نفس لينك البرنامج الرسمي.</p>' : '') +
    (mine.length ? mine.map(c => '<div class="kv"><span>' + esc(c.label || 'بصمة / بصمة وش') +
      (hint && hint.credentialId === c.credential_id ? ' — الجهاز ده ✓' : '') + '</span><b>' +
      (c.last_used_at ? 'آخر استخدام ' + esc(fmtDateTime(c.last_used_at)) : 'مفعّلة') + '</b></div>' +
      '<button class="btn ghost sm" ' + (REAL.passkeyBusy ? 'disabled ' : '') + A('realPasskeyDelete', c.credential_id) + '>إلغاء البصمة دي</button>').join('')
      : '<p class="small">لسه مش مفعّلة على اللينك ده.</p>') +
    (REAL.recoveryCodes && REAL.recoveryCodes.length ?
      '<div class="okBox" style="margin-top:10px"><b>أكواد الاسترداد — احفظها دلوقتي، مش هتظهر تاني:</b><br>' +
      REAL.recoveryCodes.map(c => '<span dir="ltr" style="display:inline-block;margin:4px 8px;font-weight:700">' + esc(c) + '</span>').join('') +
      '<br><button class="btn ghost sm" ' + A('realRecoveryCopy') + '>انسخ الأكواد</button></div>' : '') +
    '</div><div style="display:flex;flex-direction:column;gap:8px">' +
    '<button class="btn pri" ' + (REAL.passkeyBusy ? 'disabled ' : '') + A('realPasskeyRegister') + '>' +
    (mine.length ? 'فعّل بصمة جهاز تاني' : 'فعّل بصمة الإيد / الوش') + '</button>' +
    (mine.length ? '<button class="btn ghost" ' + (REAL.passkeyBusy ? 'disabled ' : '') + A('realRecoveryRegenerate') + '>أكواد استرداد جديدة</button>' : '') +
    '</div></div>';
  return h;
}

function gateScreenHtml(){
  const name = REAL.profile ? esc(String(REAL.profile.display_name || '').split(' ')[0]) : '';
  const head = '<div class="authWrap"><section class="card hero authHero"><div class="authLogo">G</div>';
  const foot = '</section></div>';
  const actions = '<div class="row" style="justify-content:center;margin-top:16px">' +
    '<button class="btn pri" ' + (REAL.busy ? 'disabled ' : '') + A('realGateRefresh') + '>حدّث وحاول تاني</button>' +
    '<button class="btn ghost" ' + A('realLogout') + '>تسجيل خروج</button></div>';
  if(REAL.gate === 'biometricRequired'){
    const masterTotp = isMasterProfile(REAL.profile) && REAL.mfaFactorId;
    return head + '<h1>افتح ببصمتك</h1>' +
      '<p class="sub" style="max-width:560px;margin:0 auto">دخلت باليوزر وكلمة السر ✓ دي خطوة التحقق التانية: حط بصمة إيدك أو بصمة وشك بدل كود الأرقام.</p></section>' +
      '<section class="card authForm" style="margin-top:14px;text-align:center">' +
      (REAL.passkeyError ? '<div class="errBox">' + esc(REAL.passkeyError) + '</div>' : '') +
      (REAL.passkeyMsg ? '<div class="okBox" style="margin-bottom:12px">' + esc(REAL.passkeyMsg) + '</div>' : '') +
      '<button class="btn pri" style="width:100%;padding:16px;font-size:16px" ' + (REAL.passkeyBusy ? 'disabled ' : '') + A('realBiometricUnlock') + '>👆 افتح ببصمة الإيد / الوش</button>' +
      '<button class="btn ghost" style="width:100%;margin-top:10px" ' + A('realShowFallback') + '>البصمة مش متاحة — استخدم بديل</button>' +
      (REAL.showFallback ?
        '<div style="margin-top:14px;text-align:right"><label class="f" for="recoveryCode">كود الاسترداد</label>' +
        '<input class="inp" id="recoveryCode" dir="ltr" style="text-align:left" placeholder="XXXX-XXXX-XXXX" autocomplete="one-time-code">' +
        '<button class="btn gold" style="width:100%;padding:14px;margin-top:10px" ' + (REAL.passkeyBusy ? 'disabled ' : '') + A('realRecoveryUnlock') + '>افتح بكود الاسترداد</button>' +
        (masterTotp ? '<label class="f" for="mfaCode" style="margin-top:14px">أو كود Authenticator للماستر</label>' +
          '<input class="inp" id="mfaCode" inputmode="numeric" autocomplete="one-time-code" placeholder="123456" maxlength="6">' +
          '<button class="btn ghost" style="width:100%;padding:14px;margin-top:10px" ' + A('realMfaVerify') + '>افتح بكود Authenticator</button>' : '') +
        '</div>' : '') +
      '<button class="btn ghost" style="width:100%;margin-top:10px" ' + A('realLogout') + '>تسجيل خروج</button>' +
      '</section></div>';
  }
  if(REAL.gate === 'mustChange'){
    return head + '<h1>غيّر كلمة السر المؤقتة</h1>' +
      '<p class="sub" style="max-width:560px;margin:0 auto">أهلًا يا ' + name + ' — لازم تعمل كلمة سر جديدة من اختيارك قبل ما تكمل. كلمة السر المؤقتة اللي اتبعتت لك مش هتفضل شغالة بعد التغيير.</p></section>' +
      '<section class="card authForm" style="margin-top:14px">' +
      (S.authError ? '<div class="errBox">' + esc(S.authError) + '</div>' : '') +
      (REAL.authMsg ? '<div class="okBox" style="margin-bottom:12px">' + esc(REAL.authMsg) + '</div>' : '') +
      '<div class="row">' + passwordField('forcePassword', 'كلمة السر الجديدة', 'new-password', 1, true) +
      passwordField('forcePassword2', 'أكد كلمة السر الجديدة', 'new-password', 1) + '</div>' +
      '<p class="small" style="margin:0 0 10px">8 حروف على الأقل وفيها حروف وأرقام، وما تستخدمهاش في حسابات تانية. احفظها في مكان آمن — لو نسيتها، ' + (REAL.profile && REAL.profile.role === 'coach' ? 'الماستر هو اللي يعملك كلمة سر مؤقتة جديدة' : 'مدربك هو اللي يعملك كلمة سر مؤقتة جديدة') + '.</p>' +
      '<button class="btn pri" style="width:100%;padding:15px;font-size:15px" ' + (REAL.busy ? 'disabled ' : '') + A('realForcePassword') + '>احفظ كلمة السر الجديدة وكمّل</button>' +
      '<button class="btn ghost" style="width:100%;margin-top:8px" ' + A('realLogout') + '>تسجيل خروج</button>' +
      '</section></div>';
  }
  if(REAL.gate === 'mfaRequired'){
    return head + '<h1>التحقق بخطوتين</h1>' +
      '<p class="sub" style="max-width:560px;margin:0 auto">اكتب الكود المكوّن من 6 أرقام من تطبيق Authenticator عشان تفتح حساب الماستر.</p></section>' +
      '<section class="card authForm" style="margin-top:14px">' +
      (REAL.mfaError ? '<div class="errBox">' + esc(REAL.mfaError) + '</div>' : '') +
      '<input class="inp" id="mfaCode" inputmode="numeric" autocomplete="one-time-code" placeholder="123456" maxlength="6">' +
      '<button class="btn pri" style="width:100%;padding:15px;margin-top:12px" ' + A('realMfaVerify') + '>تأكيد وفتح حساب الماستر</button>' +
      '<button class="btn ghost" style="width:100%;margin-top:8px" ' + A('realLogout') + '>تسجيل خروج</button>' +
      '</section></div>';
  }
  if(REAL.gate === 'subscriptionLocked'){
    const lock = ownSubscriptionLock() || {};
    const info = lock.info || {};
    const isCoach = REAL.profile && REAL.profile.role === 'coach';
    const title = info.state === 'paused' ? 'اشتراكك موقوف مؤقتًا'
      : info.state === 'upcoming' ? 'اشتراكك لسه ما بدأش'
      : 'اشتراكك انتهى';
    const managerLabel = isCoach ? 'الماستر' : 'الكوتش';
    const managerName = lock.managerName || managerLabel;
    const dateText = info.state === 'upcoming'
      ? 'اشتراكك هيبدأ في ' + fmtSubDate(info.startsOn) + ' وينتهي في ' + fmtSubDate(info.endsOn) + '.'
      : info.state === 'paused'
        ? 'الاشتراك موقوف وفاضل له ' + info.remaining + ' يوم محفوظة، وتاريخ النهاية هيترحّل لما يتفعّل تاني.'
        : 'اشتراكك انتهى في ' + fmtSubDate(info.endsOn) + '، وكان آخر يوم نشط هو تاريخ النهاية نفسه.';
    const msg = isCoach
      ? 'أهلًا، اشتراكي كمدرب على GYMK Coach انتهى وعايز أجدد.'
      : 'أهلًا كابتن، اشتراكي على GYMK Coach انتهى وعايز أجدد.';
    return head + '<h1>' + title + '</h1>' +
      '<p class="sub" style="max-width:560px;margin:0 auto">أهلًا يا ' + name + ' — ' + dateText +
      ' الحساب مقفول دلوقتي عن ' + (isCoach ? 'لوحة المدرب وبيانات متدربينك والبرامج والتمارين الخاصة' : 'برنامجك والفيديوهات والتسجيل وبياناتك التدريبية') +
      '، وبياناتك محفوظة. التجديد يدوي مع ' + managerLabel + ' (' + esc(managerName) + ') بعد الاتفاق/الدفع خارج التطبيق، وأول ما يتجدد الحساب هيفتح على طول.</p></section>' +
      '<section class="card authForm" style="margin-top:14px;text-align:center">' +
      '<p class="sub">حسابك: <b>' + esc(REAL.profile ? REAL.profile.display_name : '') + '</b>' +
      (REAL.profile && REAL.profile.username ? ' • اسم المستخدم: <span dir="ltr">' + esc(REAL.profile.username) + '</span>' : '') + '</p>' +
      '<div class="row" style="justify-content:center;margin-top:16px">' +
      (waNum(lock.managerWhatsapp)
        ? waBtn(lock.managerWhatsapp, msg, 'جدّد مع ' + managerLabel + ' واتساب')
        : '<span class="small">كلّم ' + managerLabel + ' للتجديد، وبعد ما يجدد دوس تحديث.</span>') +
      '<button class="btn pri" ' + (REAL.busy ? 'disabled ' : '') + A('realGateRefresh') + '>جدّدت — حدّث وافتح حسابي</button>' +
      '<button class="btn ghost" ' + A('realLogout') + '>تسجيل خروج</button></div>' + foot;
  }
  const map = {
    coachPending: ['حسابك مستني موافقة الماستر', 'طلب حساب المدرب وصل ✓ وجهازك الحالي (' + esc(REAL.deviceLabel) + ') اتسجل مع الطلب. لوحة المدرب والمتدربين والبرامج مش هتظهر غير لما الماستر يوافق على حسابك وجهازك الأول. كل مدرب له حساب واحد وجهاز واحد افتراضيًا.'],
    coachRejected: ['طلب حساب المدرب اترفض', 'الماستر رفض طلب حساب المدرب ده، فلوحة المدرب مش متاحة. لو ده غلط أو عندك حساب مدرب تاني، كلّم إدارة GYMK Coach وادخل بحسابك الأصلي.'],
    coachDisabled: ['حساب المدرب موقوف', 'الماستر وقّف دخول حساب المدرب ده. بياناتك ومتدربينك محفوظة، بس اللوحة مش هتفتح غير لما الماستر يفعّل حسابك تاني.'],
    coachDevicePending: ['الجهاز ده مستني موافقة الماستر', 'دخلت بحساب المدرب صح ✓ بس الجهاز ده (' + esc(REAL.deviceLabel) + ') مش هو الجهاز المعتمد. كل مدرب له جهاز واحد افتراضيًا، ولو عايز تفتح من لاب أو موبايل تاني لازم الماستر يوافق — يا إما كبديل للجهاز القديم أو كجهاز إضافي. لحد الموافقة، بيانات المدرب مش هتظهر من الجهاز ده.'],
    coachDeviceRejected: ['الماستر رفض الجهاز ده', 'طلب الجهاز ده (' + esc(REAL.deviceLabel) + ') اترفض من الماستر. ادخل من جهازك المعتمد، أو كلّم الماستر لو غيرت جهازك فعلًا.'],
    coachDeviceRevoked: ['موافقة الجهاز ده اتلغت', 'الماستر لغى موافقة الجهاز ده (' + esc(REAL.deviceLabel) + ')، فلوحة المدرب مش هتظهر منه. ادخل من جهازك المعتمد أو اطلب موافقة الماستر على الجهاز الجديد.'],
    disabled: ['حسابك موقوف مؤقتًا', 'المدرب وقّف دخول الحساب ده. برنامجك وتسجيلاتك محفوظة، بس مش هتقدر تدخل غير لما المدرب يفعّل حسابك تاني — كلّمه واتساب أو تليفون.'],
    pending: ['الجهاز ده مستني موافقة المدرب', 'دخلت باسم المستخدم وكلمة السر صح ✓ بس الجهاز ده (' + esc(REAL.deviceLabel) + ') لسه مش معتمد. أول ما مدربك يوافق على الجهاز من لوحته، دوس «حدّث وحاول تاني» وبرنامجك هيظهر على طول.'],
    rejected: ['الجهاز ده اترفض', 'المدرب رفض طلب الجهاز ده (' + esc(REAL.deviceLabel) + '). لو ده موبايلك فعلًا، كلّم مدربك يراجع الطلب ويوافق على جهازك، وبعدها دوس «حدّث وحاول تاني».'],
    revoked: ['موافقة الجهاز ده اتلغت', 'المدرب لغى موافقة الجهاز ده (' + esc(REAL.deviceLabel) + ')، فبرنامجك مش هيظهر منه. كلّم مدربك يوافق على جهازك تاني، وبعدها دوس «حدّث وحاول تاني».'],
    deviceError: ['ما قدرناش نتأكد من الجهاز', (REAL.gateMsg || 'حصلت مشكلة واحنا بنسجل جهازك.') + ' اتأكد من النت ودوس «حدّث وحاول تاني»، ولو فضلت كده كلّم مدربك.']
  };
  const g = map[REAL.gate] || map.deviceError;
  return head + '<h1>' + g[0] + '</h1><p class="sub" style="max-width:560px;margin:0 auto">' + g[1] + '</p></section>' +
    '<section class="card authForm" style="margin-top:14px;text-align:center">' +
    (S.authError ? '<div class="errBox">' + esc(S.authError) + '</div>' : '') +
    '<p class="sub">حسابك: <b>' + esc(REAL.profile ? REAL.profile.display_name : '') + '</b>' +
    (REAL.profile && REAL.profile.username ? ' • اسم المستخدم: <span dir="ltr">' + esc(REAL.profile.username) + '</span>' : '') +
    (REAL.profile && REAL.profile.role === 'coach' ? ' • حد الأجهزة المعتمدة: ' + esc(REAL.profile.allowed_device_limit || 1) : '') + '</p>' +
    actions + foot;
}
vAuth = function(){
  syncAuthRole();
  const p = pendingProfile() || {};
  if(!REAL.configured){
    return '<div class="authWrap"><section class="card hero authHero"><div class="authLogo">G</div>' +
      '<h1>GYMK Coach</h1><p class="sub">التطبيق جاهز في الكود، ولسه محتاج ربط قاعدة البيانات عشان الحسابات تشتغل بين الموبايلات.</p></section>' +
      '<section class="card authForm"><h2>إعداد مطلوب قبل التشغيل</h2>' +
      '<p class="sub">1) إنشاء مشروع Supabase منفصل. 2) تشغيل ملفات supabase SQL ونشر Edge Function إنشاء حسابات المتدربين. 3) تفعيل الدخول بالإيميل للمدرب وضبط Site URL وRedirect URLs على لينك التطبيق. 4) نسخ Project URL وanon key في config.js.</p>' +
      (REAL.inviteToken ? '<div class="okBox" style="margin-top:12px">فتحت لينك دعوة قديم — حساب المتدرب بيتعمل من مدربه باسم مستخدم وكلمة سر مؤقتة، والمتدرب بيدخل بيهم من «دخول المتدرب».</div>' : '') +
      '<p class="small" style="margin-top:12px">لحد ما الإعداد يخلص، مفيش حسابات حقيقية هنا.</p></section></div>';
  }
  if(REAL.gate && (REAL.profile || REAL.gate === 'biometricRequired')) return gateScreenHtml();
  if(REAL.needsProfile){
    const internal = REAL.user && isInternalEmail(REAL.user.email);
    if(internal){
      // A trainee login without a profile: never auto-create one here.
      return '<div class="authWrap"><section class="card hero authHero"><div class="authLogo">G</div>' +
        '<h1>حسابك لسه مش مكتمل</h1><p class="sub" style="max-width:560px;margin:0 auto">دخلت باسم المستخدم وكلمة السر، بس ملف المتدرب بتاعك لسه مش مربوط بمدرب. حساب المتدرب بيتعمل ويتربط من لوحة المدرب — كلّم مدربك يكمل إعداد حسابك، وبعدها سجل خروج وادخل تاني بنفس اسم المستخدم وكلمة السر.</p></section>' +
        '<section class="card authForm" style="margin-top:14px">' +
        (S.authError ? '<div class="errBox">' + esc(S.authError) + '</div>' : '') +
        '<button class="btn pri" style="width:100%;padding:15px" ' + A('realGateRefresh') + '>حدّث وحاول تاني</button>' +
        '<button class="btn ghost" style="width:100%;margin-top:8px" ' + A('realLogout') + '>تسجيل خروج</button>' +
        '</section></div>';
    }
    return '<div class="authWrap"><section class="card hero authHero"><div class="authLogo">G</div>' +
      '<h1>كمّل طلب حساب المدرب</h1><p class="sub">دخلت بالإيميل ✓ فاضل اسمك ورقم الواتساب بتاعك. بعد الحفظ حسابك وجهازك الحالي هيستنوا موافقة الماستر قبل ما لوحة المدرب تفتح.</p></section>' +
      '<section class="card authForm">' +
      (S.authError ? '<div class="errBox">' + esc(S.authError) + '</div>' : '') +
      '<p class="sub">حسابك هيبقى: <b>مدرب مستني موافقة الماستر</b> — كل مدرب له حساب واحد وجهاز واحد افتراضيًا، وبعد الموافقة هتعمل من لوحتك حساب لكل متدرب باسم مستخدم وكلمة سر مؤقتة.</p>' +
      '<div class="row">' + authField('realName', 'اسمك كمدرب', 'مثال: كابتن إسلام', 'text', p.name || '', 1) +
      authField('realWhats', 'رقم الواتساب (للتواصل)', '0100…', 'tel', p.whatsapp || '', 1) + '</div>' +
      '<p class="small" style="margin:10px 0">رقم الواتساب مش وسيلة دخول ومش بيظهر غير للمتدربين المرتبطين بيك. الإيميل للتأكيد واستعادة الحساب بس، والدخول باسم المستخدم وكلمة السر.</p>' +
      '<button class="btn pri" style="width:100%;padding:15px;font-size:15px" ' + A('realSaveProfile') + '>ابعت طلب حساب المدرب للماستر</button>' +
      '<button class="btn ghost" style="width:100%;margin-top:8px" ' + A('realLogout') + '>تسجيل خروج</button>' +
      '</section></div>';
  }
  const inviteNotice = REAL.inviteToken
    ? '<section class="card" style="margin-top:14px;border-color:rgba(251,191,36,.5)"><h2>فتحت لينك دعوة قديم</h2>' +
      '<p class="sub">لينكات الدعوة القديمة ما بقتش تعمل حساب متدرب. حساب المتدرب بيتعمل من مدربه باسم مستخدم وكلمة سر مؤقتة، والمتدرب بيدخل بيهم من تبويب <b>«دخول المتدرب»</b> تحت، وأول مرة بيغيّر كلمة السر. لو مدربك لسه ما بعتلكش اسم المستخدم وكلمة السر المؤقتة، كلّمه يبعتهم لك.</p>' +
      '<div class="row" style="margin-top:10px"><button class="btn gold" ' + A('realRole','trainee') + '>روح لدخول المتدرب</button>' +
      '<button class="btn ghost" ' + A('realCancelInvite') + '>تجاهل اللينك ده</button></div></section>'
    : (REAL.inviteInvalid
      ? '<section class="card" style="margin-top:14px;border-color:rgba(251,191,36,.5)"><h2>اللينك ده مش بصيغة صح</h2>' +
        '<p class="sub">الكود اللي في اللينك مش كود دعوة حقيقي. المدرب يدخل بالإيميل من تبويب «دخول المدرب»، والمتدرب يدخل باسم المستخدم وكلمة السر اللي مدربه عملهاله من تبويب «دخول المتدرب».</p>' +
        '<button class="btn gold" style="width:100%;margin-top:10px" ' + A('realCancelInvite') + '>تجاهل اللينك ده</button></section>'
      : '');
  const coachModeTabs =
    '<div class="authModes" role="tablist" aria-label="طريقة دخول المدرب">' +
      '<button type="button" class="btn ' + (REAL.authMode === 'signup' ? 'pri' : 'ghost') + '" ' + A('realAuthMode','signup') + '>حساب مدرب جديد</button>' +
      '<button type="button" class="btn ' + (REAL.authMode === 'password' ? 'pri' : 'ghost') + '" ' + A('realAuthMode','password') + '>الدخول بكلمة سر</button>' +
      '<button type="button" class="btn ' + (REAL.authMode === 'magic' ? 'pri' : 'ghost') + '" ' + A('realAuthMode','magic') + '>لينك الإيميل</button>' +
    '</div>';
  const coachNameWhats =
    '<div class="row">' +
      authField('realName', 'اسمك كمدرب', 'مثال: كابتن إسلام', 'text', authDraftValue('name', p.name || ''), 1) +
      authField('realWhats', 'رقم الواتساب', '0100…', 'tel', authDraftValue('whatsapp', p.whatsapp || ''), 1) +
    '</div>';
  const coachForm = coachModeTabs + (REAL.authMode === 'signup'
    ? '<p class="small" style="margin:0 0 10px">التسجيل بكود دعوة من الماستر بس، ومفيش إيميل تأكيد هيتبعت ولا حد إرسال هيوقفك. <b>الإيميل للتأكيد واستعادة الحساب بس، الدخول باسم المستخدم وكلمة السر.</b> بعد التسجيل حسابك وجهازك الأول هيستنوا موافقة الماستر.</p>' +
      '<div class="row"><div class="field half"><label class="f" for="coachInviteCode">كود الدعوة من الماستر</label>' +
      '<input class="inp" id="coachInviteCode" type="text" dir="ltr" style="text-align:left" placeholder="GYMK-XXXX-XXXX-XXXX" value="' +
      esc(authDraftValue('inviteCode', '')) + '" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false"></div>' +
      '<div class="field half"><label class="f" for="coachUsername">اسم المستخدم (للدخول)</label>' +
      '<input class="inp" id="coachUsername" type="text" dir="ltr" style="text-align:left" placeholder="coach.name" value="' +
      esc(authDraftValue('coachUsername', '')) + '" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false">' +
      '<span class="small">3 لـ 32 حرف: حروف إنجليزي صغيرة وأرقام و . أو _ أو - بس.</span></div></div>' +
      coachNameWhats +
      '<div class="row">' +
        authField('realEmail', 'إيميلك (للتأكيد واستعادة الحساب بس)', 'you@example.com', 'email', authDraftValue('email', p.email || ''), 1) +
      '</div>' +
      '<div class="row">' + passwordField('realPassword', 'اعمل كلمة سر للمدرب', 'new-password', 1, true) +
        passwordField('realPassword2', 'أكد كلمة السر', 'new-password', 1) + '</div>' +
      '<p class="small" style="margin:0 0 10px">كلمة السر 8 حروف على الأقل وفيها حروف وأرقام، وما تستخدمهاش في حسابات تانية. الكود بيشتغل مرة واحدة وصلاحيته 7 أيام، ولو مربوط برقم واتساب لازم تسجل بنفس الرقم.</p>' +
      '<button class="btn pri" style="width:100%;padding:15px;font-size:15px" ' + (REAL.busy ? 'disabled ' : '') + A('realPasswordSignup') + '>اعمل حسابي بكود الدعوة</button>'
    : REAL.authMode === 'password'
    ? '<div class="row"><div class="field half"><label class="f" for="realLoginId">اسم المستخدم أو الإيميل</label>' +
      '<input class="inp" id="realLoginId" type="text" dir="ltr" style="text-align:left" placeholder="username أو you@example.com" value="' +
      esc(authDraftValue('loginId', authDraftValue('coachUsername', p.email || ''))) + '" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false">' +
      '<span class="small">المدرب الجديد يدخل باسم المستخدم. الإيميل بديل للماستر والحسابات القديمة.</span></div>' +
      passwordField('realPassword', 'كلمة سر المدرب', 'current-password', 1) + '</div>' +
      '<button class="btn pri" style="width:100%;padding:15px;font-size:15px" ' + (REAL.busy ? 'disabled ' : '') + A('realPasswordLogin') + '>ادخل لوحة المدرب</button>' +
      '<p class="small" style="margin:12px 0 6px">لسه ما عندكش حساب؟ اطلب كود دعوة من الماستر وسجل من <b>«حساب مدرب جديد»</b> — من غير إيميل تأكيد.</p>'
    : coachNameWhats +
      '<div class="row">' +
        authField('realEmail', 'إيميل المدرب', 'you@example.com', 'email', authDraftValue('email', p.email || ''), 1) +
      '</div>' +
      '<button class="btn pri" style="width:100%;padding:15px;font-size:15px" ' + (REAL.busy ? 'disabled ' : '') + A('realSendEmail') + '>ابعت لي لينك دخول المدرب على الإيميل</button>' +
      '<p class="small" style="margin:12px 0 6px">لينك الإيميل بديل للماستر والحسابات القديمة بس. المدرب الجديد يسجل بكود دعوة من <b>«حساب مدرب جديد»</b> ويدخل باسم المستخدم وكلمة السر من غير ما يستنى إيميل.</p>');
  const traineeModeTabs =
    '<div class="authModes" role="tablist" aria-label="طريقة دخول المتدرب">' +
      '<button type="button" class="btn ' + (REAL.traineeAuthMode === 'login' ? 'pri' : 'ghost') + '" ' + A('realTraineeAuthMode','login') + '>عندي حساب</button>' +
      '<button type="button" class="btn ' + (REAL.traineeAuthMode === 'invite' ? 'pri' : 'ghost') + '" ' + A('realTraineeAuthMode','invite') + '>عندي كود دعوة من المدرب</button>' +
    '</div>';
  const traineeForm = traineeModeTabs + (REAL.traineeAuthMode === 'invite'
    ? '<p class="small" style="margin:0 0 10px">حط كود الدعوة اللي مدربك بعته لك واتساب، واعمل اسم مستخدم وكلمة سر من اختيارك. حسابك هيتربط بمدربك تلقائيًا، ومفيش إيميل تأكيد هيتبعت.</p>' +
      '<div class="row"><div class="field half"><label class="f" for="traineeInviteCode">كود الدعوة من المدرب</label>' +
      '<input class="inp" id="traineeInviteCode" type="text" dir="ltr" style="text-align:left" placeholder="GYMT-XXXX-XXXX-XXXX" value="' +
      esc(authDraftValue('traineeInviteCode', '')) + '" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false">' +
      '<span class="small">تقدر تلصق رسالة الواتساب كلها هنا وهنطلع الكود منها.</span></div>' +
      '<div class="field half"><label class="f" for="traineeInviteUsername">اسم المستخدم (للدخول)</label>' +
      '<input class="inp" id="traineeInviteUsername" type="text" dir="ltr" style="text-align:left" placeholder="mohamed.ali" value="' +
      esc(authDraftValue('traineeInviteUsername', '')) + '" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false">' +
      '<span class="small">3 لـ 32 حرف: حروف إنجليزي صغيرة وأرقام و . أو _ أو - بس.</span></div></div>' +
      '<div class="row">' +
        authField('traineeInviteName', 'اسمك', 'مثال: محمد علي', 'text', authDraftValue('traineeInviteName', ''), 1) +
        authField('traineeInviteWhats', 'رقم الواتساب', '0100…', 'tel', authDraftValue('traineeInviteWhats', ''), 1) +
      '</div>' +
      '<div class="row">' + passwordField('traineeInvitePassword', 'اعمل كلمة سر', 'new-password', 1, true) +
        passwordField('traineeInvitePassword2', 'أكد كلمة السر', 'new-password', 1) + '</div>' +
      '<p class="small" style="margin:0 0 10px">كلمة السر 8 حروف على الأقل وفيها حروف وأرقام. الكود بيشتغل مرة واحدة وصلاحيته 7 أيام، ولو مربوط برقم واتساب لازم تسجل بنفس الرقم. أول جهاز تدخل منه هيتربط بحسابك، وأي جهاز جديد بعد كده هيحتاج موافقة المدرب.</p>' +
      '<button class="btn gold" style="width:100%;padding:15px;font-size:15px" ' + (REAL.busy ? 'disabled ' : '') + A('realTraineeInviteSignup') + '>اعمل حسابي بكود الدعوة</button>'
    : '<div class="row"><div class="field half"><label class="f" for="traineeUsername">اسم المستخدم</label>' +
      '<input class="inp" id="traineeUsername" type="text" dir="ltr" style="text-align:left" placeholder="username" value="' +
      esc(authDraftValue('username', '')) + '" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false"></div>' +
      passwordField('traineePassword', 'كلمة السر', 'current-password', 1) + '</div>' +
      '<button class="btn gold" style="width:100%;padding:15px;font-size:15px" ' + (REAL.busy ? 'disabled ' : '') + A('realTraineeLogin') + '>ادخل حسابي كمتدرب</button>' +
      '<p class="small" style="margin:12px 0 6px">ادخل باسم المستخدم وكلمة السر اللي عملتهم بكود الدعوة، أو اللي مدربك عملهم لك. لو مدربك عملك كلمة سر مؤقتة، أول مرة هتغيّرها. لو دخلت من موبايل جديد، هتستنى موافقة المدرب على الجهاز. نسيت كلمة السر؟ كلّم مدربك يعملك كلمة سر مؤقتة جديدة. ولو لسه ما عندكش حساب ومعاك كود دعوة، دوس «عندي كود دعوة من المدرب» فوق.</p>');
  return '<div class="authWrap"><section class="card hero authHero"><div class="authLogo">G</div>' +
    '<h1>GYMK Coach</h1><p class="sub" style="max-width:640px;margin:0 auto">منظومة واحدة بحسابين: المدرب يدير متدربينه ويعمل لكل متدرب حسابه ويبعت برنامجه، والمتدرب يستلم برنامجه ويسجل تمرينه من موبايله.</p></section>' +
    inviteNotice +
    '<section class="card authForm" style="margin-top:14px">' +
    (S.authError ? '<div class="errBox">' + esc(S.authError) + '</div>' : '') +
    (REAL.authMsg ? '<div class="okBox" style="margin-bottom:12px">' + esc(REAL.authMsg) + '</div>' : '') +
    '<div class="grid two authTabs" role="tablist" aria-label="دخول المدرب أو المتدرب" style="margin-bottom:14px">' +
      authTabBtn('coach', 'دخول المدرب', 'باسم المستخدم وكلمة السر بعد موافقة الماستر، والتسجيل الجديد بكود دعوة منه.') +
      authTabBtn('trainee', 'دخول المتدرب', 'عندي حساب، أو عندي كود دعوة من المدرب أعمل بيه حسابي.') +
    '</div>' +
    (REAL.authRole === 'trainee' ? traineeForm : coachForm) +
    '</section></div>';
};


async function signInEmail(){
  const form = collectAuthForm('magic');
  if(!form) return;
  REAL.busy = true; S.authError = ''; REAL.authMsg = 'جاري إرسال لينك الدخول…'; render();
  const {error} = await REAL.sb.auth.signInWithOtp({email: form.email, options:{emailRedirectTo: appBase(), shouldCreateUser:true}});
  REAL.busy = false;
  if(error){ S.authError = errAr(error); REAL.authMsg = ''; }
  else REAL.authMsg = 'اتبعت لينك دخول المدرب لإيميلك ✓ افتح الإيميل من نفس الجهاز والمتصفح ودوس اللينك. لو ده حساب مدرب جديد أو جهاز جديد، هتستنى موافقة الماستر قبل ما اللوحة تفتح. بص في الـ Spam لو ما وصلش في دقيقة.';
  render();
}
async function invokeFunction(name, body){
  const {data, error} = await REAL.sb.functions.invoke(name,
    {body, headers: {'x-device-id': REAL.deviceId}});
  if(error){
    let payload = null;
    try{ if(error.context && error.context.clone) payload = await error.context.clone().json(); }catch(e){}
    if(!payload){ try{ if(error.context && error.context.json) payload = await error.context.json(); }catch(e){} }
    const err = (payload && (payload.error || payload)) || {};
    throw {code: err.code || error.code || '',
      message: err.message || error.message || 'الخدمة ما ردتش — اتأكد من النت وجرب تاني.'};
  }
  if(data && (data.error || data.ok === false)){
    const err = data.error || data;
    throw {code: err.code || '', message: err.message || 'العملية ما كملتش — جرب تاني.'};
  }
  return data || {};
}
async function signInPassword(){
  captureAuthDraft();
  const ident = coachLoginIdentifier(fieldVal('realLoginId'));
  const passwordEl = document.getElementById('realPassword');
  const password = passwordEl ? passwordEl.value : '';
  if(!ident.value){ S.authError = 'اكتب اسم المستخدم أو الإيميل عشان تدخل.'; render(); return; }
  if(!password){ S.authError = 'اكتب كلمة السر عشان تدخل.'; render(); return; }
  let email = ident.value;
  if(ident.kind === 'email'){
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || isInternalEmail(email)){
      S.authError = 'الإيميل مش مظبوط — راجعه، أو ادخل باسم المستخدم بتاعك.'; render(); return;
    }
  }else{
    const uErr = usernameError(ident.value);
    if(uErr){ S.authError = uErr; render(); return; }
  }
  REAL.authDraft = Object.assign({}, REAL.authDraft,
    {loginId: ident.value, coachUsername: ident.kind === 'username' ? ident.value : REAL.authDraft.coachUsername});
  REAL.busy = true; S.authError = ''; REAL.authMsg = 'جاري الدخول…'; render();
  try{
    let data;
    if(ident.kind === 'username'){
      // Secure server-side username login: the Edge Function resolves the
      // email internally and returns only session tokens, never the email.
      const login = await invokeFunction('coach-login',
        {username: ident.value, password});
      if(!login.session || !login.session.access_token || !login.session.refresh_token){
        throw {code:'INVALID_CREDENTIALS', message:'invalid login credentials'};
      }
      const set = await REAL.sb.auth.setSession({
        access_token: login.session.access_token,
        refresh_token: login.session.refresh_token
      });
      if(set.error) throw set.error;
      data = set.data;
    }else{
      const signed = await REAL.sb.auth.signInWithPassword({email, password});
      if(signed.error) throw signed.error;
      data = signed.data;
    }
    REAL.busy = false;
    clearPasswordInputs();
    REAL.user = data && data.user ? data.user : REAL.user;
    REAL.authMsg = '';
    await loadAccount(true);
  }catch(err){
    REAL.busy = false;
    clearPasswordInputs();
    S.authError = /invalid login credentials/i.test(String((err && err.message) || err))
      ? 'اسم المستخدم أو الإيميل أو كلمة السر مش صح — راجعهم وجرب تاني. لو نسيت كلمة السر، كلّم الماستر يعملك كلمة سر مؤقتة جديدة.'
      : errAr(err, 'coach');
    REAL.authMsg = '';
    render();
  }
}
function collectCoachCodeSignup(){
  captureAuthDraft();
  const code = normalizeCoachInviteCode(fieldVal('coachInviteCode'));
  const name = fieldVal('realName');
  const whats = fieldVal('realWhats');
  const email = fieldVal('realEmail').toLowerCase();
  const username = normalizeUsername(fieldVal('coachUsername'));
  const codeErr = coachInviteCodeError(code);
  if(codeErr){ S.authError = codeErr; render(); return null; }
  if(name.length < 2){ S.authError = 'اكتب اسمك كمدرب الأول.'; render(); return null; }
  if(!waE164(whats)){ S.authError = 'اكتب رقم واتسابك الصح بصيغة 0100… — كل مدرب له حساب واحد والماستر بيراجع الطلب بالرقم ده.'; render(); return null; }
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || isInternalEmail(email)){
    S.authError = 'اكتب إيميلك الصح — الإيميل للتأكيد واستعادة الحساب بس، والدخول باسم المستخدم وكلمة السر.';
    render(); return null;
  }
  const uErr = usernameError(username);
  if(uErr){ S.authError = uErr; render(); return null; }
  REAL.authDraft = Object.assign({}, REAL.authDraft,
    {inviteCode: code, name, whatsapp: whats, email, coachUsername: username, loginId: username});
  savePending({role:'coach', name, whatsapp: whats, email, invite: null});
  return {code, name, whats, email, username};
}
async function signUpPassword(){
  // Code-first coach signup: no confirmation/magic email is sent, so the
  // Supabase free email rate limit cannot block a new coach.
  const form = collectCoachCodeSignup();
  if(!form) return;
  const passwordEl = document.getElementById('realPassword');
  const confirmEl = document.getElementById('realPassword2');
  const password = passwordEl ? passwordEl.value : '';
  const confirm = confirmEl ? confirmEl.value : '';
  const invalid = validateNewPassword(password, confirm);
  if(invalid){ S.authError = invalid; render(); return; }
  REAL.busy = true; S.authError = '';
  REAL.authMsg = 'جاري إنشاء حساب المدرب بكود الدعوة…'; render();
  try{
    await invokeFunction('coach-invite-redeem', {
      code: form.code, name: form.name, whatsapp: waE164(form.whats),
      email: form.email, username: form.username, password
    });
  }catch(err){
    REAL.busy = false;
    clearPasswordInputs();
    S.authError = errAr(err, 'coach');
    REAL.authMsg = '';
    render();
    return;
  }
  // Account exists and is pending master approval. Sign in immediately so
  // the first device registers with the approval request.
  const {data, error} = await REAL.sb.auth.signInWithPassword(
    {email: form.email, password});
  REAL.busy = false;
  clearPasswordInputs();
  if(error){
    REAL.authMode = 'password';
    REAL.authMsg = 'اتعمل حساب المدرب ✓ ادخل دلوقتي باسم المستخدم وكلمة السر، وحسابك وجهازك الأول هيستنوا موافقة الماستر. مفيش إيميل تأكيد مطلوب.';
    S.authError = '';
    render();
    return;
  }
  REAL.user = data && data.user ? data.user : REAL.user;
  REAL.authMsg = '';
  await loadAccount(true);
}
async function signInTrainee(){
  captureAuthDraft();
  const username = normalizeUsername(fieldVal('traineeUsername'));
  const uErr = usernameError(username);
  if(uErr){ S.authError = uErr; render(); return; }
  const passwordEl = document.getElementById('traineePassword');
  const password = passwordEl ? passwordEl.value : '';
  if(!password){ S.authError = 'اكتب كلمة السر اللي مدربك بعتها لك عشان تدخل.'; render(); return; }
  REAL.authDraft = Object.assign({}, REAL.authDraft, {username});
  REAL.busy = true; S.authError = ''; REAL.authMsg = 'جاري الدخول باسم المستخدم…'; render();
  const {data, error} = await REAL.sb.auth.signInWithPassword({email: internalEmail(username), password});
  REAL.busy = false;
  clearPasswordInputs();
  if(error){ S.authError = errAr(error, 'trainee'); REAL.authMsg = ''; render(); return; }
  REAL.user = data && data.user ? data.user : REAL.user;
  REAL.authMsg = '';
  await loadAccount(true);
}
async function signUpTraineeWithInvite(){
  captureAuthDraft();
  const code = normalizeTraineeInviteCode(fieldVal('traineeInviteCode'));
  const name = fieldVal('traineeInviteName');
  const whats = fieldVal('traineeInviteWhats');
  const username = normalizeUsername(fieldVal('traineeInviteUsername'));
  const codeErr = traineeInviteCodeError(code);
  if(codeErr){ S.authError = codeErr; render(); return; }
  if(name.length < 2){ S.authError = 'اكتب اسمك الأول.'; render(); return; }
  if(!waE164(whats)){ S.authError = 'اكتب رقم واتسابك الصح بصيغة 0100… عشان مدربك يقدر يكلمك، ولو الدعوة مربوطة برقم لازم يكون نفس الرقم.'; render(); return; }
  const uErr = usernameError(username);
  if(uErr){ S.authError = uErr; render(); return; }
  const passwordEl = document.getElementById('traineeInvitePassword');
  const confirmEl = document.getElementById('traineeInvitePassword2');
  const password = passwordEl ? passwordEl.value : '';
  const confirm = confirmEl ? confirmEl.value : '';
  const invalid = validateNewPassword(password, confirm);
  if(invalid){ S.authError = invalid; render(); return; }
  REAL.authDraft = Object.assign({}, REAL.authDraft,
    {traineeInviteCode: code, traineeInviteName: name,
     traineeInviteWhats: whats, traineeInviteUsername: username, username});
  REAL.busy = true; S.authError = '';
  REAL.authMsg = 'جاري إنشاء حسابك بكود الدعوة وربطه بمدربك…'; render();
  let result;
  try{
    result = await invokeFunction('trainee-invite-redeem', {
      code, name, whatsapp: waE164(whats), username, password
    });
  }catch(err){
    REAL.busy = false;
    clearPasswordInputs();
    S.authError = errAr(err, 'trainee');
    REAL.authMsg = '';
    render();
    return;
  }
  const {data, error} = await REAL.sb.auth.signInWithPassword(
    {email: internalEmail(username), password});
  REAL.busy = false;
  clearPasswordInputs();
  if(error){
    REAL.traineeAuthMode = 'login';
    REAL.authMsg = 'اتعمل حسابك وارتبط بمدربك' + (result && result.coach_name ? ' كابتن ' + result.coach_name : '') + ' ✓ ادخل دلوقتي من «عندي حساب» باسم المستخدم وكلمة السر اللي عملتهم.';
    S.authError = '';
    render();
    return;
  }
  REAL.user = data && data.user ? data.user : REAL.user;
  REAL.authMsg = '';
  await loadAccount(true);
}
async function submitForcedPassword(){
  if(!REAL.user || !REAL.profile){ toast('سجل دخولك الأول'); return; }
  const passwordEl = document.getElementById('forcePassword');
  const confirmEl = document.getElementById('forcePassword2');
  const password = passwordEl ? passwordEl.value : '';
  const confirm = confirmEl ? confirmEl.value : '';
  if(!REAL.passwordChangedPendingComplete){
    const invalid = validateNewPassword(password, confirm);
    if(invalid){ S.authError = invalid; render(); return; }
  }
  REAL.busy = true; S.authError = ''; REAL.authMsg = 'جاري حفظ كلمة السر الجديدة…'; render();
  try{
    if(!REAL.passwordChangedPendingComplete){
      const {error} = await REAL.sb.auth.updateUser({password});
      if(error) throw error;
      REAL.passwordChangedPendingComplete = true;
    }
    const {error: rpcError} = await REAL.sb.rpc('complete_password_change');
    if(rpcError) throw rpcError;
    REAL.passwordChangedPendingComplete = false;
    if(REAL.profile) REAL.profile.must_change_password = false;
    REAL.gate = null; REAL.authMsg = ''; REAL.busy = false;
    clearPasswordInputs();
    toast(REAL.profile && REAL.profile.role === 'coach'
      ? 'اتغيّرت كلمة السر ✓ كمّل دخول المدرب بكلمة السر الجديدة'
      : 'اتغيّرت كلمة السر ✓ من دلوقتي ادخل باسم المستخدم وكلمة السر الجديدة');
    await loadAccount(true);
  }catch(err){
    REAL.busy = false;
    S.authError = REAL.passwordChangedPendingComplete
      ? 'كلمة السر اتغيّرت، بس تأكيد التغيير ما كملش: ' + errAr(err, 'trainee') + ' دوس «احفظ كلمة السر الجديدة وكمّل» تاني عشان نكمل التأكيد من غير ما تغيّرها من جديد.'
      : errAr(err, REAL.profile && REAL.profile.role === 'coach' ? 'coach' : 'trainee');
    REAL.authMsg = '';
    render();
  }
}
async function setAccountPassword(){
  if(!REAL.user || !REAL.profile){ toast('سجل دخولك الأول عشان تعمل كلمة سر لحسابك'); return; }
  const passwordEl = document.getElementById('setPassword');
  const confirmEl = document.getElementById('setPassword2');
  const password = passwordEl ? passwordEl.value : '';
  const confirm = confirmEl ? confirmEl.value : '';
  const invalid = validateNewPassword(password, confirm);
  REAL.passwordMsg = ''; REAL.passwordError = invalid;
  if(invalid){ render(); return; }
  REAL.busy = true; render();
  const {error} = await REAL.sb.auth.updateUser({password});
  REAL.busy = false;
  clearPasswordInputs();
  if(error){ REAL.passwordError = errAr(error); render(); return; }
  REAL.passwordError = '';
  REAL.passwordMsg = REAL.profile.role === 'trainee'
    ? 'اتحفظت كلمة سر حسابك ✓ من المرة الجاية ادخل باسم المستخدم وكلمة السر الجديدة على طول.'
    : 'اتحفظت كلمة سر حسابك ✓ من المرة الجاية تقدر تسجل خروج وتدخل باسم المستخدم أو الإيميل وكلمة السر على طول، من غير لينك إيميل.';
  render();
  toast('اتحفظت كلمة السر ✓ تقدر تدخل بيها من المرة الجاية');
}
async function saveProfile(preset){
  // Coach profile only. Trainee profiles are created by the coach through
  // the coach-trainee-admin Edge Function; this path must never create one.
  if(REAL.user && isInternalEmail(REAL.user.email)){
    S.authError = 'حساب المتدرب بيتعمل ويتربط من لوحة المدرب — كلّم مدربك يكمل إعداد حسابك.';
    REAL.needsProfile = true; render(); return false;
  }
  const p = preset || pendingProfile() || {};
  const name = (preset ? p.name : fieldVal('realName') || p.name || '').trim();
  const whatsRaw = preset ? p.whatsapp : fieldVal('realWhats') || p.whatsapp || '';
  if(name.length < 2){ S.authError = 'اكتب اسمك كمدرب الأول.'; REAL.needsProfile = true; render(); return false; }
  if(!waE164(whatsRaw)){ S.authError = 'اكتب رقم واتسابك الصح بصيغة 0100… — كل مدرب له حساب واحد والماستر بيراجع الطلب بالرقم ده.'; REAL.needsProfile = true; render(); return false; }
  const row = {id: REAL.user.id, role:'coach', display_name: name, whatsapp_e164: waE164(whatsRaw),
    email: REAL.user.email && !isInternalEmail(REAL.user.email) ? String(REAL.user.email).toLowerCase() : null};
  const {data, error} = await REAL.sb.from('profiles').insert(row).select().single();
  if(error){
    if(String(error.code) === '23505'){
      const got = await REAL.sb.from('profiles').select('*').eq('id', REAL.user.id).maybeSingle();
      if(got.data){ REAL.profile = got.data; REAL.needsProfile = false; return true; }
      S.authError = 'رقم الواتساب ده مستخدم في حساب مدرب تاني — كل مدرب له حساب واحد. ادخل بحسابك الأصلي أو كلّم الماستر.';
      REAL.needsProfile = true; render(); return false;
    }
    S.authError = errAr(error); REAL.needsProfile = true; render(); return false;
  }
  REAL.profile = data; REAL.needsProfile = false; clearPending();
  return true;
}

async function redeemInvite(token){
  const {data, error} = await REAL.sb.rpc('redeem_invite', {p_token: token});
  if(error){
    S.authError = errAr(error); REAL.needsInvite = true;
    const msg = String(error.message || '');
    if(msg.indexOf('TRAINEE_ONLY') >= 0){ REAL.inviteConflict = true; savePendingInvite({token, role:'trainee'}); }
    else if(/INVITE_USED|INVITE_EXPIRED|INVITE_REVOKED|INVITE_NOT_FOUND|ALREADY_LINKED/.test(msg)){
      REAL.inviteToken = null; REAL.inviteFromStorage = false; REAL.inviteConflict = false;
      clearPendingInvite();
      const pp = pendingProfile();
      if(pp) savePending(Object.assign({}, pp, {invite:null}));
      try{ history.replaceState(null, '', appBase()); }catch(e){}
    } else savePendingInvite({token, role:'trainee'});
    return false;
  }
  const row = Array.isArray(data) ? data[0] : data;
  if(row) REAL.coach = {id: row.coach_id, display_name: row.coach_name, whatsapp_e164: row.coach_whatsapp};
  REAL.inviteToken = null; REAL.needsInvite = false; REAL.inviteConflict = false; S.authError = ''; clearPendingInvite(); clearPending();
  try{ history.replaceState(null, '', appBase()); }catch(e){}
  toast('اتربطت بمدربك ' + ((row && row.coach_name) || '') + ' ✓ برنامجك هيظهر هنا أول ما يبعته');
  return true;
}

/* ---------- data mapping ---------- */
function defaultAi(goal){
  return {sex:'ذكر', age:28, height:175, weight:80, bf:'', goal: goal || 'بناء عضل',
    targetW:80, weeks:12, job:'مكتبي', steps:6000, trainDays:3, exp:'مبتدئ',
    equip:'جيم كامل', sleep:7, prefs:'', budget:'متوسطة', allergies:'لا يوجد',
    dislikes:'', flags:[], medNotes:''};
}
function pendingAssessments(){
  try{ return JSON.parse(localStorage.getItem('gymk_pending_assessments') || '[]'); }catch(e){ return []; }
}
function fmtDay(iso){
  try{ return new Date(iso + 'T12:00:00').toLocaleDateString('ar-EG', {weekday:'long', day:'numeric', month:'long'}); }
  catch(e){ return iso; }
}
function mapTrainee(profile, progRow, logs, nutritionRow, notes, checkins, levelRow){
  const programme = progRow ? clone(progRow.programme) : mkProg('لسه مفيش برنامج', 'هيتحدد مع المدرب', 6, [{name:'يوم 1', items:[]}]);
  if(!programme.days || !programme.days.length) programme.days = [{name:'يوم 1', items:[]}];
  programme.days.forEach((d, di) => { d.items = d.items || []; d.items.forEach((it, ii) => { if(!it.uid) it.uid = 'd' + di + 'i' + ii; if(it.customSnapshot) registerCustomSnapshot(it.customSnapshot); }); });
  const exLogs = (logs || []).filter(l => l.exercise_key.indexOf('__day__') !== 0);
  const recent = exLogs.filter(l => (Date.now() - new Date(l.log_date).getTime()) < 28 * 864e5);
  const adherence = recent.length ? Math.round(100 * recent.filter(l => l.completed).length / recent.length) : 0;
  const weekDone = [0,0,0,0,0,0,0];
  const now = new Date(); const satOffset = (now.getDay() + 1) % 7;
  const weekStart = new Date(now); weekStart.setDate(now.getDate() - satOffset); weekStart.setHours(0,0,0,0);
  (logs || []).forEach(l => {
    if(l.exercise_key.indexOf('__day__') !== 0 || !l.completed) return;
    const d = new Date(l.log_date + 'T12:00:00');
    if(d >= weekStart){ const idx = (d.getDay() + 1) % 7; weekDone[idx] = 1; }
  });
  const vol = [0,0,0,0,0,0];
  exLogs.forEach(l => {
    const weeksAgo = Math.floor((Date.now() - new Date(l.log_date).getTime()) / (7 * 864e5));
    if(weeksAgo >= 0 && weeksAgo < 6 && Array.isArray(l.sets))
      vol[5 - weeksAgo] += l.sets.filter(s => s && s.done).length;
  });
  const assess = pendingAssessments().find(a => a.name && profile.display_name &&
    a.name.trim() === profile.display_name.trim());
  const patterns = {1:[0],2:[0,3],3:[0,2,4],4:[0,1,3,4],5:[0,1,2,3,4],6:[0,1,2,3,4,5]};
  const daysCount = progRow ? programme.days.length : (assess ? assess.days : 3);
  const t = {
    id: profile.id, name: profile.display_name, whatsapp: profile.whatsapp_e164 || '',
    username: profile.username || '', mustChangePassword: !!profile.must_change_password,
    accessDisabled: !!profile.access_disabled, claimedAt: profile.claimed_at || null,
    lastLoginAt: profile.last_login_at || null,
    goal: (progRow && progRow.goal) || programme.goal || (assess && assess.goal) || 'لسه هيتحدد مع المدرب',
    level: (assess && assess.level) || 'هيتحدد مع المدرب',
    days: daysCount,
    constraint: (assess && assess.constraint) || (progRow ? 'برنامج منشور — تابع تسجيلاته' : 'جديد — مستني تقييم وجدول المدرب'),
    adherence, last: logs && logs.length ? fmtDay(logs[0].log_date) : 'لسه ما بدأش',
    sub: 'نشط', due: '—', program: programme, programSent: !!progRow,
    briefMeta: progRow ? (progRow.brief || {}) : null,
    weekDone, trainDays: patterns[Math.min(6, Math.max(1, daysCount))] || [0,2,4],
    logs: (logs || []).slice(0, 30).map(l => ({d: fmtDay(l.log_date),
      txt: l.exercise_key.indexOf('__day__') === 0
        ? 'أنهى اليوم ✓' + (Array.isArray(l.sets) && l.sets[0] && l.sets[0].note ? ' — ' + l.sets[0].note : '')
        : (l.completed ? 'أكمل ' : 'سجل ') + (l.exercise_name || 'تمرين')})),
    feedback: (notes || []).map(n => n.note),
    vol, prs: ['لسه مفيش PR مسجل'],
    ai: Object.assign(defaultAi(progRow && progRow.goal), assess && assess.ai ? clone(assess.ai) : {}),
    aiEdit: null,
    nutrition: nutritionRow ? Object.assign({}, nutritionRow.plan, {sent:true, approved:true}) : null,
    nutriAdh: checkins && checkins.length && checkins[0].nutrition_adherence != null ? checkins[0].nutrition_adherence : 0,
    weightLog: (checkins || []).filter(c => c.weight_kg).map(c => Number(c.weight_kg)),
    createdAt: profile.created_at || null,
    programmePublishedAt: progRow ? (progRow.published_at || progRow.created_at || null) : null,
    nutritionPublishedAt: nutritionRow ? (nutritionRow.published_at || nutritionRow.created_at || null) : null,
    rawLogs: (logs || []).slice(),
    rawCheckins: (checkins || []).slice()
  };
  if(progRow){ REAL.programmeIdByTrainee[t.id] = progRow.id; REAL.versionByTrainee[t.id] = progRow.version || 1; }
  if(levelRow) levelApplyToTrainee(t, levelRow);
  return t;
}
function hydrateTodayLogs(tid, logs){
  const today = new Date().toISOString().slice(0, 10);
  S.traineeLogs[tid] = S.traineeLogs[tid] || {};
  (logs || []).filter(l => l.log_date === today).forEach(l => {
    if(l.exercise_key.indexOf('__day__') === 0){
      if(l.completed) S.dayCompleted[tid] = true;
      const f = Array.isArray(l.sets) && l.sets[0] && typeof l.sets[0] === 'object' ? l.sets[0] : null;
      if(f && REAL.profile && tid === REAL.profile.id){
        S.session = Object.assign({rpe:7, fatigue:5, painLevel:0, painPlace:'', soreness:0,
          energy:'', mood:'', sleep:'', note:'', pain:''}, f);
        if(S.session.pain && !S.session.painPlace) S.session.painPlace = S.session.pain;
      }
      return;
    }
    const uid = l.exercise_key.split('|').slice(1).join('|');
    if(uid) S.traineeLogs[tid][uid] = {done: !!l.completed, sets: Array.isArray(l.sets) ? l.sets : []};
  });
}
async function loadCoachData(){
  const me = REAL.profile.id;
  const links = await REAL.sb.from('coach_clients').select('*').eq('coach_id', me).eq('status', 'active');
  if(links.error) throw links.error;
  const ids = (links.data || []).map(l => l.trainee_id);
  let profiles = [], programmes = [], logs = [], nutrition = [], notes = [], checkins = [];
  if(ids.length){
    const [pr, pg, lg, nu, nt, ck] = await Promise.all([
      REAL.sb.from('profiles').select('*').in('id', ids),
      REAL.sb.from('programmes').select('*').eq('coach_id', me).eq('status', 'published').order('published_at', {ascending:false}),
      REAL.sb.from('workout_logs').select('*').eq('coach_id', me).order('log_date', {ascending:false}).limit(500),
      REAL.sb.from('nutrition_plans').select('*').eq('coach_id', me).eq('status', 'published').order('published_at', {ascending:false}),
      REAL.sb.from('coach_notes').select('*').eq('coach_id', me).order('created_at', {ascending:false}),
      REAL.sb.from('check_ins').select('*').eq('coach_id', me).order('created_at', {ascending:false}).limit(200)
    ]);
    [pr, pg, lg, nu, nt, ck].forEach(r => { if(r.error) throw r.error; });
    profiles = pr.data || []; programmes = pg.data || []; logs = lg.data || [];
    nutrition = nu.data || []; notes = nt.data || []; checkins = ck.data || [];
  }
  REAL.devicesByTrainee = {}; REAL.pendingDevices = []; REAL.devicesError = '';
  if(ids.length){
    try{
      const dev = await REAL.sb.from('account_devices').select('*')
        .in('user_id', ids).order('created_at', {ascending:false});
      if(dev.error) throw dev.error;
      (dev.data || []).forEach(d => {
        (REAL.devicesByTrainee[d.user_id] = REAL.devicesByTrainee[d.user_id] || []).push(d);
        if(d.status === 'pending') REAL.pendingDevices.push(d);
      });
    }catch(err){
      // Devices table/RLS not live yet must not blank the whole coach board.
      REAL.devicesError = errAr(err);
    }
  }
  REAL.dashboardData = {logs, checkins, programmes, nutrition, links: links.data || []};
  REAL.workoutAiDecisions = []; REAL.workoutAiError = '';
  if(ids.length){
    const dec = await REAL.sb.from('workout_ai_decisions').select('*').eq('coach_id', me)
      .order('updated_at', {ascending:false}).limit(500);
    if(dec.error) REAL.workoutAiError = 'قرارات اقتراحات الذكاء الاصطناعي لسه محتاجة تفعيل قاعدة البيانات — الاقتراحات ظاهرة، لكن الحفظ مش هيكمل لحد التفعيل.';
    else REAL.workoutAiDecisions = dec.data || [];
  }
  await levelLoadForCoach(ids);
  await loadCustomExercises();
  trainees = profiles.map(p => mapTrainee(p,
    programmes.find(x => x.trainee_id === p.id),
    logs.filter(x => x.trainee_id === p.id),
    nutrition.find(x => x.trainee_id === p.id),
    notes.filter(x => x.trainee_id === p.id),
    checkins.filter(x => x.trainee_id === p.id),
    REAL.levelByTrainee[p.id] || null));
  trainees.forEach(t => hydrateTodayLogs(t.id, logs.filter(x => x.trainee_id === t.id)));
  const today = new Date().toISOString().slice(0, 10);
  S.checkins = new Set(logs.filter(l => l.log_date === today).map(l => l.trainee_id)).size;
  S.coachProfile = {name: REAL.profile.display_name, contact: REAL.profile.whatsapp_e164 || '', whatsapp: REAL.profile.whatsapp_e164 || ''};
  S.account = {role:'coach', coachId: REAL.profile.id, profileRole: REAL.profile.role, isMaster: isMasterProfile(REAL.profile),
    name: REAL.profile.display_name, contact: REAL.profile.whatsapp_e164 || ''};
  if(isMasterProfile(REAL.profile)) await loadMasterCoaches();
  await loadSubscriptions();
  S.mode = 'coach'; if(S.screen === 'trainee' && !S.selTrainee) S.screen = 'dash';
  if(!S.selTrainee || !trainees.find(t => t.id === S.selTrainee)) S.selTrainee = trainees.length ? trainees[0].id : null;
  S.aiTrainee = S.selTrainee;
}
async function loadTraineeData(){
  const me = REAL.profile.id;
  const links = await REAL.sb.from('coach_clients').select('*').eq('trainee_id', me).eq('status', 'active');
  if(links.error) throw links.error;
  const link = (links.data || [])[0] || null;
  REAL.needsInvite = !link;
  let coach = REAL.coach;
  if(link && (!coach || coach.id !== link.coach_id)){
    const cp = await REAL.sb.from('profiles').select('*').eq('id', link.coach_id).maybeSingle();
    if(cp.error) throw cp.error;
    coach = cp.data; REAL.coach = coach;
  }
  const [pg, lg, nu, ck] = await Promise.all([
    REAL.sb.from('programmes').select('*').eq('trainee_id', me).eq('status', 'published').order('published_at', {ascending:false}).limit(1),
    REAL.sb.from('workout_logs').select('*').eq('trainee_id', me).order('log_date', {ascending:false}).limit(300),
    REAL.sb.from('nutrition_plans').select('*').eq('trainee_id', me).eq('status', 'published').order('published_at', {ascending:false}).limit(1),
    REAL.sb.from('check_ins').select('*').eq('trainee_id', me).order('created_at', {ascending:false}).limit(50)
  ]);
  [pg, lg, nu, ck].forEach(r => { if(r.error) throw r.error; });
  REAL.dashboardData = {logs: lg.data || [], checkins: ck.data || [], programmes: pg.data || [], nutrition: nu.data || [], links: links.data || []};
  if(link) await levelLoadOwn();
  await loadSubscriptions();
  await loadCustomExercises();
  const self = mapTrainee(REAL.profile, (pg.data || [])[0], lg.data || [], (nu.data || [])[0], [], ck.data || [], REAL.ownLevelAssessment);
  trainees = [self];
  hydrateTodayLogs(me, lg.data || []);
  S.coachProfile = coach
    ? {name: coach.display_name, contact: coach.whatsapp_e164 || '', whatsapp: coach.whatsapp_e164 || ''}
    : {name: 'لسه ما ارتبطتش بمدرب', contact:'', whatsapp:''};
  S.account = {role:'trainee', traineeId: me, name: REAL.profile.display_name};
  S.mode = 'trainee'; S.screen = 'trainee'; S.selTrainee = me; S.trialTraineeId = me;
}
async function registerDeviceGate(){
  // Returns 'approved' when account data may load; otherwise sets REAL.gate
  // and returns the gate state. Fails closed: unknown/error never loads data.
  // Coach pending/rejected/disabled and extra-device states come from the
  // master-approval RPC gate; trainee states keep the coach-approval model.
  try{
    const {data, error} = await REAL.sb.rpc('register_current_device', {
      p_device_id: REAL.deviceId, p_label: REAL.deviceLabel,
      p_user_agent: String(navigator.userAgent || '').slice(0, 500)
    });
    if(error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    const status = row && (row.status || (row.device && row.device.status) ||
      (typeof row === 'string' ? row : ''));
    REAL.deviceStatus = status || null;
    if(row && typeof row === 'object'){
      if(row.coach_status !== undefined && REAL.profile) REAL.profile.coach_status = row.coach_status;
      if(row.allowed_device_limit !== undefined && REAL.profile)
        REAL.profile.allowed_device_limit = row.allowed_device_limit;
      if(row.access_disabled !== undefined && REAL.profile)
        REAL.profile.access_disabled = row.access_disabled;
      if(row.must_change_password !== undefined && REAL.profile)
        REAL.profile.must_change_password = row.must_change_password;
    }
    const rawGate = row && typeof row === 'object' ? (row.gate || status) : status;
    const state = REAL.profile && REAL.profile.role === 'coach'
      ? coachGateState(REAL.profile, rawGate)
      : (rawGate === 'mustChange' ? 'mustChange'
        : rawGate === 'disabled' ? 'disabled'
        : deviceGateState(status));
    if(state === 'approved'){
      try{ await REAL.sb.rpc('touch_last_login', {p_device_id: REAL.deviceId}); }catch(e){}
      REAL.gate = null; REAL.gateMsg = '';
      return 'approved';
    }
    if(state === 'unknown'){
      REAL.gate = 'deviceError';
      REAL.gateMsg = 'السيرفر رجّع حالة جهاز مش مفهومة، فوقفنا تحميل بياناتك احتياطيًا.';
      return REAL.gate;
    }
    REAL.gate = state; REAL.gateMsg = '';
    return state;
  }catch(err){
    REAL.gate = 'deviceError';
    REAL.gateMsg = errAr(err, REAL.profile && REAL.profile.role === 'coach' ? 'coach' : 'trainee');
    return REAL.gate;
  }
}
async function loadAccount(force){
  if(!REAL.user) return;
  if(!force && REAL.loadingFor === REAL.user.id) return;
  REAL.loadingFor = REAL.user.id;
  try{
    const {data, error} = await REAL.sb.from('profiles').select('*').eq('id', REAL.user.id).maybeSingle();
    if(error) throw error;
    REAL.profile = data || null;
    if(!REAL.profile){
      REAL.gate = null;
      const internal = isInternalEmail(REAL.user.email);
      const p = pendingProfile() || {};
      if(!internal && p.role === 'coach' && p.name && p.name.trim().length >= 2){
        if(await saveProfile(p)){ REAL.loadingFor = null; return loadAccount(true); }
      }
      REAL.needsProfile = true; S.account = null; render(); return;
    }
    REAL.needsProfile = false;
    // Second factor: biometric replaces the numeric code when registered.
    // Master TOTP factor is loaded only as a fallback on the same gate.
    if(isMasterProfile(REAL.profile) && !REAL.mfaVerified){
      try{
        const aal = await REAL.sb.auth.mfa.getAuthenticatorAssuranceLevel();
        if(!aal.error && aal.data && aal.data.nextLevel === 'aal2' && aal.data.currentLevel !== 'aal2'){
          const listed = await REAL.sb.auth.mfa.listFactors();
          const factor = !listed.error && listed.data
            ? (listed.data.totp || []).find(f => f.status === 'verified') : null;
          if(factor) REAL.mfaFactorId = factor.id;
        }
      }catch(e){}
    }
    if(await biometricGateNeeded()){
      REAL.gate = 'biometricRequired'; S.account = null; render(); return;
    }
    if(isMasterProfile(REAL.profile) && REAL.mfaFactorId && !REAL.mfaVerified &&
       REAL.biometricUnlockedFor !== REAL.user.id){
      REAL.gate = 'mfaRequired'; S.account = null; render(); return;
    }
    if(REAL.profile.role === 'trainee'){
      S.account = null;
      if(REAL.profile.access_disabled){
        REAL.gate = 'disabled'; REAL.gateMsg = ''; render(); return;
      }
      if(REAL.profile.must_change_password){
        REAL.gate = 'mustChange'; render(); return;
      }
      const state = await registerDeviceGate();
      if(state !== 'approved'){ render(); return; }
      await loadSubscriptions();
      if(ownSubscriptionLock()){
        REAL.gate = 'subscriptionLocked'; S.account = null; trainees = []; render(); return;
      }
      // Legacy invite link opened by an already-issued trainee account:
      // redeeming only links this existing account, it creates nothing.
      if(REAL.inviteToken) await redeemInvite(REAL.inviteToken);
      await loadTraineeData();
      await refreshPasskeys();
      render();
      return;
    }
    S.account = null;
    const coachState = await registerDeviceGate();
    if(coachState !== 'approved'){ render(); return; }
    await loadSubscriptions();
    if(ownSubscriptionLock()){
      REAL.gate = 'subscriptionLocked'; S.account = null; trainees = []; render(); return;
    }
    if(REAL.inviteToken){
      REAL.inviteConflict = true;
      savePendingInvite({token: REAL.inviteToken, role:'trainee'});
    }
    await loadCoachData();
    await refreshPasskeys();
    render();
  }catch(err){
    S.authError = errAr(err, REAL.profile && REAL.profile.role === 'trainee' ? 'trainee' : 'coach');
    if(REAL.profile && isCoachLikeProfile(REAL.profile) && !S.account) REAL.gate = REAL.gate || 'deviceError';
    if(!REAL.profile || REAL.gate){ S.account = null; }
    render(); toast(S.authError);
  }finally{ REAL.loadingFor = null; }
}

async function logout(){
  const keepInvite = isValidInviteToken(REAL.inviteToken) ? REAL.inviteToken : null;
  const prevRole = REAL.profile && REAL.profile.role;
  try{ if(REAL.sb) await REAL.sb.auth.signOut(); }catch(e){}
  REAL.user = null; REAL.profile = null; REAL.coach = null; REAL.needsProfile = false; REAL.needsInvite = false;
  REAL.gate = null; REAL.gateMsg = ''; REAL.deviceStatus = null; REAL.passwordChangedPendingComplete = false;
  REAL.biometricUnlockedFor = null; REAL.passkeys = null; REAL.recoveryCodes = []; REAL.showFallback = false; REAL.mfaVerified = false; REAL.mfaFactorId = null;
  REAL.devicesByTrainee = {}; REAL.pendingDevices = []; REAL.devicesError = '';
  REAL.credSuccess = null; REAL.credDraft = {}; REAL.credError = ''; REAL.adminError = '';
  REAL.resetFor = null; REAL.resetDraft = {};
  REAL.masterCoaches = []; REAL.masterError = ''; REAL.masterResetFor = null;
  REAL.masterResetDraft = {}; REAL.masterLimitDraft = {}; REAL.masterCredSuccess = null;
  REAL.subscriptions = []; REAL.subscriptionsReady = false; REAL.subscriptionsError = '';
  REAL.masterSubSummary = []; REAL.subDrafts = {}; REAL.subOpenFor = null; REAL.subBusy = ''; REAL.lockInfo = null;
  S.customExercises = []; S.customSetupNeeded = false; S.customLoadError = ''; REAL.customSignedUrls = {}; REAL.customDraft = null;
  REAL.inviteConflict = false; REAL.passwordMsg = ''; REAL.passwordError = '';
  REAL.authDraft = {username: (REAL.authDraft && REAL.authDraft.username) || ''};
  S.account = null; trainees = []; S.screen = 'dash'; S.mode = 'coach'; S.railSection = null;
  REAL.authRole = keepInvite ? 'trainee' : (prevRole === 'trainee' ? 'trainee' : 'coach');
  clearPending();
  if(keepInvite){
    REAL.inviteToken = keepInvite; REAL.authRole = 'trainee';
    savePendingInvite({token: keepInvite, role:'trainee'});
    S.authError = '';
    REAL.authMsg = 'سجلت خروج من حساب المدرب ✓ المتدرب يدخل من «دخول المتدرب» باسم المستخدم وكلمة السر اللي المدرب عملهاله — لينك الدعوة القديم ما بيعملش حساب.';
  }
  render(); window.scrollTo({top:0});
}

switchAccount = function(){ logout(); };

/* ---------- invite / publish / logs ---------- */
createInvite = async function(){
  const name = fieldVal('inviteName'), phone = fieldVal('invitePhone');
  if(!name){ toast('اكتب اسم العميل الأول عشان الدعوة تبقى خاصة بيه'); const el = document.getElementById('inviteName'); if(el) el.focus(); return; }
  if(phone && !waE164(phone)){ toast('رقم واتساب العميل مش مظبوط — اكتبه بصيغة 0100… أو سيبه فاضي'); return; }
  const {data, error} = await REAL.sb.rpc('create_invite', {
    p_trainee_name: name, p_trainee_whatsapp: waE164(phone), p_expires_days: 7});
  if(error){ toast(errAr(error)); return; }
  const row = Array.isArray(data) ? data[0] : data;
  const link = inviteLink(row.token);
  S.pendingInvite = {code: row.token, link, name, phone, traineeId: null,
    coachName: REAL.profile.display_name,
    status: 'مستنية التفعيل — اللينك صالح لحد ' + new Date(row.expires_at).toLocaleDateString('ar-EG')};
  S.inviteCode = link; S.authCode = row.token;
  render();
  jumpTo(S.screen === 'assign' ? 'as-new' : 'dash-invite');
  toast('اتعمل لينك دعوة قديم خاص بـ ' + name + ' للنسخ بس — حساب المتدرب نفسه بيتعمل من «اعمل حساب متدرب» باسم مستخدم وكلمة سر مؤقتة');
};
inviteText = function(){
  const inv = S.pendingInvite;
  if(!inv) return S.inviteCode;
  const coach = String(inv.coachName || '').replace(/^كابتن\s+/, '');
  return 'أهلًا ' + inv.name + '، أنا كابتن ' + coach + '.\n' +
    'ده لينك برنامجك على GYMK Coach:\n' + inv.link + '\n' +
    'افتح اللينك وسجل بإيميلك، وضيف رقم الواتساب في ملفك.\n' +
    'ولو طلب كود الدعوة، انسخ الكود ده:\n' + inv.code;
};
function copyInvitePart(text, doneMsg, failMsg){
  const done = () => toast(doneMsg);
  const fail = () => toast(failMsg);
  if(navigator.clipboard && navigator.clipboard.writeText)
    navigator.clipboard.writeText(text).then(done).catch(() => copyFallback(text, done, fail));
  else copyFallback(text, done, fail);
}
copyInviteCode = function(){
  const code = S.pendingInvite ? S.pendingInvite.code : S.authCode;
  copyInvitePart(code, 'اتنسخ كود الدعوة ✓ الصقه زي ما هو', 'النسخ ما اشتغلش — انسخ الكود يدويًا من الكارت');
};
copyInviteLink = function(){
  const link = S.pendingInvite ? S.pendingInvite.link : S.inviteCode;
  copyInvitePart(link, 'اتنسخ لينك الدعوة ✓ ابعته للمتدرب', 'النسخ ما اشتغلش — انسخ اللينك يدويًا من الكارت');
};
copyInvite = function(){ copyInviteLink(); };
copyInviteText = function(){
  copyInvitePart(inviteText(), 'اتنسخت رسالة الدعوة ✓ الصقها في واتساب وابعتها للمتدرب',
    'النسخ ما اشتغلش — انسخ الكود أو اللينك من الكارت يدويًا');
};
tryInviteAsTrainee = function(){
  toast('حساب المتدرب بيتعمل من «اعمل حساب متدرب» باسم مستخدم وكلمة سر مؤقتة — ابعتهاله واتساب وهو يدخل بيهم');
  copyInviteLink();
};
const _confirmAssign = confirmAssign;
confirmAssign = async function(){
  const total = progTotal(S.builder);
  const emptyDay = S.builder.days.find(d => !d.items.length);
  if(!S.assignSel.length || total === 0 || emptyDay){ _confirmAssign(); return; }
  const rows = S.assignSel.map(id => {
    const t = trainees.find(x => x.id === id);
    const programme = clone(S.builder); programme.weeks = S.assignWeeks; programme.days.forEach(d => d.items.forEach(it => { const snap = customSnapshot(exById(it.exId)); if(snap) it.customSnapshot = snap; }));
    return {coach_id: REAL.profile.id, trainee_id: id, title: S.builder.name, goal: S.builder.goal,
      brief: {start: S.assignDate, weeks: S.assignWeeks, msg: S.assignMsg,
              text: briefText(S.builder, t, {start: S.assignDate, weeks: S.assignWeeks, msg: S.assignMsg})},
      programme, status: 'published', version: (REAL.versionByTrainee[id] || 0) + 1,
      published_at: new Date().toISOString()};
  });
  const {data, error} = await REAL.sb.from('programmes').insert(rows).select('id,trainee_id,version');
  if(error){ toast('ما اتبعتش — ' + errAr(error)); return; }
  (data || []).forEach(r => { REAL.programmeIdByTrainee[r.trainee_id] = r.id; REAL.versionByTrainee[r.trainee_id] = r.version; });
  _confirmAssign();
  setTimeout(() => toast('اتنشر البرنامج واتحفظ ✓ هيظهر عند المتدرب على موبايله أول ما يفتح حسابه'), 400);
};

const _approveSplitAndSendLocal = approveSplitAndSend;
approveSplitAndSend = async function(ctx, name){
  const key = splitSendKey(ctx, name);
  if(S.splitSendBusy || S.splitSendDone[key]) return;
  const prep = prepareSplitProgramme(ctx, name);
  if(prep.error) throw new Error(prep.error);
  if(!REAL.profile || !isCoachLikeProfile(REAL.profile)){
    throw new Error('سجل دخول كمدرب معتمد الأول عشان تحفظ وتعتمد وتبعت الجدول');
  }
  const t = prep.t, programme = prep.programme;
  if(t.programSent){
    const ok = await askConfirm(
      'عند ' + t.name + ' جدول منشور حاليًا. لو كملت، تقسيمة «' + name + '» هتتحفظ وتتعتمد وتتبعت له وتستبدل/تحدّث الجدول اللي شايفه. تكمل؟',
      {title:'استبدال جدول المتدرب الحالي؟', confirmLabel:'أيوه، احفظ واعتمد وابعت', cancelLabel:'لا، خليه زي ما هو'});
    if(!ok) return;
  }
  if(S.splitSendBusy || S.splitSendDone[key]) return;
  S.splitSendBusy = key; refreshSplitCtx(ctx);
  try{
    const start = new Date().toISOString().slice(0, 10);
    const publishProgramme = clone(programme);
    publishProgramme.days.forEach(d => d.items.forEach(it => {
      const snap = customSnapshot(exById(it.exId));
      if(snap) it.customSnapshot = snap;
    }));
    const row = {
      coach_id: REAL.profile.id,
      trainee_id: t.id,
      title: programme.name,
      goal: programme.goal,
      brief: {start, weeks: programme.weeks, msg: S.assignMsg,
        text: briefText(programme, t, {start, weeks: programme.weeks, msg: S.assignMsg})},
      programme: publishProgramme,
      status: 'published',
      version: (REAL.versionByTrainee[t.id] || 0) + 1,
      published_at: new Date().toISOString()
    };
    const {data, error} = await REAL.sb.from('programmes').insert(row).select('id,trainee_id,version').single();
    if(error) throw error;
    if(data){ REAL.programmeIdByTrainee[t.id] = data.id; REAL.versionByTrainee[t.id] = data.version; }
    applySentSplit(t, programme);
    S.splitSendDone[key] = true;
    toast('اتحفظ واعتمد واتبعت جدول «' + name + '» لـ ' + t.name + ' ✓ هيظهر عنده أول ما يفتح حسابه');
  }catch(err){
    throw new Error('الجدول ما اتبعتش — ' + errAr(err));
  }finally{
    S.splitSendBusy = '';
    refreshSplitCtx(ctx);
  }
};
function persistLog(tid, it, day){
  if(!REAL.profile || REAL.profile.role !== 'trainee' || tid !== REAL.profile.id) return;
  const programmeId = REAL.programmeIdByTrainee[tid];
  if(!programmeId || !REAL.coach) return;
  const st = tState(tid, it);
  const row = {trainee_id: tid, coach_id: REAL.coach.id, programme_id: programmeId,
    log_date: new Date().toISOString().slice(0, 10),
    day_key: day ? day.name : '', exercise_key: (day ? day.name : '') + '|' + it.uid,
    exercise_name: exById(it.exId).name, sets: clone(st.sets), completed: !!st.done};
  REAL.sb.from('workout_logs').upsert(row, {onConflict: 'trainee_id,programme_id,log_date,exercise_key'})
    .then(({error}) => { if(error) toast('التسجيل ما اتحفظش على السيرفر — ' + errAr(error)); });
}
const _logSet = logSet, _toggleSet = toggleSet, _toggleExerciseDone = toggleExerciseDone, _completeDay = completeDay;
logSet = function(tid, uid, j, k, v){
  _logSet(tid, uid, j, k, v);
  clearTimeout(REAL.persistTimers[uid]);
  REAL.persistTimers[uid] = setTimeout(() => { const f = findItem(tid, uid); if(f.it) persistLog(tid, f.it, f.day); }, 800);
};
toggleSet = function(tid, uid, j){ _toggleSet(tid, uid, j); const f = findItem(tid, uid); if(f.it) persistLog(tid, f.it, f.day); };
toggleExerciseDone = function(tid, uid){ _toggleExerciseDone(tid, uid); const f = findItem(tid, uid); if(f.it) persistLog(tid, f.it, f.day); };
completeDay = async function(tid){
  const session = clone(S.session);
  const t = trainees.find(x => x.id === tid);
  const day = t && t.program.days[Math.min(Math.max(0, Number(S.traineeDayIdx) || 0), t.program.days.length - 1)];
  _completeDay(tid);
  if(!REAL.profile || REAL.profile.role !== 'trainee' || tid !== REAL.profile.id || !day) return;
  day.items.forEach(it => persistLog(tid, it, day));
  const programmeId = REAL.programmeIdByTrainee[tid];
  if(programmeId && REAL.coach){
    const {error} = await REAL.sb.from('workout_logs').upsert({
      trainee_id: tid, coach_id: REAL.coach.id, programme_id: programmeId,
      log_date: new Date().toISOString().slice(0, 10), day_key: day.name,
      exercise_key: '__day__|' + day.name, exercise_name: 'إنهاء اليوم — ' + day.name,
      sets: [{rpe: Number(session.rpe) || null, fatigue: Number(session.fatigue) || null,
        painLevel: Number(session.painLevel) || 0, painPlace: String(session.painPlace || ''),
        soreness: Number(session.soreness) || 0, energy: String(session.energy || ''),
        mood: String(session.mood || ''), sleep: String(session.sleep || ''),
        note: String(session.note || ''),
        pain: Number(session.painLevel) ? ((session.painPlace || 'ألم') + ' ' + session.painLevel + '/10') : ''}],
      completed: true
    }, {onConflict: 'trainee_id,programme_id,log_date,exercise_key'});
    if(error) toast('إنهاء اليوم ما وصلش للمدرب — ' + errAr(error));
    else toast('وصل للمدرب ✓ تسجيلك محفوظ وهيشوفه في ملفك عنده');
  }
};
const _sendNutrition = sendNutrition;
sendNutrition = async function(){
  const t = trainees.find(x => x.id === S.aiTrainee);
  if(!t || !t.nutrition || !t.nutrition.approved){ _sendNutrition(); return; }
  const {error} = await REAL.sb.from('nutrition_plans').insert({
    coach_id: REAL.profile.id, trainee_id: t.id, title: 'خطة تغذية',
    plan: Object.assign({}, t.nutrition, {sent:true}), status: 'published',
    published_at: new Date().toISOString()});
  if(error) throw new Error('خطة التغذية ما اتبعتتش — ' + errAr(error));
  _sendNutrition();
};
const _nutriCheck = nutriCheck, _logWeight = logWeight, _addCoachNote = addCoachNote;
nutriCheck = async function(tid, label, delta){
  if(!REAL.profile || REAL.profile.role !== 'trainee' || tid !== REAL.profile.id){
    toast('دي معاينة من حساب المدرب — المتدرب نفسه هو اللي يسجل التزامه من حسابه'); return;
  }
  _nutriCheck(tid, label, delta);
  if(REAL.coach){
    const t = trainees.find(x => x.id === tid);
    const {error} = await REAL.sb.from('check_ins').insert({
      trainee_id: tid, coach_id: REAL.coach.id, nutrition_adherence: t ? t.nutriAdh : null, notes: label});
    if(error) toast('التشيك-إن ما اتحفظش — ' + errAr(error));
  }
};
logWeight = async function(tid){
  if(!REAL.profile || REAL.profile.role !== 'trainee' || tid !== REAL.profile.id){
    toast('دي معاينة من حساب المدرب — المتدرب نفسه هو اللي يسجل وزنه من حسابه'); return;
  }
  const v = parseFloat(document.getElementById('wLog').value);
  _logWeight(tid);
  if(v && REAL.coach){
    const {error} = await REAL.sb.from('check_ins').insert({trainee_id: tid, coach_id: REAL.coach.id, weight_kg: v});
    if(error) toast('الوزن ما اتحفظش على السيرفر — ' + errAr(error));
  }
};
addCoachNote = async function(id){
  const inp = $('#coachNote'); const v = inp ? inp.value.trim() : '';
  if(!v){ toast('اكتب الملحوظة الأول'); return; }
  const {error} = await REAL.sb.from('coach_notes').insert({coach_id: REAL.profile.id, trainee_id: id, note: v});
  if(error){ toast('الملحوظة ما اتحفظتش — ' + errAr(error)); return; }
  _addCoachNote(id);
};
function savePendingAssessment(){
  const a = assessCalc();
  if(!a){ toast('دخّل وزن وطول وعمر منطقيين الأول'); return null; }
  const p = S.assess, name = (p.name || '').trim() || 'عميل جديد';
  const whatsapp = String(p.whatsapp || '').trim();
  const list = pendingAssessments().filter(x => x.name !== name);
  list.push({name, whatsapp, goal: a.goal, level: p.exp, days: +p.trainDays || 3,
    constraint: p.medNotes || (p.flags.length ? p.flags.join('، ') : 'عميل جديد — أول أسبوع تقييم'),
    ai: clone(a.t.ai)});
  try{ localStorage.setItem('gymk_pending_assessments', JSON.stringify(list)); }catch(e){}
  return {a, name, whatsapp};
}
function assessInvite(){
  const saved = savePendingAssessment();
  if(!saved) return;
  REAL.traineeInviteDraft = {name: saved.name, whatsapp: saved.whatsapp};
  REAL.traineeInviteError = '';
  go('dash');
  setTimeout(() => {
    jumpTo('dash-invite');
    const el = document.getElementById('traineeInviteCoachWhats');
    if(el && !saved.whatsapp) el.focus();
  }, 90);
  toast('اتحفظ تقييم ' + saved.name + ' واتنقل اسمه وواتسابه لكارت الدعوة — دوس «اعمل دعوة لمتدرب» وبعدها ابعتها واتساب. مفيش حاجة اتبعتت تلقائيًا');
}
function assessCreateAccount(){
  const saved = savePendingAssessment();
  if(!saved) return;
  REAL.credDraft = Object.assign({}, REAL.credDraft, {name: saved.name, whatsapp: saved.whatsapp});
  REAL.credError = '';
  go('dash');
  setTimeout(() => {
    jumpTo('cred-create');
    const el = document.getElementById('credUsername');
    if(el) el.focus();
  }, 90);
  toast('اتحفظ تقييم ' + saved.name + ' واتنقل اسمه وواتسابه لإنشاء الحساب — اعمل اسم مستخدم وكلمة سر مؤقتة وابعتها له بنفسك');
}
assessAdd = assessInvite;

const _vAI = vAI, _vTrainee = vTrainee;
vAI = function(){
  // Zero linked trainees is a working state, not a dead end: _vAI renders
  // the full new-client assessment inside the assistant itself.
  if(trainees.length && !trainees.find(t => t.id === S.aiTrainee)) S.aiTrainee = trainees[0].id;
  return _vAI();
};
vTrainee = function(){
  if(REAL.profile && REAL.profile.role === 'trainee' && REAL.needsInvite){
    return '<h1>حسابك يا ' + esc(REAL.profile.display_name.split(' ')[0]) + '</h1>' +
      '<section class="card waitCard"><span class="bigIco">' + railIcon('mail', 32) + '</span>' +
      '<h2>حسابك موجود — لسه ما ارتبطتش بمدرب</h2>' +
      '<p class="sub" style="max-width:540px;margin:0 auto">انت داخل باسم المستخدم وكلمة السر صح، بس حسابك لسه مش مربوط بمدرب، فبرنامجك لسه ما ظهرش. الربط بيتم من لوحة المدرب لما يعمل حسابك عنده — كلّم مدربك يكمل ربط حسابك، وبعدها دوس تحديث البيانات. لو معاك لينك دعوة قديم من مدربك، الصقه هنا وهيتربط حسابك الحالي بيه من غير ما يتعمل حساب جديد.</p>' +
      (S.authError ? '<div class="errBox" style="margin-top:12px">' + esc(S.authError) + '</div>' : '') +
      '<div class="row" style="margin-top:16px"><div class="field" style="flex:1;min-width:200px">' +
      '<label class="f" for="realInviteCode2">لينك الدعوة القديم أو الكود (اختياري)</label>' +
      '<input class="inp" id="realInviteCode2" placeholder="الصق رسالة الدعوة أو اللينك أو الكود gymk_…"></div>' +
      '<button class="btn gold" style="margin-top:18px" ' + A('realRedeemManual') + '>اربط حسابي بالدعوة</button></div>' +
      '<div class="row" style="justify-content:center;margin-top:14px">' +
      '<button class="btn pri" ' + A('realRefresh') + '>تحديث البيانات</button>' +
      '<button class="btn" ' + A('go','lib') + '>اتفرج على مكتبة التمارين</button>' +
      '<button class="btn ghost" ' + A('realLogout') + '>تسجيل خروج</button></div></section>';
  }

  if(!trainees.length)
    return '<section class="card waitCard"><h2>لسه مفيش متدربين مرتبطين بيك</h2>' +
      '<p class="sub">اعمل حساب متدرب من الرئيسية باسم مستخدم وكلمة سر مؤقتة وابعتها له واتساب.</p>' +
      '<button class="btn pri" style="margin-top:14px" ' + A('go','dash') + '>روح للرئيسية واعمل حساب متدرب</button></section>';
  return _vTrainee();
};



/* ---------- coach-issued trainee credentials + devices ---------- */
function fmtDateTime(iso){
  if(!iso) return '';
  try{ return new Date(iso).toLocaleString('ar-EG', {day:'numeric', month:'long', hour:'numeric', minute:'2-digit'}); }
  catch(e){ return String(iso); }
}
function copyText(text, doneMsg){
  copyInvitePart(text, doneMsg, 'النسخ ما اشتغلش — انسخها يدويًا من الكارت');
}
function captureCredDraft(){
  const map = {credName:'name', credWhats:'whatsapp', credUsername:'username', credTempPass:'tempPassword'};
  const d = Object.assign({}, REAL.credDraft || {});
  Object.keys(map).forEach(id => { const el = document.getElementById(id); if(el) d[map[id]] = el.value; });
  REAL.credDraft = d;
  return d;
}
function captureMasterInviteDraft(){
  const d = Object.assign({name:'', whatsapp:''}, REAL.masterInviteDraft || {});
  const nameEl = document.getElementById('masterInviteName');
  const whatsEl = document.getElementById('masterInviteWhats');
  if(nameEl) d.name = nameEl.value;
  if(whatsEl) d.whatsapp = whatsEl.value;
  REAL.masterInviteDraft = d;
  return d;
}
function captureTraineeInviteDraft(){
  const d = Object.assign({name:'', whatsapp:''}, REAL.traineeInviteDraft || {});
  const nameEl = document.getElementById('traineeInviteCoachName');
  const whatsEl = document.getElementById('traineeInviteCoachWhats');
  if(nameEl) d.name = nameEl.value;
  if(whatsEl) d.whatsapp = whatsEl.value;
  REAL.traineeInviteDraft = d;
  return d;
}
function captureResetDraft(id){
  const el = document.getElementById('resetPass-' + id);
  if(el) REAL.resetDraft[id] = el.value;
}
function captureAllDrafts(){
  captureCredDraft();
  captureMasterInviteDraft();
  captureTraineeInviteDraft();
  if(REAL.resetFor) captureResetDraft(REAL.resetFor);
  if(REAL.masterResetFor){
    const el = document.getElementById('masterResetPass-' + REAL.masterResetFor);
    if(el) REAL.masterResetDraft[REAL.masterResetFor] = el.value;
  }
  (REAL.masterCoaches || []).forEach(c => {
    const el = document.getElementById('masterLimit-' + c.id);
    if(el) REAL.masterLimitDraft[c.id] = el.value;
  });
}
async function invokeAdmin(body){
  const {data, error} = await REAL.sb.functions.invoke('coach-trainee-admin',
    {body, headers: {'x-device-id': REAL.deviceId}});
  if(error){
    let payload = null;
    try{ if(error.context && error.context.clone) payload = await error.context.clone().json(); }catch(e){}
    if(!payload){ try{ if(error.context && error.context.json) payload = await error.context.json(); }catch(e){} }
    const err = (payload && (payload.error || payload)) || {};
    throw {code: err.code || error.code || '', message: err.message || error.message || 'خدمة إدارة حسابات المتدربين ما ردتش — جرب تاني.'};
  }
  if(data && (data.error || data.ok === false)){
    const err = data.error || data;
    throw {code: err.code || '', message: err.message || 'العملية ما كملتش — جرب تاني.'};
  }
  return data || {};
}
async function adminAction(key, fn, successMsg, after){
  captureAllDrafts();
  REAL.adminBusy = key; REAL.adminError = ''; REAL.credError = ''; render();
  try{
    const data = await fn();
    REAL.adminBusy = '';
    if(successMsg) toast(successMsg);
    await loadAccount(true);
    if(after) after(data);
    return data;
  }catch(err){
    REAL.adminBusy = '';
    REAL.adminError = errAr(err);
    REAL.credError = REAL.adminError;
    render(); toast(REAL.adminError);
    return null;
  }
}
async function createTraineeAccount(){
  const d = captureCredDraft();
  const name = String(d.name || '').trim();
  const whats = String(d.whatsapp || '').trim();
  const username = normalizeUsername(d.username);
  const temp = String(d.tempPassword || '');
  if(name.length < 2){ REAL.credError = 'اكتب اسم المتدرب الأول.'; render(); return; }
  if(whats && !waE164(whats)){ REAL.credError = 'رقم واتساب المتدرب مش مظبوط — اكتبه بصيغة 0100… أو سيبه فاضي.'; render(); return; }
  const uErr = usernameError(username);
  if(uErr){ REAL.credError = uErr; render(); return; }
  const pErr = validateNewPassword(temp, null);
  if(pErr){ REAL.credError = 'كلمة السر المؤقتة: ' + pErr + ' أو دوس «ولّد كلمة سر قوية».'; render(); return; }
  await adminAction('create', async () => {
    const data = await invokeAdmin({action:'create_trainee', name, whatsapp: waE164(whats), username, temp_password: temp});
    const traineeId = data.trainee_id || data.id || (data.profile && data.profile.id) ||
      (data.trainee && data.trainee.id) || null;
    // Temp password lives only in this in-memory panel until dismissed.
    REAL.credSuccess = {kind:'create', name, username, tempPassword: temp, whatsapp: whats, traineeId};
    REAL.credDraft = {};
    return data;
  }, 'اتعمل حساب ' + name + ' ✓ ابعت له اسم المستخدم وكلمة السر المؤقتة من الكارت اللي تحت',
  () => jumpTo(S.screen === 'assign' ? 'as-new' : 'dash-invite'));
}
async function resetTraineePassword(id){
  captureResetDraft(id);
  const t = trainees.find(x => x.id === id);
  if(!t) return;
  const temp = String(REAL.resetDraft[id] || '');
  const pErr = validateNewPassword(temp, null);
  if(pErr){ REAL.adminError = 'كلمة السر المؤقتة الجديدة: ' + pErr + ' أو دوس «ولّد كلمة سر قوية».'; render(); return; }
  if(!(await askConfirm('تعمل كلمة سر مؤقتة جديدة لـ ' + t.name + '؟ كلمة السر الحالية هتقف، وأول دخول بالجديدة هيطلب منه يغيّرها.', {confirmLabel:'اعمل كلمة سر جديدة', danger:true}))) return;
  await adminAction('reset-' + id, async () => {
    const data = await invokeAdmin({action:'reset_trainee_password', trainee_id: id, temp_password: temp});
    REAL.credSuccess = {kind:'reset', name: t.name, username: t.username || '', tempPassword: temp,
      whatsapp: t.whatsapp || '', traineeId: id};
    REAL.resetFor = null; delete REAL.resetDraft[id];
    return data;
  }, 'اتعملت كلمة سر مؤقتة جديدة لـ ' + t.name + ' ✓ ابعتها له من كارت النسخ',
  () => jumpTo(S.screen === 'tdetail' ? 'td-account' : 'dash-invite'));
}
async function setTraineeAccess(id, disabled){
  const t = trainees.find(x => x.id === id);
  if(!t) return;
  if(disabled && !(await askConfirm('توقف دخول ' + t.name + '؟ مش هيقدر يدخل حسابه ولا يشوف برنامجه لحد ما تفعّله تاني. بياناته وتسجيلاته هتفضل محفوظة.', {confirmLabel:'وقف الدخول', danger:true}))) return;
  await adminAction('access-' + id,
    () => invokeAdmin({action:'set_trainee_access', trainee_id: id, disabled: !!disabled}),
    disabled ? 'اتوقف دخول ' + t.name + ' — تقدر تفعّله تاني من كارت حسابه'
             : 'اتفعّل دخول ' + t.name + ' ✓ يقدر يدخل باسم المستخدم وكلمة السر');
}
async function deviceAction(action, rowId, traineeId){
  const t = trainees.find(x => x.id === traineeId);
  const who = t ? t.name : 'المتدرب';
  if(action === 'reject_device' && !(await askConfirm('ترفض جهاز ' + who + ' ده؟ مش هيقدر يدخل منه، ولو ده موبايله فعلًا هيحتاج يوافق عليه من جديد.', {confirmLabel:'ارفض الجهاز', danger:true}))) return;
  if(action === 'revoke_device' && !(await askConfirm('تلغي موافقة جهاز ' + who + ' ده؟ هيتوقف دخوله من الجهاز ده لحد ما توافق عليه تاني.', {confirmLabel:'الغي الموافقة', danger:true}))) return;
  const msgs = {approve_device:'اتوافق على جهاز ' + who + ' ✓ يقدر يدخل ويشوف برنامجه',
    reject_device:'اترفض جهاز ' + who, revoke_device:'اتلغت موافقة جهاز ' + who};
  await adminAction(action + '-' + rowId,
    () => invokeAdmin({action, device_row_id: rowId}), msgs[action]);
}
function credSuccessHtml(){
  const c = REAL.credSuccess;
  if(!c) return '';
  const msg = credMessage({name: c.name, username: c.username, tempPassword: c.tempPassword,
    link: appBase(), reset: c.kind === 'reset'});
  return '<div class="okBox credSuccess" style="margin-bottom:14px">' +
    '<h3 style="margin:0 0 6px">' + (c.kind === 'reset' ? 'كلمة سر مؤقتة جديدة لـ ' : 'اتعمل حساب ') + esc(c.name) + ' ✓</h3>' +
    '<p class="small" style="color:#d1fae5;margin:0 0 10px">ابعت البيانات دي للمتدرب دلوقتي — كلمة السر المؤقتة ظاهرة هنا بس ومش بتتخزن على الجهاز، وهتختفي لما تدوس «خلاص، بعتها». أول دخول هيغيّرها، ولو دخل من موبايل جديد هتوصلك طلب موافقة على الجهاز.</p>' +
    (c.username
      ? '<span class="small" style="display:block">اسم المستخدم لوحده:</span>' +
        '<div class="row" style="margin:4px 0 10px"><span class="tag c inviteCodeBig" dir="ltr">' + esc(c.username) + '</span>' +
        '<button class="btn sm" ' + A('realCopyCred','username') + '>انسخ اسم المستخدم</button></div>'
      : '<div class="noteBox" style="margin-bottom:10px">الحساب ده قديم ومن غير اسم مستخدم — أكد للمتدرب هيدخل بإيه بالظبط قبل ما تبعت كلمة السر.</div>') +
    '<span class="small" style="display:block">كلمة السر المؤقتة لوحدها:</span>' +
    '<div class="row" style="margin:4px 0 10px"><span class="tag c inviteCodeBig" dir="ltr">' + esc(c.tempPassword) + '</span>' +
    '<button class="btn sm" ' + A('realCopyCred','temp') + '>انسخ كلمة السر المؤقتة</button></div>' +
    '<div class="row">' +
    (waNum(c.whatsapp) ? waBtn(c.whatsapp, msg, 'ابعت البيانات واتساب لـ ' + esc(c.name.split(' ')[0]), 'sm')
      : '<span class="small">مفيش رقم واتساب متسجل له — انسخ الرسالة وابعتها له بنفسك.</span>') +
    '<button class="btn sm" ' + A('realCopyCred','message') + '>انسخ رسالة الواتساب كاملة</button>' +
    '<button class="btn sm ghost" ' + A('realDismissCred') + '>خلاص، بعتها — اخفي كلمة السر</button>' +
    '</div></div>';
}
function legacyInviteHtml(){
  const inv = S.pendingInvite;
  if(!inv) return '';
  return '<details class="legacyInvite" style="margin-top:14px"><summary>لينك دعوة قديم محفوظ لـ ' + esc(inv.name) + ' (للنسخ بس)</summary>' +
    '<p class="small" style="margin:8px 0">الحالة: ' + esc(inv.status) + '. اللينك القديم اللي بيبدأ بـ gymk_ ما بيعملش حساب جديد؛ الحساب الجديد بيتعمل إما بكود دعوة GYMT من فوق، أو باسم مستخدم وكلمة سر مؤقتة من الاختيار الثاني. الكود واللينك هنا للنسخ لو احتجتهم لحساب موجود أصلًا.</p>' +
    '<span class="small" style="display:block">لينك الدعوة القديم:</span><span class="tag c inviteCodeBig" dir="ltr">' + esc(inv.link || S.inviteCode) + '</span>' +
    '<span class="small" style="display:block;margin-top:8px">كود الدعوة:</span><span class="tag c inviteCodeBig" dir="ltr">' + esc(inv.code) + '</span>' +
    '<div class="row" style="margin-top:11px">' +
    '<button class="btn sm" ' + A('copyInviteCode') + '>انسخ الكود</button>' +
    '<button class="btn sm" ' + A('copyInviteLink') + '>انسخ اللينك</button>' +
    '<button class="btn sm" ' + A('copyInviteText') + '>انسخ رسالة الدعوة</button></div></details>';
}
function traineeInviteMessage(name, code){
  const coach = REAL.profile ? String(REAL.profile.display_name || '').replace(/^كابتن\s+/, '') : '';
  const who = String(name || '').trim();
  return 'أهلًا' + (who ? ' ' + who : '') + '، أنا كابتن ' + coach + '.\n' +
    'دي دعوتك تعمل حسابك كمتدرب عندي على GYMK Coach.\n' +
    'لينك البرنامج:\n' + coachInviteLink() + '\n' +
    'كود الدعوة:\n' + code + '\n' +
    'اعمل حسابك كده:\n' +
    '1) افتح اللينك اللي فوق.\n' +
    '2) اختار «دخول المتدرب».\n' +
    '3) دوس «عندي كود دعوة من المدرب».\n' +
    '4) حط كود الدعوة، واكتب اسمك ورقم واتسابك، واعمل اسم مستخدم وكلمة سر من اختيارك.\n' +
    'الكود بيشتغل مرة واحدة وصلاحيته 7 أيام. أول جهاز تدخل منه هيتربط بحسابك، وأي جهاز جديد بعد كده هيحتاج موافقتي.';
}
function traineeInviteHtml(){
  const d = REAL.traineeInviteDraft || {};
  const link = coachInviteLink();
  const inv = REAL.traineeInviteCode;
  const busy = !!REAL.traineeInviteBusy;
  return '<section class="card hero masterInvite" id="trainee-invite" style="margin-bottom:14px">' +
    '<h3 style="font-size:17px;margin-bottom:6px">الاختيار الأول — اعمل دعوة لمتدرب</h3>' +
    '<p class="sub">اعمل كود دعوة مرة واحدة وابعت اللينك والكود واتساب. المتدرب هيسجل بنفسه بالكود ويعمل اسم مستخدم وكلمة سر من اختياره، وحسابه هيتربط بيك تلقائيًا من غير موافقة إضافية. لو كتبت رقم واتسابه، الكود هيتربط بيه ولازم يسجل بنفس الرقم. الاسم والرقم اختياريين، بس الرقم لازم عشان تبعت واتساب من هنا.</p>' +
    (REAL.traineeInviteError ? '<div class="errBox" role="alert" style="margin:12px 0 0">' + esc(REAL.traineeInviteError) + '</div>' : '') +
    '<div class="row" style="margin-top:14px;align-items:end">' +
      '<div class="field masterInviteField"><label class="f" for="traineeInviteCoachName">اسم المتدرب (اختياري)</label>' +
      '<input class="inp" id="traineeInviteCoachName" type="text" placeholder="مثال: محمد علي" value="' + esc(d.name || '') + '" autocomplete="off" ' + AIn('realTraineeInviteInput','name') + '></div>' +
      '<div class="field masterInviteField"><label class="f" for="traineeInviteCoachWhats">رقم واتساب المتدرب (اختياري — بيربط الكود بيه)</label>' +
      '<input class="inp" id="traineeInviteCoachWhats" type="tel" inputmode="tel" placeholder="0100…" value="' + esc(d.whatsapp || '') + '" autocomplete="off" ' + AIn('realTraineeInviteInput','whatsapp') + '></div>' +
    '</div>' +
    '<div class="row" style="margin-top:12px">' +
      '<button type="button" class="btn pri" ' + (busy ? 'disabled ' : '') + A('realTraineeCreateInvite') + '>' +
      (busy ? 'جاري إنشاء الكود…' : 'اعمل دعوة لمتدرب') + '</button>' +
    '</div>' +
    (inv
      ? '<div class="okBox" style="margin-top:14px"><h3 style="margin:0 0 6px">كود دعوة المتدرب جاهز ✓</h3>' +
        '<p class="small" style="color:#d1fae5;margin:0 0 10px">بيشتغل مرة واحدة وصلاحيته لحد ' + esc(fmtDateTime(inv.expiresAt)) + '.' +
        (inv.whatsapp ? ' مربوط برقم الواتساب اللي كتبته، ولازم المتدرب يسجل بنفس الرقم.' : ' مش مربوط برقم، فأي حد معاه الكود يقدر يستخدمه مرة واحدة ويرتبط بيك.') +
        ' ابعته دلوقتي — الكود ظاهر هنا بس ومش هيظهر تاني.</p>' +
        '<span class="small" style="display:block">لينك البرنامج لوحده:</span>' +
        '<span class="tag c inviteCodeBig" dir="ltr" style="margin:4px 0 10px">' + esc(link) + '</span>' +
        '<span class="small" style="display:block">كود الدعوة لوحده:</span>' +
        '<span class="tag c inviteCodeBig" dir="ltr" style="margin:4px 0 10px">' + esc(inv.code) + '</span>' +
        '<div class="row">' +
          '<button type="button" class="btn wa" ' + A('realTraineeInviteWhatsApp') + '>ابعت الدعوة واتساب</button>' +
          '<button type="button" class="btn" ' + A('realTraineeInviteCopy','code') + '>انسخ الكود</button>' +
          '<button type="button" class="btn" ' + A('realTraineeInviteCopy','link') + '>انسخ لينك البرنامج</button>' +
          '<button type="button" class="btn" ' + A('realTraineeInviteCopy','message') + '>انسخ رسالة الدعوة</button>' +
          '<button type="button" class="btn ghost" ' + A('realTraineeDismissInvite') + '>خلاص، بعتها — اخفي الكود</button>' +
        '</div></div>'
      : '<p class="small" style="margin:12px 0 0">دوس «اعمل دعوة لمتدرب» الأول؛ بعد ما الكود يطلع هتظهر أزرار الواتساب والنسخ والرسالة الجاهزة.</p>') +
    '</section>';
}
async function createTraineeInvite(){
  const d = captureTraineeInviteDraft();
  const name = String(d.name || '').trim();
  const phone = egyptianWhatsApp(d.whatsapp);
  if(name && name.length < 2){
    REAL.traineeInviteError = 'اسم المتدرب قصير — اكتبه كامل أو سيبه فاضي.';
    render(); return;
  }
  if(!phone.ok){
    REAL.traineeInviteError = 'رقم الواتساب ده مش رقم موبايل مصري صح — اكتبه بصيغة 0100… أو +20100… أو سيبه فاضي لو مش عايز تربط الكود برقم.';
    render();
    const inp = document.getElementById('traineeInviteCoachWhats');
    if(inp) inp.focus();
    return;
  }
  REAL.traineeInviteBusy = true;
  REAL.traineeInviteError = '';
  render();
  try{
    const {data, error} = await REAL.sb.rpc('create_trainee_invite', {
      p_trainee_name: name || null,
      p_whatsapp: phone.empty ? null : '+' + phone.digits
    });
    if(error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    if(!row || !row.code) throw {code:'TRAINEE_INVITE_FAILED', message:'الكود ما اتعملش — جرب تاني.'};
    REAL.traineeInviteCode = {
      id: row.invite_id || null,
      code: normalizeTraineeInviteCode(row.code),
      expiresAt: row.expires_at || '',
      name,
      whatsapp: phone.empty ? '' : '+' + phone.digits
    };
    REAL.traineeInviteBusy = false;
    render();
    toast('اتعمل كود دعوة المتدرب ✓ ابعته واتساب من الكارت اللي تحت');
  }catch(err){
    REAL.traineeInviteBusy = false;
    REAL.traineeInviteError = errAr(err, 'coach');
    render();
    toast(REAL.traineeInviteError);
  }
}
function sendTraineeInviteWhatsApp(){
  const d = captureTraineeInviteDraft();
  const inv = REAL.traineeInviteCode;
  if(!inv){
    REAL.traineeInviteError = 'اعمل دعوة لمتدرب الأول وبعدين ابعتها واتساب.';
    render(); toast(REAL.traineeInviteError); return;
  }
  const phone = egyptianWhatsApp(d.whatsapp || inv.whatsapp);
  if(phone.empty || !phone.ok){
    REAL.traineeInviteError = phone.empty
      ? 'اكتب رقم واتساب المتدرب الأول عشان تبعت الدعوة واتساب، أو انسخ الكود/الرسالة وابعتها بنفسك.'
      : 'رقم الواتساب ده مش رقم موبايل مصري صح — اكتبه بصيغة 0100… أو +20100… وبعدين ابعت الدعوة.';
    render();
    const inp = document.getElementById('traineeInviteCoachWhats');
    if(inp) inp.focus();
    toast(REAL.traineeInviteError);
    return;
  }
  REAL.traineeInviteError = '';
  const href = waHref(phone.digits, traineeInviteMessage(d.name || inv.name, inv.code));
  const opened = window.open(href, '_blank', 'noopener');
  if(!opened) window.location.href = href;
  toast('فتحنا واتساب برسالة الدعوة واللينك والكود ✓ راجعها ودوس إرسال');
}
function createTraineeHtml(){
  const d = REAL.credDraft || {};
  const busy = REAL.adminBusy === 'create';
  return traineeInviteHtml() + credSuccessHtml() +
    (REAL.credError ? '<div class="errBox">' + esc(REAL.credError) + '</div>' : '') +
    '<h3 id="cred-create" style="font-size:17px">الاختيار الثاني — اعمل حساب متدرب بنفسك</h3>' +
    '<p class="sub" style="margin-bottom:11px">انت اللي بتعمل حساب عميلك: اكتب اسمه ورقم واتسابه واسم مستخدم وكلمة سر مؤقتة، وابعتها له واتساب. هو يدخل من «دخول المتدرب» باسم المستخدم وكلمة السر المؤقتة، وأول مرة يغيّرها، وجهازه الجديد بيحتاج موافقتك قبل ما برنامجه يظهر.</p>' +
    '<div class="row">' +
    '<div class="field" style="flex:2;min-width:160px"><label class="f" for="credName">اسم المتدرب</label>' +
    '<input class="inp" id="credName" placeholder="مثال: محمد علي" value="' + esc(d.name || '') + '" autocomplete="off"></div>' +
    '<div class="field" style="min-width:140px"><label class="f" for="credWhats">رقم واتساب المتدرب</label>' +
    '<input class="inp" id="credWhats" type="tel" placeholder="0100…" value="' + esc(d.whatsapp || '') + '" autocomplete="off"></div></div>' +
    '<div class="row" style="margin-top:8px">' +
    '<div class="field" style="min-width:160px"><label class="f" for="credUsername">اسم المستخدم (للدخول)</label>' +
    '<input class="inp" id="credUsername" type="text" dir="ltr" style="text-align:left" placeholder="mohamed.ali" value="' +
    esc(d.username || '') + '" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false">' +
    '<span class="small">3 لـ 32 حرف: حروف إنجليزي صغيرة وأرقام و . أو _ أو - بس.</span></div>' +
    '<div class="field" style="min-width:180px"><label class="f" for="credTempPass">كلمة السر المؤقتة</label>' +
    '<div class="passWrap"><input class="inp" id="credTempPass" type="password" dir="ltr" placeholder="••••••••" value="' +
    esc(d.tempPassword || '') + '" autocomplete="new-password">' +
    '<button type="button" class="btn sm ghost passToggle" aria-label="إظهار أو إخفاء كلمة السر المؤقتة" ' + A('realTogglePassword','credTempPass') + '>إظهار</button></div>' +
    '<span class="small">المتدرب هيغيّرها أول دخول. مش بتتخزن على جهازك.</span></div></div>' +
    '<div class="row" style="margin-top:12px">' +
    '<button class="btn pri" style="padding:13px 22px" ' + (busy ? 'disabled ' : '') + A('realCreateTrainee') + '>' +
    (busy ? 'جاري إنشاء الحساب…' : 'اعمل حساب المتدرب') + '</button>' +
    '<button class="btn gold" ' + A('realGenTemp') + '>ولّد كلمة سر قوية</button></div>' +
    legacyInviteHtml();
}
inviteHtml = function(){ return createTraineeHtml(); };
inviteText = function(){
  const inv = S.pendingInvite;
  if(!inv) return S.inviteCode;
  const coach = String(inv.coachName || '').replace(/^كابتن\s+/, '');
  return 'أهلًا ' + inv.name + '، أنا كابتن ' + coach + '.\n' +
    'حسابك على GYMK Coach بيتعمل من عندي باسم مستخدم وكلمة سر مؤقتة، وهبعتها لك هنا.\n' +
    'لينك التطبيق:\n' + (inv.link || appBase()) + '\n' +
    'ادخل من «دخول المتدرب» باسم المستخدم وكلمة السر المؤقتة، وأول مرة هتغيّر كلمة السر.';
};
const DEVICE_STATUS_AR = {approved:'معتمد ✓', pending:'مستني موافقتك', rejected:'اترفض', revoked:'اتلغت موافقته'};
function deviceRowHtml(d, t){
  const busy = !!REAL.adminBusy;
  const tagCls = d.status === 'approved' ? 'g' : d.status === 'pending' ? 'y' : 'r';
  const when = d.status === 'pending'
    ? 'طلب الدخول: ' + fmtDateTime(d.created_at)
    : (d.last_seen_at ? 'آخر ظهور: ' + fmtDateTime(d.last_seen_at)
      : d.approved_at ? 'اتعتمد: ' + fmtDateTime(d.approved_at) : 'اتسجل: ' + fmtDateTime(d.created_at));
  let acts = '';
  if(d.status === 'pending')
    acts = '<button class="btn sm pri" ' + (busy ? 'disabled ' : '') + A('realDeviceAction','approve_device',d.id,t.id) + '>وافق على الجهاز</button>' +
      '<button class="btn sm danger" ' + (busy ? 'disabled ' : '') + A('realDeviceAction','reject_device',d.id,t.id) + '>ارفض</button>';
  else if(d.status === 'approved')
    acts = '<button class="btn sm danger" ' + (busy ? 'disabled ' : '') + A('realDeviceAction','revoke_device',d.id,t.id) + '>الغي موافقة الجهاز</button>';
  else
    acts = '<button class="btn sm" ' + (busy ? 'disabled ' : '') + A('realDeviceAction','approve_device',d.id,t.id) + '>وافق على الجهاز تاني</button>';
  return '<div class="deviceRow"><div style="flex:1;min-width:150px">' +
    '<b>' + esc(d.label || 'جهاز من غير اسم') + '</b> <span class="tag ' + tagCls + '">' + (DEVICE_STATUS_AR[d.status] || esc(d.status)) + '</span>' +
    '<span class="small" style="display:block">' + esc(when) +
    (d.device_id ? ' • <span dir="ltr">…' + esc(String(d.device_id).slice(-6)) + '</span>' : '') + '</span></div>' +
    '<div class="row">' + acts + '</div></div>';
}
function traineeAccountHtml(t, anchor){
  const devices = REAL.devicesByTrainee[t.id] || [];
  const claimed = !!(t.claimedAt || t.lastLoginAt);
  const busy = !!REAL.adminBusy;
  let h = '<div class="credStatus"' + (anchor ? ' id="td-account"' : '') + '>' +
    '<div class="row" style="margin:10px 0 4px">' +
    (t.username
      ? '<span class="tag c">اسم المستخدم: <span dir="ltr">' + esc(t.username) + '</span></span>'
      : '<span class="tag y">حساب قديم — من غير اسم مستخدم</span>') +
    '<span class="tag ' + (claimed ? 'g' : 'y') + '">' + (claimed ? 'فعّل حسابه ودخل ✓' : 'لسه ما دخلش أول مرة') + '</span>' +
    '<span class="tag ' + (t.accessDisabled ? 'r' : 'g') + '">' + (t.accessDisabled ? 'الدخول موقوف' : 'الدخول مفعّل') + '</span>' +
    (t.mustChangePassword ? '<span class="tag y">لسه ما غيّرش كلمة السر المؤقتة</span>' : '') +
    '</div>' +
    '<div class="kv"><span>آخر دخول</span><b>' + (t.lastLoginAt ? esc(fmtDateTime(t.lastLoginAt)) : 'لسه ما سجلش دخول') + '</b></div>' +
    '<div class="kv"><span>أجهزة المتدرب</span><b>' +
    (devices.length ? devices.filter(x => x.status === 'approved').length + ' معتمد من ' + devices.length
                    : 'لسه مفيش جهاز مسجل') + '</b></div>';
  if(REAL.devicesError)
    h += '<div class="noteBox" style="margin-top:8px">ما قدرناش نحمل أجهزة المتدربين دلوقتي: ' + esc(REAL.devicesError) + '</div>';
  else if(devices.length)
    h += '<div class="deviceList">' + devices.map(d => deviceRowHtml(d, t)).join('') + '</div>';
  else
    h += '<p class="small" style="margin-top:6px">أول ما يدخل من موبايله هيظهر هنا طلب موافقة على جهازه.</p>';
  h += '<div class="row" style="margin-top:10px">' +
    '<button class="btn sm gold" ' + (busy ? 'disabled ' : '') + A('realResetToggle', t.id) + '>' +
    (REAL.resetFor === t.id ? 'اقفل إعادة كلمة السر' : 'اعمل كلمة سر مؤقتة جديدة') + '</button>' +
    (t.accessDisabled
      ? '<button class="btn sm pri" ' + (busy ? 'disabled ' : '') + A('realSetAccess', t.id, false) + '>فعّل دخوله تاني</button>'
      : '<button class="btn sm danger" ' + (busy ? 'disabled ' : '') + A('realSetAccess', t.id, true) + '>اوقف دخوله</button>') +
    '</div>';
  if(REAL.resetFor === t.id){
    h += '<div class="resetBox"><label class="f" for="resetPass-' + t.id + '">كلمة السر المؤقتة الجديدة لـ ' + esc(t.name) + '</label>' +
      '<div class="passWrap"><input class="inp" id="resetPass-' + t.id + '" type="password" dir="ltr" placeholder="••••••••" value="' +
      esc(REAL.resetDraft[t.id] || '') + '" autocomplete="new-password">' +
      '<button type="button" class="btn sm ghost passToggle" aria-label="إظهار أو إخفاء كلمة السر المؤقتة" ' + A('realTogglePassword','resetPass-' + t.id) + '>إظهار</button></div>' +
      '<p class="small" style="margin:6px 0">كلمة السر الحالية هتقف، وأول دخول بالجديدة هيطلب منه يغيّرها. كلمة السر المؤقتة مش بتتخزن على جهازك.</p>' +
      '<div class="row"><button class="btn sm gold" ' + A('realGenResetTemp', t.id) + '>ولّد كلمة سر قوية</button>' +
      '<button class="btn sm pri" ' + (busy ? 'disabled ' : '') + A('realResetPassword', t.id) + '>اعتمد كلمة السر المؤقتة الجديدة</button></div></div>';
  }
  return h + '</div>';
}
function pendingDevicesHtml(){
  if(!REAL.pendingDevices.length) return '';
  return '<section class="card" style="margin-bottom:12px;border-color:rgba(251,191,36,.55)">' +
    '<h2>طلبات موافقة على أجهزة (' + REAL.pendingDevices.length + ')</h2>' +
    '<p class="sub" style="margin-bottom:10px">متدربين دخلوا من أجهزة جديدة ومستنيين موافقتك قبل ما برنامجهم يظهر. وافق بس على الجهاز اللي متأكد إنه بتاع المتدرب نفسه.</p>' +
    REAL.pendingDevices.map(d => {
      const t = trainees.find(x => x.id === d.user_id) || {id: d.user_id, name: 'متدرب'};
      return '<div class="deviceRow"><div style="flex:1;min-width:150px"><b>' + esc(t.name) + '</b>' +
        (t.username ? ' <span class="small" dir="ltr">' + esc(t.username) + '</span>' : '') +
        '<span class="small" style="display:block">' + esc(d.label || 'جهاز من غير اسم') +
        ' • طلب الدخول: ' + esc(fmtDateTime(d.created_at)) + '</span></div>' +
        '<div class="row"><button class="btn sm pri" ' + (REAL.adminBusy ? 'disabled ' : '') +
        A('realDeviceAction','approve_device',d.id,t.id) + '>وافق على الجهاز</button>' +
        '<button class="btn sm danger" ' + (REAL.adminBusy ? 'disabled ' : '') +
        A('realDeviceAction','reject_device',d.id,t.id) + '>ارفض</button></div></div>';
    }).join('') + '</section>';
}
tCard = function(t){
  const alert = typeof traineeAlertInfo === 'function' ? traineeAlertInfo(t.id) : null;
  const irregularity = alert ? alert.irregularity : dashIrregularity(t);
  const subState = alert ? alert.subscription : subInfo(currentSubscription('trainee', t.id));
  return '<article class="card tCard" ' + A('openTDetail', t.id) + ' role="button" tabindex="0" aria-label="افتح شارت ' + esc(t.name) + '"><div class="row"><div class="avatar">' + initials(t.name) + '</div>' +
    '<div style="flex:1;min-width:140px"><h3 style="margin:0">' +
    redDotHtml(alert ? alert.count : 0,
      irregularity.irregular ? 'غير منتظم: ' + irregularity.reasons.join(' • ') : subState.label, true) +
    esc(t.name) + '</h3><span class="small">' +
    esc(t.goal) + ' • ' + esc(t.level) + ' • ' + t.days + ' أيام/أسبوع</span></div>' +
    (t.programSent === false ? '<span class="tag y">مستني البرنامج</span>' : adhTag(t.adherence)) + '</div>' +
    (irregularity.irregular || irregularity.watch
      ? '<div class="irregularNote' + (irregularity.irregular ? ' urgent' : '') + '">' +
        redDotHtml(irregularity.irregular ? 1 : 0, irregularity.label, true) +
        '<span><b>' + esc(irregularity.label) + ':</b> ' + esc(irregularity.reasons.join(' • ')) + '</span></div>' : '') +
     '<div class="kv"><span>الاشتراك</span><b>' + esc(REAL.subscriptionsReady ? subState.label : 'لسه محتاج تفعيل قاعدة البيانات') +
      (subState.remaining !== null && subState.state !== 'expired' && subState.state !== 'none'
        ? ' • فاضل ' + subState.remaining + ' يوم' : '') + '</b></div>' +
    '<div style="margin:12px 0 4px" class="row"><span class="small" style="font-weight:800">الالتزام ' + t.adherence + '٪</span><span class="spacer"></span><span class="small">آخر تمرين: ' + esc(t.last) + '</span></div>' +
    '<div class="bar"><i style="width:' + t.adherence + '%"></i></div>' +
    '<div class="kv" style="margin-top:8px"><span>البرنامج الحالي</span><b>' +
    (t.programSent === false ? 'لسه ما اتعملش — مستني جدولك' : esc(t.program.name)) + '</b></div>' +
    '<div class="kv"><span>ملحوظة الحالة</span><b>' + esc(t.constraint) + '</b></div>' +
    traineeAccountHtml(t) +
    '<div class="row" style="margin-top:12px"><button class="btn pri sm" ' + A('openTDetail', t.id) + '>متابعة وتفاصيل</button>' +
    '<button class="btn sm" ' + A('previewAs', t.id) + '>شوف شاشته</button>' +
    '<button class="btn sm" ' + A('buildFor', t.id) + '>' + (t.programSent === false ? 'اعمل له جدول بنفسك' : 'عدّل برنامجه') + '</button></div></article>';
};


/* ---------- master: coach approvals + coach devices ---------- */
async function loadMasterCoaches(){
  REAL.masterError = '';
  try{
    const data = await invokeAdmin({action:'list_coaches'});
    REAL.masterCoaches = Array.isArray(data.coaches) ? data.coaches : [];
  }catch(err){
    REAL.masterCoaches = [];
    REAL.masterError = errAr(err, 'coach');
  }
}
const COACH_STATUS_AR = {pending:'مستني موافقتك', approved:'معتمد ✓', rejected:'اترفض', disabled:'موقوف'};
function coachStatusTag(c){
  if(c.role === 'master') return '<span class="tag c">ماستر — انت</span>';
  const cls = c.coach_status === 'approved' ? 'g' : c.coach_status === 'pending' ? 'y' : 'r';
  return '<span class="tag ' + cls + '">' + (COACH_STATUS_AR[c.coach_status] || esc(c.coach_status || 'غير معروف')) + '</span>';
}
function masterDeviceHtml(c, d){
  const busy = !!REAL.adminBusy;
  const tagCls = d.status === 'approved' ? 'g' : d.status === 'pending' ? 'y' : 'r';
  let acts = '';
  if(c.role !== 'master'){
    if(d.status === 'pending')
      acts = '<button class="btn sm pri" ' + (busy ? 'disabled ' : '') +
          A('realMasterCoachDevice','approve_coach_device',d.id,'replacement') + '>وافق كبديل للجهاز القديم</button>' +
        '<button class="btn sm gold" ' + (busy ? 'disabled ' : '') +
          A('realMasterCoachDevice','approve_coach_device',d.id,'extra') + '>وافق كجهاز إضافي</button>' +
        '<button class="btn sm danger" ' + (busy ? 'disabled ' : '') +
          A('realMasterCoachDevice','reject_coach_device',d.id,'') + '>ارفض الجهاز</button>';
    else if(d.status === 'approved')
      acts = '<button class="btn sm danger" ' + (busy ? 'disabled ' : '') +
        A('realMasterCoachDevice','revoke_coach_device',d.id,'') + '>الغي موافقة الجهاز</button>';
    else
      acts = '<button class="btn sm" ' + (busy ? 'disabled ' : '') +
        A('realMasterCoachDevice','approve_coach_device',d.id,'replacement') + '>وافق عليه كبديل</button>' +
        '<button class="btn sm gold" ' + (busy ? 'disabled ' : '') +
        A('realMasterCoachDevice','approve_coach_device',d.id,'extra') + '>وافق كإضافي</button>';
  }
  return '<div class="deviceRow"><div style="flex:1;min-width:160px">' +
    '<b>' + esc(d.label || 'جهاز من غير اسم') + '</b> <span class="tag ' + tagCls + '">' +
    (DEVICE_STATUS_AR[d.status] || esc(d.status)) + '</span>' +
    '<span class="small" style="display:block">طلب/تسجيل: ' + esc(fmtDateTime(d.created_at)) +
    (d.last_seen_at ? ' • آخر ظهور: ' + esc(fmtDateTime(d.last_seen_at)) : '') +
    (d.device_id ? ' • <span dir="ltr">…' + esc(String(d.device_id).slice(-6)) + '</span>' : '') +
    '</span></div><div class="row">' + acts + '</div></div>';
}
function coachInviteLink(){
  return String(appBase() || '').split('#')[0];
}
function coachInviteMessage(name, code){
  const coachName = String(name || '').trim();
  return 'أهلًا كابتن' + (coachName ? ' ' + coachName : '') + '، بدعوك تجرب GYMK Coach لتنظيم برامج متدربينك وبعتها لهم ومتابعة تسجيلاتهم.\n' +
    'ده لينك التطبيق:\n' +
    coachInviteLink() + '\n' +
    'وكود الدعوة بتاعك:\n' +
    normalizeCoachInviteCode(code) + '\n' +
    'افتح اللينك واختار «دخول المدرب»، وبعدين «حساب مدرب جديد»، وحط الكود واسمك ورقم واتسابك وإيميلك واسم مستخدم وكلمة سر من اختيارك.\n' +
    'الإيميل للتأكيد واستعادة الحساب بس، والدخول باسم المستخدم وكلمة السر، ومفيش إيميل تأكيد هيتبعت. الكود بيشتغل مرة واحدة وصلاحيته 7 أيام.\n' +
    'حسابك وجهازك الأول هيستنوا موافقة الماستر، وبعد الموافقة تقدر تدخل لوحتك. كل مدرب له حساب واحد وجهاز واحد، وأي جهاز إضافي لازم موافقة الماستر.';
}
function egyptianWhatsApp(raw){
  const original = String(raw || '').trim();
  if(!original) return {ok:true, empty:true, digits:''};
  let d = original.replace(/[\s()-]/g, '');
  if(d.indexOf('+') === 0) d = d.slice(1);
  if(d.indexOf('00') === 0) d = d.slice(2);
  if(!/^\d+$/.test(d)) return {ok:false, empty:false, digits:''};
  if(/^0(10|11|12|15)\d{8}$/.test(d)) return {ok:true, empty:false, digits:'20' + d.slice(1)};
  if(/^20(10|11|12|15)\d{8}$/.test(d)) return {ok:true, empty:false, digits:d};
  if(/^(10|11|12|15)\d{8}$/.test(d)) return {ok:true, empty:false, digits:'20' + d};
  return {ok:false, empty:false, digits:''};
}
function masterCoachInviteHtml(){
  const d = REAL.masterInviteDraft || {};
  const link = coachInviteLink();
  const inv = REAL.masterInviteCode;
  const busy = !!REAL.masterInviteBusy;
  return '<section class="card hero masterInvite" id="master-invite" style="margin-bottom:12px">' +
    '<h2 style="margin-bottom:6px">ابعت دعوة لمدرب</h2>' +
    '<p class="sub">اعمل كود دعوة مرة واحدة وابعت اللينك والكود واتساب. المدرب هيسجل بالكود واسم مستخدم وكلمة سر، والإيميل للتأكيد واستعادة الحساب بس ومفيش إيميل هيتبعت. لو كتبت رقم واتساب، الكود هيتربط بيه ولازم يسجل بنفس الرقم. الاسم والرقم اختياريين.</p>' +
    (REAL.masterInviteError ? '<div class="errBox" role="alert" style="margin:12px 0 0">' + esc(REAL.masterInviteError) + '</div>' : '') +
    '<div class="row" style="margin-top:14px;align-items:end">' +
      '<div class="field masterInviteField"><label class="f" for="masterInviteName">اسم المدرب (اختياري)</label>' +
      '<input class="inp" id="masterInviteName" type="text" placeholder="مثال: كابتن أحمد" value="' + esc(d.name || '') + '" autocomplete="name" ' + AIn('realMasterInviteInput','name') + '></div>' +
      '<div class="field masterInviteField"><label class="f" for="masterInviteWhats">رقم واتساب المدرب (اختياري — بيربط الكود بيه)</label>' +
      '<input class="inp" id="masterInviteWhats" type="tel" inputmode="tel" placeholder="0100…" value="' + esc(d.whatsapp || '') + '" autocomplete="tel" ' + AIn('realMasterInviteInput','whatsapp') + '></div>' +
    '</div>' +
    '<div class="row" style="margin-top:12px">' +
      '<button type="button" class="btn pri" ' + (busy ? 'disabled ' : '') + A('realMasterCreateInvite') + '>' +
      (busy ? 'جاري إنشاء الكود…' : 'اعمل كود دعوة') + '</button>' +
    '</div>' +
    (inv
      ? '<div class="okBox" style="margin-top:14px"><h3 style="margin:0 0 6px">كود الدعوة جاهز ✓</h3>' +
        '<p class="small" style="color:#d1fae5;margin:0 0 10px">بيشتغل مرة واحدة وصلاحيته لحد ' + esc(fmtDateTime(inv.expiresAt)) + '.' +
        (inv.whatsapp ? ' مربوط برقم الواتساب اللي كتبته، ولازم المدرب يسجل بنفس الرقم.' : ' مش مربوط برقم، فأي مدرب معاه الكود يقدر يستخدمه مرة واحدة.') +
        ' ابعته دلوقتي — الكود ظاهر هنا بس ومش هيظهر تاني.</p>' +
        '<span class="small" style="display:block">لينك التطبيق لوحده:</span>' +
        '<span class="tag c inviteCodeBig" dir="ltr" style="margin:4px 0 10px">' + esc(link) + '</span>' +
        '<span class="small" style="display:block">كود الدعوة لوحده:</span>' +
        '<span class="tag c inviteCodeBig" dir="ltr" style="margin:4px 0 10px">' + esc(inv.code) + '</span>' +
        '<div class="row">' +
          '<button type="button" class="btn wa" ' + A('realMasterInviteWhatsApp') + '>ابعت الدعوة واتساب</button>' +
          '<button type="button" class="btn" ' + A('realMasterInviteCopy','code') + '>انسخ الكود</button>' +
          '<button type="button" class="btn" ' + A('realMasterInviteCopy','link') + '>انسخ لينك التطبيق</button>' +
          '<button type="button" class="btn" ' + A('realMasterInviteCopy','message') + '>انسخ رسالة الدعوة</button>' +
          '<button type="button" class="btn ghost" ' + A('realMasterDismissInvite') + '>خلاص، بعتها — اخفي الكود</button>' +
        '</div></div>'
      : '<span class="small" style="display:block;margin-top:12px">لينك التطبيق لوحده:</span>' +
        '<span class="tag c inviteCodeBig" dir="ltr" style="margin-top:4px">' + esc(link) + '</span>' +
        '<div class="row" style="margin-top:12px">' +
          '<button type="button" class="btn" ' + A('realMasterInviteCopy','link') + '>انسخ لينك التطبيق</button>' +
        '</div>') +
    '</section>';
}
async function createMasterCoachInvite(){
  const d = captureMasterInviteDraft();
  const name = String(d.name || '').trim();
  const phone = egyptianWhatsApp(d.whatsapp);
  if(name && name.length < 2){
    REAL.masterInviteError = 'اسم المدرب قصير — اكتبه كامل أو سيبه فاضي.';
    render(); return;
  }
  if(!phone.ok){
    REAL.masterInviteError = 'رقم الواتساب ده مش رقم موبايل مصري صح — اكتبه بصيغة 0100… أو +20100… أو سيبه فاضي لو مش عايز تربط الكود برقم.';
    render();
    const inp = document.getElementById('masterInviteWhats');
    if(inp) inp.focus();
    return;
  }
  REAL.masterInviteBusy = true;
  REAL.masterInviteError = '';
  render();
  try{
    const {data, error} = await REAL.sb.rpc('create_coach_invite', {
      p_coach_name: name || null,
      p_whatsapp: phone.empty ? null : '+' + phone.digits
    });
    if(error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    if(!row || !row.code) throw {code:'COACH_INVITE_FAILED', message:'الكود ما اتعملش — جرب تاني.'};
    REAL.masterInviteCode = {
      id: row.invite_id || null,
      code: normalizeCoachInviteCode(row.code),
      expiresAt: row.expires_at || '',
      name,
      whatsapp: phone.empty ? '' : '+' + phone.digits
    };
    REAL.masterInviteBusy = false;
    render();
    toast('اتعمل كود دعوة المدرب ✓ ابعته واتساب من الكارت اللي تحت');
  }catch(err){
    REAL.masterInviteBusy = false;
    REAL.masterInviteError = errAr(err, 'coach');
    render();
    toast(REAL.masterInviteError);
  }
}
function sendMasterCoachInviteWhatsApp(){
  const d = captureMasterInviteDraft();
  const inv = REAL.masterInviteCode;
  if(!inv){
    REAL.masterInviteError = 'اعمل كود دعوة الأول وبعدين ابعته واتساب.';
    render(); toast(REAL.masterInviteError); return;
  }
  const phone = egyptianWhatsApp(d.whatsapp || inv.whatsapp);
  if(phone.empty || !phone.ok){
    REAL.masterInviteError = phone.empty
      ? 'اكتب رقم واتساب المدرب الأول عشان تبعت الدعوة واتساب، أو انسخ الكود/الرسالة وابعتها بنفسك.'
      : 'رقم الواتساب ده مش رقم موبايل مصري صح — اكتبه بصيغة 0100… أو +20100… وبعدين ابعت الدعوة.';
    render();
    const inp = document.getElementById('masterInviteWhats');
    if(inp) inp.focus();
    toast(REAL.masterInviteError);
    return;
  }
  REAL.masterInviteError = '';
  const href = waHref(phone.digits, coachInviteMessage(d.name || inv.name, inv.code));
  const opened = window.open(href, '_blank', 'noopener');
  if(!opened) window.location.href = href;
  toast('فتحنا واتساب برسالة الدعوة والكود ✓ راجعها ودوس إرسال');
}
function masterCredSuccessHtml(){
  const c = REAL.masterCredSuccess;
  if(!c) return '';
  const msg = 'أهلًا كابتن ' + c.name + '، دي كلمة سر مؤقتة جديدة لحساب المدرب على GYMK Coach:\n' +
    appBase() + '\nكلمة السر المؤقتة:\n' + c.tempPassword +
    '\nادخل باسم المستخدم أو إيميلك وكلمة السر المؤقتة، وأول دخول هتغيّرها. حسابك وجهازك المعتمد زي ما هما.';
  return '<div class="okBox credSuccess" style="margin-bottom:14px">' +
    '<h3 style="margin:0 0 6px">كلمة سر مؤقتة جديدة للمدرب ' + esc(c.name) + ' ✓</h3>' +
    '<p class="small" style="color:#d1fae5;margin:0 0 10px">ابعتها للمدرب دلوقتي — ظاهرة هنا بس ومش بتتخزن على جهازك، وأول دخول بيها هيطلب منه يغيّرها.</p>' +
    '<span class="small" style="display:block">كلمة السر المؤقتة لوحدها:</span>' +
    '<div class="row" style="margin:4px 0 10px"><span class="tag c inviteCodeBig" dir="ltr">' + esc(c.tempPassword) + '</span>' +
    '<button class="btn sm" ' + A('realMasterCopyCred','temp') + '>انسخ كلمة السر</button></div>' +
    '<div class="row">' +
    (waNum(c.whatsapp) ? waBtn(c.whatsapp, msg, 'ابعتها واتساب للمدرب', 'sm')
      : '<span class="small">مفيش رقم واتساب متسجل له — انسخ الرسالة وابعتها بنفسك.</span>') +
    '<button class="btn sm" ' + A('realMasterCopyCred','message') + '>انسخ رسالة الواتساب</button>' +
    '<button class="btn sm ghost" ' + A('realMasterDismissCred') + '>خلاص، بعتها — اخفي كلمة السر</button>' +
    '</div></div>';
}
function masterCoachCardHtml(c){
  const busy = !!REAL.adminBusy;
  const devices = c.devices || [];
  const approvedCount = devices.filter(d => d.status === 'approved').length;
  const limitVal = REAL.masterLimitDraft[c.id] != null
    ? REAL.masterLimitDraft[c.id] : (c.allowed_device_limit || 1);
  let h = '<article class="card" id="coach-card-' + esc(c.id) + '" style="margin-bottom:12px"><div class="row">' +
    '<div class="avatar">' + initials(c.display_name) + '</div>' +
    '<div style="flex:1;min-width:160px"><h3 style="margin:0">' + esc(c.display_name) + '</h3>' +
    '<span class="small">' + (c.username ? 'اسم المستخدم: <span dir="ltr">' + esc(c.username) + '</span> • ' : '') +
    (c.email ? '<span dir="ltr">' + esc(c.email) + '</span>' : 'الإيميل مش ظاهر') +
    (c.whatsapp_e164 ? ' • واتساب: <span dir="ltr">' + esc(c.whatsapp_e164) + '</span>' : ' • مفيش واتساب') +
    '</span></div>' + coachStatusTag(c) +
    (c.role === 'coach' ? subStatusTag(subInfo(currentSubscription('coach', c.id))) : '') +
    (c.possible_duplicate_whatsapp ? '<span class="tag r">رقم واتساب مكرر — راجع الحسابين</span>' : '') +
    (c.must_change_password ? '<span class="tag y">لسه ما غيّرش كلمة السر المؤقتة</span>' : '') +
    '</div>' +
    '<div class="kv" style="margin-top:10px"><span>طلب الحساب</span><b>' + esc(fmtDateTime(c.created_at)) + '</b></div>' +
    '<div class="kv"><span>فعّل/دخل أول مرة</span><b>' + (c.claimed_at ? esc(fmtDateTime(c.claimed_at)) : 'لسه') + '</b></div>' +
    '<div class="kv"><span>آخر دخول</span><b>' + (c.last_login_at ? esc(fmtDateTime(c.last_login_at)) : 'لسه ما سجلش دخول') + '</b></div>' +
    '<div class="kv"><span>عدد المتدربين</span><b>' + esc(c.trainee_count || 0) + '</b></div>' +
    '<div class="kv"><span>الأجهزة المعتمدة</span><b>' + approvedCount + ' من حد ' + esc(c.allowed_device_limit || 1) + '</b></div>' +
    (c.role === 'coach' ? '<div class="row" style="margin-top:10px"><button class="btn pri sm" ' +
      A('fxOpenCoach', c.id) + '>' + (REAL.fxCoachId === c.id ? 'اقفل شارت ' : 'افتح شارت ') +
      esc(String(c.display_name || 'المدرب').split(' ')[0]) + '</button></div>' +
      (REAL.fxCoachId === c.id ? fxCoachDashboardHtml(c) : '') : '');
  if(devices.length)
    h += '<div class="deviceList">' + devices.map(d => masterDeviceHtml(c, d)).join('') + '</div>';
  else
    h += '<p class="small" style="margin-top:8px">لسه مفيش جهاز مسجل — أول ما يدخل هيظهر جهازه هنا لموافقتك.</p>';
  if(c.role !== 'master'){
    h += '<div class="row" style="margin-top:12px">';
    if(c.coach_status === 'pending' || c.coach_status === 'rejected')
      h += '<button class="btn pri sm" ' + (busy ? 'disabled ' : '') +
        A('realMasterApproveCoach', c.id) + '>وافق على الحساب والجهاز الأول</button>';
    if(c.coach_status === 'pending')
      h += '<button class="btn danger sm" ' + (busy ? 'disabled ' : '') +
        A('realMasterRejectCoach', c.id) + '>ارفض طلب الحساب</button>';
    if(c.coach_status === 'approved')
      h += '<button class="btn danger sm" ' + (busy ? 'disabled ' : '') +
        A('realMasterSetCoachAccess', c.id, true) + '>اوقف حساب المدرب</button>';
    if(c.coach_status === 'disabled')
      h += '<button class="btn pri sm" ' + (busy ? 'disabled ' : '') +
        A('realMasterSetCoachAccess', c.id, false) + '>فعّل حساب المدرب تاني</button>';
    if(waNum(c.whatsapp_e164))
      h += waBtn(c.whatsapp_e164, 'أهلًا كابتن ' + c.display_name + '، بخصوص حساب المدرب بتاعك على GYMK Coach:', 'كلمه واتساب', 'sm');
    h += '<button class="btn gold sm" ' + (busy ? 'disabled ' : '') +
      A('realMasterResetToggle', c.id) + '>' +
      (REAL.masterResetFor === c.id ? 'اقفل إعادة كلمة السر' : 'اعمل كلمة سر مؤقتة للمدرب') + '</button></div>';
    h += '<div class="row" style="margin-top:10px;align-items:end">' +
      '<div class="field" style="min-width:170px"><label class="f" for="masterLimit-' + c.id + '">حد الأجهزة المعتمدة</label>' +
      '<input class="inp" id="masterLimit-' + c.id + '" type="number" min="1" max="10" step="1" value="' + esc(limitVal) + '"></div>' +
      '<button class="btn sm" ' + (busy ? 'disabled ' : '') +
      A('realMasterSetLimit', c.id) + '>احفظ حد الأجهزة</button>' +
      '<span class="small">الافتراضي جهاز واحد. تزويده استثناء بموافقتك انت بس.</span></div>';
    if(REAL.masterResetFor === c.id){
      h += '<div class="resetBox"><label class="f" for="masterResetPass-' + c.id + '">كلمة السر المؤقتة الجديدة للمدرب ' + esc(c.display_name) + '</label>' +
        '<div class="passWrap"><input class="inp" id="masterResetPass-' + c.id + '" type="password" dir="ltr" placeholder="••••••••" value="' +
        esc(REAL.masterResetDraft[c.id] || '') + '" autocomplete="new-password">' +
        '<button type="button" class="btn sm ghost passToggle" aria-label="إظهار أو إخفاء كلمة السر المؤقتة" ' +
        A('realTogglePassword','masterResetPass-' + c.id) + '>إظهار</button></div>' +
        '<p class="small" style="margin:6px 0">كلمة السر الحالية هتقف وجلساته هتتلغي، وأول دخول بالمؤقتة هيطلب منه يغيّرها. الجهاز المعتمد يفضل زي ما هو.</p>' +
        '<div class="row"><button class="btn sm gold" ' + A('realMasterGenResetTemp', c.id) + '>ولّد كلمة سر قوية</button>' +
        '<button class="btn sm pri" ' + (busy ? 'disabled ' : '') +
        A('realMasterResetPassword', c.id) + '>اعتمد كلمة السر المؤقتة</button></div></div>';
    }
  }
  return h + '</article>';
}
function masterCoachesHtml(){
  const coaches = REAL.masterCoaches || [];
  const counts = masterPendingCounts(coaches);
  const pending = coaches.filter(c => c.role === 'coach' && c.coach_status === 'pending');
  const pendingDeviceCoaches = coaches.filter(c => c.role === 'coach' &&
    (c.devices || []).some(d => d.status === 'pending'));
  return dashFollowupEntryHtml('master') +
    '<section class="card hero" style="margin-bottom:12px"><h1>إدارة المدربين</h1>' +
    '<p class="sub" style="max-width:720px;margin:0 auto">انت الماستر: كل مدرب له حساب واحد وجهاز واحد افتراضيًا. حساب المدرب الجديد وجهازه الأول ما يشتغلوش غير بموافقتك، وأي لاب أو موبايل إضافي لازم يرجع لك — توافق عليه كبديل للجهاز القديم أو كجهاز إضافي بحد أجهزة تختاره.</p>' +
    '<div class="row" style="justify-content:center;margin-top:14px">' +
    '<span class="tag y">طلبات حسابات: ' + counts.pendingCoaches + '</span>' +
    '<span class="tag y">طلبات أجهزة مدربين: ' + counts.pendingDevices + '</span>' +
    '<span class="tag c">مدربين: ' + counts.coaches + '</span>' +
    '<button class="btn sm" ' + A('realRefresh') + '>تحديث القائمة</button></div></section>' +
    masterCoachInviteHtml() +
    masterCredSuccessHtml() +
    (REAL.masterError ? '<div class="errBox">' + esc(REAL.masterError) + '</div>' : '') +
    (REAL.adminError ? '<div class="errBox">' + esc(REAL.adminError) + '</div>' : '') +
    secHead(2, 'طلبات حسابات المدربين', 'وافق على الحساب والجهاز الأول مع بعض، أو ارفض الطلب. المدرب ما يقدرش يوافق على نفسه.', 'master-pending') +
    (pending.length ? pending.map(masterCoachCardHtml).join('')
      : '<section class="card"><p class="sub" style="margin:0">مفيش طلبات حسابات مدربين مستنية دلوقتي.</p></section>') +
    secHead(3, 'طلبات أجهزة المدربين', 'جهاز جديد من مدرب معتمد: وافق كبديل فيتلغي القديم، أو كإضافي فيزيد حد أجهزته بموافقتك.', 'master-devices') +
    (pendingDeviceCoaches.length ? pendingDeviceCoaches.map(masterCoachCardHtml).join('')
      : '<section class="card"><p class="sub" style="margin:0">مفيش طلبات أجهزة مدربين مستنية دلوقتي.</p></section>') +
    secHead(4, 'كل المدربين', 'الحالة والإيميل والواتساب وآخر دخول وعدد المتدربين والأجهزة وحد الأجهزة.', 'master-coaches') +
    (coaches.length ? coaches.map(masterCoachCardHtml).join('')
      : '<section class="card"><p class="sub" style="margin:0">لسه مفيش مدربين ظاهرين — حدّث القائمة بعد ما مدرب يعمل طلب حساب.</p></section>');
}
async function masterAction(key, body, successMsg, after){
  await adminAction(key, async () => {
    const data = await invokeAdmin(body);
    if(after) after(data);
    return data;
  }, successMsg, () => { S.screen = 'master'; render(); });
}
async function approveCoachAccount(id){
  const c = (REAL.masterCoaches || []).find(x => x.id === id);
  if(!(await askConfirm('توافق على حساب المدرب ' + (c ? c.display_name : '') + ' وجهازه الأول؟ بعدها يقدر يدخل لوحته من الجهاز ده ويعمل حسابات متدربين.', {confirmLabel:'وافق على الحساب والجهاز'}))) return;
  await masterAction('master-approve-' + id,
    {action:'approve_coach', coach_id:id, approve_first_device:true},
    'اتوافق على حساب المدرب وجهازه الأول ✓');
}
async function rejectCoachAccount(id){
  const c = (REAL.masterCoaches || []).find(x => x.id === id);
  if(!(await askConfirm('ترفض طلب حساب المدرب ' + (c ? c.display_name : '') + '؟ مش هيقدر يدخل لوحة المدرب.', {confirmLabel:'ارفض الطلب', danger:true}))) return;
  await masterAction('master-reject-' + id,
    {action:'reject_coach', coach_id:id}, 'اترفض طلب حساب المدرب');
}
async function setCoachAccessMaster(id, disabled){
  const c = (REAL.masterCoaches || []).find(x => x.id === id);
  if(disabled && !(await askConfirm('توقف حساب المدرب ' + (c ? c.display_name : '') + '؟ جلساته هتقف ومش هيقدر يدخل لوحته لحد ما تفعّله تاني. بياناته ومتدربينه محفوظة.', {confirmLabel:'وقف الحساب', danger:true}))) return;
  await masterAction('master-access-' + id,
    {action:'set_coach_access', coach_id:id, disabled:!!disabled},
    disabled ? 'اتوقف حساب المدرب' : 'اتفعّل حساب المدرب تاني ✓');
}
async function masterCoachDeviceAction(action, rowId, mode){
  let confirmMsg = '';
  if(action === 'approve_coach_device' && mode === 'replacement')
    confirmMsg = 'توافق على الجهاز ده كبديل؟ الجهاز المعتمد القديم هيتلغي وحد الأجهزة هيرجع جهاز واحد.';
  else if(action === 'approve_coach_device' && mode === 'extra')
    confirmMsg = 'توافق على الجهاز ده كجهاز إضافي؟ حد أجهزة المدرب هيزيد بموافقتك.';
  else if(action === 'reject_coach_device')
    confirmMsg = 'ترفض طلب جهاز المدرب ده؟ مش هيقدر يدخل منه.';
  else if(action === 'revoke_coach_device')
    confirmMsg = 'تلغي موافقة جهاز المدرب ده؟ هيتوقف دخوله منه لحد ما توافق عليه تاني.';
  const confirmOptions = action === 'approve_coach_device'
    ? {confirmLabel: mode === 'extra' ? 'وافق كجهاز إضافي' : 'وافق كجهاز بديل'}
    : action === 'reject_coach_device'
      ? {confirmLabel:'ارفض الجهاز', danger:true}
      : {confirmLabel:'الغي الموافقة', danger:true};
  if(confirmMsg && !(await askConfirm(confirmMsg, confirmOptions))) return;
  const msgs = {
    approve_coach_device: mode === 'extra'
      ? 'اتوافق على الجهاز الإضافي وزاد حد أجهزة المدرب ✓'
      : 'اتوافق على الجهاز البديل واتلغى الجهاز القديم ✓',
    reject_coach_device: 'اترفض جهاز المدرب',
    revoke_coach_device: 'اتلغت موافقة جهاز المدرب'
  };
  await masterAction(action + '-' + rowId,
    {action, device_row_id: rowId, mode: mode || undefined}, msgs[action]);
}
async function setCoachDeviceLimit(id){
  captureAllDrafts();
  const limit = Number(REAL.masterLimitDraft[id]);
  if(!Number.isInteger(limit) || limit < 1 || limit > 10){
    REAL.adminError = 'حد الأجهزة لازم يبقى رقم من 1 لـ 10.'; render(); return;
  }
  if(limit > 1 && !(await askConfirm('تخلي حد أجهزة المدرب ده ' + limit + '؟ ده استثناء بموافقتك انت بس.', {confirmLabel:'تأكيد حد الأجهزة'}))) return;
  await masterAction('master-limit-' + id,
    {action:'set_device_limit', coach_id:id, allowed_device_limit:limit},
    'اتحفظ حد أجهزة المدرب: ' + limit + ' ✓');
}
async function resetCoachPasswordMaster(id){
  captureAllDrafts();
  const c = (REAL.masterCoaches || []).find(x => x.id === id);
  if(!c) return;
  const temp = String(REAL.masterResetDraft[id] || '');
  const pErr = validateNewPassword(temp, null);
  if(pErr){ REAL.adminError = 'كلمة السر المؤقتة: ' + pErr + ' أو دوس «ولّد كلمة سر قوية».'; render(); return; }
  if(!(await askConfirm('تعمل كلمة سر مؤقتة جديدة للمدرب ' + c.display_name + '؟ كلمة السر الحالية وجلساته هيقفوا، وأول دخول بالجديدة هيطلب منه يغيّرها.', {confirmLabel:'اعمل كلمة سر جديدة', danger:true}))) return;
  await masterAction('master-reset-' + id,
    {action:'reset_coach_password', coach_id:id, temp_password:temp},
    'اتعملت كلمة سر مؤقتة جديدة للمدرب ✓ ابعتها له من كارت النسخ',
    () => {
      REAL.masterCredSuccess = {name:c.display_name, tempPassword:temp, whatsapp:c.whatsapp_e164 || ''};
      REAL.masterResetFor = null; delete REAL.masterResetDraft[id];
    });
}


/* ---------- Glassy Dashboard: follow-up, KPIs and charts ----------
   Every number below is derived only from rows already loaded for the
   signed-in account (profiles/programmes/workout_logs/check_ins/
   nutrition_plans/account_devices/master coach list). No sample numbers,
   no new stored pipeline state and no extra backend queries. */
function dashDate(value){
  if(!value) return null;
  const raw = String(value);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(raw + 'T12:00:00') : new Date(raw);
  return isNaN(d.getTime()) ? null : d;
}
function dashDayKey(value){
  const d = dashDate(value);
  if(!d) return '';
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}
function dashDaysAgo(value, now){
  const d = dashDate(value);
  if(!d) return null;
  const a = new Date(d); a.setHours(12, 0, 0, 0);
  const b = new Date(now || Date.now()); b.setHours(12, 0, 0, 0);
  return Math.round((b - a) / 864e5);
}
function dashIsDayLog(log){ return String((log && log.exercise_key) || '').indexOf('__day__') === 0; }
function workoutFeedback(log){
  const f = log && Array.isArray(log.sets) && log.sets[0] && typeof log.sets[0] === 'object' ? log.sets[0] : {};
  let painLevel = Number(f.painLevel);
  if(!Number.isFinite(painLevel)){
    const m = String(f.pain || '').match(/(\d+(?:\.\d+)?)\s*\/\s*10/);
    painLevel = m ? Number(m[1]) : (f.pain ? 1 : 0);
  }
  const num = v => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
  return {
    rpe:num(f.rpe), fatigue:num(f.fatigue), painLevel:Math.max(0, Math.min(10, painLevel || 0)),
    painPlace:String(f.painPlace || (painLevel && f.pain ? f.pain : '') || ''),
    soreness:Math.max(0, Math.min(10, Number(f.soreness) || 0)),
    energy:String(f.energy || ''), mood:String(f.mood || ''), sleep:String(f.sleep || ''),
    note:String(f.note || ''), has:!!log
  };
}
function workoutFeedbackSevere(f){
  return !!f && (Number(f.painLevel) >= 7 || Number(f.fatigue) >= 9 ||
    (Number(f.rpe) >= 10 && Number(f.fatigue) >= 8));
}
function workoutSessionsFor(trainee){
  const groups = {};
  dashLogsFor(trainee).forEach(l => {
    if(!l || !l.log_date) return;
    const dayName = l.day_key || (dashIsDayLog(l)
      ? String(l.exercise_key || '').replace(/^__day__\|/, '') : '');
    const key = [l.programme_id || '', l.log_date, dayName || ''].join('|');
    if(!groups[key]) groups[key] = {key, programmeId:l.programme_id || '', date:l.log_date, dayName:dayName || 'تمرين',
      exercises:[], feedback:null, completed:false, updatedAt:l.updated_at || l.created_at || ''};
    const g = groups[key];
    if((l.updated_at || l.created_at || '') > g.updatedAt) g.updatedAt = l.updated_at || l.created_at || '';
    if(dashIsDayLog(l)){ g.feedback = workoutFeedback(l); g.completed = !!l.completed; }
    else g.exercises.push(l);
  });
  return Object.values(groups).map(g => {
    g.exercises.sort((a,b) => String(a.created_at || '').localeCompare(String(b.created_at || '')) ||
      String(a.exercise_name || '').localeCompare(String(b.exercise_name || ''), 'ar'));
    g.doneExercises = g.exercises.filter(l => l.completed).length;
    g.doneSets = g.exercises.reduce((n,l) => n + (Array.isArray(l.sets)
      ? l.sets.filter(x => x && (x.done || x.w || x.r)).length : 0), 0);
    return g;
  }).sort((a,b) => String(b.date).localeCompare(String(a.date)) ||
    String(b.updatedAt).localeCompare(String(a.updatedAt)));
}
function latestWorkoutSession(trainee){ return workoutSessionsFor(trainee)[0] || null; }
function workoutSevereCount(){
  return (trainees || []).filter(t => {
    const latest = latestWorkoutSession(t);
    return latest && workoutFeedbackSevere(latest.feedback);
  }).length;
}
function workoutSetText(sets){
  const rows = (Array.isArray(sets) ? sets : []).filter(x => x && (x.done || x.w || x.r));
  if(!rows.length) return 'لسه ما سجلش مجموعات';
  return rows.map((x,i) => 'م' + (i + 1) + ': ' + (x.w ? x.w + ' كجم' : 'وزن الجسم/غير مسجل') +
    ' × ' + (x.r || '—') + (x.done ? ' ✓' : '')).join(' • ');
}
function workoutFeedbackHtml(f){
  if(!f || !f.has) return '<p class="small" style="margin:8px 0 0">لسه ما بعتش إحساسه بعد التمرينة دي.</p>';
  const bits = [];
  if(f.rpe) bits.push('المجهود RPE ' + f.rpe + '/10');
  if(f.fatigue) bits.push('التعب ' + f.fatigue + '/10');
  bits.push(f.painLevel ? 'ألم ' + (f.painPlace || 'غير محدد المكان') + ' ' + f.painLevel + '/10' : 'مفيش ألم');
  if(f.soreness) bits.push('وجع عضلات ' + f.soreness + '/10');
  if(f.energy) bits.push('طاقة: ' + f.energy);
  if(f.mood) bits.push('مزاج: ' + f.mood);
  if(f.sleep) bits.push('نوم: ' + f.sleep);
  return '<div class="' + (workoutFeedbackSevere(f) ? 'errBox' : 'okBox') + '" style="margin-top:10px">' +
    '<b>حس بإيه؟</b> ' + esc(bits.join(' • ')) +
    (f.note ? '<br><b>ملحوظته:</b> ' + esc(f.note) : '') +
    (workoutFeedbackSevere(f) ? '<br><b>تنبيه:</b> ألم عالي أو تعب شديد — راجع الحمل وكلمه قبل التمرينة الجاية.' : '') +
    '</div>';
}

function workoutAiDecisionFor(t, session, suggestionKey){
  return (REAL.workoutAiDecisions || []).find(d => d.trainee_id === (t && t.id) &&
    d.session_key === (session && session.key) && d.suggestion_key === suggestionKey) || null;
}
function workoutAiTextHas(text, words){
  const x = String(text || '').toLowerCase();
  return words.some(w => x.indexOf(w) >= 0);
}
function workoutAiSuggestions(t, session, history){
  if(!t || !session || !session.feedback || !session.feedback.has) return [];
  const f = session.feedback;
  const prev = (history || workoutSessionsFor(t)).filter(x => x.key !== session.key && x.feedback && x.feedback.has);
  const doneRatio = session.exercises.length ? session.doneExercises / session.exercises.length : null;
  const topSets = session.exercises.map(l => {
    const rows = (Array.isArray(l.sets) ? l.sets : []).filter(x => x && (x.done || x.w || x.r));
    const best = rows.reduce((m,x) => Math.max(m, Number(x.w) || 0), 0);
    return (l.exercise_name || 'تمرين') + (best ? ' ' + best + ' كجم' : '') + ' × ' + rows.length + ' مجموعة';
  }).slice(0, 3).join('، ');
  const baseReason = 'من تمرينة ' + session.dayName + ': ' + session.doneExercises + '/' + session.exercises.length +
    ' تمرين، ' + session.doneSets + ' مجموعة' + (topSets ? ' (' + topSets + ')' : '') +
    '، RPE ' + (f.rpe || '—') + '/10، تعب ' + (f.fatigue || '—') + '/10، ألم ' + f.painLevel + '/10' +
    (f.painPlace ? ' في ' + f.painPlace : '') + '، وجع عضلات ' + f.soreness + '/10' +
    (f.sleep ? '، نوم: ' + f.sleep : '') + (f.energy ? '، طاقة: ' + f.energy : '') +
    (f.note ? '، ملحوظته: «' + f.note + '»' : '') + '.';
  const out = [];
  const add = (key, priority, title, text, reason, action, adjustment) =>
    out.push({key, priority, title, text, reason: reason || baseReason, action: action || 'none', adjustment: adjustment || ''});
  const danger = workoutAiTextHas((f.painPlace || '') + ' ' + (f.note || ''),
    ['صدر','قلب','دوخة','دوخان','إغماء','اغماء','تنميل','ضيق نفس','مش قادر اتنفس','مش قادر أتنفس']);
  if(danger || f.painLevel >= 8){
    add('pain-danger', 'عاجل', 'كلمه قبل أي تمرينة جاية وحوّل لمختص لو العلامة مستمرة',
      'وقف التمرين المؤلم مؤقتًا وما تزودش الحمل. اسأله عن مكان الألم وبدأ إمتى وبيزيد مع إيه، ولو فيه ألم صدر/دوخة/تنميل/ضيق نفس أو الألم شديد ومستمر، خليه يراجع مختص/طوارئ حسب شدة العرض. ده مش تشخيص.',
      baseReason + ' الألم العالي أو كلمات الخطر في ملحوظته محتاجة تدخل قبل تعديل الجدول.', 'contact');
  } else if(f.painLevel >= 7){
    add('pain-high', 'عالية', 'خفف وبدّل التمرين المؤلم في اليوم المشابه الجاي',
      'قلل مجموعة من تمارين اليوم المشابه وخلي السقف RPE 7، وبدّل الحركة اللي بتثير ألم ' + (f.painPlace || 'المكان اللي ذكره') +
      ' ببديل مريح أو مدى حركة أصغر. لو الألم ما نزلش أو زاد، وقف الحركة وحوّله لمختص.',
      baseReason, 'builder', 'pain');
  } else if(f.painLevel >= 4){
    add('pain-watch', 'متوسطة', 'ثبّت الحمل وراقب الألم، ما تزودش دلوقتي',
      'كرر نفس الأوزان أو قلل 5–10٪ في الحركة المرتبطة بألم ' + (f.painPlace || 'المكان المذكور') +
      '، راجع الشكل ومدى الحركة، واسأله بعد التمرينة الجاية: الألم نزل ولا ثابت ولا زاد؟',
      baseReason, 'builder', 'hold');
  }
  const prevFatigue = prev.length && prev[0].feedback.fatigue ? prev[0].feedback.fatigue : null;
  const highFatigueStreak = [session].concat(prev.slice(0,2)).filter(x => x.feedback && Number(x.feedback.fatigue) >= 8).length;
  if(Number(f.fatigue) >= 8 || Number(f.rpe) >= 9.5 || highFatigueStreak >= 3){
    add('deload-fatigue', Number(f.fatigue) >= 9 ? 'عالية' : 'متوسطة', 'ديلود خفيف في اليوم المشابه الجاي',
      'قلل مجموعة من كل تمرين في اليوم المشابه (حوالي 20–30٪ حجم أقل) وخلي السقف RPE 7، وزود راحة بين المجموعات. راجع نومه وأكله قبل ما ترجع تزود.',
      baseReason + (prevFatigue ? ' التعب اللي قبله كان ' + prevFatigue + '/10.' : '') +
      (highFatigueStreak >= 3 ? ' وده ثالث تسجيل تعب عالي قريب.' : ''), 'builder', 'deload');
  } else if(prevFatigue !== null && Number(f.fatigue) - prevFatigue >= 2){
    add('fatigue-rising', 'متوسطة', 'التعب طالع بسرعة — ثبّت الحمل وراجع الاستشفاء',
      'ما تزودش الوزن أو المجموعات المرة الجاية. اسأله عن النوم والأكل والضغط اليومي، ولو التعب فضل طالع اعمل ديلود أسبوع.',
      baseReason + ' التعب زاد من ' + prevFatigue + '/10 في آخر تمرينة مسجلة إلى ' + f.fatigue + '/10.', 'assistant');
  }
  if(f.soreness >= 7){
    add('soreness-high', 'متوسطة', 'وجع العضلات عالي — قلل حجم نفس العضلة مؤقتًا',
      'في أقرب يوم لنفس العضلة قلل مجموعة أو اتنين وخلي الإحماء تدريجي، وسيب مسافة أكبر قبل تكرار نفس العضلة لو الجدول يسمح.',
      baseReason, 'builder', 'deload');
  }
  if(workoutAiTextHas(f.sleep, ['قليل','وحش','سيئ','سيء','أقل','متقطع']) ||
     workoutAiTextHas(f.energy, ['قليلة','قليل','وحشة','منخفضة','تعبان']) ||
     workoutAiTextHas(f.note, ['نوم','منامتش','ما نمتش','جوع','جعان','ما اكلتش','ما أكلتش'])){
    add('recovery-basics', 'متوسطة', 'راجع النوم والأكل قبل زيادة الحمل',
      'اسأله نام كام ساعة وأكل إيه قبل التمرين، وثبّت الحمل لحد ما النوم/الأكل يتحسنوا. اقترح وجبة قبل التمرين فيها كارب وبروتين حسب خطته، ومية وخطوات خفيفة في يوم الراحة.',
      baseReason, 'assistant');
  }
  if(doneRatio !== null && doneRatio < 0.6 && session.exercises.length >= 3){
    add('completion-low', 'متوسطة', 'التمرينة ما كملتش — قصّر اليوم أو قلل الحجم',
      'أنجز ' + session.doneExercises + ' من ' + session.exercises.length + ' تمرين بس. اسأله الوقت ولا التعب ولا الألم هو السبب، وفكر تشيل مجموعة من آخر تمرينين أو تستخدم سوبر سيت خفيف لو مناسب.',
      baseReason, 'builder', 'deload');
  }
  if(!out.length && Number(f.rpe) > 0 && Number(f.rpe) <= 6.5 && Number(f.fatigue || 0) <= 5 &&
     f.painLevel <= 2 && (doneRatio === null || doneRatio >= 0.8)){
    add('progress-small', 'منخفضة', 'تقدم صغير محسوب المرة الجاية',
      'زود تمرين واحد بس: +1 عدة في آخر مجموعة أو +2.5–5٪ وزن لو الشكل ثابت ومفيش ألم. ما تزودش كل التمارين مرة واحدة.',
      baseReason + ' المجهود والتعب منخفضين والإنجاز كويس، ففي مساحة تقدم صغير.', 'builder', 'progress');
  } else if(!out.length && Number(f.rpe) >= 7 && Number(f.rpe) <= 8.5 &&
     Number(f.fatigue || 0) <= 7 && f.painLevel <= 3){
    add('hold-consolidate', 'منخفضة', 'ثبّت الحمل وكرر الأداء بنفس الجودة',
      'خلي نفس الأوزان والمجموعات المرة الجاية وحاول نفس العدات بشكل أنضف أو راحة أظبط. لو RPE نزل والتعب فضل معقول، زود بعدها تقدم صغير.',
      baseReason + ' الحمل كان مناسب ومفيش إشارة خطر، فالتثبيت أنسب من القفز.', 'builder', 'hold');
  }
  if(!out.length){
    add('monitor-next', 'منخفضة', 'راقب التمرينة الجاية قبل تغيير كبير',
      'البيانات مش بتقول تغيير عاجل. ثبّت الخطة واسأله بعد اليوم المشابه عن الألم والتعب وRPE، وقارنهم بالتمرينة دي قبل أي زيادة.',
      baseReason, 'assistant');
  }
  const rank = {'عاجل':0, 'عالية':1, 'متوسطة':2, 'منخفضة':3};
  return out.sort((a,b) => rank[a.priority] - rank[b.priority]).slice(0, 4);
}
function workoutAiDraftKey(t, session, key){ return [t && t.id, session && session.key, key].join('|'); }
function workoutAiSuggestionHtml(t, session, sug, compact){
  const decision = workoutAiDecisionFor(t, session, sug.key);
  if(decision && decision.decision === 'rejected') return '';
  const draftKey = workoutAiDraftKey(t, session, sug.key);
  const editing = Object.prototype.hasOwnProperty.call(REAL.workoutAiDrafts, draftKey);
  const busy = REAL.workoutAiBusy === draftKey;
  const priColor = sug.priority === 'عاجل' || sug.priority === 'عالية'
    ? 'background:rgba(220,38,38,.25);color:#fecaca'
    : sug.priority === 'متوسطة' ? 'background:rgba(245,158,11,.22);color:#fde68a' : '';
  let h = '<div class="noteBox" style="margin-top:10px;text-align:right">' +
    '<div class="row"><b style="flex:1;min-width:170px">' + esc(sug.title) + '</b>' +
    '<span class="tag" style="' + priColor + '">أولوية ' + esc(sug.priority) + '</span></div>' +
    '<p style="margin:7px 0">' + esc(decision && decision.decision === 'modified' && decision.coach_text
      ? decision.coach_text : sug.text) + '</p>' +
    '<p class="small" style="margin:0"><b>ليه الاقتراح ده؟</b> ' + esc(sug.reason) + '</p>';
  if(decision){
    h += '<div class="okBox" style="margin-top:9px"><b>قرارك محفوظ:</b> ' +
      (decision.decision === 'modified' ? 'عدّلت الاقتراح واعتمدت نسختك' : 'وافقت على الاقتراح') +
      '. مفيش حاجة اتطبقت أو اتبعتت تلقائيًا.</div>';
    if(sug.action === 'builder')
      h += '<button class="btn sm" style="margin-top:8px" ' +
        A('workoutAiOpenBuilder', t.id, session.key, sug.key) + '>افتح التعديل في المنشئ وراجعه بنفسك</button>';
    else if(sug.action === 'assistant')
      h += '<button class="btn sm" style="margin-top:8px" ' + A('aiFor', t.id) + '>افتح المساعد بالإجابات دي</button>';
    return h + '</div>';
  }
  if(editing){
    const safeId = 'workoutAiEdit-' + draftKey.replace(/[^a-zA-Z0-9_-]/g, '-');
    h += '<label class="f" style="margin-top:10px" for="' + safeId + '">نسختك المعدلة — انت صاحب القرار</label>' +
      '<textarea class="inp" id="' + safeId + '" rows="4" ' +
      actAttr('input', 'workoutAiDraft', [t.id, session.key, sug.key]) + '>' +
      esc(REAL.workoutAiDrafts[draftKey]) + '</textarea>' +
      '<div class="row" style="margin-top:8px">' +
      '<button class="btn pri sm" ' + (busy ? 'disabled' : '') + ' ' +
        A('workoutAiSaveModified', t.id, session.key, sug.key) + '>احفظ تعديلي واعتمده</button>' +
      '<button class="btn ghost sm" ' + A('workoutAiCancelModify', t.id, session.key, sug.key) + '>إلغاء التعديل</button></div>';
    return h + '</div>';
  }
  h += '<div class="row" style="margin-top:9px">' +
    '<button class="btn pri sm" ' + (busy ? 'disabled' : '') + ' ' +
      A('workoutAiApprove', t.id, session.key, sug.key) + '>أوافق وأطبق</button>' +
    '<button class="btn sm" ' + (busy ? 'disabled' : '') + ' ' +
      A('workoutAiModify', t.id, session.key, sug.key) + '>أعدّل</button>' +
    '<button class="btn ghost sm" ' + (busy ? 'disabled' : '') + ' ' +
      A('workoutAiReject', t.id, session.key, sug.key) + '>أرفض</button></div>' +
    '<p class="small" style="margin:7px 0 0">الذكاء الاصطناعي بيقترح بس — مفيش تطبيق أو إرسال غير بقرارك.</p>';
  return h + '</div>';
}
function workoutAiSuggestionsHtml(t, session, compact){
  if(!S.account || S.account.role !== 'coach') return '';
  if(!session || !session.feedback || !session.feedback.has)
    return '<div class="noteBox" style="margin-top:10px"><b>اقتراحات الذكاء الاصطناعي بناءً على إحساسه</b>' +
      '<p class="small" style="margin:6px 0 0">لسه مفيش تمرينة وإحساس مبعوتين، فمفيش اقتراحات. أول ما المتدرب يقفل يومه ويبعت إحساسه هتظهر هنا.</p></div>';
  const suggestions = workoutAiSuggestions(t, session);
  const rejected = suggestions.filter(sug => {
    const d = workoutAiDecisionFor(t, session, sug.key);
    return d && d.decision === 'rejected';
  }).length;
  const visible = suggestions.map(sug => workoutAiSuggestionHtml(t, session, sug, compact)).join('');
  return '<section style="margin-top:12px"><h4 style="margin:0">اقتراحات الذكاء الاصطناعي بناءً على إحساسه</h4>' +
    '<p class="small" style="margin:5px 0 0">مبنية على تمرينه وأوزانه وعداته وإحساسه ومقارنة بآخر تمرينات. انت اللي تقرر: أوافق وأطبق، أعدّل، أو أرفض.</p>' +
    (REAL.workoutAiError ? '<div class="errBox" style="margin-top:9px">' + esc(REAL.workoutAiError) + '</div>' : '') +
    (visible || '<p class="small" style="margin-top:9px">كل اقتراحات التمرينة دي اترفضت بقرارك ومش هتظهر تاني لنفس التمرينة.</p>') +
    (rejected && visible ? '<p class="small" style="margin-top:8px">في ' + rejected + ' اقتراح مرفوض محفوظ ومخفي لنفس التمرينة.</p>' : '') +
    '</section>';
}
function workoutAiFind(tid, sessionKey, suggestionKey){
  const t = (trainees || []).find(x => x.id === tid);
  const session = t ? workoutSessionsFor(t).find(x => x.key === sessionKey) : null;
  const sug = t && session ? workoutAiSuggestions(t, session).find(x => x.key === suggestionKey) : null;
  return {t, session, sug};
}
async function workoutAiSaveDecision(tid, sessionKey, suggestionKey, decision, coachText){
  const found = workoutAiFind(tid, sessionKey, suggestionKey);
  if(!found.t || !found.session || !found.sug){ toast('الاقتراح ده مش موجود دلوقتي — حدّث البيانات وجرب تاني'); return null; }
  const draftKey = workoutAiDraftKey(found.t, found.session, suggestionKey);
  REAL.workoutAiBusy = draftKey; render();
  const row = {coach_id: REAL.profile.id, trainee_id: tid, session_key: sessionKey,
    suggestion_key: suggestionKey, decision, suggestion_title: found.sug.title,
    suggestion_text: found.sug.text, coach_text: coachText || null,
    updated_at: new Date().toISOString()};
  const {data, error} = await REAL.sb.from('workout_ai_decisions')
    .upsert(row, {onConflict:'coach_id,trainee_id,session_key,suggestion_key'}).select().single();
  REAL.workoutAiBusy = '';
  if(error){
    REAL.workoutAiError = 'قرارك ما اتحفظش — ' + errAr(error);
    render(); toast('قرارك ما اتحفظش، شوف الرسالة فوق الاقتراحات'); return null;
  }
  REAL.workoutAiError = '';
  REAL.workoutAiDecisions = (REAL.workoutAiDecisions || []).filter(d =>
    !(d.trainee_id === tid && d.session_key === sessionKey && d.suggestion_key === suggestionKey));
  REAL.workoutAiDecisions.unshift(data || row);
  delete REAL.workoutAiDrafts[draftKey];
  return found;
}
function workoutAiOpenBuilder(tid, sessionKey, suggestionKey){
  const found = workoutAiFind(tid, sessionKey, suggestionKey);
  if(!found.t || !found.session || !found.sug){ toast('مش لاقي التمرينة أو الاقتراح — حدّث البيانات'); return; }
  const decision = workoutAiDecisionFor(found.t, found.session, suggestionKey);
  const text = decision && decision.decision === 'modified' && decision.coach_text
    ? decision.coach_text : found.sug.text;
  buildFor(tid);
  const days = S.builder && Array.isArray(S.builder.days) ? S.builder.days : [];
  let idx = days.findIndex(d => d.name === found.session.dayName);
  if(idx < 0) idx = 0;
  S.bDay = idx;
  const day = days[idx];
  if(day && Array.isArray(day.items)){
    day.items.forEach(it => {
      if(found.sug.adjustment === 'deload' || found.sug.adjustment === 'pain'){
        it.sets = Math.max(1, (Number(it.sets) || 1) - 1); it.rpe = 'RPE 7';
      }
      const note = 'قرار المدرب بعد إحساس ' + found.session.date + ': ' + text;
      if(String(it.note || '').indexOf(note) < 0)
        it.note = (it.note ? it.note + ' • ' : '') + note;
    });
  }
  S.assignSel = [tid]; S.briefClient = tid; S.mode = 'coach'; go('builder');
  jumpTo('b-items');
  toast('فتحت التعديل المقترح في المنشئ — راجعه وعدّله واحفظ وابعت بنفسك. مفيش حاجة اتبعتت تلقائيًا');
}

function workoutSessionHtml(t, session, compact){
  if(!session) return '<section class="card"><h3 style="margin-top:0">آخر تمرينة</h3>' +
     '<p class="sub" style="margin:0">لسه مفيش تمرينة مسجلة من ' + esc(t && t.name || 'المتدرب') + '.</p>' +
    workoutAiSuggestionsHtml(t, null, compact) + '</section>';
  const severe = workoutFeedbackSevere(session.feedback);
  const ex = session.exercises.length ? session.exercises.map(l =>
    '<div class="kv" style="align-items:flex-start"><span>' + (l.completed ? '✓ ' : '• ') +
    esc(l.exercise_name || 'تمرين') + '</span><b style="text-align:left;max-width:68%">' +
    esc(workoutSetText(l.sets)) + '</b></div>').join('')
    : '<p class="small">بعت إحساسه، لكن لسه مفيش تمارين/مجموعات مسجلة في اليوم ده.</p>';
  return '<section class="card" style="margin-bottom:12px' + (severe ? ';border-color:rgba(248,113,113,.75)' : '') + '">' +
    '<div class="row"><div style="flex:1;min-width:170px"><h3 style="margin:0">' +
    (compact ? 'آخر تمرينة — ' : '') + esc(t && t.name || 'المتدرب') + '</h3>' +
    '<span class="small">' + esc(fmtDay(session.date)) + ' • ' + esc(session.dayName) + ' • ' +
    session.doneExercises + '/' + session.exercises.length + ' تمرين مكتمل • ' + session.doneSets + ' مجموعة مسجلة</span></div>' +
    (severe ? '<span class="tag" style="background:rgba(220,38,38,.25);color:#fecaca">ألم/تعب عالي</span>'
      : session.completed ? '<span class="tag g">اليوم مكتمل ✓</span>' : '<span class="tag y">لسه ما قفلش اليوم</span>') +
     (compact && t && t.id ? '<button class="btn pri sm" ' + A('openTDetail', t.id) + '>افتح شارت ' + esc(String(t.name || 'العميل').split(' ')[0]) + '</button>' : '') +
    '</div>' + ex + workoutFeedbackHtml(session.feedback) +
    workoutAiSuggestionsHtml(t, session, compact) + '</section>';
}
function coachLatestWorkoutsHtml(){
  if(!(trainees || []).length)
    return '<section class="card"><p class="sub" style="margin:0">لسه مفيش متدربين مرتبطين بيك، فمفيش تمرينات أو إحساس يظهر هنا.</p></section>';
  return '<div class="grid two">' + trainees.map(t => workoutSessionHtml(t, latestWorkoutSession(t), true)).join('') + '</div>';
}
function workoutHistoryHtml(t, limit){
  const sessions = workoutSessionsFor(t).slice(0, limit || 10);
  return secHead(3, 'اتمرن إيه وحس بإيه', 'آخر تمرينات ' + esc(t && t.name || 'المتدرب') +
    ' بالتمارين والمجموعات والأوزان والعدات وإحساسه بعد كل تمرينة.', 'td-workouts') +
    (sessions.length ? sessions.map(s => workoutSessionHtml(t, s, false)).join('')
      : '<section class="card"><p class="sub" style="margin:0">لسه مفيش تمرينات مسجلة. أول ما يسجل مجموعاته ويقفل اليوم، هتظهر هنا.</p></section>');
}

function dashLogsFor(trainee){
  if(trainee && Array.isArray(trainee.rawLogs)) return trainee.rawLogs;
  const id = trainee && trainee.id;
  return ((REAL.dashboardData && REAL.dashboardData.logs) || []).filter(l => !id || l.trainee_id === id);
}
function dashCheckinsFor(trainee){
  if(trainee && Array.isArray(trainee.rawCheckins)) return trainee.rawCheckins;
  const id = trainee && trainee.id;
  return ((REAL.dashboardData && REAL.dashboardData.checkins) || []).filter(c => !id || c.trainee_id === id);
}
function dashLatestDate(rows, fields){
  let latest = null;
  (rows || []).forEach(row => {
    (fields || []).forEach(field => {
      const d = dashDate(row && row[field]);
      if(d && (!latest || d > latest)) latest = d;
    });
  });
  return latest;
}
function dashWeightPoints(checkins){
  return (checkins || [])
    .filter(c => c && Number(c.weight_kg) > 0 && dashDate(c.created_at || c.log_date || c.date))
    .map(c => ({date: dashDate(c.created_at || c.log_date || c.date), value: Number(c.weight_kg)}))
    .sort((a, b) => a.date - b.date);
}
function dashWeightStalled(checkins, now){
  const points = dashWeightPoints(checkins);
  if(points.length < 3) return false;
  const first = points[0], last = points[points.length - 1];
  const spanDays = Math.round((last.date - first.date) / 864e5);
  const recent = dashDaysAgo(last.date, now);
  return spanDays >= 14 && recent !== null && recent <= 14 &&
    Math.abs(last.value - first.value) < 0.3;
}
function dashIrregularity(t, now){
  const at = now || Date.now();
  if(!t || !t.programSent)
    return {level:'nodata', irregular:false, watch:false, reasons:[],
      label:'لسه ما بدأش / مفيش برنامج', logAge:null, checkinAge:null, maxGap:null};
  const logs = dashLogsFor(t);
  const completed = logs.filter(l => l.completed);
  const latestCompleted = dashLatestDate(completed, ['log_date', 'created_at']);
  const latestAny = dashLatestDate(logs, ['log_date', 'created_at']);
  const latestCheckin = dashLatestDate(dashCheckinsFor(t), ['created_at', 'log_date', 'date']);
  const logAge = latestCompleted ? dashDaysAgo(latestCompleted, at) : null;
  const anyLogAge = latestAny ? dashDaysAgo(latestAny, at) : null;
  const checkinAge = latestCheckin ? dashDaysAgo(latestCheckin, at) : null;
  const programmeAge = t.programmePublishedAt ? dashDaysAgo(t.programmePublishedAt, at) : null;
  const daysPerWeek = Math.min(6, Math.max(1, Number(t.days) ||
    (t.program && t.program.days ? t.program.days.length : 3)));
  const maxGap = Math.ceil(7 / daysPerWeek) + 2;
  const reasons = [];
  let irregular = false, watch = false;
  if(logAge === null){
    if(programmeAge !== null && programmeAge <= 2)
      return {level:'nodata', irregular:false, watch:false, reasons:[],
        label:'البرنامج لسه منشور ولسه ما بدأش', logAge, checkinAge, maxGap};
    if(programmeAge === null || programmeAge > maxGap){
      irregular = true;
      reasons.push('مفيش تمرين مكتمل مسجل من ساعة ما البرنامج اتبعت');
    }else{
      watch = true;
      reasons.push('لسه مفيش تمرين مكتمل مسجل');
    }
  }else if(logAge > maxGap){
    irregular = true;
    reasons.push('آخر تمرين مكتمل من ' + logAge + ' يوم');
  }else if(logAge >= Math.max(3, maxGap - 1)){
    watch = true;
    reasons.push('آخر تمرين مكتمل من ' + logAge + ' أيام');
  }
  const todayIdx = (new Date(at).getDay() + 1) % 7; // Saturday = 0
  const expectedByToday = (t.trainDays || []).filter(d => d < todayIdx).length;
  const doneThisWeek = (t.weekDone || []).filter(Boolean).length;
  const missedThisWeek = Math.max(0, expectedByToday - doneThisWeek);
  if(missedThisWeek >= 2){
    irregular = true;
    reasons.push('فاته ' + missedThisWeek + ' أيام تدريب متوقعة الأسبوع ده');
  }else if(missedThisWeek === 1){
    watch = true;
    reasons.push('فاته يوم تدريب متوقع الأسبوع ده');
  }
  if(checkinAge === null){
    if(programmeAge === null || programmeAge >= 7){
      watch = true;
      reasons.push('لسه مفيش check-in مسجل');
    }
  }else if(checkinAge >= 14){
    irregular = true;
    reasons.push('آخر check-in من ' + checkinAge + ' يوم');
  }else if(checkinAge >= 7){
    watch = true;
    reasons.push('آخر check-in من ' + checkinAge + ' أيام');
  }
  const unique = Array.from(new Set(reasons));
  return {level:irregular ? 'irregular' : watch ? 'watch' : 'ok',
    irregular, watch:watch && !irregular, reasons:unique,
    label:irregular ? 'غير منتظم' : watch ? 'محتاج متابعة' : 'منتظم',
    logAge, anyLogAge, checkinAge, programmeAge, maxGap, missedThisWeek};
}
function redDotHtml(count, label, small){
  const n = Math.max(0, Math.trunc(Number(count) || 0));
  if(!n) return '';
  return '<span class="redDot' + (small ? ' small' : '') + '" role="img" aria-label="' +
    esc(label || (n + ' تنبيه')) + '" title="' + esc(label || (n + ' تنبيه')) + '">' +
    (small ? '' : (n > 99 ? '99+' : n)) + '</span>';
}
function dashTraineeStage(t, now){
  const logs = dashLogsFor(t);
  const checkins = dashCheckinsFor(t);
  const latestLog = dashLatestDate(logs, ['log_date', 'created_at']);
  const latestCheckin = dashLatestDate(checkins, ['created_at', 'log_date', 'date']);
  const logAge = latestLog ? dashDaysAgo(latestLog, now) : null;
  const checkinAge = latestCheckin ? dashDaysAgo(latestCheckin, now) : null;
  const pendingDevice = (REAL.pendingDevices || []).some(d => d.user_id === t.id);
  const irregularity = dashIrregularity(t, now);
  let stage = 'active', reason = 'برنامجه شغال ومتابعته قريبة';
  if(!t.programSent){
    stage = 'new';
    reason = t.claimedAt ? 'فعّل حسابه ومستني تقييمك وجدوله' : 'حسابه اتعمل ولسه ما فعّلش أو مستني جدوله';
  }else if(t.accessDisabled){
    stage = 'late'; reason = 'الحساب موقوف ومحتاج قرارك';
  }else if(irregularity.irregular){
    stage = 'late';
    reason = irregularity.reasons[0] || 'غير منتظم في التمرين';
  }else if(pendingDevice || irregularity.watch || dashWeightStalled(checkins, now)){
    stage = 'follow';
    reason = pendingDevice ? 'طلب جهاز جديد مستني موافقتك'
      : dashWeightStalled(checkins, now) ? 'الوزن شبه ثابت في آخر قياساته'
      : irregularity.reasons[0] || 'محتاج متابعة قريبة';
  }else if(irregularity.level === 'nodata'){
    reason = irregularity.label;
  }
  return {stage, reason, logAge, checkinAge, latestLog, latestCheckin, pendingDevice, irregularity};
}
function dashCoachAlerts(now){
  const alerts = [];
  (trainees || []).forEach(t => {
    const info = dashTraineeStage(t, now);
    const checkins = dashCheckinsFor(t);
    if(info.pendingDevice)
      alerts.push({kind:'device', urgent:true, trainee:t, title:'طلب جهاز جديد من ' + t.name,
        text:'وافق بس لو متأكد إن الجهاز بتاعه، أو ارفض الطلب.', action:'dash-devices', label:'راجع طلب الجهاز'});
    if(!t.programSent)
      alerts.push({kind:'programme', urgent:false, trainee:t, title:t.name + ' مستني جدوله',
        text:'لسه مفيش برنامج منشور له. ابنِ جدوله باختياراتك وراجع البريف قبل الإرسال.', action:'build', label:'ابنِ جدوله'});
    else if(info.irregularity && info.irregularity.irregular)
      alerts.push({kind:'irregular', urgent:true, trainee:t, title:t.name + ' غير منتظم في التمرين',
        text:info.irregularity.reasons.join(' • ') + ' — كلّمه واعرف السبب.',
        action:'detail', label:'افتح متابعته'});
    else if(info.irregularity && info.irregularity.watch)
      alerts.push({kind:'irregular', urgent:false, trainee:t, title:'متابعة انتظام ' + t.name,
        text:info.irregularity.reasons.join(' • ') + '.', action:'detail', label:'افتح متابعته'});
    const sub = currentSubscription('trainee', t.id);
    const subState = subInfo(sub, now);
    if(REAL.subscriptionsReady && sub && (subState.state === 'expired' || subState.state === 'paused' || subState.soon))
      alerts.push({kind:'subscription', urgent:subState.urgent, trainee:t,
        title:subState.state === 'expired'
          ? 'اشتراك ' + t.name + ' منتهي'
          : subState.state === 'paused'
            ? 'اشتراك ' + t.name + ' موقوف'
            : 'اشتراك ' + t.name + ' فاضل له ' + subState.remaining + ' يوم',
        text:subState.state === 'expired'
          ? 'انتهى في ' + fmtSubDate(subState.endsOn) + ' وحسابه مقفول لحد ما تجدد له يدويًا.'
          : subState.state === 'paused'
            ? 'الحساب مقفول مؤقتًا والأيام المتبقية محفوظة لحد ما تفعّل الاشتراك.'
            : 'ينتهي في ' + fmtSubDate(subState.endsOn) + ' — فاضل ' + subState.remaining + ' يوم شامل النهارده.',
        action:'subscriptions', label:'راجع الاشتراك'});
    const latestWorkout = latestWorkoutSession(t);
    if(latestWorkout && workoutFeedbackSevere(latestWorkout.feedback)){
      const f = latestWorkout.feedback;
      alerts.push({kind:'workout-feel', urgent:true, trainee:t,
        title:t.name + ' بعت ألم/تعب عالي بعد آخر تمرينة',
        text:fmtDay(latestWorkout.date) + ' • ' + latestWorkout.dayName + ' — مجهود ' +
          (f.rpe || '—') + '/10، تعب ' + (f.fatigue || '—') + '/10، ألم ' +
          (f.painPlace || 'غير محدد') + ' ' + f.painLevel + '/10. راجع الحمل وكلمه قبل التمرينة الجاية.',
        action:'detail', label:'شوف تمرينته وإحساسه'});
    }
    if(dashWeightStalled(checkins, now))
      alerts.push({kind:'weight', urgent:false, trainee:t, title:'وزن ' + t.name + ' شبه ثابت',
        text:'آخر قياسات الوزن على مدى أسبوعين أو أكتر اتحركت أقل من 0.3 كجم — راجع الالتزام قبل تعديل السعرات.',
        action:'ai', label:'راجع مع المساعد'});
  });
  return alerts.sort((a, b) => Number(b.urgent) - Number(a.urgent));
}
function dashCoachMetrics(now){
  const at = now || Date.now();
  const logs = (REAL.dashboardData && REAL.dashboardData.logs) || [];
  const recentExercise = logs.filter(l => !dashIsDayLog(l) && dashDaysAgo(l.log_date, at) >= 0 && dashDaysAgo(l.log_date, at) < 7);
  const completedExercise = recentExercise.filter(l => l.completed).length;
  const workoutKeys = new Set(logs.filter(l => dashIsDayLog(l) && l.completed &&
    dashDaysAgo(l.log_date, at) >= 0 && dashDaysAgo(l.log_date, at) < 7)
    .map(l => l.trainee_id + '|' + dashDayKey(l.log_date)));
  const alerts = dashCoachAlerts(at);
  const stages = {new:[], active:[], follow:[], late:[]};
  (trainees || []).forEach(t => {
    const info = dashTraineeStage(t, at);
    stages[info.stage].push({trainee:t, info});
  });
  return {
    trainees: (trainees || []).length,
    adherence7: recentExercise.length ? Math.round(100 * completedExercise / recentExercise.length) : null,
    exerciseLogs7: recentExercise.length,
    completedExercise7: completedExercise,
    workouts7: workoutKeys.size,
    followUps: alerts.length,
    urgentFollowUps: alerts.filter(a => a.urgent).length,
    irregularTrainees: (trainees || []).filter(t => dashIrregularity(t, at).irregular).length,
    subscriptionAlerts: alerts.filter(a => a.kind === 'subscription').length,
    alerts, stages
  };
}
function dashDailySeries(logs, days, now){
  const at = new Date(now || Date.now()); at.setHours(12, 0, 0, 0);
  const out = [];
  for(let i = days - 1; i >= 0; i--){
    const d = new Date(at); d.setDate(at.getDate() - i);
    const key = dashDayKey(d);
    const rows = (logs || []).filter(l => dashDayKey(l.log_date) === key);
    const exercise = rows.filter(l => !dashIsDayLog(l));
    const sets = exercise.reduce((sum, l) => sum + (Array.isArray(l.sets) ? l.sets.filter(s => s && s.done).length : 0), 0);
    out.push({date:d, key, label:d.toLocaleDateString('ar-EG', {weekday:'short'}),
      workouts:new Set(rows.filter(l => dashIsDayLog(l) && l.completed).map(l => l.trainee_id)).size,
      completed:exercise.filter(l => l.completed).length,
      total:exercise.length, sets});
  }
  return out;
}
function dashWeeklyVolume(logs, weeks, now){
  const at = new Date(now || Date.now()); at.setHours(12, 0, 0, 0);
  const out = [];
  for(let i = weeks - 1; i >= 0; i--){
    const end = new Date(at); end.setDate(at.getDate() - i * 7);
    const start = new Date(end); start.setDate(end.getDate() - 6);
    const rows = (logs || []).filter(l => {
      const d = dashDate(l.log_date);
      return d && d >= new Date(start.getFullYear(), start.getMonth(), start.getDate()) &&
        d <= new Date(end.getFullYear(), end.getMonth(), end.getDate(), 23, 59, 59) && !dashIsDayLog(l);
    });
    out.push({label:i === 0 ? 'الأسبوع ده' : 'من ' + i + ' أسبوع',
      sets:rows.reduce((sum, l) => sum + (Array.isArray(l.sets) ? l.sets.filter(s => s && s.done).length : 0), 0),
      completed:rows.filter(l => l.completed).length});
  }
  return out;
}
function dashStreak(logs, now){
  const days = new Set((logs || []).filter(l => dashIsDayLog(l) && l.completed).map(l => dashDayKey(l.log_date)));
  if(!days.size) return 0;
  const cursor = new Date(now || Date.now()); cursor.setHours(12, 0, 0, 0);
  if(!days.has(dashDayKey(cursor))) cursor.setDate(cursor.getDate() - 1);
  let streak = 0;
  while(days.has(dashDayKey(cursor))){ streak++; cursor.setDate(cursor.getDate() - 1); }
  return streak;
}
function dashFmt(value, suffix){
  return value === null || value === undefined ? '—' : value + (suffix || '');
}
function dashKpi(icon, label, value, hint, delta, deltaClass, action){
  return '<article class="card kpiCard" ' + (action || '') + ' role="button" tabindex="0"><div class="kpiTop"><span class="kpiIco">' + icon + '</span><span>' + label + '</span></div>' +
    '<div class="kpiValue">' + value + '</div><div class="kpiHint">' + hint + '</div>' +
    (delta ? '<div class="kpiDelta ' + (deltaClass || '') + '">' + delta + '</div>' : '') + '</article>';
}
function dashBarChart(series, valueKey, unit, emptyText){
  const values = (series || []).map(x => Number(x[valueKey]) || 0);
  if(!values.some(v => v > 0)) return '<div class="chartEmpty">' + emptyText + '</div>';
  const max = Math.max.apply(null, values.concat([1]));
  const w = 640, h = 210, base = 174, top = 24, slot = w / Math.max(1, series.length);
  const barW = Math.min(42, slot * 0.58);
  let bars = '<line x1="8" y1="' + base + '" x2="' + (w - 8) + '" y2="' + base + '" stroke="rgba(196,181,253,.28)" stroke-width="1"/>';
  series.forEach((point, i) => {
    const value = Number(point[valueKey]) || 0;
    const bh = Math.max(4, (base - top) * value / max);
    const x = i * slot + (slot - barW) / 2;
    const y = base - bh;
    bars += '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + barW.toFixed(1) +
      '" height="' + bh.toFixed(1) + '" rx="9" fill="url(#dashBarGrad)"><title>' +
      esc(point.label + ': ' + value + ' ' + unit) + '</title></rect>' +
      '<text x="' + (x + barW / 2).toFixed(1) + '" y="' + Math.max(14, y - 7).toFixed(1) +
      '" text-anchor="middle" fill="#fff8f1" font-size="13" font-weight="800">' + value + '</text>' +
      '<text x="' + (x + barW / 2).toFixed(1) + '" y="198" text-anchor="middle" fill="#e7c9b4" font-size="12" font-weight="700">' +
      esc(point.label) + '</text>';
  });
  return '<svg class="chartSvg" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="شارت أعمدة">' +
    '<defs><linearGradient id="dashBarGrad" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0%" stop-color="#a78bfa"/><stop offset="100%" stop-color="#6d28d9"/></linearGradient></defs>' + bars + '</svg>';
}
function dashLineChart(points, unit, emptyText){
  const clean = (points || []).filter(p => p && isFinite(Number(p.value)));
  if(clean.length < 2) return '<div class="chartEmpty">' + emptyText + '</div>';
  const values = clean.map(p => Number(p.value));
  let min = Math.min.apply(null, values), max = Math.max.apply(null, values);
  if(min === max){ min -= 1; max += 1; }
  const pad = (max - min) * 0.16; min -= pad; max += pad;
  const w = 640, h = 215, left = 46, right = 18, top = 24, base = 176;
  const x = i => left + (w - left - right) * (clean.length === 1 ? 0.5 : i / (clean.length - 1));
  const y = v => base - (base - top) * (v - min) / (max - min);
  const path = clean.map((p, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(Number(p.value)).toFixed(1)).join(' ');
  const area = path + ' L' + x(clean.length - 1).toFixed(1) + ' ' + base + ' L' + x(0).toFixed(1) + ' ' + base + ' Z';
  let dots = '';
  clean.forEach((p, i) => {
    if(clean.length > 14 && i % Math.ceil(clean.length / 12) !== 0 && i !== clean.length - 1) return;
    dots += '<circle cx="' + x(i).toFixed(1) + '" cy="' + y(Number(p.value)).toFixed(1) +
      '" r="5" fill="#f5f3ff" stroke="#8b5cf6" stroke-width="3"><title>' +
      esc(p.date.toLocaleDateString('ar-EG') + ': ' + p.value + ' ' + unit) + '</title></circle>';
  });
  const first = clean[0], last = clean[clean.length - 1];
  return '<svg class="chartSvg" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="شارت خطي">' +
    '<defs><linearGradient id="dashAreaGrad" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0%" stop-color="rgba(139,92,246,.42)"/><stop offset="100%" stop-color="rgba(139,92,246,.02)"/></linearGradient></defs>' +
    '<line x1="' + left + '" y1="' + base + '" x2="' + (w - right) + '" y2="' + base + '" stroke="rgba(196,181,253,.28)"/>' +
    '<path d="' + area + '" fill="url(#dashAreaGrad)"/><path d="' + path + '" fill="none" stroke="#a78bfa" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>' +
    dots +
    '<text x="' + left + '" y="202" fill="#e7c9b4" font-size="12" font-weight="700">' + esc(first.date.toLocaleDateString('ar-EG', {day:'numeric', month:'short'})) + ' • ' + first.value + ' ' + unit + '</text>' +
    '<text x="' + (w - right) + '" y="202" text-anchor="end" fill="#fff8f1" font-size="12" font-weight="900">' + esc(last.date.toLocaleDateString('ar-EG', {day:'numeric', month:'short'})) + ' • ' + last.value + ' ' + unit + '</text></svg>';
}
function dashCaloriesChart(trainee){
  const n = trainee && trainee.nutrition;
  if(!n || !n.sent || !Number(n.cal))
    return '<div class="chartEmpty">لسه مفيش خطة تغذية منشورة بسعرات محددة، فمش هنعرض رقم وهمي.</div>';
  const target = Number(n.cal);
  const adherence = Math.max(0, Math.min(100, Number(trainee.nutriAdh) || 0));
  const hasAdherence = dashCheckinsFor(trainee).some(c => c.nutrition_adherence != null);
  const estimated = hasAdherence ? Math.round(target * adherence / 100) : null;
  const pct = estimated === null ? 0 : Math.min(100, Math.round(estimated / target * 100));
  return '<div class="kv"><span>هدف السعرات المنشور</span><b>' + target.toLocaleString('en') + ' سعرة</b></div>' +
    '<div class="kv"><span>تقدير آخر التزام مسجل</span><b>' +
    (estimated === null ? 'لسه مفيش التزام تغذية مسجل' : estimated.toLocaleString('en') + ' سعرة تقريبًا (' + adherence + '٪)') + '</b></div>' +
    '<div class="bar" style="margin:12px 0 6px"><i style="width:' + pct + '%"></i></div>' +
    '<p class="small" style="margin:0">التقدير ده من نسبة التزام التغذية في آخر check-in، مش عدّ سعرات فعلي من وجبات مسجلة.</p>' +
    '<div class="macroGrid"><div class="macroBox"><b>' + esc(n.protein || '—') + ' جم</b><span>بروتين</span></div>' +
    '<div class="macroBox"><b>' + esc(n.carbs || '—') + ' جم</b><span>كارب</span></div>' +
    '<div class="macroBox"><b>' + esc(n.fat || '—') + ' جم</b><span>دهون</span></div></div>';
}
function dashTopBar(title, subtitle, searchPlaceholder, primaryLabel, primaryAction){
  return '<section class="card glassTop"><div class="glassTopTitle"><h2>' + title + '</h2><p class="small">' + subtitle + '</p></div>' +
    (searchPlaceholder ? '<label class="glassSearch"><span class="glassSearchIcon" aria-hidden="true">⌕</span>' +
      '<input class="inp" id="dashSearch" type="search" placeholder="' + esc(searchPlaceholder) + '" value="' +
      esc(REAL.dashboardSearch || '') + '" ' + AIn('realDashSearch') + ' aria-label="' + esc(searchPlaceholder) + '"></label>' : '') +
    (primaryLabel ? '<button class="btn pri" ' + primaryAction + '>+ ' + primaryLabel + '</button>' : '') + '</section>';
}
function dashMatchesSearch(t){
  const q = String(REAL.dashboardSearch || '').trim().toLowerCase();
  if(!q) return true;
  return [t.name, t.username, t.goal, t.program && t.program.name].join(' ').toLowerCase().indexOf(q) >= 0;
}
function dashPipelineHtml(metrics){
  const defs = [
    ['new', 'جدد / تقييم', 'لسه مفيش برنامج منشور'],
    ['active', 'برنامج شغال', 'تسجيل ومتابعة قريبة'],
    ['follow', 'محتاج متابعة', 'check-in أو جهاز أو وزن ثابت'],
    ['late', 'متأخر', 'مفيش تسجيل من أسبوع أو أكتر']
  ];
  return '<div class="pipeWrap" aria-label="مراحل متابعة المتدربين"><div class="pipeGrid">' + defs.map(def => {
    const rows = (metrics.stages[def[0]] || []).filter(row => dashMatchesSearch(row.trainee));
    return '<section class="card pipeCol" data-stage="' + def[0] + '"><div class="pipeHead"><span class="pipeDot"></span>' +
      '<h3>' + def[1] + '</h3><span class="pipeCount">' + rows.length + '</span></div>' +
      '<p class="pipeHint">' + def[2] + '</p>' +
      (rows.length ? rows.map(row => {
        const t = row.trainee;
        const alert = traineeAlertInfo(t.id);
        const subState = alert ? alert.subscription : subInfo(null);
        return '<button class="pipeCard" ' + A('openTDetail', t.id) + '><b>' +
          redDotHtml(alert ? alert.count : 0,
            alert && alert.irregularity.irregular ? 'غير منتظم: ' + alert.irregularity.reasons.join(' • ') : subState.label, true) +
          esc(t.name) + '</b>' +
          '<span>' + esc(t.goal) + ' • ' + (t.programSent ? esc(t.program.name) : 'مستني الجدول') + '</span>' +
          '<span>' + esc(row.info.reason) + '</span>' +
          '<span>آخر تمرين: ' + esc(t.last) + ' • التزام آخر 28 يوم: ' + t.adherence + '٪</span>' +
           '<span>الاشتراك: ' + esc(REAL.subscriptionsReady ? subState.label : 'لسه محتاج تفعيل قاعدة البيانات') +
            (subState.remaining !== null && subState.state !== 'expired' ? ' • فاضل ' + subState.remaining + ' يوم' : '') +
          '</span></button>';
      }).join('') : '<div class="pipeEmpty">مفيش متدربين في المرحلة دي دلوقتي.</div>') + '</section>';
  }).join('') + '</div></div>';
}
function dashAlertsHtml(alerts){
  const rows = (alerts || []).map(a => {
    const trainee = a && (a.trainee || (trainees || []).find(t => t.id === (a.traineeId || a.actionArg)));
    return Object.assign({}, a, {trainee});
  }).filter(a => a && a.trainee && a.trainee.id);
  if(!rows.length)
    return '<section class="card"><div class="alertList"><div class="alertItem ok"><span class="alertIco">✓</span>' +
      '<div class="alertBody"><b>مفيش متابعات مستحقة دلوقتي</b><p>كل المتدربين عندهم برنامج أو تسجيل/check-in قريب حسب البيانات المحملة.</p></div></div></div></section>';
  return '<section class="card"><div class="alertList">' + rows.slice(0, 12).map(a => {
    const urgent = !!(a.urgent || a.severity === 'urgent' || a.severity === 'bad');
    const action = a.action === 'build' ? A('buildFor', a.trainee.id)
      : a.action === 'ai' ? A('aiFor', a.trainee.id)
      : a.action === 'dash-devices' ? A('railGo', 'dash', 'dash-devices')
      : a.action === 'subscriptions' ? A('railGo', 'followup', 'dash-subscriptions')
      : A('openTDetail', a.trainee.id);
    return '<div class="alertItem' + (urgent ? ' urgent' : '') + '" ' + action + ' role="button" tabindex="0"><span class="alertIco">' + (urgent ? '!' : '•') + '</span>' +
      '<div class="alertBody"><b>' + esc(a.title || 'متابعة') + '</b><p>' + esc(a.text || a.detail || '') + '</p></div>' +
      '<button class="btn sm ' + (urgent ? 'gold' : '') + '" ' + action + '>' + esc(a.label || a.actionLabel || 'افتح المتابعة') + '</button></div>';
  }).join('') + '</div>' +
    (rows.length > 12 ? '<p class="small" style="margin:10px 0 0">وفي ' + (rows.length - 12) + ' متابعة تانية في كروت المتدربين تحت.</p>' : '') +
    '</section>';
}
function dashCoachDashboardHtml(){
  if(!(REAL.profile && isCoachLikeProfile(REAL.profile)) && !(S.account && S.account.role === 'coach')) return '';
  const metrics = dashCoachMetrics();
  const logs = (REAL.dashboardData && REAL.dashboardData.logs) || [];
  const daily = dashDailySeries(logs, 7);
  const volume = dashWeeklyVolume(logs, 6);
  const selected = trainees.find(t => t.id === S.selTrainee) || trainees[0] || null;
  const weightPoints = selected ? dashWeightPoints(dashCheckinsFor(selected)) : [];
  const isMaster = isMasterProfile(REAL.profile);
  const masterCounts = isMaster ? masterPendingCounts(REAL.masterCoaches || []) : null;
  const masterTrainees = isMaster ? (REAL.masterCoaches || []).reduce((n, c) => n + (Number(c.trainee_count) || 0), 0) : 0;
  return '<div id="dash-glassy">' + fxCoachOverallHtml() +
    dashTopBar(isMaster ? 'متابعة متدربينك' : 'المتابعة',
      isMaster ? 'مدربينك ومتدربينك وطلبات الموافقة في نظرة واحدة' : 'متدربينك والتزامهم واللي محتاج تدخلك النهارده',
      'دوّر في Pipeline باسم متدرب أو هدفه أو برنامجه', 'عميل جديد', A('go', 'assess')) +
    '<div class="kpiGrid">' +
      dashKpi('◉', isMaster ? 'متدربينك' : 'المتدربين', metrics.trainees,
        isMaster ? 'مرتبطين بيك انت كمدرب' : 'مرتبطين بحسابك دلوقتي',
        isMaster ? masterCounts.coaches + ' مدرب • ' + masterTrainees + ' متدرب عند كل المدربين' : '', '', A('railGo', 'followup', 'dash-pipeline')) +
      dashKpi('✓', 'التزام آخر 7 أيام', dashFmt(metrics.adherence7, '٪'),
        metrics.exerciseLogs7 ? metrics.completedExercise7 + ' من ' + metrics.exerciseLogs7 + ' تمرين مسجل اكتمل' : 'لسه مفيش تسجيلات تمرين آخر 7 أيام',
        metrics.adherence7 === null ? 'مفيش بيانات كفاية' : metrics.adherence7 >= 80 ? 'إيقاع كويس' : 'محتاج متابعة',
        metrics.adherence7 === null ? 'warn' : metrics.adherence7 >= 80 ? '' : 'warn', A('railGo', 'followup', 'dash-charts')) +
      dashKpi('↗', 'تمارين مكتملة', metrics.workouts7,
        'أيام تمرين اتقفلت آخر 7 أيام من كل متدربينك', '', '', A('railGo', 'followup', 'dash-workouts')) +
      dashKpi('!', 'متابعات مستحقة', metrics.followUps,
        metrics.urgentFollowUps ? metrics.urgentFollowUps + ' منها عاجلة' : 'مفيش متابعات عاجلة',
        isMaster && (masterCounts.pendingCoaches || masterCounts.pendingDevices)
          ? masterCounts.pendingCoaches + ' طلب حساب و' + masterCounts.pendingDevices + ' طلب جهاز مدرب' : '',
        metrics.urgentFollowUps ? 'bad' : metrics.followUps ? 'warn' : '', A('railGo', 'followup', 'dash-alerts')) +
    '</div>' +
    secHead(1, 'Pipeline المتابعة', 'المرحلة مشتقة من البرنامج وآخر تسجيل وآخر check-in وطلبات الأجهزة — مش حالة محفوظة جديدة.', 'dash-pipeline') +
    dashPipelineHtml(metrics) +
    secHead(2, 'تنبيهات المتابعة', 'اللي محتاج قرار أو مكالمة منك، مرتب العاجل الأول.', 'dash-alerts') +
    dashAlertsHtml(metrics.alerts) +
    secHead(3, 'آخر تمرينة وحس بإيه', 'كل متدرب مرتبط بيك: اتمرن إيه، مجموعاته وأوزانه وعداته، ومجهوده وتعبه وألمه وملحوظته.', 'dash-workouts') +
    coachLatestWorkoutsHtml() +
    coachSubscriptionsHtml() +
    secHead(4, 'الشارتات', 'من تسجيلات التمرين والـcheck-ins الحقيقية المحملة لحسابك.', 'dash-charts') +
    '<div class="chartGrid">' +
      '<section class="card chartCard" id="chart-card-1" ' + A('jump', 'chart-card-1') + ' role="button" tabindex="0"><div class="chartHead"><div style="flex:1"><h3>تمارين مكتملة آخر 7 أيام</h3>' +
      '<p class="small">عدد المتدربين اللي قفلوا يوم تمرين كل يوم</p></div><span class="tag">workout_logs</span></div>' +
      dashBarChart(daily, 'workouts', 'تمرين', 'لسه مفيش أيام تمرين مكتملة آخر 7 أيام.') +
      '<div class="chartLegend"><span><i></i>أيام مكتملة</span></div></section>' +
      '<section class="card chartCard" id="chart-card-2" ' + A('jump', 'chart-card-2') + ' role="button" tabindex="0"><div class="chartHead"><div style="flex:1"><h3>حجم التدريب الأسبوعي</h3>' +
      '<p class="small">مجموعات منجزة فعليًا آخر 6 أسابيع</p></div><span class="tag">sets</span></div>' +
      dashBarChart(volume, 'sets', 'مجموعة', 'لسه مفيش مجموعات منجزة مسجلة عشان نحسب حجم التدريب.') +
      '<div class="chartLegend"><span><i></i>مجموعات منجزة</span></div></section>' +
      '<section class="card chartCard" id="chart-card-3" ' + A('jump', 'chart-card-3') + ' role="button" tabindex="0"><div class="chartHead"><div style="flex:1"><h3>اتجاه وزن ' + (selected ? esc(selected.name) : 'المتدرب') + '</h3>' +
      '<p class="small">من قياسات الوزن في الـcheck-ins، واختار متدرب من كروته تحت لتغييره</p></div><span class="tag">check_ins</span></div>' +
      dashLineChart(weightPoints, 'كجم', selected ? 'محتاج قياسين وزن على الأقل في الـcheck-ins عشان يظهر اتجاه حقيقي.' : 'لسه مفيش متدربين مرتبطين بيك.') +
      '<div class="chartLegend"><span><i></i>الوزن المسجل</span></div></section>' +
      '<section class="card chartCard" id="chart-card-4" ' + A('jump', 'chart-card-4') + ' role="button" tabindex="0"><div class="chartHead"><div style="flex:1"><h3>سعرات ' + (selected ? esc(selected.name) : 'المتدرب') + ' مقابل الهدف</h3>' +
      '<p class="small">هدف منشور وتقدير من آخر التزام تغذية مسجل</p></div><span class="tag">nutrition</span></div>' +
      (selected ? dashCaloriesChart(selected) : '<div class="chartEmpty">لسه مفيش متدربين مرتبطين بيك.</div>') +
      '</section>' +
    '</div></div>';
}
function dashMasterDashboardHtml(){
  const coaches = REAL.masterCoaches || [];
  const counts = masterPendingCounts(coaches);
  const approved = coaches.filter(c => c.role === 'coach' && c.coach_status === 'approved').length;
  const totalTrainees = coaches.reduce((n, c) => n + (Number(c.trainee_count) || 0), 0);
  const stages = {
    pending: coaches.filter(c => c.role === 'coach' && c.coach_status === 'pending'),
    device: coaches.filter(c => c.role === 'coach' && c.coach_status === 'approved' && (c.devices || []).some(d => d.status === 'pending')),
    active: coaches.filter(c => c.role === 'coach' && c.coach_status === 'approved' && !(c.devices || []).some(d => d.status === 'pending')),
    stopped: coaches.filter(c => c.role === 'coach' && ['rejected', 'disabled'].includes(c.coach_status))
  };
  const defs = [
    ['pending', 'طلبات حسابات', 'مستنية موافقتك على الحساب والجهاز الأول'],
    ['device', 'طلبات أجهزة', 'مدرب معتمد داخل من جهاز جديد'],
    ['active', 'مدربين شغالين', 'معتمدين ومفيش طلب جهاز معلق'],
    ['stopped', 'مرفوض / موقوف', 'مش هيقدروا يدخلوا لوحاتهم']
  ];
  return fxMasterOverallHtml() + dashTopBar('لوحة الماستر', 'المدربين والطلبات والمتدربين في نظرة واحدة', '', 'اعمل كود دعوة', A('railGo', 'master', 'master-invite')) +
    '<div class="kpiGrid">' +
      dashKpi('◉', 'المدربين', counts.coaches, approved + ' مدرب معتمد وشغال', '', '', A('railGo', 'followup', 'master-pipeline')) +
      dashKpi('!', 'طلبات مستنية', counts.pendingCoaches + counts.pendingDevices,
        counts.pendingCoaches + ' حساب و' + counts.pendingDevices + ' جهاز',
        counts.pendingCoaches + counts.pendingDevices ? 'محتاجة قرارك' : 'مفيش طلبات معلقة',
        counts.pendingCoaches + counts.pendingDevices ? 'warn' : '', A('railGo', 'master', counts.pendingDevices && !counts.pendingCoaches ? 'master-devices' : 'master-pending')) +
      dashKpi('✓', 'مدربين معتمدين', approved, 'يقدروا يدخلوا من أجهزتهم المعتمدة', '', '', A('railGo', 'master', 'master-coaches')) +
      dashKpi('↗', 'متدربين كل المدربين', totalTrainees, 'مجموع trainee_count من قائمة المدربين', '', '', A('railGo', 'followup', 'fx-master')) +
    '</div>' +
    secHead(1, 'Pipeline المدربين', 'مراحل مشتقة من حالة الحساب وطلبات الأجهزة الحالية.', 'master-pipeline') +
    '<div class="pipeWrap"><div class="pipeGrid">' + defs.map(def => {
      const rows = stages[def[0]] || [];
      return '<section class="card pipeCol" data-stage="' + (def[0] === 'active' ? 'active' : def[0] === 'stopped' ? 'late' : 'follow') + '">' +
        '<div class="pipeHead"><span class="pipeDot"></span><h3>' + def[1] + '</h3><span class="pipeCount">' + rows.length + '</span></div>' +
        '<p class="pipeHint">' + def[2] + '</p>' +
        (rows.length ? rows.map(c => {
          const subState = subInfo(currentSubscription('coach', c.id));
          return '<button class="pipeCard" ' + A('fxOpenCoachGo', c.id) + '>' +
          '<b>' + redDotHtml(subState.urgent ? 1 : 0, subState.label, true) + esc(c.display_name) + '</b>' +
          '<span>' + esc(c.username || c.email || 'من غير اسم مستخدم ظاهر') + '</span>' +
          '<span>' + (Number(c.trainee_count) || 0) + ' متدرب • آخر دخول: ' + (c.last_login_at ? esc(fmtDateTime(c.last_login_at)) : 'لسه') + '</span>' +
           '<span>الاشتراك: ' + esc(REAL.subscriptionsReady ? subState.label : 'لسه محتاج تفعيل قاعدة البيانات') +
            (subState.remaining !== null && subState.state !== 'expired' ? ' • فاضل ' + subState.remaining + ' يوم' : '') +
          '</span></button>';
        }).join('')
          : '<div class="pipeEmpty">مفيش مدربين في المرحلة دي دلوقتي.</div>') + '</section>';
    }).join('') + '</div></div>' + masterSubscriptionsHtml();
}
function dashTraineeDashboardHtml(t){
  if(!t) return '';
  const logs = dashLogsFor(t);
  const checkins = dashCheckinsFor(t);
  const daily = dashDailySeries(logs, 7);
  const volume = dashWeeklyVolume(logs, 6);
  const weightPoints = dashWeightPoints(checkins);
  const streak = dashStreak(logs);
  const weekDone = (t.weekDone || []).filter(Boolean).length;
  const weekTarget = Math.max(1, Number(t.days) || (t.program && t.program.days ? t.program.days.length : 1));
  const weekPct = Math.min(100, Math.round(100 * weekDone / weekTarget));
  const latestWeight = weightPoints.length ? weightPoints[weightPoints.length - 1].value : null;
  const firstWeight = weightPoints.length ? weightPoints[0].value : null;
  const weightDelta = latestWeight !== null && firstWeight !== null && weightPoints.length > 1
    ? Math.round((latestWeight - firstWeight) * 10) / 10 : null;
  const n = t.nutrition;
  return '<div id="tr-glassy">' +
    dashTopBar('متابعتك وتقدمك', 'أرقامك من برنامجك وتسجيلاتك وcheck-ins بتاعتك بس', '',
      t.programSent ? 'تمرين النهارده' : 'حدّث البيانات',
      t.programSent ? A('railGo', 'trainee', 'tr-ex') : A('realRefresh')) +
    '<div class="kpiGrid">' +
      dashKpi('✓', 'إنجاز الأسبوع', weekDone + ' / ' + weekTarget,
        weekPct + '٪ من أيام برنامجك الأسبوعية', weekPct >= 100 ? 'أسبوعك كامل ✓' : 'كمّل على نفس الإيقاع', weekPct >= 100 ? '' : 'warn', A('railGo', 'trainee', 'tr-ex')) +
      dashKpi('↗', 'الالتزام آخر 28 يوم', t.adherence + '٪',
        'من التمارين المسجلة والمكتملة في حسابك', '', t.adherence >= 80 ? '' : 'warn', A('railGo', 'followup', 'tr-charts')) +
      dashKpi('◉', 'استمرارية الأيام', streak,
        streak ? 'يوم تمرين مكتمل ورا بعض لحد النهارده أو امبارح' : 'لسه مفيش يوم تمرين مكتمل مسجل', '', streak ? '' : 'warn', A('railGo', 'followup', 'tr-charts')) +
      dashKpi('•', 'آخر وزن مسجل', latestWeight === null ? '—' : latestWeight + ' كجم',
        weightDelta === null ? 'سجل وزنك في التغذية عشان يظهر الاتجاه' : 'التغير من أول قياس: ' + (weightDelta > 0 ? '+' : '') + weightDelta + ' كجم',
        n && n.sent ? 'هدفك ' + Number(n.cal).toLocaleString('en') + ' سعرة' : 'لسه مفيش خطة تغذية منشورة', '', A('railGo', 'trainee', 'tr-food')) +
    '</div>' +
    traineeSubscriptionHtml(t) +
    secHead(2, 'شارتات تقدمك', 'من تسجيلاتك الحقيقية، ولو البيانات لسه قليلة هنقولك بدل ما نخترع أرقام.', 'tr-charts') +
    '<div class="chartGrid">' +
      '<section class="card chartCard" id="chart-card-5" ' + A('jump', 'chart-card-5') + ' role="button" tabindex="0"><div class="chartHead"><div style="flex:1"><h3>تمارينك آخر 7 أيام</h3>' +
      '<p class="small">الأيام اللي قفلتها من تمرين النهارده</p></div><span class="tag">logs</span></div>' +
      dashBarChart(daily, 'workouts', 'تمرين', 'لسه مفيش أيام تمرين مكتملة آخر 7 أيام — أول يوم تقفله هيظهر هنا.') +
      '<div class="chartLegend"><span><i></i>أيام مكتملة</span></div></section>' +
      '<section class="card chartCard" id="chart-card-6" ' + A('jump', 'chart-card-6') + ' role="button" tabindex="0"><div class="chartHead"><div style="flex:1"><h3>حجم تدريبك الأسبوعي</h3>' +
      '<p class="small">المجموعات اللي علمت عليها منجزة آخر 6 أسابيع</p></div><span class="tag">sets</span></div>' +
      dashBarChart(volume, 'sets', 'مجموعة', 'لسه مفيش مجموعات منجزة مسجلة عشان نحسب حجم تدريبك.') +
      '<div class="chartLegend"><span><i></i>مجموعات منجزة</span></div></section>' +
      '<section class="card chartCard" id="chart-card-7" ' + A('jump', 'chart-card-7') + ' role="button" tabindex="0"><div class="chartHead"><div style="flex:1"><h3>اتجاه وزنك</h3>' +
      '<p class="small">من قياسات الوزن اللي سجلتها في الـcheck-ins</p></div><span class="tag">check_ins</span></div>' +
      dashLineChart(weightPoints, 'كجم', 'محتاج قياسين وزن على الأقل عشان يظهر اتجاه وزنك الحقيقي.') +
      '<div class="chartLegend"><span><i></i>الوزن المسجل</span></div></section>' +
      '<section class="card chartCard" id="chart-card-8" ' + A('jump', 'chart-card-8') + ' role="button" tabindex="0"><div class="chartHead"><div style="flex:1"><h3>سعراتك مقابل الهدف</h3>' +
      '<p class="small">هدف الكوتش المنشور وآخر التزام تغذية سجلته</p></div><span class="tag">nutrition</span></div>' +
      dashCaloriesChart(t) + '</section>' +
    '</div></div>';
}




/* ---------- animated follow-up dashboard (ring + branches) ----------
   Same idea as the approved preview, wired only to real loaded data:
   overall in «المتابعة», per-client on the client screen, per-coach for
   the master (aggregates only — never another coach's client details). */
REAL.fxTab = REAL.fxTab || 'clients';
REAL.fxBranch = REAL.fxBranch || 'attention';
REAL.fxMasterBranch = REAL.fxMasterBranch || 'coaches';
REAL.fxCoachId = REAL.fxCoachId || null;
REAL.fxNonce = 0;
function fxClampPct(v){ return v === null || v === undefined || !isFinite(v) ? null : Math.max(0, Math.min(100, Math.round(v))); }
function fxRingHtml(pct, label, sub, segments){
  const r = 84, c = 2 * Math.PI * r;
  const segs = (segments && segments.length ? segments : [{pct: pct || 0, color:'#a78bfa'}])
    .filter(s => s && s.pct > 0);
  let offset = 0, arcs = '';
  segs.forEach(s => {
    const len = Math.max(0, Math.min(100, s.pct)) / 100 * c;
    arcs += '<circle class="seg" cx="100" cy="100" r="' + r + '" stroke="' + s.color +
      '" stroke-dasharray="' + Math.max(0, len - 5).toFixed(1) + ' ' + c.toFixed(1) +
      '" stroke-dashoffset="' + (-offset).toFixed(1) + '"/>';
    offset += len;
  });
  return '<div class="fxRingWrap" ' + A('fxRingGo') + ' role="button" tabindex="0" aria-label="افتح تفاصيل الشارت"><svg class="fxRing" viewBox="0 0 200 200" role="img" aria-label="' + esc(label) + '">' +
    '<circle class="track" cx="100" cy="100" r="' + r + '"/>' + arcs + '</svg>' +
    '<div class="fxRingCenter"><b>' + (pct === null ? '—' : pct + '٪') + '</b><span>' + esc(label) +
    (sub ? '<br>' + esc(sub) : '') + '</span></div></div>';
}
function fxBranchHtml(key, title, value, hint, pct, color, action, delay, onOverride){
  const on = onOverride !== undefined ? onOverride : REAL.fxBranch === key;
  return '<button type="button" class="fxBranch' + (on ? ' on' : '') + '" style="--fxc:' + color +
    ';animation-delay:' + (delay || 0) + 'ms" ' + action + ' aria-pressed="' + on + '">' +
    '<b>' + esc(title) + '</b><span class="fxVal">' + esc(value) + '</span>' +
    '<small>' + esc(hint) + '</small>' +
    (pct === null || pct === undefined ? '' : '<span class="fxBar"><i style="width:' + fxClampPct(pct) + '%"></i></span>') +
    '</button>';
}
function fxWeeksHtml(weeks, unit){
  const max = Math.max.apply(null, weeks.map(w => w.value).concat([1]));
  if(!weeks.some(w => w.value > 0))
    return '<div class="chartEmpty" style="min-height:92px">لسه مفيش تمرينات مكتملة مسجلة في آخر أسابيع عشان يظهر رسم حقيقي.</div>';
  return '<div class="fxWeeks" role="img" aria-label="رسم آخر الأسابيع">' + weeks.map((w, i) =>
    '<figure><b>' + w.value + '</b><i style="height:' + Math.max(5, Math.round(58 * w.value / max)) +
    'px;animation-delay:' + (i * 45) + 'ms" title="' + esc(w.label + ': ' + w.value + ' ' + unit) + '"></i>' +
    '<figcaption>' + esc(w.label) + '</figcaption></figure>').join('') + '</div>' +
    '<p class="small" style="margin:7px 0 0">' + esc(unit) + ' كل أسبوع — من تسجيلات التمرين الحقيقية.</p>';
}
function fxClientStats(t, now){
  const at = now || Date.now();
  const logs = dashLogsFor(t);
  const inWin = (l, from, to) => { const a = dashDaysAgo(l.log_date, at); return a !== null && a >= from && a < to; };
  const dayDone = logs.filter(l => dashIsDayLog(l) && l.completed);
  const sessions28 = dayDone.filter(l => inWin(l, 0, 28)).length;
  const sessionsPrev = dayDone.filter(l => inWin(l, 28, 56)).length;
  const ex28 = logs.filter(l => !dashIsDayLog(l) && inWin(l, 0, 28));
  const exDone28 = ex28.filter(l => l.completed).length;
  const planned28 = t.programSent ? Math.max(1, (Number(t.days) || 3)) * 4 : 0;
  const adherence = planned28 ? fxClampPct(100 * sessions28 / planned28)
    : (ex28.length ? fxClampPct(100 * exDone28 / ex28.length) : null);
  const weeks = [];
  for(let i = 11; i >= 0; i--){
    const value = dayDone.filter(l => inWin(l, i * 7, i * 7 + 7)).length;
    weeks.push({value, label: i === 0 ? 'دلوقتي' : '-' + i});
  }
  const latest = latestWorkoutSession(t);
  const sub = subInfo(currentSubscription('trainee', t.id), at);
  return {sessions28, sessionsPrev, change: sessions28 - sessionsPrev, ex28: ex28.length,
    exDone28, planned28, gap: Math.max(0, planned28 - sessions28), adherence, weeks,
    latest, sub, irregularity: dashIrregularity(t, at), stage: dashTraineeStage(t, at)};
}
function fxFeelingText(f){
  if(!f) return 'لسه ما بعتش إحساس بعد تمرينة';
  return 'مجهود ' + (f.rpe || '—') + '/10 • تعب ' + (f.fatigue || '—') + '/10 • ألم ' +
    (f.painPlace ? esc(f.painPlace) + ' ' : '') + (f.painLevel || 0) + '/10';
}
function fxClientDashboardHtml(t){
  if(!t) return '';
  const s = fxClientStats(t);
  const f = s.latest ? s.latest.feedback : null;
  const branches = [
    ['sessions', 'تمرينات منجزة', s.sessions28 + (s.planned28 ? ' / ' + s.planned28 : ''),
      s.planned28 ? 'من المخطط آخر 28 يوم • الفجوة ' + s.gap : 'آخر 28 يوم — لسه مفيش برنامج منشور',
      s.adherence, '#a78bfa'],
    ['feeling', 'إحساس آخر تمرينة', f ? ('ألم ' + (f.painLevel || 0) + '/10') : 'لسه',
      s.latest ? fmtDay(s.latest.date) + ' • ' + s.latest.dayName : 'أول ما يقفل يوم هيظهر هنا',
      f ? (f.painLevel || 0) * 10 : null, f && workoutFeedbackSevere(f) ? '#fb7185' : '#34d399'],
    ['change', 'التغير', (s.change > 0 ? '+' : '') + s.change,
      'تمرينة مقابل الـ28 يوم اللي قبلهم (' + s.sessionsPrev + ')',
      s.sessionsPrev ? fxClampPct(50 + s.change * 10) : null, '#38bdf8'],
    ['sub', 'الاشتراك', REAL.subscriptionsReady ? s.sub.label : 'لسه',
      s.sub.remaining !== null && s.sub.state !== 'expired' ? 'فاضل ' + s.sub.remaining + ' يوم' : 'من بيانات اشتراكه الحقيقية',
      s.sub.remaining !== null ? fxClampPct(s.sub.remaining / 30 * 100) : null, '#fbbf24']
  ];
  return '<section class="card fxDash" id="fx-client" aria-label="شارت متابعة ' + esc(t.name) + '">' +
    '<div class="fxHead"><div style="flex:1;min-width:170px"><h2>شارت ' + esc(t.name) + '</h2>' +
    '<p>كل أرقامه هو بس، من تمريناته وإحساسه واشتراكه الحقيقيين — دوس أي فرع وهيوديك لتفاصيله تحت.</p></div>' +
    '<button type="button" class="btn sm ghost" ' + A('fxReplay') + '>↻ إعادة الحركة</button></div>' +
    '<div class="fxStage" data-fx="' + REAL.fxNonce + '">' +
    fxRingHtml(s.adherence, 'التزام آخر 28 يوم',
      s.planned28 ? s.sessions28 + ' من ' + s.planned28 + ' تمرينة مخططة' : 'لسه مفيش برنامج منشور',
      [{pct: s.adherence || 0, color: s.adherence !== null && s.adherence < 50 ? '#fb7185' : '#a78bfa'}]) +
    '<div class="fxBranches">' + branches.map((b, i) =>
      fxBranchHtml(b[0], b[1], b[2], b[3], b[4], b[5],
        A('railGo', 'tdetail', b[0] === 'feeling' ? 'td-workouts' : b[0] === 'sub' ? 'td-adherence' : 'td-volume'), i * 90)).join('') +
    '</div></div>' +
    '<div class="fxDetail"><h3>آخر 12 أسبوع</h3>' + fxWeeksHtml(s.weeks, 'تمرينة مكتملة') +
    '<div class="fxGrid">' +
    '<div class="fxStat" ' + A('fxStatFlash') + ' role="button" tabindex="0"><b>' + s.exDone28 + ' / ' + s.ex28 + '</b><span>تمرين مكتمل من المسجل آخر 28 يوم</span></div>' +
    '<div class="fxStat" ' + A('fxStatFlash') + ' role="button" tabindex="0"><b>' + esc(t.last || 'لسه') + '</b><span>آخر تمرين مسجل</span></div>' +
    '<div class="fxStat" ' + A('fxStatFlash') + ' role="button" tabindex="0"><b>' + (s.irregularity.irregular ? 'غير منتظم' : s.irregularity.watch ? 'محتاج متابعة' : 'منتظم') +
      '</b><span>' + esc(s.irregularity.reasons[0] || s.stage.reason) + '</span></div>' +
    '<div class="fxStat" ' + A('fxStatFlash') + ' role="button" tabindex="0"><b>' + esc(REAL.subscriptionsReady ? s.sub.label : 'لسه محتاج تفعيل') + '</b><span>حالة الاشتراك</span></div>' +
    '</div>' +
    (s.latest ? '<p class="small" style="margin:11px 0 0"><b style="color:#fff">إحساسه:</b> ' + fxFeelingText(f) +
      (f && f.note ? ' • «' + esc(f.note) + '»' : '') + '</p>' : '') +
    workoutAiSuggestionsHtml(t, s.latest, true) +
    '</div></section>';
}
function fxCoachOverallHtml(){
  const metrics = dashCoachMetrics();
  const alerts = metrics.alerts || [];
  const attentionIds = new Set(alerts.map(a => a.trainee && a.trainee.id).filter(Boolean));
  const groups = {
    attention: trainees.filter(t => attentionIds.has(t.id)),
    ontrack: trainees.filter(t => dashTraineeStage(t).stage === 'active'),
    irregular: trainees.filter(t => dashIrregularity(t).irregular),
    renewal: trainees.filter(t => { const i = subInfo(currentSubscription('trainee', t.id));
      return REAL.subscriptionsReady && (i.soon || i.state === 'expired' || i.state === 'paused'); })
  };
  const total = Math.max(1, trainees.length);
  const tab = REAL.fxTab;
  let branches, detail = '';
  if(tab === 'feeling'){
    const rows = trainees.map(t => ({t, s: latestWorkoutSession(t)})).filter(x => x.s);
    const severe = rows.filter(x => workoutFeedbackSevere(x.s.feedback));
    const avg = k => rows.length ? Math.round(rows.reduce((n, x) => n + (Number(x.s.feedback[k]) || 0), 0) / rows.length * 10) / 10 : null;
    branches = [
      ['severe', 'ألم/تعب عالي', severe.length, 'من آخر تمرينة لكل عميل', fxClampPct(severe.length / total * 100), '#fb7185'],
      ['rpe', 'متوسط المجهود', avg('rpe') === null ? '—' : avg('rpe') + '/10', 'آخر تمرينة لكل عميل بعت إحساس', avg('rpe') === null ? null : avg('rpe') * 10, '#a78bfa'],
      ['fatigue', 'متوسط التعب', avg('fatigue') === null ? '—' : avg('fatigue') + '/10', 'آخر تمرينة لكل عميل بعت إحساس', avg('fatigue') === null ? null : avg('fatigue') * 10, '#38bdf8'],
      ['sent', 'بعتوا إحساسهم', rows.length + ' / ' + trainees.length, 'عندهم تمرينة وإحساس مسجلين', fxClampPct(rows.length / total * 100), '#34d399']
    ];
    const byBranch = {
      severe: severe.map(x => x.t),
      rpe: rows.slice().sort((a, b) => (b.s.feedback.rpe || 0) - (a.s.feedback.rpe || 0)).map(x => x.t),
      fatigue: rows.slice().sort((a, b) => (b.s.feedback.fatigue || 0) - (a.s.feedback.fatigue || 0)).map(x => x.t),
      sent: rows.map(x => x.t)
    };
    detail = fxPeopleHtml(byBranch[REAL.fxBranch] || byBranch.severe,
      REAL.fxBranch === 'rpe' ? 'مرتبين من أعلى مجهود — دوس العميل تشوف إحساسه'
      : REAL.fxBranch === 'fatigue' ? 'مرتبين من أعلى تعب — دوس العميل تشوف إحساسه'
      : REAL.fxBranch === 'sent' ? 'كل اللي بعتوا إحساسهم — دوس العميل تشوفه'
      : 'دول محتاجين قرارك قبل التمرينة الجاية');
  } else if(tab === 'subs'){
    const infos = trainees.map(t => ({t, i: subInfo(currentSubscription('trainee', t.id))}));
    const active = infos.filter(x => x.i.state === 'active' || x.i.state === 'expiring');
    const soon = infos.filter(x => x.i.soon);
    const stopped = infos.filter(x => x.i.state === 'expired' || x.i.state === 'paused');
    const none = infos.filter(x => x.i.state === 'none');
    branches = [
      ['active', 'اشتراكات شغالة', active.length, 'من عملائك المرتبطين بيك', fxClampPct(active.length / total * 100), '#34d399'],
      ['renewal', 'قرب التجديد', soon.length, 'فاضل لهم أيام قليلة', fxClampPct(soon.length / total * 100), '#fbbf24'],
      ['stopped', 'منتهي / موقوف', stopped.length, 'مقفولين لحد ما تجدد يدويًا', fxClampPct(stopped.length / total * 100), '#fb7185'],
      ['none', 'من غير اشتراك', none.length, 'لسه ما اتعملهمش اشتراك', fxClampPct(none.length / total * 100), '#38bdf8']
    ];
    const subGroups = {active, renewal: soon, stopped, none};
    detail = fxPeopleHtml((subGroups[REAL.fxBranch] || soon).map(x => x.t),
      REAL.fxBranch === 'active' ? 'اشتراكاتهم شغالة — دوس العميل تشوف اشتراكه'
      : REAL.fxBranch === 'stopped' ? 'منتهي أو موقوف — دوس العميل تجدد له'
      : REAL.fxBranch === 'none' ? 'لسه من غير اشتراك — دوس العميل تعمله اشتراك'
      : 'قربوا يخلصوا — كلمهم للتجديد');
  } else if(tab === 'muscles'){
    const counts = {};
    ((REAL.dashboardData && REAL.dashboardData.logs) || []).forEach(l => {
      if(dashIsDayLog(l) || !l.completed) return;
      const a = dashDaysAgo(l.log_date); if(a === null || a < 0 || a >= 28) return;
      const name = l.exercise_name || 'تمرين';
      counts[name] = (counts[name] || 0) + (Array.isArray(l.sets) ? l.sets.filter(x => x && x.done).length : 1);
    });
    const top = Object.keys(counts).map(k => ({name:k, sets:counts[k]}))
      .sort((a, b) => b.sets - a.sets).slice(0, 4);
    const maxSets = Math.max.apply(null, top.map(x => x.sets).concat([1]));
    branches = top.length ? top.map((x, i) => ['ex' + i, x.name, x.sets + ' مجموعة',
      'مجموعات منجزة آخر 28 يوم من كل عملائك', fxClampPct(x.sets / maxSets * 100),
      ['#a78bfa', '#34d399', '#38bdf8', '#fbbf24'][i]])
      : [['none', 'لسه مفيش بيانات', '—', 'أول مجموعات منجزة هتظهر هنا', null, '#a78bfa']];
    const pickedEx = top[Number(String(REAL.fxBranch).replace('ex', ''))] || top[0];
    detail = '<div class="fxDetail" id="fx-overall-detail"><h3>' + (pickedEx ? esc(pickedEx.name) + ' — ' + pickedEx.sets + ' مجموعة' : 'أكتر تمارين اتعملت') +
      '</h3><p class="sub">من مجموعات عملائك المنجزة آخر 28 يوم، مش أرقام جاهزة. دوس أي تمرين فوق تشوف رقمه هنا بالظبط.</p></div>';
  } else {
    branches = [
      ['attention', 'يحتاجون انتباه', groups.attention.length, alerts.length + ' تنبيه متابعة مفتوح', fxClampPct(groups.attention.length / total * 100), '#fb7185'],
      ['ontrack', 'على المسار', groups.ontrack.length, 'برنامجهم شغال ومتابعتهم قريبة', fxClampPct(groups.ontrack.length / total * 100), '#34d399'],
      ['irregular', 'غير منتظمين', groups.irregular.length, 'آخر تمرينهم أبعد من المفروض', fxClampPct(groups.irregular.length / total * 100), '#fbbf24'],
      ['renewal', 'قرب التجديد', groups.renewal.length, 'اشتراكهم قرب يخلص أو وقف', fxClampPct(groups.renewal.length / total * 100), '#38bdf8']
    ];
    const chosen = groups[REAL.fxBranch] || groups.attention;
    detail = fxPeopleHtml(chosen, 'دوس على أي عميل يفتح الشارت الخاص بيه في وشه');
  }
  const tabs = [['clients', 'العملاء'], ['muscles', 'العضلات والتمارين'], ['feeling', 'الإحساس'], ['subs', 'الاشتراكات']];
  return '<section class="card fxDash" id="fx-overall" aria-label="داشبورد المتابعة الإجمالية">' +
    '<div class="fxHead"><div style="flex:1;min-width:170px"><h2>داشبورد المتابعة</h2>' +
    '<p>إجمالي عملائك انت بس. دوس فرع تشوف ناسه، ودوس العميل يفتح شارته لوحده.</p></div>' +
    '<button type="button" class="btn sm ghost" ' + A('fxReplay') + '>↻ إعادة الحركة</button></div>' +
    '<div class="fxTabs" role="tablist">' + tabs.map(x =>
      '<button type="button" class="fxTab' + (tab === x[0] ? ' on' : '') + '" ' + A('fxTab', x[0]) + '>' + x[1] + '</button>').join('') + '</div>' +
    '<div class="fxStage" data-fx="' + REAL.fxNonce + '">' +
    fxRingHtml(metrics.adherence7, 'التزام عملائك آخر 7 أيام',
      metrics.exerciseLogs7 ? metrics.completedExercise7 + ' من ' + metrics.exerciseLogs7 + ' تمرين اكتمل' : 'لسه مفيش تسجيلات آخر 7 أيام',
      [{pct: fxClampPct(groups.ontrack.length / total * 100) || 0, color:'#34d399'},
       {pct: fxClampPct(groups.irregular.length / total * 100) || 0, color:'#fbbf24'},
       {pct: fxClampPct(groups.attention.length / total * 100) || 0, color:'#fb7185'}]) +
    '<div class="fxBranches">' + branches.map((b, i) =>
      fxBranchHtml(b[0], b[1], b[2], b[3], b[4], b[5], A('fxBranch', b[0], 'overall'), i * 90)).join('') + '</div></div>' +
    detail + '</section>';
}
function fxPeopleHtml(list, hint, detailId){
  const did = detailId || 'fx-overall-detail';
  if(!list || !list.length)
    return '<div class="fxDetail" id="' + did + '"><h3>مفيش حد هنا دلوقتي</h3><p class="sub">' + esc(hint) + '</p></div>';
  return '<div class="fxDetail" id="' + did + '"><h3>' + esc(hint) + '</h3><div class="fxPeople">' + list.slice(0, 12).map(t => {
    const s = fxClientStats(t);
    return '<button type="button" class="fxPerson" ' + A('openTDetail', t.id) + '>' +
      '<span class="avatar">' + initials(t.name) + '</span>' +
      '<span style="flex:1;min-width:0"><b>' + esc(t.name) + '</b><small>' + esc(s.stage.reason) +
      ' • آخر تمرين: ' + esc(t.last || 'لسه') + '</small></span>' +
      '<span class="fxMini"><b>' + (s.adherence === null ? '—' : s.adherence + '٪') + '</b><br><span>التزامه</span></span></button>';
  }).join('') + '</div></div>';
}
function fxCoachStats(c){
  const st = c.stats || {};
  const sub = subInfo(currentSubscription('coach', c.id));
  return {
    clients: Number(c.trainee_count) || 0,
    withProgramme: st.clients_with_programme != null ? Number(st.clients_with_programme) : null,
    adherence28: st.adherence28 != null ? fxClampPct(st.adherence28) : null,
    sessions28: st.sessions28 != null ? Number(st.sessions28) : null,
    sessionsPrev: st.sessions_prev28 != null ? Number(st.sessions_prev28) : null,
    active7: st.active_clients_7 != null ? Number(st.active_clients_7) : null,
    irregular: st.irregular_clients != null ? Number(st.irregular_clients) : null,
    severe: st.severe_feedback_28 != null ? Number(st.severe_feedback_28) : null,
    weekly: Array.isArray(st.weekly_sessions) ? st.weekly_sessions.map((v, i) =>
      ({value: Number(v) || 0, label: i === st.weekly_sessions.length - 1 ? 'دلوقتي' : '-' + (st.weekly_sessions.length - 1 - i)})) : [],
    lastActivity: st.last_activity_at || c.last_login_at || null,
    sub, hasStats: !!c.stats
  };
}
function fxCoachDashboardHtml(c){
  if(!c) return '';
  const s = fxCoachStats(c);
  const change = s.sessions28 !== null && s.sessionsPrev !== null ? s.sessions28 - s.sessionsPrev : null;
  const branches = [
    ['clients', 'عملاؤه', s.clients, s.withProgramme === null ? 'مرتبطين بيه' : s.withProgramme + ' منهم عندهم برنامج منشور',
      s.clients ? fxClampPct((s.withProgramme || 0) / s.clients * 100) : null, '#a78bfa'],
    ['active', 'نشطين آخر 7 أيام', s.active7 === null ? '—' : s.active7 + ' / ' + s.clients,
      'عملاء قفلوا تمرينة آخر أسبوع', s.clients && s.active7 !== null ? fxClampPct(s.active7 / s.clients * 100) : null, '#34d399'],
    ['alerts', 'تنبيهات عنده', (s.irregular || 0) + (s.severe || 0),
      (s.irregular === null ? '—' : s.irregular) + ' غير منتظم • ' + (s.severe === null ? '—' : s.severe) + ' ألم/تعب عالي آخر 28 يوم',
      s.clients ? fxClampPct(((s.irregular || 0) + (s.severe || 0)) / s.clients * 100) : null, '#fb7185'],
    ['sub', 'اشتراك المدرب', REAL.subscriptionsReady ? s.sub.label : 'لسه',
      s.sub.remaining !== null && s.sub.state !== 'expired' ? 'فاضل ' + s.sub.remaining + ' يوم' : 'حالة حسابه واشتراكه عندك',
      s.sub.remaining !== null ? fxClampPct(s.sub.remaining / 30 * 100) : null, '#fbbf24']
  ];
  return '<section class="card fxDash" id="fx-coach-' + esc(c.id) + '" aria-label="شارت المدرب ' + esc(c.display_name) + '">' +
    '<div class="fxHead"><div style="flex:1;min-width:170px"><h2>شارت ' + esc(c.display_name) + '</h2>' +
    '<p>أداؤه هو بس كإحصائيات مجمعة — من غير أسماء أو تفاصيل عملائه.</p></div>' +
    '<button type="button" class="btn sm ghost" ' + A('fxReplay') + '>↻ إعادة الحركة</button></div>' +
    '<div class="fxStage" data-fx="' + REAL.fxNonce + '">' +
    fxRingHtml(s.adherence28, 'التزام عملائه آخر 28 يوم',
      s.sessions28 === null ? 'لسه مفيش تمرينات مسجلة' : s.sessions28 + ' تمرينة مكتملة',
      [{pct: s.adherence28 || 0, color: s.adherence28 !== null && s.adherence28 < 50 ? '#fb7185' : '#a78bfa'}]) +
    '<div class="fxBranches">' + branches.map((b, i) =>
      fxBranchHtml(b[0], b[1], b[2], b[3], b[4], b[5], A('fxCoachBranch', b[0], c.id), i * 90)).join('') + '</div></div>' +
    '<div class="fxDetail" id="fx-coach-detail-' + esc(c.id) + '"><h3>' +
    (REAL.fxCoachBranch === 'active' ? 'نشاط عملائه' : REAL.fxCoachBranch === 'alerts' ? 'تنبيهات عنده' : REAL.fxCoachBranch === 'sub' ? 'اشتراكه وحالة حسابه' : 'عملاؤه وتمريناتهم') +
    '</h3><p class="sub">' +
    (REAL.fxCoachBranch === 'active' ? (s.active7 === null ? 'لسه مفيش بيانات نشاط.' : s.active7 + ' من ' + s.clients + ' عميل قفلوا تمرينة آخر 7 أيام.')
    : REAL.fxCoachBranch === 'alerts' ? (s.irregular || 0) + ' عميل غير منتظم و' + (s.severe || 0) + ' ألم/تعب عالي آخر 28 يوم — كإحصائيات مجمعة بس.'
    : REAL.fxCoachBranch === 'sub' ? 'الاشتراك: ' + esc(REAL.subscriptionsReady ? s.sub.label : 'لسه محتاج تفعيل') + ' • الحساب: ' + esc(c.coach_status || '—') + ' • طلبات أجهزة: ' + (c.pending_device_count || 0)
    : s.clients + ' عميل مرتبطين بيه' + (s.withProgramme === null ? '' : '، منهم ' + s.withProgramme + ' عندهم برنامج منشور') + '.') +
    '</p><h3>تمرينات عملائه آخر أسابيع</h3>' +
    (s.weekly.length ? fxWeeksHtml(s.weekly, 'تمرينة مكتملة') :
      '<div class="chartEmpty" style="min-height:92px">لسه مفيش تمرينات مكتملة عند عملائه عشان يظهر رسم حقيقي.</div>') +
    '<div class="fxGrid">' +
    '<div class="fxStat" ' + A('fxStatFlash') + ' role="button" tabindex="0"><b>' + (change === null ? '—' : (change > 0 ? '+' : '') + change) + '</b><span>تغير التمرينات عن الـ28 يوم اللي قبلهم</span></div>' +
    '<div class="fxStat" ' + A('fxStatFlash') + ' role="button" tabindex="0"><b>' + (s.lastActivity ? esc(fmtDateTime(s.lastActivity)) : 'لسه') + '</b><span>آخر نشاط / دخول</span></div>' +
    '<div class="fxStat" ' + A('fxStatFlash') + ' role="button" tabindex="0"><b>' + esc(c.coach_status === 'approved' ? 'معتمد وشغال' : c.coach_status === 'pending' ? 'مستني موافقتك' : c.coach_status || '—') + '</b><span>حالة الحساب</span></div>' +
    '<div class="fxStat" ' + A('fxStatFlash') + ' role="button" tabindex="0"><b>' + (c.pending_device_count || 0) + '</b><span>طلبات أجهزة مستنية قرارك</span></div>' +
    '</div>' + (!s.hasStats ? '<p class="small" style="margin:10px 0 0">الإحصائيات المجمعة لسه ما وصلتش من السيرفر — حدّث القائمة.</p>' : '') +
    '</div></section>';
}
function fxMasterOverallHtml(){
  const coaches = (REAL.masterCoaches || []).filter(c => c.role === 'coach');
  const counts = masterPendingCounts(REAL.masterCoaches || []);
  const approved = coaches.filter(c => c.coach_status === 'approved');
  const totalClients = coaches.reduce((n, c) => n + (Number(c.trainee_count) || 0), 0);
  const renewal = coaches.filter(c => { const i = subInfo(currentSubscription('coach', c.id));
    return REAL.subscriptionsReady && (i.soon || i.state === 'expired' || i.state === 'paused'); });
  const weighted = coaches.reduce((acc, c) => {
    const st = c.stats || {};
    if(st.adherence28 != null && st.exercise_total28 > 0){
      acc.done += Number(st.exercise_done28) || 0; acc.total += Number(st.exercise_total28) || 0;
    }
    return acc;
  }, {done:0, total:0});
  const adherence = weighted.total ? fxClampPct(100 * weighted.done / weighted.total) : null;
  const branches = [
    ['coaches', 'مدربين شغالين', approved.length + ' / ' + coaches.length, totalClients + ' عميل عند كل المدربين',
      coaches.length ? fxClampPct(approved.length / coaches.length * 100) : null, '#34d399'],
    ['pending', 'طلبات مستنية', counts.pendingCoaches + counts.pendingDevices,
      counts.pendingCoaches + ' حساب • ' + counts.pendingDevices + ' جهاز', null, '#fbbf24'],
    ['renewal', 'اشتراكات قرب التجديد', renewal.length, 'مدربين اشتراكهم قرب يخلص أو وقف',
      coaches.length ? fxClampPct(renewal.length / coaches.length * 100) : null, '#fb7185'],
    ['clients', 'عملاء كل المدربين', totalClients, 'إجمالي المرتبطين بكل مدرب', null, '#38bdf8']
  ];
  const chosen = coaches.find(c => c.id === REAL.fxCoachId) || approved[0] || coaches[0] || null;
  return '<section class="card fxDash" id="fx-master" aria-label="داشبورد الماستر الإجمالية">' +
    '<div class="fxHead"><div style="flex:1;min-width:170px"><h2>داشبورد الماستر</h2>' +
    '<p>كل المدربين إجمالًا، ودوس أي مدرب تحت يظهر الشارت الخاص بيه لوحده.</p></div>' +
    '<button type="button" class="btn sm ghost" ' + A('fxReplay') + '>↻ إعادة الحركة</button></div>' +
    '<div class="fxStage" data-fx="' + REAL.fxNonce + '">' +
    fxRingHtml(adherence, 'التزام عملاء كل المدربين آخر 28 يوم',
      weighted.total ? weighted.done + ' من ' + weighted.total + ' تمرين اكتمل' : 'لسه مفيش تمرينات مسجلة',
      [{pct: coaches.length ? fxClampPct(approved.length / coaches.length * 100) || 0 : 0, color:'#34d399'},
       {pct: coaches.length ? fxClampPct(renewal.length / coaches.length * 100) || 0 : 0, color:'#fb7185'}]) +
    '<div class="fxBranches">' + branches.map((b, i) =>
      fxBranchHtml(b[0], b[1], b[2], b[3], b[4], b[5], A('fxBranch', b[0], 'master'), i * 90, REAL.fxMasterBranch === b[0])).join('') + '</div></div>' +
    (coaches.length ? '<div class="fxDetail" id="fx-master-detail"><h3>' +
      (REAL.fxMasterBranch === 'pending' ? 'المدربين اللي عندهم طلبات مستنية'
      : REAL.fxMasterBranch === 'renewal' ? 'المدربين اللي اشتراكهم قرب يخلص أو وقف'
      : REAL.fxMasterBranch === 'clients' ? 'كل المدربين مرتبين بعدد عملائهم'
      : 'اختار مدرب تشوف شارته') + '</h3><div class="fxPeople">' +
      (REAL.fxMasterBranch === 'pending' ? coaches.filter(c => c.coach_status === 'pending' || (c.devices || []).some(d => d.status === 'pending'))
      : REAL.fxMasterBranch === 'renewal' ? renewal
      : REAL.fxMasterBranch === 'clients' ? coaches.slice().sort((a, b) => (Number(b.trainee_count) || 0) - (Number(a.trainee_count) || 0))
      : approved.length ? approved : coaches).map(c => { const s = fxCoachStats(c);
        return '<button type="button" class="fxPerson" ' + A('fxOpenCoach', c.id) + '>' +
          '<span class="avatar">' + initials(c.display_name) + '</span>' +
          '<span style="flex:1;min-width:0"><b>' + esc(c.display_name) + '</b><small>' + s.clients +
          ' عميل • ' + (s.active7 === null ? '—' : s.active7) + ' نشط آخر أسبوع • الاشتراك: ' +
          esc(REAL.subscriptionsReady ? s.sub.label : 'لسه') + '</small></span>' +
          '<span class="fxMini"><b>' + (s.adherence28 === null ? '—' : s.adherence28 + '٪') +
          '</b><br><span>التزام عملائه</span></span></button>'; }).join('') + '</div></div>' +
      (chosen ? fxCoachDashboardHtml(chosen) : '')
      : '<div class="fxDetail"><h3>لسه مفيش مدربين</h3><p class="sub">أول مدرب يوافق عليه هيظهر شارته هنا.</p></div>') +
    '</section>';
}

/* ---------- subscriptions UI (inside «المتابعة» only) ---------- */
function subKey(type, id){ return type + ':' + id; }
function subDraftFor(type, id){
  const key = subKey(type, id);
  if(!REAL.subDrafts[key]){
    const cur = currentSubscription(type, id);
    REAL.subDrafts[key] = {
      plan: cur && cur.plan_name || '',
      start: subDateKey(new Date()),
      days: 30,
      note: cur && cur.note || '',
      renewDays: 30,
      renewMode: 'end'
    };
  }
  return REAL.subDrafts[key];
}
function subStatusTag(info){
  if(!REAL.subscriptionsReady) return '<span class="tag y">لسه محتاج تفعيل قاعدة البيانات</span>';
  const cls = info.state === 'active' ? 'g'
    : info.state === 'expiring' || info.state === 'upcoming' ? 'y'
    : info.state === 'none' ? '' : 'r';
  const extra = info.state === 'active' || info.state === 'expiring'
    ? ' • فاضل ' + info.remaining + ' يوم'
    : info.state === 'paused' ? ' • فاضل ' + info.remaining + ' يوم محفوظة'
    : info.state === 'expired' ? ' • انتهى ' + fmtSubDate(info.endsOn)
    : info.state === 'upcoming' ? ' • يبدأ ' + fmtSubDate(info.startsOn) : '';
  return '<span class="tag ' + cls + '">' + esc(info.label + extra) + '</span>';
}
function subDetailsHtml(sub, info){
  if(!REAL.subscriptionsReady)
    return '<p class="small" style="margin:8px 0 0">' + esc(REAL.subscriptionsError) + '</p>';
  if(!sub)
    return '<p class="small" style="margin:8px 0 0">لسه مفيش اشتراك محدد، فالحساب مش مقفول باشتراك. أول ما تحدد اشتراك، تاريخ النهاية هيبقى آخر يوم نشط والقفل من اليوم اللي بعده.</p>';
  return '<div class="kv" style="margin-top:8px"><span>الباقة</span><b>' + esc(sub.plan_name || 'اشتراك') + '</b></div>' +
    '<div class="kv"><span>بدأ</span><b>' + fmtSubDate(info.startsOn) + '</b></div>' +
    '<div class="kv"><span>ينتهي (آخر يوم نشط)</span><b>' + fmtSubDate(info.endsOn) + '</b></div>' +
    '<div class="kv"><span>المدة</span><b>' + info.total + ' يوم</b></div>' +
    '<div class="kv"><span>المتبقي</span><b>' +
      (info.state === 'expired' ? 'منتهي من ' + info.expiredDays + ' يوم — الحساب مقفول لحد التجديد'
        : info.remaining + ' يوم شامل النهارده') + '</b></div>' +
    '<div class="bar" style="margin-top:9px"><i style="width:' + info.progress + '%"></i></div>' +
    (sub.note ? '<p class="small" style="margin:8px 0 0">ملاحظة: ' + esc(sub.note) + '</p>' : '');
}
function subManageHtml(type, id, name){
  const key = subKey(type, id);
  if(REAL.subOpenFor !== key) return '';
  const d = subDraftFor(type, id);
  const cur = currentSubscription(type, id);
  const info = subInfo(cur);
  const period = subPeriod(d.start, d.days);
  const renewal = subRenewal(cur, d.renewDays, d.renewMode);
  const busy = !!REAL.subBusy;
  const quick = [7,14,30,60,90].map(days =>
    '<button type="button" class="chip' + (Number(d.days) === days ? ' on' : '') + '" ' +
    A('realSubQuick', type, id, 'days', days) + '>' + days + ' يوم</button>').join('');
  const renewQuick = [7,14,30,60,90].map(days =>
    '<button type="button" class="chip' + (Number(d.renewDays) === days ? ' on' : '') + '" ' +
    A('realSubQuick', type, id, 'renewDays', days) + '>' + days + ' يوم</button>').join('');
  return '<div class="subManage">' +
    '<h3>تحديد اشتراك ' + esc(name) + '</h3>' +
    '<p class="small">الدفع والاتفاق بره التطبيق. تاريخ النهاية آخر يوم نشط، والقفل من اليوم اللي بعده من غير فترة سماح. التجديد اليدوي بس يفتح الحساب.</p>' +
    '<div class="row subFormRow">' +
      '<div class="field"><label class="f">اسم الباقة (اختياري)</label>' +
      '<input class="inp" type="text" placeholder="مثال: شهري" value="' + esc(d.plan) + '" ' +
      'data-sub-field="plan" ' + AIn('realSubDraft', type, id, 'plan') + '></div>' +
      '<div class="field"><label class="f">تاريخ البداية</label>' +
      '<input class="inp" type="date" dir="ltr" value="' + esc(d.start) + '" ' +
      'data-sub-field="start" ' + AIn('realSubDraft', type, id, 'start') + '></div>' +
      '<div class="field"><label class="f">المدة بالأيام</label>' +
      '<input class="inp" type="number" min="1" max="3650" step="1" dir="ltr" value="' + esc(d.days) + '" ' +
      'data-sub-field="days" ' + AIn('realSubDraft', type, id, 'days') + '></div>' +
    '</div><div class="row" style="margin-top:9px">' + quick + '</div>' +
    '<div class="field" style="margin-top:10px"><label class="f">ملاحظة (اختياري)</label>' +
    '<input class="inp" type="text" placeholder="ملاحظة داخلية عن الاشتراك" value="' + esc(d.note) + '" ' +
    'data-sub-field="note" ' + AIn('realSubDraft', type, id, 'note') + '></div>' +
    '<p class="small" style="margin:9px 0">' + (period
      ? 'هيبدأ ' + fmtSubDate(period.starts_on) + ' وينتهي ' + fmtSubDate(period.ends_on) +
        ' — ' + period.duration_days + ' يوم، وتاريخ النهاية آخر يوم نشط.'
      : 'اكتب تاريخ بداية ومدة صح من 1 لـ 3650 يوم.') + '</p>' +
    '<div class="row"><button class="btn pri sm" ' + (busy || !REAL.subscriptionsReady ? 'disabled ' : '') +
      A('realSubSave', type, id) + '>' + (cur ? 'احفظ الاشتراك' : 'حدّد الاشتراك') + '</button>' +
    (cur && info.state !== 'expired'
      ? '<button class="btn sm ' + (info.state === 'paused' ? 'pri' : 'danger') + '" ' +
        (busy || !REAL.subscriptionsReady ? 'disabled ' : '') + A('realSubPauseToggle', type, id) + '>' +
        (info.state === 'paused' ? 'فعّل الاشتراك وافتح الحساب' : 'اوقف الاشتراك واقفل الحساب') + '</button>' : '') +
    '</div>' +
    '<div class="subRenew"><h3>تجديد يدوي</h3>' +
    '<div class="row">' + renewQuick +
      '<div class="field" style="flex:0 1 150px"><label class="f">أيام التجديد</label>' +
      '<input class="inp" type="number" min="1" max="3650" step="1" dir="ltr" value="' + esc(d.renewDays) + '" ' +
      'data-sub-field="renewDays" ' + AIn('realSubDraft', type, id, 'renewDays') + '></div></div>' +
    '<div class="row" style="margin-top:9px">' +
      '<button type="button" class="chip' + (d.renewMode === 'end' ? ' on' : '') + '" ' +
      A('realSubDraftValue', type, id, 'renewMode', 'end') + '>زوّد من نهاية الاشتراك الحالي</button>' +
      '<button type="button" class="chip' + (d.renewMode === 'today' ? ' on' : '') + '" ' +
      A('realSubDraftValue', type, id, 'renewMode', 'today') + '>ابدأ من النهارده</button></div>' +
    '<p class="small" style="margin:9px 0">' + (renewal
      ? 'بعد التجديد: يبدأ ' + fmtSubDate(renewal.starts_on) + ' وينتهي ' + fmtSubDate(renewal.ends_on) +
        ' — المدة الكلية ' + renewal.duration_days + ' يوم والحساب يفتح فورًا.'
      : 'اكتب أيام تجديد صح.') + '</p>' +
    '<button class="btn gold sm" ' + (busy || !REAL.subscriptionsReady ? 'disabled ' : '') +
      A('realSubRenew', type, id) + '>جدّد وافتح الحساب</button></div></div>';
}
function subPersonCardHtml(type, person, manage){
  const sub = currentSubscription(type, person.id);
  const info = subInfo(sub);
  const key = subKey(type, person.id);
  return '<article class="card subCard"><div class="row">' +
    redDotHtml(info.urgent ? 1 : 0, info.label, true) +
    '<div style="flex:1;min-width:140px"><h3 style="margin:0">' + esc(person.name) + '</h3>' +
    '<span class="small">' + esc(person.hint || '') + '</span></div>' + subStatusTag(info) + '</div>' +
    subDetailsHtml(sub, info) +
    (manage ? '<div class="row" style="margin-top:12px"><button class="btn sm pri" ' +
      A('realSubOpen', type, person.id) + '>' +
      (REAL.subOpenFor === key ? 'اقفل إدارة الاشتراك' : 'إدارة / تجديد الاشتراك') + '</button></div>' +
      subManageHtml(type, person.id, person.name) : '') + '</article>';
}
function subscriptionsSetupHtml(){
  return REAL.subscriptionsReady ? '' :
    '<div class="noteBox" style="margin-bottom:12px"><b>الاشتراكات جاهزة محليًا ومش مفعلة على قاعدة البيانات لسه.</b> ' +
    esc(REAL.subscriptionsError) + '</div>';
}
function coachSubscriptionsHtml(){
  const own = REAL.profile && REAL.profile.role === 'coach'
    ? '<h3 style="margin:14px 0 8px">اشتراكك كمدرب</h3>' +
      subPersonCardHtml('coach', {id:REAL.profile.id, name:REAL.profile.display_name,
        hint:'الماستر هو اللي يجدد لك بعد الدفع خارج التطبيق'}, false)
    : '';
  const cards = (trainees || []).length
    ? '<div class="subGrid">' + trainees.map(t => subPersonCardHtml('trainee',
        {id:t.id, name:t.name, hint:(t.username ? t.username + ' • ' : '') + t.goal}, true)).join('') + '</div>'
    : '<section class="card"><p class="sub" style="margin:0">لسه مفيش متدربين مرتبطين بيك عشان تحدد اشتراكاتهم.</p></section>';
  return '<div id="dash-subscriptions">' +
    secHead(3, 'الاشتراكات', 'حدّد مدة كل متدرب بالأيام، وشوف المتبقي والمنتهي والقريب من الانتهاء. المنتهي أو الموقوف حسابه مقفول لحد ما تجدد له يدويًا.', 'dash-subscriptions-head') +
    subscriptionsSetupHtml() + own +
    '<h3 style="margin:14px 0 8px">اشتراكات متدربينك</h3>' + cards + '</div>';
}
function masterSubscriptionsHtml(){
  const coaches = (REAL.masterCoaches || []).filter(c => c.role === 'coach');
  const summaryByCoach = {};
  (REAL.masterSubSummary || []).forEach(r => { summaryByCoach[r.coach_id] = r; });
  const cards = coaches.length
    ? '<div class="subGrid">' + coaches.map(c => {
        const s = summaryByCoach[c.id];
        const hint = (c.username || c.email || '') +
          (s ? ' • متدربينه: ' + s.active_count + ' نشط، ' + s.expiring_soon_count +
            ' قرب ينتهي، ' + s.expired_count + ' منتهي، ' + s.paused_count +
            ' موقوف، ' + s.no_subscription_count + ' من غير اشتراك' : '');
        return subPersonCardHtml('coach', {id:c.id, name:c.display_name, hint}, true);
      }).join('') + '</div>'
    : '<section class="card"><p class="sub" style="margin:0">لسه مفيش مدربين عشان تحدد اشتراكاتهم.</p></section>';
  return '<div id="master-subscriptions">' +
    secHead(2, 'اشتراكات المدربين', 'انت بس اللي تحدد وتجدد اشتراك كل مدرب بعد ما يدفع لك خارج التطبيق. المدرب المنتهي أو الموقوف مقفول عن لوحته ومتدربينه لحد التجديد. ملخص متدربي كل مدرب أعداد بس من غير تفاصيلهم.', 'master-subscriptions-head') +
    subscriptionsSetupHtml() + cards + '</div>';
}
function traineeSubscriptionHtml(t){
  if(!t) return '';
  const previewByCoach = S.account && S.account.role === 'coach';
  return '<div id="tr-subscription">' +
    secHead(1, 'اشتراكك', previewByCoach
      ? 'دي حالة اشتراك المتدرب زي ما هيشوفها. التجديد يدوي معاك بعد الاتفاق خارج التطبيق.'
      : 'حالة اشتراكك والمتبقي. لو انتهى أو اتوقف، الحساب هيتقفل لحد ما تجدد مع الكوتش.', 'tr-subscription-head') +
    subscriptionsSetupHtml() +
    subPersonCardHtml('trainee', {id:t.id, name:t.name,
      hint:previewByCoach ? 'معاينة المدرب لشاشة المتدرب' : 'اشتراكك انت بس'}, false) + '</div>';
}
async function saveSubscriptionPeriod(type, id, period, extra){
  if(!REAL.subscriptionsReady){
    toast(REAL.subscriptionsError || 'الاشتراكات لسه محتاجة تفعيل قاعدة البيانات عند الرفع');
    return false;
  }
  const cur = currentSubscription(type, id);
  const payload = Object.assign({}, period, extra || {});
  let res;
  if(cur && payload.forceInsert && cur.status !== 'closed'){
    // Close the expired open period first so the one-open-period index
    // allows the renewal row while preserving history.
    const closeRes = await REAL.sb.from('subscriptions')
      .update({status:'closed', paused_at:null}).eq('id', cur.id);
    if(closeRes.error) throw closeRes.error;
  }
  if(cur && (cur.status === 'active' || cur.status === 'paused') && !payload.forceInsert){
    delete payload.forceInsert;
    res = await REAL.sb.from('subscriptions').update(payload).eq('id', cur.id);
  }else{
    delete payload.forceInsert;
    res = await REAL.sb.from('subscriptions').insert(Object.assign({
      subject_type:type, subject_id:id, manager_id:REAL.profile.id,
      status:'active', paused_at:null
    }, payload));
  }
  if(res.error) throw res.error;
  await loadSubscriptions();
  return true;
}
async function handleSubscriptionAction(type, id, mode){
  const key = subKey(type, id);
  const d = subDraftFor(type, id);
  const cur = currentSubscription(type, id);
  REAL.subBusy = key; render();
  try{
    if(mode === 'save'){
      const period = subPeriod(d.start, d.days);
      if(!period) throw {message:'اكتب تاريخ بداية ومدة صح من 1 لـ 3650 يوم.'};
      await saveSubscriptionPeriod(type, id, period,
        {plan_name:String(d.plan || '').trim() || null,
         note:String(d.note || '').trim() || null, status:'active', paused_at:null,
         forceInsert:!!(cur && subInfo(cur).state === 'expired')});
      toast('اتحفظ الاشتراك ✓ ينتهي ' + fmtSubDate(period.ends_on) + ' والحساب مفتوح');
    }else if(mode === 'renew'){
      const renewal = subRenewal(cur, d.renewDays, d.renewMode);
      if(!renewal) throw {message:'اكتب أيام تجديد صح من 1 لـ 3650 يوم.'};
      const expired = cur && subInfo(cur).state === 'expired';
      await saveSubscriptionPeriod(type, id, renewal,
        {plan_name:String(d.plan || '').trim() || (cur && cur.plan_name) || null,
         note:String(d.note || '').trim() || (cur && cur.note) || null,
         forceInsert:!!expired});
      toast('اتجدد الاشتراك واتفتح الحساب فورًا ✓ ينتهي ' + fmtSubDate(renewal.ends_on));
    }else if(mode === 'pauseToggle'){
      const info = subInfo(cur);
      const period = info.state === 'paused' ? subResumePeriod(cur) : subPausePeriod(cur);
      if(!period) throw {message:'الاشتراك ده ما ينفعش يتوقف أو يتفعّل في حالته الحالية.'};
      await saveSubscriptionPeriod(type, id, period, {});
      toast(info.state === 'paused'
        ? 'اتفعّل الاشتراك واتفتح الحساب ✓ ينتهي ' + fmtSubDate(period.ends_on)
        : 'اتوقف الاشتراك واتقفل الحساب، والأيام المتبقية محفوظة');
    }
    REAL.subBusy = ''; render();
  }catch(err){
    REAL.subBusy = '';
    toast(subscriptionMissingTable(err)
      ? 'الاشتراكات لسه محتاجة تفعيل قاعدة البيانات عند الرفع — مفيش حاجة اتحفظت.'
      : errAr(err, 'coach'));
    render();
  }
}
function followupBadgeCount(){
  if(!REAL.profile || !S.account) return 0;
  if(S.mode === 'trainee' && S.account.role === 'coach'){
    const t = trainees.find(x => x.id === S.selTrainee) || trainees[0];
    if(!t) return 0;
    const info = subInfo(currentSubscription('trainee', t.id));
    return (dashIrregularity(t).irregular ? 1 : 0) + (info.urgent ? 1 : 0);
  }
  if(isMasterProfile(REAL.profile)){
    const counts = masterPendingCounts(REAL.masterCoaches || []);
    const coachSubAlerts = (REAL.masterCoaches || []).filter(c => c.role === 'coach')
      .filter(c => subInfo(currentSubscription('coach', c.id)).urgent).length;
    const metrics = dashCoachMetrics();
    return counts.pendingCoaches + counts.pendingDevices + coachSubAlerts +
      metrics.irregularTrainees + metrics.subscriptionAlerts + workoutSevereCount();
  }
  if(isCoachLikeProfile(REAL.profile)){
    const metrics = dashCoachMetrics();
    return metrics.irregularTrainees + metrics.subscriptionAlerts + workoutSevereCount() +
      (REAL.pendingDevices || []).length;
  }
  const t = trainees[0];
  if(!t) return 0;
  const info = subInfo(currentSubscription('trainee', t.id));
  return (info.urgent || info.soon ? 1 : 0) + (dashIrregularity(t).irregular ? 1 : 0);
}
function traineeAlertInfo(id){
  const t = (trainees || []).find(x => x.id === id);
  if(!t) return null;
  const irregularity = dashIrregularity(t);
  const info = subInfo(currentSubscription('trainee', id));
  const latest = latestWorkoutSession(t);
  const severe = !!(latest && workoutFeedbackSevere(latest.feedback));
  if(severe) irregularity.reasons = ['ألم/تعب عالي بعد آخر تمرينة'].concat(irregularity.reasons || []);
  return {irregularity, subscription:info, workoutSevere:severe,
    count:(irregularity.irregular ? 1 : 0) + (info.urgent ? 1 : 0) + (severe ? 1 : 0)};
}
function dashFollowupEntryHtml(kind, trainee){
  let title = 'قسم المتابعة', text = '', tag = '';
  if(kind === 'master'){
    const counts = masterPendingCounts(REAL.masterCoaches || []);
    const metrics = dashCoachMetrics();
    title = 'المتابعة — المدربين ومتدربينك';
    text = 'Pipeline المدربين وطلبات الحسابات والأجهزة، وPipeline متدربينك وتنبيهاتهم وشارتاتهم، كلها في خانة لوحدها.';
    tag = (counts.pendingCoaches + counts.pendingDevices) + ' طلب مدرب • ' +
      metrics.irregularTrainees + ' متدرب غير منتظم • ' + metrics.followUps + ' متابعة';
  }else if(kind === 'coach'){
    const metrics = dashCoachMetrics();
    title = 'المتابعة — متدربينك والشارتات';
    text = 'Pipeline المراحل وتنبيهات التمرين والـcheck-in والأجهزة والوزن، وشارتات الالتزام والحجم والوزن والسعرات في خانة لوحدها.';
    tag = metrics.irregularTrainees + ' غير منتظم • ' + metrics.followUps + ' متابعة مستحقة' +
      (metrics.urgentFollowUps ? ' • ' + metrics.urgentFollowUps + ' عاجلة' : '');
  }else{
    const t = trainee || trainees[0];
    const weekDone = t ? (t.weekDone || []).filter(Boolean).length : 0;
    const weekTarget = t ? Math.max(1, Number(t.days) || 1) : 1;
    title = 'المتابعة — تقدمك وشارتاتك';
    text = 'إنجاز الأسبوع والاستمرارية وشارت الوزن وحجم التدريب والسعرات والماكروز في خانة لوحدها.';
    tag = 'أنجزت ' + weekDone + ' من ' + weekTarget + ' أيام الأسبوع ده';
  }
  return '<section class="card hero" style="margin-bottom:12px"><div class="row">' +
    '<span class="kpiIco" style="width:46px;height:46px;border-radius:16px;font-size:22px">↗</span>' +
    '<div style="flex:1;min-width:170px"><h2 style="margin:0">' + title + '</h2>' +
    '<p class="sub" style="margin:3px 0 0">' + text + '</p></div>' +
    '<span class="tag y">' + tag + '</span>' +
    '<button class="btn pri" ' + A('go', 'followup') + '>افتح قسم المتابعة</button></div></section>';
}
function vFollowupHtml(){
  if(S.mode === 'trainee' && trainees.length){
    const preview = trainees.find(x => x.id === S.selTrainee) || trainees[0];
    return '<div id="followup-top">' + dashTraineeDashboardHtml(preview) + '</div>';
  }
  if(REAL.profile && isCoachLikeProfile(REAL.profile)){
    return '<div id="followup-top">' +
      (isMasterProfile(REAL.profile) ? dashMasterDashboardHtml() : '') +
      dashCoachDashboardHtml() + '</div>';
  }
  if(REAL.profile && REAL.profile.role === 'trainee'){
    if(REAL.needsInvite)
      return '<div id="followup-top"><section class="card waitCard"><h2>المتابعة هتظهر بعد ربط حسابك بمدرب</h2>' +
        '<p class="sub">أول ما مدربك يربط حسابك وينشر برنامجك، إنجازك وشارتاتك ومتابعتك هيظهروا هنا.</p>' +
        '<button class="btn pri" style="margin-top:14px" ' + A('realRefresh') + '>تحديث البيانات</button></section></div>';
    const t = trainees.find(x => x.id === S.selTrainee) || trainees[0] || null;
    return '<div id="followup-top">' + (t ? dashTraineeDashboardHtml(t) :
      '<section class="card waitCard"><h2>لسه مفيش بيانات متابعة</h2><p class="sub">حدّث البيانات بعد ما مدربك ينشر برنامجك.</p></section>') + '</div>';
  }
  return '<section class="card waitCard"><h2>سجل دخولك الأول</h2><p class="sub">قسم المتابعة بيظهر لحساب الماستر أو المدرب أو المتدرب بعد الدخول.</p></section>';
}

/* ---------- account settings: set/change password ---------- */
async function enrollMasterMfa(){
  if(!REAL.sb || !isMasterProfile(REAL.profile)) return;
  REAL.mfaError = ''; REAL.mfaMsg = 'جاري تجهيز التحقق بخطوتين…'; render();
  try{
    const listed = await REAL.sb.auth.mfa.listFactors();
    if(listed.error) throw listed.error;
    const verified = ((listed.data && listed.data.totp) || [])
      .find(f => f.status === 'verified');
    if(verified){
      REAL.mfaVerified = true;
      REAL.mfaMsg = 'التحقق بخطوتين مفعّل بالفعل على حساب الماستر ✓';
      render(); return;
    }
    const {data, error} = await REAL.sb.auth.mfa.enroll({
      factorType:'totp', friendlyName:'GYMK Coach Master'
    });
    if(error) throw error;
    REAL.mfaFactorId = data.id;
    REAL.mfaQr = data.totp && data.totp.qr_code ? data.totp.qr_code : '';
    REAL.mfaSecret = data.totp && data.totp.secret ? data.totp.secret : '';
    REAL.mfaMsg = 'امسح الكود بتطبيق Authenticator واكتب الكود اللي هيظهر عندك.';
  }catch(err){
    REAL.mfaError = errAr(err, 'coach');
    REAL.mfaMsg = '';
  }
  render();
}
async function verifyMasterMfa(){
  const codeEl = document.getElementById('mfaCode');
  const code = codeEl ? codeEl.value.trim() : '';
  if(!REAL.mfaFactorId || !/^\d{6}$/.test(code)){
    REAL.mfaError = 'اكتب الكود المكوّن من 6 أرقام من تطبيق Authenticator.';
    render(); return;
  }
  REAL.mfaError = ''; REAL.mfaMsg = 'جاري تأكيد الكود…'; render();
  try{
    const challenge = await REAL.sb.auth.mfa.challenge({factorId: REAL.mfaFactorId});
    if(challenge.error) throw challenge.error;
    const verified = await REAL.sb.auth.mfa.verify({
      factorId: REAL.mfaFactorId,
      challengeId: challenge.data.id,
      code
    });
    if(verified.error) throw verified.error;
    REAL.mfaVerified = true;
    REAL.mfaQr = ''; REAL.mfaSecret = '';
    REAL.mfaMsg = 'تم تفعيل التحقق بخطوتين لحساب الماستر ✓';
    if(REAL.gate === 'mfaRequired' || REAL.gate === 'biometricRequired'){
      REAL.biometricUnlockedFor = REAL.user ? REAL.user.id : null;
      REAL.gate = null;
      render();
      await loadAccount(true);
      return;
    }
  }catch(err){
    REAL.mfaError = 'الكود مش صح أو انتهت مدته — جرّب الكود الجديد من التطبيق.';
    REAL.mfaMsg = '';
  }
  render();
}
function accountSettingsHtml(){
  if(!REAL.profile || !REAL.user) return '';
  const isCoach = isCoachLikeProfile(REAL.profile);
  let h = secHead(9, 'إعدادات حسابك',
      isCoach ? 'اعمل أو غيّر كلمة سر دخولك بالإيميل، من غير ما تستنى لينك دخول كل مرة.'
              : 'غيّر كلمة سر حسابك، وحدّث رقم الواتساب اللي مدربك يكلمك عليه.',
      'account-settings') +
    '<section class="card accountSettings"><h2>' + (isCoach ? 'كلمة سر دخول المدرب' : 'حسابك وكلمة السر') + '</h2>' +
    '<p class="sub">حسابك: <b>' + esc(REAL.profile.display_name) + '</b> (' + roleLabelAr(REAL.profile.role) + ')' +
    (isCoach && REAL.user.email && !isInternalEmail(REAL.user.email)
      ? ' • <span dir="ltr">' + esc(REAL.user.email) + '</span>' : '') +
    (!isCoach && REAL.profile.username
      ? ' • اسم المستخدم: <span dir="ltr">' + esc(REAL.profile.username) + '</span>' : '') +
    (!isCoach && !REAL.profile.username ? ' • حساب قديم من غير اسم مستخدم' : '') + '</p>';
  if(!isCoach){
    h += '<div class="kv" style="margin-top:8px"><span>جهازك الحالي</span><b>' + esc(REAL.deviceLabel) +
      (REAL.deviceStatus === 'approved' ? ' — معتمد ✓' : '') + '</b></div>' +
      '<div class="kv"><span>آخر دخول</span><b>' +
      (REAL.profile.last_login_at ? esc(fmtDateTime(REAL.profile.last_login_at)) : 'ده أول دخول') + '</b></div>' +
      '<div class="row" style="margin-top:12px"><div class="field" style="flex:1;min-width:200px">' +
      '<label class="f" for="traineeWaInp">رقم الواتساب للتواصل مع مدربك</label>' +
      '<input class="inp" id="traineeWaInp" type="tel" placeholder="0100…" value="' +
      esc(REAL.profile.whatsapp_e164 || '') + '" autocomplete="off"></div>' +
      '<button class="btn wa" style="margin-top:18px" ' + A('saveTraineeWa', REAL.profile.id) + '>احفظ رقم الواتساب</button></div>' +
      '<p class="small" style="margin:8px 0">رقم الواتساب للتواصل بس ومش هو وسيلة الدخول — دخولك دايمًا باسم المستخدم وكلمة السر.</p>';
  }else{
    h += '<p class="small" style="margin:8px 0">لو دخلت قبل كده بلينك الإيميل، اعمل كلمة سر هنا مرة واحدة. كلمة السر بتتحفظ عند Supabase بشكل آمن ومش بتظهر في التطبيق ولا بتتخزن على الجهاز.</p>';
  }
  h += (REAL.passwordError ? '<div class="errBox">' + esc(REAL.passwordError) + '</div>' : '') +
    (REAL.passwordMsg ? '<div class="okBox" style="margin-bottom:12px">' + esc(REAL.passwordMsg) + '</div>' : '') +
    '<div class="row">' + passwordField('setPassword', isCoach ? 'كلمة سر جديدة للمدرب' : 'كلمة سر جديدة', 'new-password', 1, true) +
    passwordField('setPassword2', 'أكد كلمة السر', 'new-password', 1) + '</div>' +
    '<p class="small" style="margin:0 0 10px">8 حروف على الأقل وفيها حروف وأرقام، وما تستخدمهاش في حسابات تانية.</p>' +
    '<div class="row"><button class="btn pri" ' + (REAL.busy ? 'disabled ' : '') + A('realSetPassword') + '>احفظ كلمة السر</button>' +
    '<button class="btn ghost" ' + A('realLogout') + '>تسجيل خروج</button></div>' +
    (isMasterProfile(REAL.profile) ?
      '<div class="appUpdateRow"><div><b>التحقق بخطوتين للماستر</b>' +
      '<p class="small" style="margin:3px 0 0">فعّل تطبيق Authenticator عشان حساب الماستر ما يدخلش بكلمة السر بس.</p>' +
      (REAL.mfaError ? '<div class="errBox">' + esc(REAL.mfaError) + '</div>' : '') +
      (REAL.mfaMsg ? '<div class="okBox">' + esc(REAL.mfaMsg) + '</div>' : '') +
      (REAL.mfaQr ? '<div style="margin:12px 0;max-width:240px">' + REAL.mfaQr + '</div>' +
        '<p class="small">امسح الكود بتطبيق Google Authenticator أو Microsoft Authenticator، وبعدين اكتب الكود المكوّن من 6 أرقام.</p>' +
        '<div class="row"><input class="inp" id="mfaCode" inputmode="numeric" autocomplete="one-time-code" placeholder="123456" maxlength="6">' +
        '<button class="btn pri" ' + A('realMfaVerify') + '>تأكيد التفعيل</button></div>' : '') +
      '</div><button class="btn ghost" ' + A('realMfaEnroll') + '>فعّل التحقق بخطوتين</button></div>' : '') +
    passkeySettingsHtml() +
    '<div class="appUpdateRow"><div><b>تحديث التطبيق</b><p class="small" style="margin:3px 0 0">التحديثات بتوصل تلقائيًا، ودوس هنا لو عايز تتأكد دلوقتي.</p></div>' +
    '<button type="button" class="btn ghost" onclick="return window.gymkUpdateApp(this)">↻ حدّث التطبيق</button></div></section>';
  return h;
}
const _vDashReal = vDash;
vDash = function(){
  if(!(REAL.profile && isCoachLikeProfile(REAL.profile))) return _vDashReal();
  return '<div id="dash-devices">' + pendingDevicesHtml() + '</div>' +
    (REAL.adminError ? '<div class="errBox">' + esc(REAL.adminError) + '</div>' : '') +
    dashFollowupEntryHtml(isMasterProfile(REAL.profile) ? 'master' : 'coach') + _vDashReal() + accountSettingsHtml();
};
const _vTraineeSettings = vTrainee;
vTrainee = function(){
  const html = _vTraineeSettings();
  const t = trainees.find(x => x.id === S.selTrainee) || trainees[0] || null;
  const dashboard = t && !(REAL.profile && REAL.profile.role === 'trainee' && REAL.needsInvite)
    ? dashFollowupEntryHtml('trainee', t) : '';
  return dashboard + html + (REAL.profile && REAL.profile.role === 'trainee' ? accountSettingsHtml() : '');
};
const _vTDetailReal = vTDetail;
vTDetail = function(){
  const html = _vTDetailReal();
  if(!(REAL.profile && isCoachLikeProfile(REAL.profile))) return html;
  const t = trainees.find(x => x.id === S.detailTrainee) || trainees[0];
  if(!t) return html;
  return html + secHead(8, 'حساب المتدرب وجهازه',
      'اسم المستخدم وحالة الدخول والأجهزة المعتمدة، وإعادة كلمة السر المؤقتة أو إيقاف الدخول.',
      'td-account-head') +
    '<section class="card">' + credSuccessHtml() +
    (REAL.adminError ? '<div class="errBox">' + esc(REAL.adminError) + '</div>' : '') +
    traineeAccountHtml(t, true) + '</section>';
};


/* ---------- custom coach exercises (private) ---------- */
const CUSTOM_BUCKET = 'exercise-videos';
// Supabase FREE plan hard cap per stored file is 50MB and can't be raised
// without a paid plan. So the coach may pick ANY size from the phone; anything
// above the safe target is re-encoded in the browser (free, no server) until it
// fits, and only the compressed copy is uploaded.
const CUSTOM_VIDEO_MAX = 50 * 1024 * 1024;           // stored-file cap (Supabase Free)
const CUSTOM_VIDEO_TARGET = 46 * 1024 * 1024;        // aim below the cap with headroom
const CUSTOM_VIDEO_PICK_MAX = 4 * 1024 * 1024 * 1024; // what the coach may pick (4GB)
const CUSTOM_THUMB_MAX = 5 * 1024 * 1024;
function customErrText(err){
  return [err && err.code, err && err.status, err && err.message, err && err.details, err && err.hint, err && err.error]
    .filter(Boolean).join(' | ') || String(err || '');
}
function customSetupError(err){
  // Only a genuinely missing table/bucket or a stale Data API schema cache is
  // "not activated". A message merely naming custom_exercises (e.g. an RLS
  // violation on that table) must NOT be reported as missing SQL.
  const m = customErrText(err);
  return /PGRST205|42P01|relation .* does not exist|could not find the table|schema cache|bucket not found/i.test(m);
}
function customDiag(err){
  const raw = customErrText(err).replace(/\s+/g, ' ').trim().slice(0, 220);
  return raw ? ' (تشخيص: ' + raw + ')' : '';
}
function customErrAr(err, stage){
  const m = customErrText(err);
  const where = stage === 'upload' ? 'رفع الفيديو للتخزين الخاص'
    : stage === 'share' ? 'مشاركة التمرين مع المتدرب المختار'
    : stage === 'load' ? 'تحميل التمارين الخاصة'
    : stage === 'delete' ? 'حذف التمرين الخاص'
    : stage === 'signed-url' ? 'تشغيل الفيديو الخاص'
    : 'حفظ التمرين الخاص';
  let msg;
  if(/bucket not found/i.test(m))
    msg = 'مخزن الفيديوهات الخاص (exercise-videos) مش موجود في Supabase — ده جزء التفعيل الناقص، شغّل supabase/custom_exercises.sql وبعدها جرّب تاني.';
  else if(/PGRST205|42P01|relation .* does not exist|could not find the table|schema cache/i.test(m))
    msg = 'جدول التمارين الخاصة مش ظاهر لواجهة البيانات (Data API) — شغّل supabase/custom_exercises.sql تاني عشان الصلاحيات وتحديث كاش السكيما، وبعدها جرّب تاني.';
  else if(/permission denied for (table|schema|function)|42501/i.test(m) && !/row-level security/i.test(m))
    msg = 'صلاحيات قاعدة البيانات ناقصة لحساب المدرب المسجل (GRANT) أثناء ' + where + ' — شغّل supabase/custom_exercises.sql المحدث وبعدها جرّب تاني.';
  else if(/row-level security/i.test(m))
    msg = 'سياسة الخصوصية (RLS) رفضت ' + where + ' — اتأكد إنك داخل بحساب المدرب صاحب التمرين وإن ملفك مسجل كمدرب. لو انت المدرب فعلًا، شغّل supabase/custom_exercises.sql المحدث عشان سياسات الجدول والتخزين تتظبط.';
  else if(/23503|foreign key/i.test(m))
    msg = 'ملف المدرب مش مربوط بصف في جدول profiles، فحفظ التمرين اترفض — سجل خروج وادخل تاني وكمل ملف المدرب الأول.';
  else if(/23514|check constraint/i.test(m))
    msg = 'في قيمة في بيانات التمرين بره الحدود المسموحة (زي مستوى غير معروف أو حجم فيديو فوق 50 ميجا) — راجع الحقول وحاول تاني.';
  else if(err && err.gymkCompress)
    msg = err.message;
  else if(/payload too large|file size|exceeded|413/i.test(m))
    msg = 'الفيديو بعد الضغط لسه أكبر من حد التخزين المجاني (50 ميجا) — الفيديو طويل جدًا، قصّه لجزء أقصر وجرّب تاني.';
  else if(/mime|invalid.*type|415/i.test(m))
    msg = 'نوع الملف مش مدعوم في مخزن الفيديوهات — ارفع فيديو MP4 أو MOV أو WebM، والصورة المصغرة JPG أو PNG أو WebP.';
  else if(/already exists|duplicate|409/i.test(m))
    msg = 'في ملف أو تمرين بنفس المعرف موجود قبل كده — جرّب الحفظ تاني وهيتعمل معرف جديد للفيديو.';
  else if(/jwt|token.*expired|not authenticated|401/i.test(m))
    msg = 'جلسة الدخول انتهت — سجل خروج وادخل بحساب المدرب تاني وبعدين احفظ التمرين.';
  else if(/failed to fetch|network|load failed/i.test(m))
    msg = 'الاتصال قطع أثناء ' + where + ' — اتأكد من النت وحاول تاني، التمرين ما اتحفظش.';
  else
    msg = 'حصل خطأ أثناء ' + where + ' والتمرين ما اتحفظش بفيديو وهمي.';
  return msg + customDiag(err);
}
function mapCustomExercise(row, shares){
  const steps = String(row.instructions || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  return {
    id: 'custom:' + row.id, customId: row.id, coachId: row.coach_id,
    custom: true, mine: !!(REAL.profile && row.coach_id === REAL.profile.id),
    name: row.name, en: 'Custom exercise', muscle: row.muscle,
    sub: row.sub_muscle || 'عام', equip: row.equipment || '—', level: row.level || 'متوسط',
    target: row.target || 'تمرين خاص بالمدرب', steps: steps.length ? steps : [row.instructions],
    instructions: row.instructions, mistakes: row.mistakes || '', breath: row.breathing_tempo || '',
    easier: row.easier_alternative || '', harder: row.harder_alternative || '',
    safety: row.safety_note || '', videoPath: row.video_path || null,
    thumbnailPath: row.thumbnail_path || null, videoMime: row.video_mime || null,
    videoSize: row.video_size_bytes || null, visibility: 'private',
    sharedTraineeIds: (shares || []).filter(x => x.exercise_id === row.id).map(x => x.trainee_id)
  };
}
async function loadCustomExercises(){
  if(!REAL.sb || !REAL.profile) return;
  try{
    const {data, error} = await REAL.sb.from('custom_exercises').select('*').order('created_at', {ascending:false});
    if(error) throw error;
    let shares = [];
    if(isCoachLikeProfile(REAL.profile)){
      const sh = await REAL.sb.from('custom_exercise_shares').select('*').eq('coach_id', REAL.profile.id);
      if(sh.error) throw sh.error;
      shares = sh.data || [];
    }
    const mapped = (data || []).map(r => mapCustomExercise(r, shares));
    const snapshots = (S.customExercises || []).filter(e => e.custom && !mapped.find(x => x.id === e.id));
    S.customExercises = mapped.concat(snapshots);
    S.customSetupNeeded = false; S.customLoadError = '';
  }catch(err){
    S.customSetupNeeded = customSetupError(err);
    S.customLoadError = customErrAr(err, 'load');
    return;
  }
}
function fmtBytes(n){
  if(!n) return '';
  if(n < 1024 * 1024) return Math.round(n / 1024) + ' كيلوبايت';
  return (n / 1024 / 1024).toFixed(1) + ' ميجا';
}
function customField(id, label, inner, hint, wide){
  return '<div class="field' + ((wide || ['ceName','ceTarget','ceInstructions','ceSafety'].includes(id)) ? ' wide' : '') + '"><label class="f" for="' + id + '">' + label + '</label>' + inner +
    (hint ? '<span class="small">' + hint + '</span>' : '') + '</div>';
}
function openCustomExerciseForm(editId, returnTo, presetSection){
  if(!REAL.profile || !isCoachLikeProfile(REAL.profile)){ toast('التمارين الخاصة بيعملها حساب المدرب المعتمد بس'); return; }
  const e = editId ? exById(editId) : null;
  if(editId && (!e || !e.custom || !e.mine)){ toast('التمرين الخاص ده مش بتاعك أو مش موجود'); return; }
  REAL.customDraft = {editId: e ? e.customId : null, returnTo: returnTo || 'lib',
    videoFile:null, thumbFile:null, videoUrl:null, thumbUrl:null,
    removeVideo:false, removeThumb:false, busy:false};
  const muscles = allMuscleNames().slice(1);
  const presetMuscle = e ? e.muscle : (presetSection || '');
  const subs = [...new Set(Object.values(SUBS).flat())];
  const equips = [...new Set(EXERCISES.map(x => x.equip))];
  const shared = e ? (e.sharedTraineeIds || []) : [];
  openSheet('<div class="row"><div style="flex:1;min-width:160px"><h2 style="margin:0">' +
    (e ? 'عدّل تمرينك الخاص' : 'اعمل تمرين من الصفر') + '</h2>' +
    '<p class="sub" style="margin:6px 0 0">تمرين فاضي تمامًا وانت تملاه: اسم وتعليمات وفيديو من عندك لو متاح.</p></div>' +
    '<button class="iconBtn" ' + A('closeSheet') + ' aria-label="إغلاق">✕</button></div>' +
    '<div class="okBox" style="margin:12px 0"><b>خصوصية التمرين:</b> تمرين خاص بيك، مش ظاهر لأي مدرب تاني، والمتدرب يشوفه بس لو حطيته في برنامجه أو شاركته معاه هو بالذات.</div>' +
    (S.customLoadError ? '<div class="errBox">' + esc(S.customLoadError) + '</div>' : '') +
    '<div class="customForm">' +
    customField('ceName','اسم التمرين *','<input class="inp" id="ceName" placeholder="اكتب اسم التمرين زي ما تحب المتدرب يشوفه" value="' + esc(e ? e.name : '') + '">') +
    '<div class="row">' +
    customField('ceMuscle','القسم / العضلة *','<input class="inp" id="ceMuscle" list="ceMuscles" placeholder="اختار عضلة أو اكتب قسمك الخاص زي كالستنيكس" value="' + esc(presetMuscle) + '"><datalist id="ceMuscles">' + muscles.map(m => '<option value="' + esc(m) + '">').join('') + '</datalist>','اكتب اسم قسم جديد وهيتعمل قسمك الخاص في مكتبتك على طول.') +
    customField('ceSub','الجزء من العضلة','<input class="inp" id="ceSub" list="ceSubs" placeholder="مثال: علوي / بايسبس / جلوتس" value="' + esc(e ? e.sub : '') + '"><datalist id="ceSubs">' + subs.map(x => '<option value="' + esc(x) + '">').join('') + '</datalist>') +
    '</div><div class="row">' +
    customField('ceEquip','الأداة','<input class="inp" id="ceEquip" list="ceEquips" placeholder="مثال: دمبل / كابل / وزن الجسم" value="' + esc(e ? e.equip : '') + '"><datalist id="ceEquips">' + equips.map(x => '<option value="' + esc(x) + '">').join('') + '</datalist>') +
    customField('ceLevel','المستوى','<select class="inp" id="ceLevel">' + ['مبتدئ','متوسط','متقدم'].map(x => '<option ' + (e && e.level === x ? 'selected' : '') + '>' + x + '</option>').join('') + '</select>') +
    '</div>' +
    customField('ceTarget','بيستهدف إيه؟','<input class="inp" id="ceTarget" placeholder="مثال: صدر علوي مع ثبات كتف" value="' + esc(e ? e.target : '') + '">') +
    customField('ceInstructions','تعليمات الأداء *','<textarea class="inp" id="ceInstructions" rows="6" dir="rtl" placeholder="اكتب كل خطوة في سطر لوحدها…\nمثال:\nاقف ثابت وخد نفس\nانزل بتحكم\nاطلع واعصر العضلة">' + esc(e ? (e.instructions || (e.steps || []).join('\n')) : '') + '</textarea>','كل سطر هيظهر للمتدرب كخطوة مرقمة.') +
    '<div class="row">' +
    customField('ceMistakes','أخطاء شائعة','<textarea class="inp" id="ceMistakes" rows="3" dir="rtl" placeholder="إيه اللي المتدرب يخلي باله منه؟">' + esc(e ? e.mistakes : '') + '</textarea>') +
    customField('ceBreath','التنفس والتيمبو','<textarea class="inp" id="ceBreath" rows="3" dir="rtl" placeholder="مثال: زفير وانت طالع، نزول 3 ثواني">' + esc(e ? e.breath : '') + '</textarea>') +
    '</div><div class="row">' +
    customField('ceEasier','بديل أسهل','<input class="inp" id="ceEasier" value="' + esc(e ? e.easier : '') + '">') +
    customField('ceHarder','بديل أصعب','<input class="inp" id="ceHarder" value="' + esc(e ? e.harder : '') + '">') +
    '</div>' +
    customField('ceSafety','ملحوظة أمان','<textarea class="inp" id="ceSafety" rows="2" dir="rtl" placeholder="وقف لو في وجع مفصل…">' + esc(e ? e.safety : '') + '</textarea>') +
    '<section class="card" style="padding:14px"><h3 style="margin-top:0">فيديو الشرح بتاعك</h3>' +
    '<p class="sub">ارفع فيديو جاهز من موبايلك أو صوّر نفسك دلوقتي وارفعه مع التمرين. مفيش حد للحجم: لو الفيديو كبير التطبيق بيضغطه تلقائي جوه الموبايل قبل الرفع (الضغط بياخد تقريبًا قد مدة الفيديو، سيب الشاشة مفتوحة).</p>' +
    '<div class="filePick">' +
    '<label class="btn pri" for="ceVideoFile">ارفع فيديو من الموبايل</label>' +
    '<label class="btn gold" for="ceVideoRecord">صوّر نفسك دلوقتي</label>' +
    '<label class="btn" for="ceThumbFile">صورة مصغرة اختيارية</label></div>' +
    '<input id="ceVideoFile" type="file" accept="video/*" hidden ' + ACh('customFile','video') + '>' +
    '<input id="ceVideoRecord" type="file" accept="video/*" capture="environment" hidden ' + ACh('customFile','video') + '>' +
    '<input id="ceThumbFile" type="file" accept="image/*" hidden ' + ACh('customFile','thumb') + '>' +
    '<div id="ceMediaPreview" style="margin-top:12px">' +
    (e && e.videoPath ? '<div class="noteBox">في فيديو خاص مرفق بالتمرين ده. تقدر تستبدله أو تشيله.</div><div class="row" style="margin-top:9px"><button class="btn sm" ' + A('customPreviewExisting') + '>عاين الفيديو الحالي</button><button class="btn sm danger" ' + A('customRemoveMedia','video') + '>شيل الفيديو</button></div>' : '<p class="small">لسه مفيش فيديو مختار. التمرين يقدر يتحفظ بالتعليمات بس، وتضيف الفيديو بعدين.</p>') +
    '</div></section>' +
    '<section class="card" style="padding:14px"><h3 style="margin-top:0">مشاركة مباشرة مع متدرب معين (اختياري)</h3>' +
    '<p class="sub">اختار متدرب واحد أو أكتر بالاسم. مش هيتشارك تلقائيًا مع كل متدربينك، ومش هيظهر لأي مدرب تاني. ولو حطيته في برنامج متدرب، المتدرب ده هيشوفه حتى من غير مشاركة مباشرة.</p>' +
    (trainees.length ? '<div class="shareList">' + trainees.map(t =>
      '<label><input type="checkbox" class="ceShare" value="' + t.id + '" ' + (shared.includes(t.id) ? 'checked' : '') + '> شارك مع ' + esc(t.name) + ' بس</label>').join('') + '</div>'
      : '<p class="small">لسه مفيش متدربين مرتبطين بيك. احفظ التمرين خاص بيك، وبعدين حطه في برنامج المتدرب اللي تختاره.</p>') +
    '</section>' +
    '<div id="ceSaveMsg"></div>' +
    '<div class="row"><button class="btn pri" id="ceSaveBtn" style="flex:1;padding:15px" ' + A('saveCustomExercise') + '>' +
    (e ? 'احفظ تعديل التمرين الخاص' : 'احفظ التمرين الخاص بيا') + '</button>' +
    '<button class="btn ghost" ' + A('closeSheet') + '>إلغاء</button></div></div>');
}
function customMediaPreview(){
  const d = REAL.customDraft, box = document.getElementById('ceMediaPreview');
  if(!d || !box) return;
  const parts = [];
  if(d.videoFile) parts.push('<video class="customVideo" controls playsinline preload="metadata" src="' + d.videoUrl + '"></video>' +
    '<p class="small" style="margin-top:8px">الفيديو المختار: ' + esc(d.videoFile.name) + ' • ' + fmtBytes(d.videoFile.size) +
    '<span id="ceVideoDuration"></span>' + (d.videoFile.size > CUSTOM_VIDEO_TARGET ? ' • هيتضغط تلقائي قبل الرفع' : '') + '</p><button class="btn sm danger" ' + A('customRemoveMedia','video') + '>شيل الفيديو المختار</button>');
  else if(d.removeVideo) parts.push('<div class="noteBox">الفيديو الحالي هيتشال لما تحفظ.</div>');
  if(d.thumbFile) parts.push('<img src="' + d.thumbUrl + '" alt="الصورة المصغرة المختارة" style="width:100%;max-height:220px;object-fit:contain;border-radius:16px;margin-top:10px">' +
    '<p class="small">الصورة: ' + esc(d.thumbFile.name) + ' • ' + fmtBytes(d.thumbFile.size) + '</p>' +
    '<button class="btn sm danger" ' + A('customRemoveMedia','thumb') + '>شيل الصورة</button>');
  box.innerHTML = parts.length ? parts.join('') : '<p class="small">لسه مفيش فيديو مختار.</p>';
  const v = box.querySelector('video');
  if(v) v.addEventListener('loadedmetadata', () => {
    const el = document.getElementById('ceVideoDuration');
    if(el && isFinite(v.duration)) el.textContent = ' • المدة ' + Math.round(v.duration) + ' ثانية';
  });
}
function customFileChosen(kind, input){
  const d = REAL.customDraft; if(!d || !input.files || !input.files[0]) return;
  const file = input.files[0];
  if(kind === 'video'){
    if(!/^video\//.test(file.type || '') && !/\.(mp4|mov|webm|m4v)$/i.test(file.name)){
      toast('اختار ملف فيديو MP4 أو MOV أو WebM'); input.value = ''; return;
    }
    if(file.size > CUSTOM_VIDEO_PICK_MAX){
      toast('الفيديو كبير جدًا (أكبر من 4 جيجا) — اختار فيديو أقصر'); input.value = ''; return;
    }
    if(file.size > CUSTOM_VIDEO_TARGET)
      toast('الفيديو ' + fmtBytes(file.size) + ' — هيتضغط تلقائي جوه الموبايل قبل الرفع ✓');
    if(d.videoUrl) URL.revokeObjectURL(d.videoUrl);
    d.videoFile = file; d.videoUrl = URL.createObjectURL(file); d.removeVideo = false;
  }else{
    if(!/^image\//.test(file.type || '')){ toast('اختار صورة للصورة المصغرة'); input.value = ''; return; }
    if(file.size > CUSTOM_THUMB_MAX){ toast('الصورة أكبر من 5 ميجا — اختار صورة أصغر'); input.value = ''; return; }
    if(d.thumbUrl) URL.revokeObjectURL(d.thumbUrl);
    d.thumbFile = file; d.thumbUrl = URL.createObjectURL(file); d.removeThumb = false;
  }
  customMediaPreview();
}
function fileExt(file, fallback){
  const m = String(file.name || '').toLowerCase().match(/\.([a-z0-9]{2,5})$/);
  return m ? m[1] : fallback;
}
/* Free in-browser re-encode: plays the video into a canvas (max 720p) and
   records it with MediaRecorder at a bitrate computed from the duration so
   the result lands under CUSTOM_VIDEO_TARGET. Takes about the clip's length. */
function compressErr(text){ const e = new Error(text); e.gymkCompress = true; return e; }
function pickRecorderMime(){
  if(typeof MediaRecorder === 'undefined') return null;
  const list = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2','video/mp4;codecs=avc1','video/mp4',
    'video/webm;codecs=vp9,opus','video/webm;codecs=vp8,opus','video/webm'];
  for(const t of list){ try{ if(MediaRecorder.isTypeSupported(t)) return t; }catch(e){} }
  return '';
}
async function compressVideoToFit(file, onProgress){
  const mime = pickRecorderMime();
  const canvasOk = !!document.createElement('canvas').captureStream;
  if(mime === null || !canvasOk)
    throw compressErr('المتصفح ده مش بيدعم ضغط الفيديو — افتح التطبيق من Chrome أو Safari محدث، أو قصّ الفيديو لأقل من 50 ميجا.');
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.src = url; video.playsInline = true; video.preload = 'auto';
  video.setAttribute('playsinline', ''); video.crossOrigin = 'anonymous';
  let audioCtx = null, raf = 0;
  try{
    await new Promise((res, rej) => {
      video.onloadedmetadata = res;
      video.onerror = () => rej(compressErr('مش قادرين نقرا الفيديو ده للضغط — جرّب فيديو MP4 أو صوّره تاني.'));
    });
    let duration = video.duration;
    if(!isFinite(duration) || duration <= 0){
      // Some phone recordings report Infinity until seeked to the end.
      video.currentTime = 1e7;
      await new Promise(r => { video.onseeked = r; setTimeout(r, 3000); });
      duration = video.duration; video.currentTime = 0;
      await new Promise(r => { video.onseeked = r; setTimeout(r, 1500); });
    }
    if(!isFinite(duration) || duration <= 0) duration = 600;
    const audioBps = 64000;
    let videoBps = Math.floor((CUSTOM_VIDEO_TARGET * 8 * 0.92) / duration) - audioBps;
    videoBps = Math.min(videoBps, 2500000);
    if(videoBps < 200000)
      throw compressErr('الفيديو طويل جدًا (' + Math.round(duration / 60) + ' دقيقة) يتحفظ في التخزين المجاني بجودة مقبولة — قصّه لحد حوالي 25 دقيقة أو أقل.');
    // Smaller frame for low bitrates keeps the picture clean.
    const maxH = videoBps >= 1500000 ? 720 : videoBps >= 700000 ? 540 : 360;
    const vw = video.videoWidth || 1280, vh = video.videoHeight || 720;
    const scale = Math.min(1, maxH / Math.min(vw, vh));
    const w = Math.max(2, Math.round(vw * scale / 2) * 2), h = Math.max(2, Math.round(vh * scale / 2) * 2);
    const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    const stream = canvas.captureStream(30);
    let withAudio = false;
    try{
      const AC = window.AudioContext || window.webkitAudioContext;
      if(AC){
        audioCtx = new AC();
        const src = audioCtx.createMediaElementSource(video);
        const dest = audioCtx.createMediaStreamDestination();
        src.connect(dest); // not connected to speakers: silent while compressing
        dest.stream.getAudioTracks().forEach(t => stream.addTrack(t));
        if(audioCtx.state === 'suspended') await audioCtx.resume();
        withAudio = true;
      }
    }catch(e){ withAudio = false; }
    const opts = {videoBitsPerSecond: videoBps};
    if(withAudio) opts.audioBitsPerSecond = audioBps;
    if(mime) opts.mimeType = mime;
    const rec = new MediaRecorder(stream, opts);
    const chunks = [];
    rec.ondataavailable = ev => { if(ev.data && ev.data.size) chunks.push(ev.data); };
    const stopped = new Promise(r => { rec.onstop = r; });
    const draw = () => {
      if(video.readyState >= 2) ctx.drawImage(video, 0, 0, w, h);
      if(onProgress) onProgress(Math.min(99, Math.round(100 * video.currentTime / duration)));
      if(!video.ended && !video.paused) raf = requestAnimationFrame(draw);
    };
    try{ await video.play(); }
    catch(e){
      // Autoplay with sound refused: continue silently rather than fail.
      video.muted = true;
      try{ await video.play(); }catch(e2){ throw compressErr('المتصفح منع تشغيل الفيديو للضغط — دوس حفظ تاني.'); }
    }
    video.pause(); video.currentTime = 0;
    rec.start(1000);
    await video.play();
    raf = requestAnimationFrame(draw);
    await new Promise(r => { video.onended = r; });
    cancelAnimationFrame(raf);
    if(rec.state !== 'inactive') rec.stop();
    await stopped;
    stream.getTracks().forEach(t => t.stop());
    const type = (rec.mimeType || mime || 'video/webm').split(';')[0];
    const blob = new Blob(chunks, {type});
    if(!blob.size) throw compressErr('الضغط ما طلعش فيديو — جرّب تاني أو قصّ الفيديو.');
    if(blob.size > CUSTOM_VIDEO_MAX)
      throw compressErr('الفيديو بعد الضغط ' + fmtBytes(blob.size) + ' ولسه أكبر من 50 ميجا — قصّه لجزء أقصر وجرّب تاني.');
    const ext = /mp4/.test(type) ? 'mp4' : 'webm';
    const base = String(file.name || 'video').replace(/\.[^.]+$/, '');
    if(onProgress) onProgress(100);
    return new File([blob], base + '-compressed.' + ext, {type});
  }finally{
    cancelAnimationFrame(raf);
    try{ video.pause(); video.removeAttribute('src'); video.load(); }catch(e){}
    URL.revokeObjectURL(url);
    if(audioCtx) try{ audioCtx.close(); }catch(e){}
  }
}
async function uploadCustomObject(path, file){
  const {error} = await REAL.sb.storage.from(CUSTOM_BUCKET).upload(path, file, {
    cacheControl: '3600', upsert: false, contentType: file.type || undefined
  });
  if(error) throw error;
}
async function removeCustomObjects(paths){
  const clean = (paths || []).filter(Boolean);
  if(clean.length) await REAL.sb.storage.from(CUSTOM_BUCKET).remove(clean);
}
async function saveCustomExercise(){
  const d = REAL.customDraft;
  if(!d || d.busy) return;
  if(!REAL.profile || !isCoachLikeProfile(REAL.profile)){ toast('التمارين الخاصة بيعملها حساب المدرب المعتمد بس'); return; }
  const name = fieldVal('ceName'), muscle = fieldVal('ceMuscle'), instructions = fieldVal('ceInstructions');
  if(name.length < 2){ toast('اكتب اسم التمرين الأول'); document.getElementById('ceName').focus(); return; }
  if(muscle.length < 2 || muscle.length > 60){ toast('اكتب اسم القسم أو العضلة (من حرفين لـ60 حرف)'); document.getElementById('ceMuscle').focus(); return; }
  if(instructions.length < 2){ toast('اكتب تعليمات الأداء عشان المتدرب يعرف يعمل التمرين'); document.getElementById('ceInstructions').focus(); return; }
  const existing = d.editId ? exById('custom:' + d.editId) : null;
  const exerciseId = d.editId || (crypto.randomUUID ? crypto.randomUUID() :
    'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    }));
  const stamp = Date.now();
  if(d.videoFile && d.videoFile.size > CUSTOM_VIDEO_TARGET){
    const cbtn = document.getElementById('ceSaveBtn'), cmsg = document.getElementById('ceSaveMsg');
    d.busy = true;
    if(cbtn) cbtn.disabled = true;
    if(cmsg) cmsg.innerHTML = '<div class="noteBox">بنضغط الفيديو جوه الموبايل عشان يدخل في التخزين المجاني… سيب الشاشة مفتوحة وما تقفلش التطبيق.</div>';
    try{
      const small = await compressVideoToFit(d.videoFile, pct => {
        if(cbtn) cbtn.textContent = 'جاري ضغط الفيديو… ' + pct + '%';
      });
      toast('الفيديو اتضغط من ' + fmtBytes(d.videoFile.size) + ' لـ ' + fmtBytes(small.size) + ' ✓');
      d.videoFile = small;
    }catch(err){
      d.busy = false;
      if(cbtn){ cbtn.disabled = false; cbtn.textContent = d.editId ? 'احفظ تعديل التمرين الخاص' : 'احفظ التمرين الخاص بيا'; }
      const text = customErrAr(err, 'upload');
      if(cmsg) cmsg.innerHTML = '<div class="errBox">' + esc(text) + '</div>';
      toast(text); return;
    }
    d.busy = false;
  }
  const videoPath = d.videoFile ? REAL.profile.id + '/' + exerciseId + '/video-' + stamp + '.' + fileExt(d.videoFile, 'mp4') : null;
  const thumbPath = d.thumbFile ? REAL.profile.id + '/' + exerciseId + '/thumbnail-' + stamp + '.' + fileExt(d.thumbFile, 'jpg') : null;
  const btn = document.getElementById('ceSaveBtn'), msg = document.getElementById('ceSaveMsg');
  d.busy = true;
  if(btn){ btn.disabled = true; btn.textContent = d.videoFile ? 'جاري رفع الفيديو وحفظ التمرين…' : 'جاري حفظ التمرين الخاص…'; }
  if(msg) msg.innerHTML = '<div class="noteBox">بنحفظ التمرين خاص بيك' + (d.videoFile ? ' وبنرفع الفيديو لتخزين خاص' : '') + '… ما تقفلش الشاشة.</div>';
  const uploaded = []; let metadataSaved = false; let stage = 'save';
  try{
    stage = 'upload';
    if(videoPath){ await uploadCustomObject(videoPath, d.videoFile); uploaded.push(videoPath); }
    if(thumbPath){ await uploadCustomObject(thumbPath, d.thumbFile); uploaded.push(thumbPath); }
    const row = {
      id: exerciseId, coach_id: REAL.profile.id, name, muscle,
      sub_muscle: fieldVal('ceSub') || 'عام', equipment: fieldVal('ceEquip') || null,
      level: fieldVal('ceLevel') || 'متوسط', target: fieldVal('ceTarget') || null,
      instructions, mistakes: fieldVal('ceMistakes') || null,
      breathing_tempo: fieldVal('ceBreath') || null, safety_note: fieldVal('ceSafety') || null,
      easier_alternative: fieldVal('ceEasier') || null, harder_alternative: fieldVal('ceHarder') || null,
      alternatives: {easier: fieldVal('ceEasier') || '', harder: fieldVal('ceHarder') || ''},
      video_path: videoPath || (d.removeVideo ? null : (existing ? existing.videoPath : null)),
      video_mime: d.videoFile ? (d.videoFile.type || null) : (d.removeVideo ? null : (existing ? existing.videoMime : null)),
      video_size_bytes: d.videoFile ? d.videoFile.size : (d.removeVideo ? null : (existing ? existing.videoSize : null)),
      thumbnail_path: thumbPath || (d.removeThumb ? null : (existing ? existing.thumbnailPath : null)),
      visibility: 'private'
    };
    stage = 'save';
    // No .select() returning on insert/update: the SELECT policy is checked
    // against the returned row in the same statement, which is exactly what
    // failed live (42501) when the policy re-queried the table. Write first,
    // then fetch the committed row by id in a separate request.
    if(d.editId){
      const {error} = await REAL.sb.from('custom_exercises').update(row)
        .eq('id', exerciseId).eq('coach_id', REAL.profile.id);
      if(error) throw error;
    }else{
      const {error} = await REAL.sb.from('custom_exercises').insert(row);
      if(error) throw error;
    }
    metadataSaved = true;
    let saved = row;
    try{
      const fetched = await REAL.sb.from('custom_exercises').select('*')
        .eq('id', exerciseId).eq('coach_id', REAL.profile.id).maybeSingle();
      if(!fetched.error && fetched.data) saved = fetched.data;
    }catch(fetchErr){ /* metadata already saved; keep row, reload below */ }
    stage = 'share';
    const selected = [...document.querySelectorAll('.ceShare:checked')].map(x => x.value);
    const del = await REAL.sb.from('custom_exercise_shares').delete()
      .eq('exercise_id', exerciseId).eq('coach_id', REAL.profile.id);
    if(del.error) throw del.error;
    if(selected.length){
      const ins = await REAL.sb.from('custom_exercise_shares').insert(selected.map(tid => ({
        exercise_id: exerciseId, coach_id: REAL.profile.id, trainee_id: tid
      })));
      if(ins.error) throw ins.error;
    }
    const oldPaths = [];
    if(existing && videoPath && existing.videoPath && existing.videoPath !== videoPath) oldPaths.push(existing.videoPath);
    if(existing && d.removeVideo && existing.videoPath) oldPaths.push(existing.videoPath);
    if(existing && thumbPath && existing.thumbnailPath && existing.thumbnailPath !== thumbPath) oldPaths.push(existing.thumbnailPath);
    if(existing && d.removeThumb && existing.thumbnailPath) oldPaths.push(existing.thumbnailPath);
    await removeCustomObjects(oldPaths);
    rememberCustomSection(muscle);
    await loadCustomExercises();
    let savedExercise = exById('custom:' + saved.id);
    if(!savedExercise){
      savedExercise = mapCustomExercise(saved, selected.map(tid => ({exercise_id: exerciseId, trainee_id: tid})));
      S.customExercises = [savedExercise].concat((S.customExercises || []).filter(x => x.id !== savedExercise.id));
    }
    const returnTo = d.returnTo;
    REAL.customDraft = null;
    toast('اتحفظ «' + name + '» كتمرين خاص بيك ✓ مش ظاهر لأي مدرب تاني');
    if(returnTo === 'picker' && savedExercise){
      if(pickReplace != null){
        const it = S.builder.days[S.bDay].items[pickReplace];
        it.exId = savedExercise.id; it.customSnapshot = customSnapshot(savedExercise);
        pickReplace = null; closeSheet(); render();
      }else{
        addExercise(savedExercise.id); closeSheet();
      }
    }else if(returnTo === 'mylib'){
      S.myLibSection = muscle; closeSheet(); go('mylib', 'mylib-top');
      if(savedExercise) openExercise(savedExercise.id);
    }else if(returnTo === 'builder' && savedExercise){
      closeSheet(); render();
    }else{
      render(); openExercise(savedExercise.id);
    }
  }catch(err){
    if(!metadataSaved) await removeCustomObjects(uploaded);
    const text = customErrAr(err, stage);
    if(msg) msg.innerHTML = '<div class="errBox">' + esc(text) + '</div>';
    toast(text);
  }finally{
    d.busy = false;
    if(btn && document.body.contains(btn)){ btn.disabled = false; btn.textContent = d.editId ? 'احفظ تعديل التمرين الخاص' : 'احفظ التمرين الخاص بيا'; }
  }
}
async function deleteCustomExercise(id){
  const e = exById(id);
  if(!e || !e.custom || !e.mine){ toast('تقدر تحذف تمارينك الخاصة بس'); return; }
  if(!(await askConfirm('تحذف «' + e.name + '» من تمارينك الخاصة؟ البرامج اللي اتبعتت قبل كده هتفضل محتفظة بنسخة التمرين، لكن الفيديو الخاص هيتشال.', {confirmLabel:'احذف التمرين', danger:true}))) return;
  const {error} = await REAL.sb.from('custom_exercises').delete()
    .eq('id', e.customId).eq('coach_id', REAL.profile.id);
  if(error){ toast(customErrAr(error, 'delete')); return; }
  await removeCustomObjects([e.videoPath, e.thumbnailPath]);
  S.customExercises = S.customExercises.filter(x => x.id !== id);
  closeSheet(); render(); toast('اتحذف التمرين الخاص من مكتبتك');
}

function openNewCustomSection(){
  if(!REAL.profile || !isCoachLikeProfile(REAL.profile)){ toast('الأقسام الخاصة بيعملها حساب المدرب المعتمد بس'); return; }
  openSheet('<div class="row"><div style="flex:1;min-width:160px"><h2 style="margin:0">اعمل قسم خاص جديد</h2>' +
    '<p class="sub" style="margin:6px 0 0">اسم حر على تخصصك انت، زي كالستنيكس أو يوجا أو تأهيل إصابات. القسم ده في مكتبتك الخاصة بس، وحط تحته تمارينك بفيديوهاتك.</p></div>' +
    '<button class="iconBtn" ' + A('closeSheet') + ' aria-label="إغلاق">✕</button></div>' +
    '<div class="field" style="margin-top:14px"><label class="f" for="newSectionName">اسم القسم *</label>' +
    '<input class="inp" id="newSectionName" placeholder="مثال: كالستنيكس" maxlength="60"></div>' +
    '<div class="row" style="margin-top:14px"><button class="btn pri" style="flex:1;padding:14px" ' + A('saveCustomSection') + '>اعمل القسم وضيف أول تمرين</button>' +
    '<button class="btn ghost" ' + A('closeSheet') + '>إلغاء</button></div>');
  const inp = document.getElementById('newSectionName'); if(inp) inp.focus();
}
function saveCustomSection(){
  const name = fieldVal('newSectionName');
  if(name.length < 2 || name.length > 60){ toast('اكتب اسم القسم (من حرفين لـ60 حرف)'); return; }
  if(MUSCLES.includes(name)){ toast('ده قسم موجود أصلًا في المكتبة العامة — اختاره وانت بتعمل التمرين'); return; }
  rememberCustomSection(name);
  S.myLibSection = name;
  toast('اتعمل قسم «' + name + '» في مكتبتك الخاصة ✓ ضيف أول تمرين تحته');
  openCustomExerciseForm(null, 'mylib', name);
}
async function signedCustomUrl(path){
  if(!path) return null;
  const cached = REAL.customSignedUrls[path];
  if(cached && cached.expiresAt > Date.now() + 60000) return cached.url;
  const {data, error} = await REAL.sb.storage.from(CUSTOM_BUCKET).createSignedUrl(path, 600);
  if(error) throw error;
  REAL.customSignedUrls[path] = {url: data.signedUrl, expiresAt: Date.now() + 3600000};
  return data.signedUrl;
}
async function hydrateCustomVideo(e){
  const box = document.getElementById('customVideoBox');
  if(!box || !e || !e.videoPath) return;
  try{
    const [videoUrl, thumbUrl] = await Promise.all([
      signedCustomUrl(e.videoPath),
      e.thumbnailPath ? signedCustomUrl(e.thumbnailPath).catch(() => null) : Promise.resolve(null)
    ]);
    if(!document.body.contains(box)) return;
    box.innerHTML = '<video class="customVideo" controls playsinline preload="metadata" src="' + esc(videoUrl) + '"' +
      (thumbUrl ? ' poster="' + esc(thumbUrl) + '"' : '') + '></video>' +
      '<p class="small" style="margin-top:8px">فيديو المدرب الخاص — رابط التشغيل مؤقت وخاص بيك.</p>';
  }catch(err){
    if(document.body.contains(box))
      box.innerHTML = '<div class="errBox">الفيديو الخاص ما اشتغلش: ' + esc(customErrAr(err, 'signed-url')) + '</div>';
  }
}
const _openExercise = openExercise;
openExercise = function(id, addToDay){
  _openExercise(id, addToDay);
  const e = exById(id);
  if(e && e.custom && e.videoPath) hydrateCustomVideo(e);
};

/* ---------- actions ---------- */

/* ============================================================================
   Level assessment questionnaire (28-12)
   Trainee answers first-login questions; coach reviews and chooses final
   level. The assistant only proposes from the answers — it never imposes or
   auto-sends a training/nutrition plan.
   ============================================================================ */
REAL.levelByTrainee = {};
REAL.ownLevelAssessment = null;
REAL.levelError = '';
REAL.levelStep = 0;
REAL.levelDraft = null;
REAL.levelEditing = false;
REAL.levelBusy = false;
REAL.levelMsg = '';
REAL.levelFinalDraft = {};
const LEVEL_SECTIONS = [
  {id:'basics', title:'بياناتك وهدفك', desc:'الأساسيات اللي المدرب هيبني عليها السعرات والجدول.', fields:[
    ['goal','هدفك الأساسي','select',['خسارة دهون','بناء عضل','إعادة تكوين','أداء وقوة'],'',0,1],
    ['sex','الجنس','select',['ذكر','أنثى'],'',0,1],
    ['age','السن','number','','بالسنين',0,1,12,90,1],
    ['height','الطول (سم)','number','','مثال: 175',0,1,120,220,1],
    ['weight','الوزن الحالي (كجم)','number','','اوزن الصبح لو تقدر',0,1,35,250,.1],
    ['waist','محيط الوسط (سم) — اختياري','number','','عند السرة، من غير ما تشد بطنك',0,0,40,220,.1],
    ['targetW','الوزن اللي عايز توصله (كجم)','number','','تقريبي، والمدرب هيراجعه معاك',0,0,35,250,.1],
    ['weeks','عايز توصله في كام أسبوع؟','number','','لو مش عارف سيبها فاضية',0,0,2,104,1]
  ]},
  {id:'health', title:'صحتك وإصاباتك', desc:'دي أسئلة فرز أمان، مش تشخيص. لو في مشكلة طبية المدرب هيوجّهك للمختص المناسب.', fields:[
    ['heart','عندك مشكلة قلب أو ألم صدر مع المجهود؟','select',['لا','أيوه','مش عارف'],'',0,1],
    ['bloodPressure','ضغط الدم','select',['طبيعي','عالي','واطي','مش عارف'],'',0,1],
    ['medications','بتاخد أدوية بانتظام؟ اكتبها','textarea','','اكتب «لا يوجد» لو ما بتاخدش',1,1],
    ['injuries','إصابات أو عمليات سابقة؟','textarea','','اكتب مكانها ولسه بتأثر عليك ولا لا، أو «لا يوجد»',1,1],
    ['painNow','في ألم حاليًا؟ فين وشدته كام من 10؟','textarea','','اكتب «لا يوجد» لو تمام. ما تعملش أي اختبار بيوجعك',1,1],
    ['flags','عندك أي حاجة من دول؟','chips',['سكري','مرض كلى','حمل','اضطراب أكل','أدوية مزمنة','ألم/إصابة','لا يوجد'],'اختار كل اللي ينطبق',1,0],
    ['doctorClearance','الدكتور قالك حدود معينة للتمرين أو الأكل؟','textarea','','اكتبها زي ما قالها، أو «لا يوجد»',1,0]
  ]},
  {id:'history', title:'خبرتك وسرعة تقدمك', desc:'سنين التمرين لوحدها مش مستوى؛ الأهم بتتقدم كل قد إيه ولسه بتزيد ولا واقف.', fields:[
    ['trainingYears','بقالك قد إيه بتتمرن مقاومة/حديد؟','select',['لسه ما بدأتش','أقل من 6 شهور','6 شهور لسنة','1–2 سنة','2–4 سنين','أكتر من 4 سنين'],'',0,1],
    ['currentSessions','بتتمرن كام مرة في الأسبوع دلوقتي؟','number','','0 لو واقف حاليًا',0,1,0,7,1],
    ['currentSplit','تقسيمتك الحالية','select',['لسه ما عنديش','فل بودي','أبر / لور','دفع / سحب / رجلين','عضلة كل يوم','تمرين بيت / وزن جسم','أخرى'],'',0,1],
    ['consistency','انتظامك آخر 3 شهور','select',['منتظم جدًا','منتظم أغلب الوقت','متقطع','واقف من فترة'],'',0,1],
    ['progressionRate','بتقدر تزود وزن أو عدات كل قد إيه؟','select',['كل تمرينة تقريبًا','كل أسبوع أو أسبوعين','كل شهر أو أكتر','واقف ومش بتقدم','لسه ما أعرفش'],'دي من أهم علامات المستوى الحقيقي',1,1],
    ['plateau','أطول فترة وقفت فيها من غير تقدم؟','select',['ما وقفتش','أقل من شهر','1–3 شهور','أكتر من 3 شهور','مش عارف'],'',0,1],
    ['technique','ثقتك في تكنيك التمارين الأساسية','select',['لسه بتعلم','متوسطة','كويسة','ممتازة وبصور نفسي وبصحح'],'',0,1],
    ['weakSide','حاسس ناحية أضعف من ناحية؟','select',['لا','يمين أضعف','شمال أضعف','مش عارف'],'في التمارين بدراع أو رجل واحدة',0,1],
    ['canSendVideo','تقدر تبعت فيديو سكوات وضغط للمدرب؟','select',['أيوه','لا','مش دلوقتي'],'بيساعد المدرب يشوف الحركة بدل التخمين',0,0]
  ]},
  {id:'strength', title:'قوتك الحالية', desc:'ما تجربش أقصى وزن لوحدك. اكتب وزن آمن عملت بيه 3–6 عدات قبل كده، أو اختار «ما جربتش».', fields:[
    ['benchStatus','بنش برس بالبار','select',['عندي رقم آمن','ما جربتش / مش عارف'],'',0,1],
    ['benchKg','وزن البنش الآمن (كجم)','number','','البار + الطارات',0,0,0,400,.5],
    ['benchReps','عملت بيه كام عدة؟','number','','يفضل 3–6 عدات',0,0,1,20,1],
    ['squatStatus','سكوات بالبار','select',['عندي رقم آمن','ما جربتش / مش عارف'],'',0,1],
    ['squatKg','وزن السكوات الآمن (كجم)','number','','البار + الطارات',0,0,0,500,.5],
    ['squatReps','عملت بيه كام عدة؟','number','','يفضل 3–6 عدات',0,0,1,20,1],
    ['deadliftStatus','ديدليفت','select',['عندي رقم آمن','ما جربتش / مش عارف'],'',0,1],
    ['deadliftKg','وزن الديدليفت الآمن (كجم)','number','','البار + الطارات',0,0,0,600,.5],
    ['deadliftReps','عملت بيه كام عدة؟','number','','يفضل 3–6 عدات',0,0,1,20,1],
    ['ohpStatus','ضغط كتف واقف بالبار','select',['عندي رقم آمن','ما جربتش / مش عارف'],'',0,1],
    ['ohpKg','وزن ضغط الكتف الآمن (كجم)','number','','البار + الطارات',0,0,0,300,.5],
    ['ohpReps','عملت بيه كام عدة؟','number','','يفضل 3–6 عدات',0,0,1,20,1],
    ['rir','لو وقفت عند 10 عدات وكنت تقدر تعمل 14، فاضل كام عدة؟','select',['4 عدات','10 عدات','14 عدة','مش فاهم لسه'],'ده معنى RIR: العدات اللي كانت لسه فيك',1,1],
    ['spotter','عندك حد يسندك في التمارين التقيلة؟','select',['أيوه','لا','أحيانًا'],'لو لا، ما تجربش أقصى وزن لوحدك',1,1]
  ]},
  {id:'performance', title:'تحملك وحركتك', desc:'اعمل بس اللي تعرفه وبأمان. سيب أي اختبار فاضي لو ما جربتوش أو بيوجعك، والمدرب هيكمله معاك.', fields:[
    ['gripKg','قوة قبضة الإيد (كجم) — لو اتقاست','number','','بجهاز قياس القبضة بس',0,0,0,120,.1],
    ['deadHangSec','تتعلق في العقلة كام ثانية؟','number','','من غير ما تنزل، وبقبضة ثابتة',0,0,0,600,1],
    ['pushups','ضغط متواصل كام عدة؟','number','','بتكنيك نضيف لحد ما تقف',0,0,0,300,1],
    ['pullups','عقلة كاملة كام عدة؟','number','','من تعليق كامل لحد ما دقنك تعدي البار',0,0,0,100,1],
    ['situpsMinute','تمرين بطن في دقيقة كام عدة؟','number','','سيبه فاضي لو ما جربتش',0,0,0,200,1],
    ['plankSec','بلانك كام ثانية؟','number','','لحد ما شكلك يبوظ أو تقف',0,0,0,1800,1],
    ['restingHeartRate','نبض الراحة (نبضة/دقيقة) — لو تعرفه','number','','الصبح قبل ما تقوم من السرير',0,0,30,160,1],
    ['cardioTest','أحسن وصف لجريك/نفسك','select',['ما جربتش','أمشي بسرعة وأتعب','أجري 1 كم بصعوبة','أجري 3 كم متواصل','أجري 5 كم أو أكتر متواصل'],'من غير ما تضغط على نفسك عشان تجاوب',1,1],
    ['ankleMobility','اختبار الكاحل: صوابعك على بعد 10 سم من الحيطة، ركبتك لمست الحيطة وكعبك ثابت؟','select',['أيوه، والكعب ثابت','لا، الكعب بيترفع','ما جربتش','بيوجعني'],'اعمله بهدوء ووقف لو في ألم',1,1],
    ['movementIssues','إيه بيصعب عليك في السكوات أو الضغط؟','textarea','','مثال: كعبي بيترفع، ضهري بيقوس، كتفي بيوجعني — أو «لا يوجد»',1,0]
  ]},
  {id:'lifestyle', title:'وقتك وأكلك', desc:'عشان التقسيمة والأكل يبقوا على قد حياتك وميزانيتك، مش جدول جاهز وخلاص.', fields:[
    ['trainDays','تقدر تتمرن كام يوم في الأسبوع؟','number','','أيام تقدر تلتزم بيها فعلًا',0,1,1,7,1],
    ['preferredDays','أيام مفضلة؟','text','','مثال: سبت، اتنين، أربع',0,0],
    ['sessionMinutes','التمرينة تقدر تبقى كام دقيقة؟','number','','من غير وقت المواصلات',0,1,20,240,5],
    ['equip','هتتمرن فين وبإيه؟','select',['جيم كامل','دمبل في البيت','وزن الجسم'],'',0,1],
    ['job','طبيعة يومك وشغلك','select',['مكتبي','حركة متوسطة','شغل بدني'],'',0,1],
    ['steps','خطواتك اليومية تقريبًا','number','','متوسط اليوم العادي',0,1,0,40000,100],
    ['sleep','بتنام كام ساعة؟','number','','متوسط الليلة',0,1,3,14,.5],
    ['mealsPerDay','تقدر تاكل كام وجبة في اليوم؟','number','','وجبات رئيسية وسناكس',0,1,1,8,1],
    ['budget','ميزانية الأكل','select',['منخفضة','متوسطة','عالية'],'',0,1],
    ['prefs','أكل بتحبه ويسهّل عليك الالتزام','textarea','','مثال: أكل بيتي، فراخ، بطاطس',1,0],
    ['allergies','حساسية أو أكل ممنوع طبيًا','textarea','','اكتب «لا يوجد» لو مفيش',1,1],
    ['dislikes','أكل ما بتحبوش أو صعب عليك','textarea','','عشان ما يتحطش في الجدول',1,0],
    ['notesForCoach','أي حاجة تانية عايز المدرب يعرفها؟','textarea','','ظروفك، هدفك بالتفصيل، أو سؤالك للمدرب',1,0]
  ]}
];
const LEVEL_FIELD_MAP = {};
LEVEL_SECTIONS.forEach(sec => sec.fields.forEach(f => { LEVEL_FIELD_MAP[f[0]] = f; }));
function levelDefaults(){
  return {flags:[], benchStatus:'ما جربتش / مش عارف', squatStatus:'ما جربتش / مش عارف',
    deadliftStatus:'ما جربتش / مش عارف', ohpStatus:'ما جربتش / مش عارف'};
}
function levelNum(v){ const n = Number(v); return isFinite(n) && n > 0 ? n : 0; }
function levelCleanAnswers(src){
  const out = Object.assign(levelDefaults(), (src && typeof src === 'object') ? clone(src) : {});
  if(!Array.isArray(out.flags)) out.flags = [];
  out.flags = out.flags.filter(x => typeof x === 'string').slice(0, 10);
  Object.keys(out).forEach(k => {
    if(typeof out[k] === 'string') out[k] = out[k].slice(0, 1500);
  });
  return out;
}
function levelDraftKey(){ return 'gymk_level_draft_' + (REAL.profile ? REAL.profile.id : ''); }
function levelEnsureDraft(){
  if(REAL.levelDraft) return REAL.levelDraft;
  let local = null;
  try{ local = JSON.parse(localStorage.getItem(levelDraftKey()) || 'null'); }catch(e){}
  const row = REAL.ownLevelAssessment;
  const rowTime = row && row.updated_at ? new Date(row.updated_at).getTime() : 0;
  if(local && local.answers && (!row || (local.savedAt || 0) >= rowTime)){
    REAL.levelDraft = levelCleanAnswers(local.answers);
    REAL.levelStep = Math.min(LEVEL_SECTIONS.length - 1, Math.max(0, Number(local.step) || 0));
  }else{
    REAL.levelDraft = levelCleanAnswers(row ? row.answers : {});
  }
  return REAL.levelDraft;
}
function levelSaveLocal(){
  try{
    localStorage.setItem(levelDraftKey(), JSON.stringify({
      answers: levelCleanAnswers(REAL.levelDraft), step: REAL.levelStep, savedAt: Date.now()
    }));
  }catch(e){}
}
function levelFieldAnswered(a, f){
  const v = a[f[0]];
  if(f[2] === 'chips') return Array.isArray(v) && v.length > 0;
  return v !== undefined && v !== null && String(v).trim() !== '';
}
function levelProgress(a){
  const all = [];
  LEVEL_SECTIONS.forEach(sec => sec.fields.forEach(f => all.push(f)));
  const done = all.filter(f => levelFieldAnswered(a, f)).length;
  return {done, total: all.length, pct: Math.round(done * 100 / all.length)};
}
function levelValidateSection(idx, a){
  const sec = LEVEL_SECTIONS[idx];
  for(const f of sec.fields){
    if(f[6] && !levelFieldAnswered(a, f)) return 'كمّل خانة «' + f[1] + '» قبل ما تكمل.';
    if(f[2] === 'number' && levelFieldAnswered(a, f)){
      const n = Number(a[f[0]]);
      if(!isFinite(n) || (f[7] !== undefined && n < f[7]) || (f[8] !== undefined && n > f[8]))
        return 'راجع خانة «' + f[1] + '» — الرقم بره النطاق المعقول.';
    }
  }
  if(sec.id === 'strength'){
    const lifts = [['bench','البنش'],['squat','السكوات'],['deadlift','الديدليفت'],['ohp','ضغط الكتف']];
    for(const [key,label] of lifts){
      if(a[key + 'Status'] === 'عندي رقم آمن' && (!levelNum(a[key + 'Kg']) || !levelNum(a[key + 'Reps'])))
        return 'اكتب وزن وعدات ' + label + '، أو اختار «ما جربتش / مش عارف».';
    }
  }
  return '';
}
function levelValidateAll(a){
  for(let i = 0; i < LEVEL_SECTIONS.length; i++){
    const err = levelValidateSection(i, a);
    if(err) return {error: err, step: i};
  }
  return {error:'', step:0};
}
function levelEst1rm(kg, reps){
  kg = levelNum(kg); reps = levelNum(reps);
  if(!kg || !reps) return 0;
  if(reps === 1) return kg;
  return kg * (1 + reps / 30);
}
function levelScoreFromRatio(ratio, cuts){
  if(!ratio) return null;
  if(ratio < cuts[0]) return 1;
  if(ratio < cuts[1]) return 2;
  return 3;
}
function levelName(score){ return score < 1.5 ? 'مبتدئ' : score < 2.5 ? 'متوسط' : 'متقدم'; }
function levelSuggestion(raw){
  const a = levelCleanAnswers(raw);
  const domains = [], reasons = [], gaps = [], warnings = [];
  const addDomain = (name, score, weight, reason) => {
    if(score === null || score === undefined || !isFinite(score)) return;
    domains.push({name, score: Math.round(score * 100) / 100, level: levelName(score), weight});
    if(reason) reasons.push(reason);
  };
  const progMap = {'كل تمرينة تقريبًا':1,'كل أسبوع أو أسبوعين':2,'كل شهر أو أكتر':3,
    'واقف ومش بتقدم':1,'لسه ما أعرفش':null};
  addDomain('سرعة التقدم', progMap[a.progressionRate], 3,
    a.progressionRate ? 'سرعة تقدمه: ' + a.progressionRate + '.' : '');
  if(a.progressionRate === 'واقف ومش بتقدم')
    warnings.push('التقدم واقف؛ ده ممكن يكون مستوى متقدم محتاج تخطيط أطول، أو برنامج/استشفاء مش مناسب — المدرب يراجع آخر أسابيع قبل الحكم.');
  if(a.progressionRate === 'لسه ما أعرفش') gaps.push('سرعة التقدم لسه مش معروفة؛ هتتضح بعد 3–4 أسابيع متابعة.');
  const yearsScore = {'لسه ما بدأتش':1,'أقل من 6 شهور':1,'6 شهور لسنة':1.3,'1–2 سنة':1.7,'2–4 سنين':2.2,'أكتر من 4 سنين':2.6}[a.trainingYears];
  addDomain('سنين وانتظام التمرين', yearsScore, 1,
    a.trainingYears ? 'خبرته المعلنة: ' + a.trainingYears + '، والانتظام: ' + (a.consistency || 'غير مذكور') + '.' : '');
  const bw = levelNum(a.weight), female = a.sex === 'أنثى';
  const liftDefs = [
    ['bench','بنش برس',[.75,1.5]], ['squat','سكوات',[1,1.75]],
    ['deadlift','ديدليفت',[1.25,2]], ['ohp','ضغط كتف',[.55,.9]]
  ];
  const liftScores = [], liftDetails = [];
  liftDefs.forEach(([key,label,cuts]) => {
    if(a[key + 'Status'] !== 'عندي رقم آمن'){ gaps.push('رقم ' + label + ' الآمن مش معروف.'); return; }
    const est = levelEst1rm(a[key + 'Kg'], a[key + 'Reps']);
    const ratio = bw ? est / bw : 0;
    const adjusted = female ? ratio / .65 : ratio;
    const score = levelScoreFromRatio(adjusted, cuts);
    if(score) liftScores.push(score);
    liftDetails.push({key,label,kg:levelNum(a[key+'Kg']),reps:levelNum(a[key+'Reps']),
      estimated1rm:Math.round(est*10)/10,ratio:Math.round(ratio*100)/100,level:score?levelName(score):'غير معروف'});
  });
  if(liftScores.length){
    addDomain('القوة النسبية لوزن الجسم', liftScores.reduce((x,y)=>x+y,0)/liftScores.length, 3,
      'القوة النسبية من ' + liftScores.length + ' تمرين أساسي، بأرقام آمنة 3–6 عدات مش أقصى وزن مفاجئ.');
  }
  const endurance = [];
  const push = levelNum(a.pushups), pull = levelNum(a.pullups), hang = levelNum(a.deadHangSec);
  const sit = levelNum(a.situpsMinute), plank = levelNum(a.plankSec), grip = levelNum(a.gripKg);
  if(push) endurance.push(push <= 16 ? 1 : push <= 28 ? 2 : 3);
  else gaps.push('اختبار الضغط مش متسجل.');
  if(pull || String(a.pullups) === '0') endurance.push(pull <= 4 ? 1 : pull <= 8 ? 2 : 3);
  else gaps.push('اختبار العقلة مش متسجل.');
  if(hang) endurance.push(hang < 45 ? 1 : hang < 90 ? 2 : 3);
  else gaps.push('اختبار التعلق مش متسجل.');
  if(sit) endurance.push(sit < 25 ? 1 : sit < 40 ? 2 : 3);
  if(plank) endurance.push(plank < 60 ? 1 : plank < 120 ? 2 : 3);
  if(grip) endurance.push(grip < 27 ? 1 : grip < 45 ? 2 : 3);
  const cardioScore = {'ما جربتش':null,'أمشي بسرعة وأتعب':1,'أجري 1 كم بصعوبة':1.5,
    'أجري 3 كم متواصل':2.3,'أجري 5 كم أو أكتر متواصل':3}[a.cardioTest];
  if(cardioScore) endurance.push(cardioScore);
  if(endurance.length) addDomain('التحمل والقبضة والقلب', endurance.reduce((x,y)=>x+y,0)/endurance.length, 1.5,
    'التحمل اتقاس من الاختبارات اللي جاوب عليها بس، واللي سابه فاضي ما اتحسبش ضده.');
  const moveScores = [];
  if(a.technique) moveScores.push({'لسه بتعلم':1,'متوسطة':1.7,'كويسة':2.4,'ممتازة وبصور نفسي وبصحح':3}[a.technique] || 1.5);
  if(a.rir) moveScores.push(a.rir === '4 عدات' ? 2.5 : 1.2);
  if(a.ankleMobility === 'أيوه، والكعب ثابت') moveScores.push(2.5);
  if(a.ankleMobility === 'لا، الكعب بيترفع') moveScores.push(1.2);
  if(moveScores.length) addDomain('التكنيك والحركة وفهم الجهد', moveScores.reduce((x,y)=>x+y,0)/moveScores.length, 1.5,
    a.rir === '4 عدات' ? 'فاهم RIR: لو وقف عند 10 وكان يقدر يعمل 14، فاضل 4 عدات.' : 'لسه محتاج يتعلم RIR عمليًا مع المدرب.');
  if(a.ankleMobility === 'لا، الكعب بيترفع') warnings.push('الكعب بيترفع في اختبار الكاحل؛ راجع مرونة الكاحل وشكل السكوات قبل تحميل تقيل.');
  if(a.ankleMobility === 'بيوجعني') warnings.push('اختبار الكاحل بيوجعه؛ وقف الاختبار وراجع الألم قبل السكوات التقيل.');
  if(a.weakSide && a.weakSide !== 'لا' && a.weakSide !== 'مش عارف')
    warnings.push('في ناحية أضعف (' + a.weakSide + ')؛ ضيف شغل أحادي وراقب الفرق.');
  const waist = levelNum(a.waist), height = levelNum(a.height);
  if(waist && height && waist > height / 2)
    warnings.push('محيط الوسط أكبر من نص الطول؛ علامة تستاهل متابعة صحية وقياس دوري، مش تشخيص لوحدها.');
  if(a.heart === 'أيوه' || a.bloodPressure === 'عالي')
    warnings.push('في علامة قلب/ضغط؛ خليك محافظ ووجهه لمختص قبل الشدة العالية أو اختبارات أقصى مجهود.');
  if(a.painNow && !/لا يوجد|تمام|مفيش/.test(a.painNow))
    warnings.push('في ألم حالي مذكور؛ ما تبنيش تمرين فوق الألم وراجع الحركة والمدى الآمن.');
  if((a.flags || []).some(f => f !== 'لا يوجد'))
    warnings.push('في علامات طبية/إصابة مختارة؛ المساعد ما بيشخصش ولا بيوصف علاج، والمدرب يراجع ويحول للمختص عند الحاجة.');
  if(a.spotter === 'لا') warnings.push('ما عندوش حد يسنده؛ ما تطلبش أقصى وزن لوحده، واستخدم أرقام آمنة وRIR.');
  const totalWeight = domains.reduce((s,d)=>s+d.weight,0);
  const score = totalWeight ? domains.reduce((s,d)=>s+d.score*d.weight,0)/totalWeight : 1;
  const answeredTests = liftScores.length + endurance.length + moveScores.length;
  let confidence = 35 + Math.min(30, domains.length * 7) + Math.min(25, answeredTests * 3);
  if(a.progressionRate === 'لسه ما أعرفش') confidence -= 12;
  if(!liftScores.length) confidence -= 15;
  confidence = Math.max(20, Math.min(92, Math.round(confidence)));
  const suggested = levelName(score);
  reasons.push('المستوى المقترح «' + suggested + '» من متوسط مجالات مختلفة، مش من سنين التمرين لوحدها.');
  reasons.push('الحكم الأدق بيبان بعد 3–4 أسابيع متابعة للأوزان والعدات والاستشفاء.');
  return {level:suggested, score:Math.round(score*100)/100, confidence, domains,
    reasons:reasons.slice(0,8), gaps:[...new Set(gaps)].slice(0,10),
    warnings:[...new Set(warnings)].slice(0,10), lifts:liftDetails,
    progress:levelProgress(a), generatedAt:new Date().toISOString()};
}
function levelApplyToTrainee(t, row){
  if(!t || !row) return t;
  const a = levelCleanAnswers(row.answers || {});
  const suggestion = levelSuggestion(a);
  t.levelAssessment = row;
  t.levelSuggestion = suggestion;
  t.level = row.final_level || row.suggested_level || suggestion.level;
  if(a.goal) t.goal = a.goal;
  if(levelNum(a.trainDays)){
    t.days = Math.min(7, Math.max(1, Math.round(levelNum(a.trainDays))));
    const patterns = {1:[0],2:[0,3],3:[0,2,4],4:[0,1,3,4],5:[0,1,2,3,4],6:[0,1,2,3,4,5],7:[0,1,2,3,4,5,6]};
    t.trainDays = patterns[t.days] || [0,2,4];
  }
  const flags = (a.flags || []).filter(f => f !== 'لا يوجد');
  const medParts = [];
  if(a.heart === 'أيوه') medParts.push('مشكلة قلب/ألم صدر مع المجهود');
  if(a.bloodPressure && a.bloodPressure !== 'طبيعي') medParts.push('ضغط الدم: ' + a.bloodPressure);
  if(a.medications && !/لا يوجد|مفيش/.test(a.medications)) medParts.push('أدوية: ' + a.medications);
  if(a.injuries && !/لا يوجد|مفيش/.test(a.injuries)) medParts.push('إصابات: ' + a.injuries);
  if(a.painNow && !/لا يوجد|مفيش|تمام/.test(a.painNow)) medParts.push('ألم حالي: ' + a.painNow);
  if(a.doctorClearance && !/لا يوجد|مفيش/.test(a.doctorClearance)) medParts.push('حدود الدكتور: ' + a.doctorClearance);
  if(a.movementIssues && !/لا يوجد|مفيش/.test(a.movementIssues)) medParts.push('حركة: ' + a.movementIssues);
  t.ai = Object.assign({}, t.ai || {}, {
    sex:a.sex || (t.ai && t.ai.sex) || 'ذكر', age:levelNum(a.age) || (t.ai && t.ai.age) || 28,
    height:levelNum(a.height) || (t.ai && t.ai.height) || 175,
    weight:levelNum(a.weight) || (t.ai && t.ai.weight) || 80,
    waist:levelNum(a.waist) || '', goal:a.goal || (t.ai && t.ai.goal) || 'بناء عضل',
    targetW:levelNum(a.targetW) || levelNum(a.weight) || (t.ai && t.ai.targetW) || 80,
    weeks:levelNum(a.weeks) || (t.ai && t.ai.weeks) || 12,
    job:a.job || (t.ai && t.ai.job) || 'مكتبي', steps:levelNum(a.steps) || (t.ai && t.ai.steps) || 6000,
    trainDays:t.days || levelNum(a.trainDays) || 3, exp:t.level,
    equip:a.equip || (t.ai && t.ai.equip) || 'جيم كامل',
    sleep:levelNum(a.sleep) || (t.ai && t.ai.sleep) || 7,
    prefs:[a.prefs, a.mealsPerDay ? 'يقدر على ' + a.mealsPerDay + ' وجبات/يوم' : ''].filter(Boolean).join(' — '),
    budget:a.budget || (t.ai && t.ai.budget) || 'متوسطة',
    allergies:a.allergies || 'لا يوجد', dislikes:a.dislikes || '',
    flags, medNotes:medParts.join(' • ')
  });
  if(row.status === 'submitted') t.constraint = 'إجابات تحديد المستوى وصلت — مستني مراجعة المدرب';
  else if(row.status === 'reviewed') t.constraint = 'المستوى النهائي من المدرب: ' + (row.final_level || t.level);
  else if(row.status === 'draft') t.constraint = 'بدأ أسئلة تحديد المستوى ولسه ما بعتهاش';
  return t;
}
async function levelLoadForCoach(ids){
  REAL.levelByTrainee = {}; REAL.levelError = '';
  if(!ids || !ids.length) return;
  try{
    const res = await REAL.sb.from('trainee_level_assessments').select('*').in('trainee_id', ids);
    if(res.error) throw res.error;
    (res.data || []).forEach(row => { REAL.levelByTrainee[row.trainee_id] = row; });
  }catch(err){ REAL.levelError = errAr(err); }
}
async function levelLoadOwn(){
  REAL.ownLevelAssessment = null; REAL.levelError = '';
  try{
    const res = await REAL.sb.from('trainee_level_assessments').select('*')
      .eq('trainee_id', REAL.profile.id).maybeSingle();
    if(res.error) throw res.error;
    REAL.ownLevelAssessment = res.data || null;
    if(res.data) REAL.levelByTrainee[res.data.trainee_id] = res.data;
  }catch(err){ REAL.levelError = errAr(err); }
}
function levelFieldHtml(f, a){
  const key=f[0], label=f[1], type=f[2], opts=f[3], hint=f[4], wide=f[5] === 1 || f[5] === true;
  const required=f[6] === 1 || f[6] === true;
  const val=a[key] === undefined || a[key] === null ? '' : a[key];
  let control='';
  if(type === 'select'){
    control='<select class="inp" '+ACh('levelInput',key)+' aria-label="'+esc(label)+'">'+
      '<option value="">اختر…</option>'+opts.map(o=>'<option value="'+esc(o)+'"'+(val===o?' selected':'')+'>'+esc(o)+'</option>').join('')+'</select>';
  }else if(type === 'chips'){
    const chosen=Array.isArray(val)?val:[];
    control='<div class="levelChoiceRow">'+opts.map(o=>'<button type="button" class="chip'+(chosen.includes(o)?' on':'')+
      '" '+A('levelFlag',o)+' aria-pressed="'+chosen.includes(o)+'">'+esc(o)+'</button>').join('')+'</div>';
  }else if(type === 'textarea'){
    control='<textarea class="inp" rows="3" '+AIn('levelInput',key)+' aria-label="'+esc(label)+'">'+esc(val)+'</textarea>';
  }else{
    const attrs=type==='number'?' inputmode="decimal" step="'+(f[9]||'any')+'"':'';
    control='<input class="inp" type="'+type+'"'+attrs+' value="'+esc(val)+'" '+AIn('levelInput',key)+' aria-label="'+esc(label)+'">';
  }
  return '<div class="field'+(wide?' wide':'')+'"><label class="f">'+esc(label)+(required?' *':'')+'</label>'+control+
    (hint?'<span class="levelHint">'+esc(hint)+'</span>':'')+'</div>';
}
function levelQuestionnaireHtml(t){
  const a=levelEnsureDraft(), sec=LEVEL_SECTIONS[REAL.levelStep], prog=levelProgress(a);
  const row=REAL.ownLevelAssessment;
  return '<section class="card hero"><span class="tag y">قبل البرنامج</span>'+
    '<h1 style="margin-top:10px">أسئلة تحديد مستواك الحقيقي</h1>'+
    '<p class="sub">جاوب على قد ما تعرف وبأمان. إجاباتك هتروح لمدربك بس، وهو اللي هيحدد مستواك النهائي ويعملك جدول تمرين وأكل على مقاسك. المساعد بيقترح، والمدرب يقرر.</p>'+
    '<div class="levelProgress" aria-label="تقدم الاستبيان"><i style="width:'+prog.pct+'%"></i></div>'+
    '<p class="small">خلصت '+prog.done+' من '+prog.total+' سؤال ('+prog.pct+'٪) • المسودة بتتحفظ على موبايلك وانت بتكتب.</p>'+
    (row&&row.status==='draft'?'<div class="okBox" style="margin-top:10px">عندك مسودة محفوظة عند المدرب من قبل، كمّل من مكان ما وقفت.</div>':'')+
    (REAL.levelError?'<div class="errBox" style="margin-top:10px">مشكلة في تحميل/حفظ الأسئلة: '+esc(REAL.levelError)+' — إجاباتك لسه محفوظة على الموبايل.</div>':'')+
    (REAL.levelMsg?'<div class="okBox" style="margin-top:10px">'+esc(REAL.levelMsg)+'</div>':'')+
    '</section>'+
    '<nav class="levelSteps" aria-label="خطوات الاستبيان">'+LEVEL_SECTIONS.map((s,i)=>
      '<button type="button" class="levelStepBtn'+(i===REAL.levelStep?' on':'')+(!levelValidateSection(i,a)?' done':'')+
      '" '+A('levelGoStep',i)+'>'+(i+1)+'. '+esc(s.title)+'</button>').join('')+'</nav>'+
    '<section class="card"><h2>'+esc(sec.title)+'</h2><p class="sub" style="margin-bottom:14px">'+esc(sec.desc)+'</p>'+
    '<div class="levelGrid">'+sec.fields.map(f=>levelFieldHtml(f,a)).join('')+'</div>'+
    '<div class="noteBox" style="margin-top:14px">ما تجربش أقصى وزن أو اختبار بيوجعك عشان تجاوب. «ما جربتش» إجابة محترمة، والمدرب هيختبرك بأمان بعدين.</div>'+
    '<div class="levelSticky"><div class="row">'+
      (REAL.levelStep>0?'<button class="btn" '+A('levelPrev')+'>→ اللي قبلها</button>':'')+
      '<button class="btn" '+(REAL.levelBusy?'disabled ':'')+A('levelSaveDraft')+'>احفظ مسودة عند المدرب</button>'+
      (REAL.levelStep<LEVEL_SECTIONS.length-1
        ?'<button class="btn pri" '+(REAL.levelBusy?'disabled ':'')+A('levelNext')+'>التالي ←</button>'
        :'<button class="btn gold" '+(REAL.levelBusy?'disabled ':'')+A('levelSubmit')+'>'+(REAL.levelBusy?'جاري الإرسال…':'ابعت إجاباتي للمدرب ✓')+'</button>')+
    '</div></div>'+
    '<div class="row" style="margin-top:12px">'+
      (waNum(coachWa())?waBtn(coachWa(),'أهلًا يا '+S.coachProfile.name+'، أنا '+String(t.name||'المتدرب').split(' ')[0]+'. أنا بجاوب أسئلة تحديد المستوى دلوقتي.','كلّم مدربك واتساب','sm'):'')+
      '<button class="btn ghost sm" '+A('realLogout')+'>تسجيل خروج</button></div></section>';
}
function levelStatusCardHtml(t){
  const row=t.levelAssessment || REAL.ownLevelAssessment;
  if(!row) return '';
  const sug=t.levelSuggestion || levelSuggestion(row.answers || {});
  if(row.status==='submitted'){
    return '<section class="card" style="border-color:rgba(251,191,36,.55)"><span class="tag y">وصلت للمدرب ✓</span>'+
      '<h2 style="margin-top:10px">إجابات تحديد المستوى وصلت لمدربك</h2>'+
      '<p class="sub">المساعد اقترح مبدئيًا: <b style="color:#fff">'+esc(row.suggested_level||sug.level)+'</b> بثقة '+sug.confidence+'٪، بس المستوى النهائي والجدول قرار مدربك بعد ما يراجع إجاباتك. لو افتكرت معلومة مهمة عدّل وابعت تاني.</p>'+
      '<div class="row" style="margin-top:12px"><button class="btn" '+A('levelEdit')+'>عدّل إجاباتي</button>'+
      (waNum(coachWa())?waBtn(coachWa(),'أهلًا يا '+S.coachProfile.name+'، أنا '+String(t.name||'المتدرب').split(' ')[0]+'. بعت إجابات تحديد المستوى في التطبيق ✓','قول لمدربك واتساب','sm'):'')+'</div></section>';
  }
  if(row.status==='reviewed'){
    return '<section class="card" style="border-color:rgba(52,211,153,.55)"><span class="tag g">المدرب راجع إجاباتك ✓</span>'+
      '<h2 style="margin-top:10px">مستواك النهائي عند مدربك: '+esc(row.final_level||t.level)+'</h2>'+
      (row.coach_note?'<div class="okBox">'+esc(row.coach_note)+'</div>':'<p class="sub">المدرب هيبني جدولك على المستوى ده وإجاباتك، ويراجعه معاك بعد أول أسابيع.</p>')+
      '<div class="row" style="margin-top:12px"><button class="btn" '+A('levelEdit')+'>حدّث إجاباتي</button></div></section>';
  }
  return '';
}
function levelAnswerValue(a,f){
  const v=a[f[0]];
  if(f[2]==='chips') return Array.isArray(v)&&v.length?v.join('، '):'—';
  if(v===undefined||v===null||String(v).trim()==='') return 'ما جاوبش / ما جربش';
  return String(v);
}
function levelCoachCardHtml(t){
  const row=t.levelAssessment || REAL.levelByTrainee[t.id];
  if(!row){
    return '<section class="card" style="margin-top:14px"><h2>أسئلة تحديد المستوى</h2>'+
      '<p class="sub">المتدرب لسه ما بعتش إجاباته. أول ما يدخل حسابه هيلاقي الأسئلة في وشه قبل البرنامج، وإجاباته هتوصلك هنا انت بس.</p>'+
      (REAL.levelError?'<div class="errBox" style="margin-top:10px">'+esc(REAL.levelError)+'</div>':'')+'</section>';
  }
  const a=levelCleanAnswers(row.answers||{}), sug=levelSuggestion(a);
  const finalDraft=REAL.levelFinalDraft[t.id] || {};
  const finalLevel=finalDraft.level || row.final_level || row.suggested_level || sug.level;
  const coachNote=finalDraft.note !== undefined ? finalDraft.note : (row.coach_note || '');
  const statusTag=row.status==='submitted'?'<span class="tag y">إجابات تحديد المستوى وصلت — مستنية مراجعتك</span>'
    :row.status==='reviewed'?'<span class="tag g">راجعتها وحددت المستوى ✓</span>'
    :'<span class="tag c">مسودة — لسه ما بعتهاش نهائي</span>';
  return '<section class="card" id="td-level" style="margin-top:14px;border-color:rgba(251,191,36,.45)">'+statusTag+
    '<h2 style="margin-top:10px">إجابات تحديد مستوى '+esc(t.name)+'</h2>'+
    '<p class="sub">المساعد بيقترح <b style="color:#fff">'+esc(sug.level)+'</b> (درجة '+sug.score+' من 3، ثقة '+sug.confidence+'٪). انت اللي تختار المستوى النهائي، وبعدها المساعد هيستخدم إجاباته ومستواك في السعرات والماكروز والوجبات والتقسيمة — من غير إرسال تلقائي.</p>'+
    '<div class="grid two" style="margin-top:12px"><div class="levelAnswer"><span>مجالات المستوى</span><b>'+
      sug.domains.map(d=>esc(d.name)+': '+esc(d.level)+' ('+d.score+')').join('<br>')+'</b></div>'+
    '<div class="levelAnswer"><span>ليه الاقتراح ده؟</span><b>'+sug.reasons.map(esc).join('<br>')+'</b></div></div>'+
    (sug.lifts.length?'<h3 style="margin-top:14px">القوة النسبية التقديرية</h3><div class="levelAnswerGrid">'+
      sug.lifts.map(l=>'<div class="levelAnswer"><span>'+esc(l.label)+'</span><b>'+l.kg+' كجم × '+l.reps+' عدات<br>أقصى تقديري '+l.estimated1rm+' كجم = '+l.ratio+'× وزن جسمه • '+esc(l.level)+'</b></div>').join('')+'</div>':'')+
    (sug.warnings.length?'<div class="noteBox" style="margin-top:12px"><b>تحذيرات تراجعها:</b><br>'+sug.warnings.map(esc).join('<br>')+'</div>':'')+
    (sug.gaps.length?'<div class="okBox" style="margin-top:12px"><b>نواقص لسه محتاجة اختبار/متابعة:</b><br>'+sug.gaps.map(esc).join('<br>')+'</div>':'')+
    LEVEL_SECTIONS.map(sec=>'<h3 style="margin-top:16px">'+esc(sec.title)+'</h3><div class="levelAnswerGrid">'+
      sec.fields.map(f=>'<div class="levelAnswer"><span>'+esc(f[1])+'</span><b>'+esc(levelAnswerValue(a,f))+'</b></div>').join('')+'</div>').join('')+
    '<div class="levelGrid" style="margin-top:16px"><div class="field"><label class="f">المستوى النهائي — قرارك انت</label>'+
      '<select class="inp" '+ACh('levelFinalInput',t.id)+' aria-label="المستوى النهائي">'+
      ['مبتدئ','متوسط','متقدم'].map(l=>'<option value="'+l+'"'+(finalLevel===l?' selected':'')+'>'+l+'</option>').join('')+'</select>'+
      '<span class="levelHint">المقترح من المساعد: '+esc(sug.level)+' — تقدر تغيّره.</span></div>'+
      '<div class="field"><label class="f">ملحوظة للمتدرب (اختياري)</label>'+
      '<input class="inp" value="'+esc(coachNote)+'" '+AIn('levelCoachNote',t.id)+' placeholder="مثال: هنبدأ محافظ ونراجع بعد 3 أسابيع"></div></div>'+
    '<div class="row" style="margin-top:12px"><button class="btn pri" '+(REAL.levelBusy?'disabled ':'')+A('levelSaveFinal',t.id)+'>اعتمد المستوى النهائي</button>'+
    '<button class="btn gold" '+A('aiFor',t.id)+'>افتح المساعد بالإجابات دي</button></div>'+
    '<p class="small" style="margin-top:10px">آخر تحديث: '+esc(row.updated_at?new Date(row.updated_at).toLocaleString('ar-EG'):'—')+
    (row.submitted_at?' • اتبعتت: '+esc(new Date(row.submitted_at).toLocaleString('ar-EG')):'')+'</p></section>';
}
function levelAiSummaryHtml(t){
  const row=t && (t.levelAssessment || REAL.levelByTrainee[t.id]);
  if(!row || row.status==='draft') return '';
  const sug=t.levelSuggestion || levelSuggestion(row.answers||{});
  const final=row.final_level || '';
  return '<section class="card" style="margin-bottom:14px;border-color:rgba(34,211,238,.45)"><span class="tag c">من إجابات تحديد المستوى</span>'+
    '<h2 style="margin-top:10px">المساعد شغال بإجابات '+esc(t.name)+'</h2>'+
    '<p class="sub">المستوى '+(final?'النهائي منك: <b style="color:#fff">'+esc(final)+'</b>':'المقترح لسه: <b style="color:#fff">'+esc(sug.level)+'</b> — اعتمده أو غيّره من ملف المتدرب')+
    ' • ثقة الاقتراح '+sug.confidence+'٪. السعرات والماكروز والوجبات والتقسيمة تحت مبنية على هدفه وسنه وطوله ووزنه وأيامه وأدواته ونشاطه ونومه وأكله وحساسيته وميزانيته وإصاباته. راجع وعدّل قبل ما تعتمد أو تبعت أي حاجة.</p>'+
    (sug.warnings.length?'<div class="noteBox" style="margin-top:10px"><b>تحذيرات:</b><br>'+sug.warnings.map(esc).join('<br>')+'</div>':'')+
    (sug.gaps.length?'<p class="small" style="margin-top:10px">نواقص: '+sug.gaps.map(esc).join(' • ')+'</p>':'')+'</section>';
}
async function levelSaveBackend(status){
  const a=levelCleanAnswers(levelEnsureDraft());
  const sug=levelSuggestion(a);
  const {data,error}=await REAL.sb.rpc('save_my_level_assessment',{
    p_answers:a,p_status:status,p_suggested_level:sug.level,p_suggestion:sug
  });
  if(error) throw error;
  const row=Array.isArray(data)?data[0]:data;
  if(row){ REAL.ownLevelAssessment=row; REAL.levelByTrainee[row.trainee_id]=row; }
  return row;
}
const levelActions={
  levelInput(el,key){
    const a=levelEnsureDraft(); a[key]=el.value; REAL.levelMsg=''; levelSaveLocal();
  },
  levelFlag(el,v){
    const a=levelEnsureDraft();
    a.flags=Array.isArray(a.flags)?a.flags:[];
    if(v==='لا يوجد') a.flags=a.flags.includes(v)?[]:[v];
    else{
      a.flags=a.flags.filter(x=>x!=='لا يوجد');
      a.flags=a.flags.includes(v)?a.flags.filter(x=>x!==v):a.flags.concat(v);
    }
    levelSaveLocal(); render();
  },
  levelGoStep(el,step){
    const target=Number(step)||0, a=levelEnsureDraft();
    if(target>REAL.levelStep){
      const err=levelValidateSection(REAL.levelStep,a);
      if(err){ toast(err); return; }
    }
    REAL.levelStep=target; levelSaveLocal(); render(); window.scrollTo(0,0);
  },
  levelPrev(){ REAL.levelStep=Math.max(0,REAL.levelStep-1); levelSaveLocal(); render(); window.scrollTo(0,0); },
  async levelNext(){
    const a=levelEnsureDraft(), err=levelValidateSection(REAL.levelStep,a);
    if(err){ toast(err); return; }
    REAL.levelBusy=true; REAL.levelMsg=''; render();
    try{
      await levelSaveBackend('draft');
      REAL.levelStep=Math.min(LEVEL_SECTIONS.length-1,REAL.levelStep+1);
      REAL.levelMsg='اتحفظت مسودتك عند المدرب ✓ كمّل براحتك.';
      levelSaveLocal();
    }catch(e){ REAL.levelError=errAr(e); toast('المسودة محفوظة على موبايلك، بس ما وصلتش للمدرب — اتأكد من النت وحاول تاني.'); }
    REAL.levelBusy=false; render(); window.scrollTo(0,0);
  },
  async levelSaveDraft(){
    levelSaveLocal(); REAL.levelBusy=true; REAL.levelMsg=''; render();
    try{ await levelSaveBackend('draft'); REAL.levelMsg='اتحفظت المسودة عند المدرب ✓ تقدر تخرج وترجع تكمل.'; }
    catch(e){ REAL.levelError=errAr(e); toast('المسودة محفوظة على موبايلك، بس ما وصلتش للمدرب — اتأكد من النت وحاول تاني.'); }
    REAL.levelBusy=false; render();
  },
  async levelSubmit(){
    const a=levelEnsureDraft(), check=levelValidateAll(a);
    if(check.error){ REAL.levelStep=check.step; levelSaveLocal(); render(); toast(check.error); window.scrollTo(0,0); return; }
    REAL.levelBusy=true; REAL.levelMsg=''; render();
    try{
      const row=await levelSaveBackend('submitted');
      REAL.levelEditing=false; REAL.levelMsg='';
      try{ localStorage.removeItem(levelDraftKey()); }catch(e){}
      REAL.levelDraft=levelCleanAnswers(row?row.answers:a);
      const self=trainees.find(x=>x.id===REAL.profile.id);
      if(self&&row) levelApplyToTrainee(self,row);
      toast('وصلت إجاباتك لمدربك ✓ هو اللي هيحدد مستواك النهائي ويعمل جدولك.');
    }catch(e){
      REAL.levelError=errAr(e); levelSaveLocal();
      toast('إجاباتك محفوظة على موبايلك، بس الإرسال ما كملش — اتأكد من النت ودوس إرسال تاني.');
    }
    REAL.levelBusy=false; render(); window.scrollTo(0,0);
  },
  levelEdit(){
    const row=REAL.ownLevelAssessment;
    REAL.levelDraft=levelCleanAnswers(row?row.answers:levelEnsureDraft());
    REAL.levelStep=0; REAL.levelEditing=true; REAL.levelMsg='عدّل اللي عايزه وابعت تاني، والمدرب هيراجع التحديث.';
    levelSaveLocal(); render(); window.scrollTo(0,0);
  },
  levelFinalInput(el,id){
    REAL.levelFinalDraft[id]=Object.assign({},REAL.levelFinalDraft[id],{level:el.value});
  },
  levelCoachNote(el,id){
    REAL.levelFinalDraft[id]=Object.assign({},REAL.levelFinalDraft[id],{note:el.value});
  },
  async levelSaveFinal(el,id){
    const t=trainees.find(x=>x.id===id);
    const row=t&&(t.levelAssessment||REAL.levelByTrainee[id]);
    if(!t||!row){ toast('إجابات المتدرب لسه ما وصلتش.'); return; }
    const draft=REAL.levelFinalDraft[id]||{};
    const level=draft.level||row.final_level||row.suggested_level||levelSuggestion(row.answers||{}).level;
    const note=draft.note!==undefined?draft.note:(row.coach_note||'');
    REAL.levelBusy=true; render();
    try{
      const {data,error}=await REAL.sb.rpc('set_trainee_final_level',{
        p_trainee_id:id,p_final_level:level,p_coach_note:note
      });
      if(error) throw error;
      const saved=Array.isArray(data)?data[0]:data;
      if(saved){ REAL.levelByTrainee[id]=saved; levelApplyToTrainee(t,saved); }
      toast('اعتمدت مستوى '+t.name+' النهائي: '+level+' ✓ المساعد هيستخدمه في اقتراحاته.');
    }catch(e){ toast(errAr(e)); }
    REAL.levelBusy=false; render();
  }
};
const baseLevelTrainee=vTrainee;
vTrainee=function(){
  const t=trainees.find(x=>x.id===S.selTrainee)||trainees[0];
  const own=S.mode==='trainee'&&REAL.profile&&t&&t.id===REAL.profile.id;
  if(own&&!REAL.needsInvite){
    const row=REAL.ownLevelAssessment;
    if(REAL.levelEditing||!row||row.status==='draft') return levelQuestionnaireHtml(t);
    return levelStatusCardHtml(t)+baseLevelTrainee();
  }
  return baseLevelTrainee();
};
const baseLevelDash=vDash;
vDash=function(){
  const pending=trainees.filter(t=>t.levelAssessment&&t.levelAssessment.status==='submitted');
  const cards=pending.length?'<section class="card" style="margin-bottom:14px;border-color:rgba(251,191,36,.6)"><span class="tag y">جديد</span>'+
    '<h2 style="margin-top:10px">إجابات تحديد المستوى وصلت</h2>'+
    pending.map(t=>'<div class="row" style="margin-top:10px"><div style="flex:1;min-width:170px"><b>'+esc(t.name)+'</b><br><span class="small">المقترح: '+esc(t.levelAssessment.suggested_level||t.level)+' — راجع الإجابات وحدد المستوى النهائي بنفسك.</span></div>'+
      '<button class="btn gold sm" '+A('openTDetail',t.id)+'>راجع إجابات '+esc(String(t.name||'المتدرب').split(' ')[0])+'</button></div>').join('')+'</section>':'';
  return cards+baseLevelDash();
};
const baseLevelTDetail=vTDetail;
vTDetail=function(){
  const t=trainees.find(x=>x.id===S.detailTrainee)||trainees[0];
  const base=baseLevelTDetail();
  if(!t) return base;
  const card=levelCoachCardHtml(t)+workoutHistoryHtml(t,10);
  const fx=(REAL.profile&&isCoachLikeProfile(REAL.profile))?fxClientDashboardHtml(t):'';
  const marker='<section class="card accountSettings"';
  const withCard=base.includes(marker)?base.replace(marker,card+marker):base+card;
  return fx+withCard;
};
const baseLevelAI=vAI;
vAI=function(){
  const base=baseLevelAI();
  const t=trainees.find(x=>x.id===S.aiTrainee);
  return t?levelAiSummaryHtml(t)+base:base;
};
const baseDashCoachAlerts=dashCoachAlerts;
dashCoachAlerts=function(now){
  const alerts=baseDashCoachAlerts(now);
  trainees.filter(t=>t.levelAssessment&&t.levelAssessment.status==='submitted').forEach(t=>{
    alerts.unshift({id:'level-'+t.id,kind:'level',urgent:false,trainee:t,traineeId:t.id,traineeName:t.name,
      title:'إجابات تحديد المستوى وصلت من '+t.name,
      text:'راجع إجابات '+t.name+' وحدد مستواه النهائي، وبعدها افتح المساعد.',
      detail:'راجع إجابات '+t.name+' وحدد مستواه النهائي، وبعدها افتح المساعد.',
      label:'راجع الإجابات',actionLabel:'راجع الإجابات',action:'detail',actionArg:t.id,
      at:t.levelAssessment.submitted_at||t.levelAssessment.updated_at});
  });
  return alerts;
};
const baseFollowupBadgeCount=followupBadgeCount;
followupBadgeCount=function(){
  return baseFollowupBadgeCount()+trainees.filter(t=>t.levelAssessment&&t.levelAssessment.status==='submitted').length;
};
const baseTraineeAlertInfo=traineeAlertInfo;
traineeAlertInfo=function(id){
  const info=baseTraineeAlertInfo(id);
  const t=trainees.find(x=>x.id===id);
  if(t&&t.levelAssessment&&t.levelAssessment.status==='submitted'&&info){
    info.count=(info.count||0)+1;
    if(!info.irregularity) info.irregularity={irregular:false,reasons:[]};
    info.irregularity.reasons=['إجابات تحديد المستوى وصلت ومستنية مراجعتك']
      .concat(info.irregularity.reasons||[]);
  }
  return info;
};

const baseWorkoutTCard = tCard;
tCard = function(t){
  const base = baseWorkoutTCard(t);
  const latest = latestWorkoutSession(t);
  if(!latest) return base;
  const f = latest.feedback;
  const summary = '<div class="' + (workoutFeedbackSevere(f) ? 'errBox' : 'noteBox') + '" style="margin-top:10px">' +
    '<b>آخر تمرينة:</b> ' + esc(fmtDay(latest.date)) + ' • ' + esc(latest.dayName) + ' • ' +
    latest.doneExercises + '/' + latest.exercises.length + ' تمرين • ' + latest.doneSets + ' مجموعة' +
    (f && f.has ? '<br><b>حس بإيه:</b> مجهود ' + (f.rpe || '—') + '/10 • تعب ' + (f.fatigue || '—') +
      '/10 • ألم ' + (f.painLevel ? esc(f.painPlace || 'غير محدد') + ' ' + f.painLevel + '/10' : 'مفيش') +
      (f.note ? ' • ' + esc(f.note) : '') : '<br>لسه ما بعتش إحساسه بعد التمرينة.') + '</div>';
  const suggestions = workoutAiSuggestions(t, latest);
  const top = suggestions.find(sug => {
    const d = workoutAiDecisionFor(t, latest, sug.key);
    return !d || d.decision !== 'rejected';
  });
  const ai = top ? '<div class="noteBox" style="margin-top:10px"><b>اقتراح الذكاء الاصطناعي بناءً على إحساسه:</b> ' +
    esc(top.title) + ' <span class="tag">أولوية ' + esc(top.priority) + '</span>' +
    '<p class="small" style="margin:6px 0">' + esc(top.text) + '</p>' +
    workoutAiSuggestionHtml(t, latest, top, true) + '</div>' : '';
  const marker = '<div class="row" style="margin-top:12px"><button class="btn pri sm"';
  return base.includes(marker) ? base.replace(marker, summary + ai + marker) : base + summary + ai;
};


const workoutAiActions = {
  workoutAiApprove: async (el, tid, sessionKey, suggestionKey) => {
    const found = await workoutAiSaveDecision(tid, sessionKey, suggestionKey, 'approved', null);
    if(!found) return;
    if(found.sug.action === 'builder') workoutAiOpenBuilder(tid, sessionKey, suggestionKey);
    else if(found.sug.action === 'assistant'){ S.aiTrainee = tid; go('ai'); toast('قرارك اتحفظ ✓ فتحت المساعد، ومفيش حاجة اتبعتت'); }
    else { render(); toast('قرارك اتحفظ ✓ مفيش تطبيق أو إرسال تلقائي'); }
  },
  workoutAiModify: (el, tid, sessionKey, suggestionKey) => {
    const found = workoutAiFind(tid, sessionKey, suggestionKey);
    if(!found.sug) return;
    REAL.workoutAiDrafts[workoutAiDraftKey(found.t, found.session, suggestionKey)] = found.sug.text;
    render();
  },
  workoutAiDraft: (el, tid, sessionKey, suggestionKey) => {
    const found = workoutAiFind(tid, sessionKey, suggestionKey);
    if(found.t && found.session)
      REAL.workoutAiDrafts[workoutAiDraftKey(found.t, found.session, suggestionKey)] = el.value;
  },
  workoutAiCancelModify: (el, tid, sessionKey, suggestionKey) => {
    const found = workoutAiFind(tid, sessionKey, suggestionKey);
    if(found.t && found.session)
      delete REAL.workoutAiDrafts[workoutAiDraftKey(found.t, found.session, suggestionKey)];
    render();
  },
  workoutAiSaveModified: async (el, tid, sessionKey, suggestionKey) => {
    const found = workoutAiFind(tid, sessionKey, suggestionKey);
    if(!found.t || !found.session || !found.sug) return;
    const text = String(REAL.workoutAiDrafts[workoutAiDraftKey(found.t, found.session, suggestionKey)] || '').trim();
    if(!text){ toast('اكتب نسختك المعدلة الأول'); return; }
    const saved = await workoutAiSaveDecision(tid, sessionKey, suggestionKey, 'modified', text);
    if(!saved) return;
    if(saved.sug.action === 'builder') workoutAiOpenBuilder(tid, sessionKey, suggestionKey);
    else if(saved.sug.action === 'assistant'){ S.aiTrainee = tid; go('ai'); toast('تعديلك اتحفظ ✓ فتحت المساعد، ومفيش حاجة اتبعتت'); }
    else { render(); toast('تعديلك اتحفظ ✓ انت صاحب القرار'); }
  },
  workoutAiReject: async (el, tid, sessionKey, suggestionKey) => {
    const found = await workoutAiSaveDecision(tid, sessionKey, suggestionKey, 'rejected', null);
    if(found){ render(); toast('اترفض واتحفظ قرارك — الاقتراح ده مش هيظهر تاني لنفس التمرينة'); }
  },
  workoutAiOpenBuilder: (el, tid, sessionKey, suggestionKey) =>
    workoutAiOpenBuilder(tid, sessionKey, suggestionKey)
};

Object.assign(ACTIONS, levelActions, workoutAiActions, {
  openCustomExercise: (el, id, returnTo, section) => openCustomExerciseForm(id || null, returnTo || 'lib', section || ''),
  newCustomSection: () => openNewCustomSection(),
  saveCustomSection: () => saveCustomSection(),
  customFile: (el, kind) => customFileChosen(kind, el),
  customRemoveMedia: (el, kind) => {
    const d = REAL.customDraft; if(!d) return;
    if(kind === 'video'){ d.videoFile = null; d.removeVideo = true; if(d.videoUrl) URL.revokeObjectURL(d.videoUrl); d.videoUrl = null; }
    else { d.thumbFile = null; d.removeThumb = true; if(d.thumbUrl) URL.revokeObjectURL(d.thumbUrl); d.thumbUrl = null; }
    customMediaPreview();
  },
  customPreviewExisting: async () => {
    const d = REAL.customDraft; if(!d || !d.editId) return;
    const e = exById('custom:' + d.editId), box = document.getElementById('ceMediaPreview');
    if(!e || !box) return;
    box.innerHTML = '<div id="customVideoBox"><div class="noteBox">جاري تجهيز الفيديو الحالي…</div></div>';
    hydrateCustomVideo(e);
  },
  saveCustomExercise: () => saveCustomExercise(),
  deleteCustomExercise: (el, id) => deleteCustomExercise(id),
  realRole: (el, role) => { captureAuthDraft(); REAL.authRole = role === 'trainee' ? 'trainee' : 'coach'; S.authError = ''; render(); },
  realTraineeLogin: () => signInTrainee(),
  realTraineeAuthMode: (el, mode) => { captureAuthDraft(); REAL.traineeAuthMode = mode === 'invite' ? 'invite' : 'login'; S.authError = ''; REAL.authMsg = ''; render(); },
  realTraineeInviteSignup: () => signUpTraineeWithInvite(),
  realTraineeInviteInput: (el, field) => {
    const d = captureTraineeInviteDraft();
    if(field === 'name' || field === 'whatsapp') d[field] = el.value;
    REAL.traineeInviteDraft = d;
    if(field === 'whatsapp') REAL.traineeInviteError = '';
  },
  realTraineeCreateInvite: () => createTraineeInvite(),
  assessInvite: () => assessInvite(),
  assessCreateAccount: () => assessCreateAccount(),
  realTraineeDismissInvite: () => { REAL.traineeInviteCode = null; render(); toast('اتخفى كود دعوة المتدرب من الشاشة ✓'); },
  realTraineeInviteWhatsApp: () => sendTraineeInviteWhatsApp(),
  realTraineeInviteCopy: (el, part) => {
    const d = captureTraineeInviteDraft();
    const inv = REAL.traineeInviteCode;
    if(!inv){ toast('اعمل دعوة لمتدرب الأول وبعدين انسخها'); return; }
    if(part === 'link') copyText(coachInviteLink(), 'اتنسخ لينك البرنامج ✓ ابعته للمتدرب');
    else if(part === 'code') copyText(inv.code, 'اتنسخ كود دعوة المتدرب ✓ ابعته له');
    else copyText(traineeInviteMessage(d.name || inv.name, inv.code),
      'اتنسخت رسالة دعوة المتدرب كاملة ✓ الصقها وابعتها له');
  },
  realForcePassword: () => submitForcedPassword(),
  realGateRefresh: () => loadAccount(true),
  realStrength: (el, id) => {
    const box = document.getElementById(id + 'Strength');
    if(box) box.innerHTML = strengthHtml(el.value);
  },
  realCreateTrainee: () => createTraineeAccount(),
  realGenTemp: () => {
    captureCredDraft();
    REAL.credDraft.tempPassword = generateTempPassword();
    REAL.credError = ''; render();
    const el = document.getElementById('credTempPass');
    if(el){ el.type = 'text'; el.focus(); }
    toast('اتولدت كلمة سر مؤقتة قوية ✓ راجعها وبعدين دوس «اعمل حساب المتدرب»');
  },
  realGenResetTemp: (el, id) => {
    captureAllDrafts();
    REAL.resetDraft[id] = generateTempPassword();
    REAL.adminError = ''; render();
    const inp = document.getElementById('resetPass-' + id);
    if(inp){ inp.type = 'text'; inp.focus(); }
    toast('اتولدت كلمة سر مؤقتة قوية ✓ راجعها وبعدين اعتمدها');
  },
  realResetToggle: (el, id) => {
    captureAllDrafts();
    REAL.resetFor = REAL.resetFor === id ? null : id;
    REAL.adminError = ''; render();
    if(REAL.resetFor === id){
      const inp = document.getElementById('resetPass-' + id);
      if(inp) inp.focus();
    }
  },
  realResetPassword: (el, id) => resetTraineePassword(id),
  realSetAccess: (el, id, disabled) => setTraineeAccess(id, disabled),
  realDeviceAction: (el, action, rowId, traineeId) => deviceAction(action, rowId, traineeId),
  realCopyCred: (el, part) => {
    const c = REAL.credSuccess;
    if(!c) return;
    if(part === 'username') copyText(c.username, 'اتنسخ اسم المستخدم ✓');
    else if(part === 'temp') copyText(c.tempPassword, 'اتنسخت كلمة السر المؤقتة ✓ ابعتها للمتدرب في رسالة لوحدها');
    else copyText(credMessage({name: c.name, username: c.username, tempPassword: c.tempPassword,
      link: appBase(), reset: c.kind === 'reset'}), 'اتنسخت رسالة الواتساب كاملة ✓ الصقها وابعتها للمتدرب');
  },
  realDismissCred: () => { REAL.credSuccess = null; render(); toast('اتخفت كلمة السر المؤقتة من الشاشة ✓'); },
  realMasterInviteInput: (el, field) => {
    const d = captureMasterInviteDraft();
    if(field === 'name' || field === 'whatsapp') d[field] = el.value;
    REAL.masterInviteDraft = d;
    if(field === 'whatsapp') REAL.masterInviteError = '';
  },
  realMasterCreateInvite: () => createMasterCoachInvite(),
  realMasterDismissInvite: () => { REAL.masterInviteCode = null; render(); toast('اتخفى كود الدعوة من الشاشة ✓'); },
  realMasterInviteWhatsApp: () => sendMasterCoachInviteWhatsApp(),
  realMasterInviteCopy: (el, part) => {
    const d = captureMasterInviteDraft();
    const inv = REAL.masterInviteCode;
    if(part === 'link') copyText(coachInviteLink(), 'اتنسخ لينك التطبيق ✓ ابعته للمدرب');
    else if(!inv) toast('اعمل كود دعوة الأول وبعدين انسخه');
    else if(part === 'code') copyText(inv.code, 'اتنسخ كود الدعوة ✓ ابعته للمدرب');
    else copyText(coachInviteMessage(d.name || inv.name, inv.code),
      'اتنسخت رسالة دعوة المدرب كاملة ✓ الصقها وابعتها له');
  },
  realMasterApproveCoach: (el, id) => approveCoachAccount(id),
  realMasterRejectCoach: (el, id) => rejectCoachAccount(id),
  realMasterSetCoachAccess: (el, id, disabled) => setCoachAccessMaster(id, disabled),
  realMasterCoachDevice: (el, action, rowId, mode) => masterCoachDeviceAction(action, rowId, mode),
  realMasterSetLimit: (el, id) => setCoachDeviceLimit(id),
  realMasterResetToggle: (el, id) => {
    captureAllDrafts();
    REAL.masterResetFor = REAL.masterResetFor === id ? null : id;
    REAL.adminError = ''; render();
    if(REAL.masterResetFor === id){
      const inp = document.getElementById('masterResetPass-' + id);
      if(inp) inp.focus();
    }
  },
  realMasterGenResetTemp: (el, id) => {
    captureAllDrafts();
    REAL.masterResetDraft[id] = generateTempPassword();
    REAL.adminError = ''; render();
    const inp = document.getElementById('masterResetPass-' + id);
    if(inp){ inp.type = 'text'; inp.focus(); }
    toast('اتولدت كلمة سر مؤقتة قوية للمدرب ✓ راجعها وبعدين اعتمدها');
  },
  realMasterResetPassword: (el, id) => resetCoachPasswordMaster(id),
  realMasterCopyCred: (el, part) => {
    const c = REAL.masterCredSuccess;
    if(!c) return;
    if(part === 'temp') copyText(c.tempPassword, 'اتنسخت كلمة السر المؤقتة للمدرب ✓');
    else copyText('أهلًا كابتن ' + c.name + '، دي كلمة سر مؤقتة جديدة لحساب المدرب على GYMK Coach:\n' +
      appBase() + '\nكلمة السر المؤقتة:\n' + c.tempPassword +
      '\nادخل باسم المستخدم أو إيميلك وكلمة السر المؤقتة، وأول دخول هتغيّرها.',
      'اتنسخت رسالة الواتساب للمدرب ✓');
  },
  realMasterDismissCred: () => { REAL.masterCredSuccess = null; render(); toast('اتخفت كلمة السر المؤقتة من الشاشة ✓'); },
  realLogoutInvite: () => logout(),
  realCopyInviteLink: () => {
    if(!REAL.inviteToken) return;
    const link = inviteLink(REAL.inviteToken);
    const done = () => toast('اتنسخ لينك الدعوة — افتحه في متصفح خاص أو ابعته للمتدرب');
    if(navigator.clipboard && navigator.clipboard.writeText)
      navigator.clipboard.writeText(link).then(done).catch(() => copyFallback(link, done, () => toast('النسخ ما اشتغلش — انسخ اللينك من شريط العنوان')));
    else copyFallback(link, done, () => toast('النسخ ما اشتغلش — انسخ اللينك من شريط العنوان'));
  },
  realCancelInvite: () => cancelPendingInvite(),
  realDismissInvite: () => cancelPendingInvite(),
  realSendEmail: () => signInEmail(),
  realAuthMode: (el, mode) => { captureAuthDraft(); REAL.authMode = mode; S.authError = ''; REAL.authMsg = ''; render(); },
  realPasswordLogin: () => signInPassword(),
  realPasswordSignup: () => signUpPassword(),
  realSetPassword: () => setAccountPassword(),
  realMfaEnroll: () => enrollMasterMfa(),
  realPasskeyRegister: () => registerPasskey(),
  realPasskeyDelete: (el, id) => deletePasskey(id),
  realBiometricUnlock: () => unlockWithBiometric(),
  realRecoveryUnlock: () => unlockWithRecovery(),
  realRecoveryRegenerate: () => regenerateRecoveryCodes(),
  realRecoveryCopy: () => copyText((REAL.recoveryCodes || []).join('\n'), 'اتنسخت أكواد الاسترداد ✓ احفظها في مكان آمن'),
  realShowFallback: () => { REAL.showFallback = !REAL.showFallback; render(); },
  realMfaVerify: () => verifyMasterMfa(),
  realTogglePassword: (el, id) => {
    const input = document.getElementById(id);
    if(!input) return;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    el.textContent = show ? 'إخفاء' : 'إظهار';
    input.focus();
  },
  realSaveProfile: async () => { if(await saveProfile(null)) loadAccount(true); },
  realSubOpen: (el, type, id) => {
    const key = subKey(type, id);
    REAL.subOpenFor = REAL.subOpenFor === key ? null : key;
    if(REAL.subOpenFor) subDraftFor(type, id);
    render();
  },
  realSubDraft: (el, type, id, field) => {
    const d = subDraftFor(type, id);
    d[field] = field === 'days' || field === 'renewDays' ? Number(el.value) : el.value;
    if(field === 'plan' || field === 'note') return;
    const pos = el.selectionStart;
    render();
    const next = document.querySelector('.subManage [data-sub-field="' + field + '"]');
    if(next){ next.focus(); try{ next.setSelectionRange(pos, pos); }catch(e){} }
  },
  realSubDraftValue: (el, type, id, field, value) => {
    subDraftFor(type, id)[field] = value;
    render();
  },
  realSubQuick: (el, type, id, field, days) => {
    subDraftFor(type, id)[field] = Number(days);
    render();
  },
  realSubSave: (el, type, id) => handleSubscriptionAction(type, id, 'save'),
  realSubRenew: (el, type, id) => handleSubscriptionAction(type, id, 'renew'),
  realSubPauseToggle: (el, type, id) => handleSubscriptionAction(type, id, 'pauseToggle'),
  fxTab: (el, tab) => {
    REAL.fxTab = tab;
    REAL.fxBranch = tab === 'feeling' ? 'severe' : tab === 'subs' ? 'renewal' : tab === 'muscles' ? 'ex0' : 'attention';
    render(); jumpTo('fx-overall');
  },
  fxBranch: (el, branch, scope) => { if(scope === 'master'){ REAL.fxMasterBranch = branch; render(); jumpTo('fx-master-detail'); } else { REAL.fxBranch = branch; render(); jumpTo('fx-overall-detail'); } },
  fxStatFlash: (el) => { flashEl(el); },
  fxRingGo: (el) => {
    const dash = el.closest('.fxDash');
    const detail = dash ? dash.querySelector('.fxDetail') : null;
    if(detail){ if(!detail.id) detail.id = 'fx-detail-live'; jumpTo(detail.id); }
    else flashEl(dash);
  },
  fxCoachBranch: (el, branch, id) => { REAL.fxCoachBranch = branch; REAL.fxCoachId = id; render(); jumpTo('fx-coach-detail-' + id); },
  fxReplay: (el) => {
    const y = window.scrollY || window.pageYOffset || 0;
    REAL.fxNonce++; render();
    const de = document.documentElement, prev = de.style.scrollBehavior;
    de.style.scrollBehavior = 'auto'; window.scrollTo(0, y); de.style.scrollBehavior = prev;
    const stage = document.querySelector('.fxDash'); flashEl(stage);
  },
  fxOpenCoach: (el, id) => {
    const closing = REAL.fxCoachId === id && S.screen === 'master';
    REAL.fxCoachId = closing ? null : id;
    render();
    if(closing) jumpTo('coach-card-' + id); else jumpTo('fx-coach-' + id);
  },
  fxOpenCoachGo: (el, id) => {
    REAL.fxCoachId = id; S.screen = 'followup'; S.railSection = null;
    render(); jumpTo('fx-coach-' + id);
  },
  realDashSearch: (el) => {
    REAL.dashboardSearch = el.value;
    const pos = el.selectionStart;
    render();
    const next = document.getElementById('dashSearch');
    if(next){ next.focus(); try{ next.setSelectionRange(pos, pos); }catch(e){} }
  },
  realLogout: () => logout(),
  realRefresh: () => { captureAllDrafts(); return loadAccount(true); },
  realRedeemManual: async () => {
    const code = extractInviteToken(fieldVal('realInviteCode2'));
    if(!code){ toast('كود الدعوة مش بصيغة صح — الصق رسالة الدعوة أو اللينك كامل زي ما وصلك'); return; }
    REAL.inviteToken = code; savePendingInvite({token: code, role:'trainee'});
    if(await redeemInvite(code)) loadAccount(true); else render();
  },
  coachQuick: () => { captureAuthDraft(); REAL.authRole = 'coach'; render(); },
  coachReturn: () => { captureAuthDraft(); REAL.authRole = 'coach'; render(); },
  traineeQuick: () => { captureAuthDraft(); REAL.authRole = 'trainee'; render(); },
  traineeReturn: () => { captureAuthDraft(); REAL.authRole = 'trainee'; render(); },
  switchAccount: () => logout(),
  saveCoachWa: async () => {
    const v = fieldVal('coachWaInp');
    if(!waE164(v)){ toast('اكتب رقم واتساب مظبوط بصيغة 0100…'); return; }
    const {error} = await REAL.sb.from('profiles')
      .update({whatsapp_e164: waE164(v)}).eq('id', REAL.profile.id);
    if(error){ toast(errAr(error)); return; }
    REAL.profile.whatsapp_e164 = waE164(v);
    S.coachProfile.whatsapp = waE164(v); S.coachProfile.contact = waE164(v);
    render(); toast('اتحفظ رقمك ✓ المتدربين المرتبطين بيك يقدروا يكلموك واتساب من حساباتهم');
  },
  saveTraineeWa: async (el, id) => {
    if(REAL.profile && REAL.profile.role === 'trainee' && id === REAL.profile.id){
      const v = fieldVal('traineeWaInp');
      if(!waE164(v)){ toast('اكتب رقم واتساب مظبوط بصيغة 0100…'); return; }
      const {error} = await REAL.sb.from('profiles')
        .update({whatsapp_e164: waE164(v)}).eq('id', REAL.profile.id);
      if(error){ toast(errAr(error)); return; }
      REAL.profile.whatsapp_e164 = waE164(v);
      const t = trainees.find(x => x.id === id); if(t) t.whatsapp = waE164(v);
      render(); toast('اتحفظ رقم الواتساب بتاعك ✓ مدربك يقدر يكلمك عليه من حسابه');
      return;
    }
    toast('رقم واتساب المتدرب بيضيفه هو بنفسه في إعدادات حسابه — انت تقدر تبعتله على الرقم المسجل في كارت حسابه');
  }
});
document.addEventListener('keydown', function(e){
  if(e.key !== 'Enter') return;
  if(e.target && e.target.id === 'realEmail' && REAL.authMode === 'magic'){ e.preventDefault(); signInEmail(); }
  if(e.target && ['coachInviteCode','coachUsername','realLoginId'].includes(e.target.id)){
    e.preventDefault();
    if(REAL.authMode === 'signup') signUpPassword(); else signInPassword();
  }
  if(e.target && (e.target.id === 'realPassword' || e.target.id === 'realPassword2')){
    e.preventDefault();
    if(REAL.authMode === 'signup') signUpPassword(); else signInPassword();
  }
  if(e.target && (e.target.id === 'setPassword' || e.target.id === 'setPassword2')){ e.preventDefault(); setAccountPassword(); }
  if(e.target && (e.target.id === 'traineeUsername' || e.target.id === 'traineePassword')){ e.preventDefault(); signInTrainee(); }
  if(e.target && ['traineeInviteCode','traineeInviteName','traineeInviteWhats','traineeInviteUsername','traineeInvitePassword','traineeInvitePassword2'].includes(e.target.id)){ e.preventDefault(); signUpTraineeWithInvite(); }
  if(e.target && (e.target.id === 'traineeInviteCoachName' || e.target.id === 'traineeInviteCoachWhats')){ e.preventDefault(); createTraineeInvite(); }
  if(e.target && (e.target.id === 'forcePassword' || e.target.id === 'forcePassword2')){ e.preventDefault(); submitForcedPassword(); }
  if(e.target && ['credName','credWhats','credUsername','credTempPass'].includes(e.target.id)){ e.preventDefault(); createTraineeAccount(); }
  if(e.target && e.target.id && e.target.id.indexOf('resetPass-') === 0){ e.preventDefault(); resetTraineePassword(e.target.id.slice('resetPass-'.length)); }
  if(e.target && e.target.id === 'realInviteCode2'){ e.preventDefault(); ACTIONS.realRedeemManual(); }
});


/* ---------- chat + nutrition builder (2027-01-02) ---------- */
/* Chat: private thread per linked coach/trainee pair (RLS in
   supabase/chat_messages.sql). Nutrition: coach builds a structured meal
   plan, AI may propose a draft, coach approves/edits/rejects before send. */
REAL.chat = {traineeId:null, messages:[], unread:0, unreadBy:{}, loading:false, error:''};
REAL.nutri = {traineeId:null, draft:null, source:null, sending:false};

function chatIsCoach(){ return !!(REAL.profile && (REAL.profile.role === 'coach' || REAL.profile.role === 'master')); }
function chatPair(traineeId){
  if(!REAL.profile) return null;
  if(chatIsCoach()) return traineeId ? {coach: REAL.profile.id, trainee: traineeId} : null;
  return REAL.coach ? {coach: REAL.coach.id, trainee: REAL.profile.id} : null;
}
async function loadChatUnread(){
  if(!REAL.sb || !REAL.profile) return;
  try{
    const {data, error} = await REAL.sb.from('chat_messages')
      .select('coach_id,trainee_id,sender_id')
      .is('read_at', null).neq('sender_id', REAL.profile.id).limit(500);
    if(error) return;
    const by = {};
    (data || []).forEach(m => { const k = chatIsCoach() ? m.trainee_id : m.coach_id; by[k] = (by[k] || 0) + 1; });
    const total = (data || []).length;
    const changed = total !== REAL.chat.unread;
    REAL.chat.unread = total; REAL.chat.unreadBy = by;
    if(changed && S.account) renderRail();
  }catch(e){}
}
window.GYMK_CHAT_BADGE = function(){ return REAL.chat ? REAL.chat.unread : 0; };

async function loadChatThread(traineeId, silent){
  const pair = chatPair(traineeId);
  if(!pair){ REAL.chat.messages = []; return; }
  if(!silent) REAL.chat.loading = true;
  const {data, error} = await REAL.sb.from('chat_messages')
    .select('*').eq('coach_id', pair.coach).eq('trainee_id', pair.trainee)
    .order('created_at', {ascending:true}).limit(300);
  REAL.chat.loading = false;
  if(error){ REAL.chat.error = errAr(error); if(!silent) render(); return; }
  REAL.chat.error = '';
  REAL.chat.messages = data || [];
  REAL.chat.traineeId = pair.trainee;
  try{ await REAL.sb.rpc('mark_chat_read', {p_coach: pair.coach, p_trainee: pair.trainee}); }catch(e){}
  await loadChatUnread();
  if(S.screen === 'chat'){
    const inp = document.getElementById('chatInput');
    const keep = inp ? inp.value : '';
    render();
    const next = document.getElementById('chatInput');
    if(next && keep){ next.value = keep; }
    const box = document.getElementById('chatMsgs');
    if(box) box.scrollTop = box.scrollHeight;
  }
}
function chatTime(iso){
  try{
    const d = new Date(iso);
    return d.toLocaleDateString('ar-EG', {day:'numeric', month:'short'}) + ' • ' +
      d.toLocaleTimeString('ar-EG', {hour:'numeric', minute:'2-digit'});
  }catch(e){ return ''; }
}
function chatThreadHtml(otherName){
  const me = REAL.profile.id;
  const msgs = REAL.chat.messages;
  let h = '<div id="chatMsgs" style="max-height:52vh;overflow-y:auto;padding:6px 2px;display:flex;flex-direction:column;gap:8px">';
  if(REAL.chat.loading) h += '<p class="sub">جاري تحميل الرسايل…</p>';
  else if(REAL.chat.error) h += '<div class="noteBox">الرسايل ما اتحملتش: ' + esc(REAL.chat.error) + '</div>';
  else if(!msgs.length) h += '<p class="sub">لسه مفيش رسايل بينك وبين ' + esc(otherName) + '. ابعت أول رسالة تحت 👇</p>';
  h += msgs.map(m => {
    const mine = m.sender_id === me;
    return '<div style="align-self:' + (mine ? 'flex-start' : 'flex-end') + ';max-width:82%;' +
      'background:' + (mine ? 'linear-gradient(135deg,rgba(124,58,237,.85),rgba(76,29,149,.85))' : 'rgba(148,163,255,.14)') + ';' +
      'border:1px solid rgba(196,181,253,.35);border-radius:16px;padding:9px 13px">' +
      '<div style="white-space:pre-wrap;word-break:break-word;color:#fff">' + esc(m.body) + '</div>' +
      '<div class="small" style="margin-top:4px;opacity:.75">' + chatTime(m.created_at) +
      (mine ? (m.read_at ? ' • اتقرت ✓✓' : ' • وصلت ✓') : '') + '</div></div>';
  }).join('') + '</div>';
  h += '<div class="row" style="margin-top:12px;align-items:flex-end">' +
    '<textarea class="inp" id="chatInput" rows="2" maxlength="2000" placeholder="اكتب رسالتك لـ' + esc(otherName) + '…" style="flex:1;min-width:180px"></textarea>' +
    '<button class="btn pri" ' + A('chatSend') + '>ابعت</button></div>' +
    '<p class="small" style="margin-top:8px">المحادثة دي خاصة بينك وبين ' + esc(otherName) + ' بس، ومحدش تاني يقدر يشوفها.</p>';
  return h;
}
function vChatHtml(){
  if(chatIsCoach()){
    const sel = REAL.chat.traineeId && trainees.some(t => t.id === REAL.chat.traineeId)
      ? REAL.chat.traineeId : (trainees[0] ? trainees[0].id : null);
    if(sel && sel !== REAL.chat.traineeId && !REAL.chat.loading){
      REAL.chat.traineeId = sel;
      setTimeout(() => loadChatThread(sel), 0);
    }
    const t = trainees.find(x => x.id === sel);
    let h = '<section class="card hero" style="margin-bottom:12px" id="chat-top"><h1>💬 الشات</h1>' +
      '<p class="sub">محادثة خاصة مع كل متدرب مرتبط بيك. اختار المتدرب واكتب له، وهو يرد عليك من حسابه.</p></section>';
    if(!trainees.length)
      return h + '<section class="card"><p class="sub">لسه مفيش متدربين مرتبطين بيك. أول ما متدرب يرتبط بيك هتقدر تكلمه هنا.</p></section>';
    h += '<section class="card" style="margin-bottom:12px"><h2>متدربينك</h2><div class="row" style="flex-wrap:wrap;gap:8px">' +
      trainees.map(x => {
        const un = REAL.chat.unreadBy[x.id] || 0;
        return '<button class="chip ' + (x.id === sel ? 'on' : '') + '" ' + A('chatOpen', x.id) + '>' +
          esc(x.name) + (un ? ' <span class="redDot" aria-label="' + un + ' رسالة جديدة">' + un + '</span>' : '') + '</button>';
      }).join('') + '</div></section>';
    if(t) h += '<section class="card" id="chat-thread"><h2 style="margin-top:0">محادثتك مع ' + esc(t.name) + '</h2>' +
      chatThreadHtml(t.name) + '</section>';
    return h;
  }
  const coachName = REAL.coach ? REAL.coach.display_name : 'مدربك';
  if(REAL.coach && !REAL.chat.messages.length && !REAL.chat.loading && !REAL.chat.error)
    setTimeout(() => loadChatThread(REAL.profile.id), 0);
  return '<section class="card hero" style="margin-bottom:12px" id="chat-top"><h1>💬 كلم مدربك</h1>' +
    '<p class="sub">محادثة خاصة بينك وبين ' + esc(coachName) + ' بس.</p></section>' +
    '<section class="card" id="chat-thread"><h2 style="margin-top:0">' + esc(coachName) + '</h2>' +
    (REAL.coach ? chatThreadHtml(coachName)
      : '<p class="sub">لسه ما ارتبطتش بمدرب، فمفيش محادثة دلوقتي.</p>') + '</section>';
}

/* ----- nutrition builder (coach) ----- */
function nutriEmptyDraft(){
  return {cal:'', protein:'', carbs:'', fat:'', water:'', goal:'',
    meals:[{name:'الفطار', items:''},{name:'الغدا', items:''},{name:'سناك', items:''},{name:'العشا', items:''}]};
}
function nutriDraftFromPlan(plan){
  const d = nutriEmptyDraft();
  if(!plan) return d;
  d.cal = plan.cal || ''; d.protein = plan.protein || ''; d.carbs = plan.carbs || '';
  d.fat = plan.fat || ''; d.water = plan.water || ''; d.goal = plan.goal || '';
  if(Array.isArray(plan.mealsArr) && plan.mealsArr.length)
    d.meals = plan.mealsArr.map(m => ({name: m.name || 'وجبة', items: m.items || ''}));
  else if(plan.meals)
    d.meals = String(plan.meals).split('\n').filter(Boolean).map(line => {
      const i = line.indexOf(':');
      return i > 0 ? {name: line.slice(0, i).trim(), items: line.slice(i + 1).trim()}
                   : {name: 'وجبة', items: line.trim()};
    });
  return d;
}
function nutriEnsureDraft(t){
  if(REAL.nutri.traineeId !== t.id || !REAL.nutri.draft){
    REAL.nutri.traineeId = t.id;
    REAL.nutri.draft = nutriDraftFromPlan(t.nutrition);
    REAL.nutri.source = t.nutrition ? 'current' : null;
  }
  return REAL.nutri.draft;
}
function nutriField(label, id, val, ph){
  return '<label class="f" style="flex:1;min-width:105px">' + label +
    '<input class="inp" id="' + id + '" type="number" min="0" value="' + esc(val) +
    '" placeholder="' + ph + '" ' + ACh('nutriNum', id) + '></label>';
}
function vNutritionHtml(){
  if(!chatIsCoach())
    return '<section class="card"><p class="sub">خطة تغذيتك في شاشة تمرين النهارده، قسم «تغذيتك».</p></section>';
  const sel = REAL.nutri.traineeId && trainees.some(t => t.id === REAL.nutri.traineeId)
    ? REAL.nutri.traineeId : (trainees[0] ? trainees[0].id : null);
  let h = '<section class="card hero" style="margin-bottom:12px" id="nutri-top"><h1>🥗 التغذية</h1>' +
    '<p class="sub">اعمل خطة أكل لمتدربك بنفسك، أو خلي الذكاء الاصطناعي يقترح خطة وانت توافق أو تعدّل أو ترفض — مفيش حاجة بتتبعت غير لما انت تعتمدها.</p></section>';
  if(!trainees.length)
    return h + '<section class="card"><p class="sub">لسه مفيش متدربين مرتبطين بيك. أول ما متدرب يرتبط بيك هتعمل له خطة أكل هنا.</p></section>';
  const t = trainees.find(x => x.id === sel);
  const d = nutriEnsureDraft(t);
  h += '<section class="card" style="margin-bottom:12px"><h2>اختار المتدرب</h2><div class="row" style="flex-wrap:wrap;gap:8px">' +
    trainees.map(x => '<button class="chip ' + (x.id === sel ? 'on' : '') + '" ' + A('nutriPick', x.id) + '>' +
      esc(x.name) + (x.nutrition && x.nutrition.sent ? ' ✓' : '') + '</button>').join('') + '</div>' +
    (t.nutrition && t.nutrition.sent
      ? '<p class="small" style="margin-top:8px">الخطة الحالية المنشورة لـ' + esc(t.name) + ': ' +
        esc(t.nutrition.cal) + ' سعرة • بروتين ' + esc(t.nutrition.protein) + 'جم. أي خطة جديدة تعتمدها هتحل محلها عنده.</p>'
      : '<p class="small" style="margin-top:8px">لسه مفيش خطة تغذية منشورة لـ' + esc(t.name) + '.</p>') + '</section>';
  h += '<section class="card" id="nutri-builder"><h2 style="margin-top:0">خطة أكل ' + esc(t.name) + '</h2>';
  if(REAL.nutri.source === 'ai')
    h += '<div class="noteBox" style="margin-bottom:12px"><b>دي اقتراح الذكاء الاصطناعي</b> — راجعها وعدّل أي حاجة فيها، وبعدين اعتمد وابعت، أو ارفضها واعمل خطتك بنفسك. لسه ما اتبعتش للمتدرب.</div>';
  h += '<div class="row" style="flex-wrap:wrap;gap:10px">' +
    nutriField('السعرات (سعرة/يوم)', 'nutriCal', d.cal, 'مثال 2200') +
    nutriField('بروتين (جم)', 'nutriProtein', d.protein, 'مثال 160') +
    nutriField('كارب (جم)', 'nutriCarbs', d.carbs, 'مثال 240') +
    nutriField('دهون (جم)', 'nutriFat', d.fat, 'مثال 65') +
    nutriField('مية (لتر)', 'nutriWater', d.water, 'مثال 2.5') + '</div>';
  h += d.meals.map((m, i) =>
    '<div style="margin-top:14px;border:1px solid rgba(196,181,253,.25);border-radius:14px;padding:12px">' +
    '<div class="row"><input class="inp" id="nutriMealName' + i + '" value="' + esc(m.name) +
    '" placeholder="اسم الوجبة" style="flex:1;min-width:140px" ' + ACh('nutriMealName', i) + '>' +
    (d.meals.length > 1 ? '<button class="btn sm danger" ' + A('nutriDelMeal', i) + '>شيل الوجبة</button>' : '') + '</div>' +
    '<textarea class="inp" id="nutriMealItems' + i + '" rows="3" style="margin-top:8px" ' +
    'placeholder="الأصناف والكميات، كل صنف في سطر — مثال:&#10;صدر فراخ مشوي 200 جم&#10;رز مطبوخ كوباية ونص&#10;طبق سلطة كبير" ' +
    ACh('nutriMealItems', i) + '>' + esc(m.items) + '</textarea></div>').join('');
  h += '<div class="row" style="margin-top:14px;flex-wrap:wrap;gap:8px">' +
    '<button class="btn" ' + A('nutriAddMeal') + '>+ زوّد وجبة</button>' +
    '<button class="btn gold" ' + A('nutriAiSuggest') + '>✨ خلي الذكاء يقترح خطة</button>' +
    (REAL.nutri.source === 'ai' ? '<button class="btn danger" ' + A('nutriRejectAi') + '>ارفض اقتراح الذكاء</button>' : '') +
    '</div>' +
    '<div class="row" style="margin-top:16px">' +
    '<button class="btn pri" style="flex:1;min-width:200px" ' + A('nutriApproveSend') + '>✅ اعتمد الخطة وابعتها لـ' + esc(t.name.split(' ')[0]) + '</button></div>' +
    '<p class="small" style="margin-top:8px">المتدرب هيشوف الخطة دي بس في حسابه، ومحدش غيره يقدر يشوفها.</p></section>';
  return h;
}
function nutriReadDraft(){
  const d = REAL.nutri.draft; if(!d) return null;
  const num = id => { const el = document.getElementById(id); return el ? el.value.trim() : ''; };
  d.cal = num('nutriCal'); d.protein = num('nutriProtein'); d.carbs = num('nutriCarbs');
  d.fat = num('nutriFat'); d.water = num('nutriWater');
  d.meals = d.meals.map((m, i) => ({
    name: (document.getElementById('nutriMealName' + i) || {}).value || m.name,
    items: (document.getElementById('nutriMealItems' + i) || {}).value || ''
  }));
  return d;
}

/* trainee nutrition card: structured meals when present */
const _nutritionCardOrig = nutritionCard;
nutritionCard = function(t){
  const n = t && t.nutrition;
  if(!n || !n.sent || !Array.isArray(n.mealsArr) || !n.mealsArr.length)
    return _nutritionCardOrig(t);
  const mealsHtml = n.mealsArr.map(m =>
    '<div style="padding:8px 0;border-bottom:1px dashed rgba(196,181,253,.15)">' +
    '<b style="color:#e9d5ff">' + esc(m.name) + '</b>' +
    String(m.items || '').split('\n').filter(Boolean)
      .map(line => '<p class="sub" style="margin:3px 0">• ' + esc(line) + '</p>').join('') + '</div>').join('');
  return '<section class="card" style="margin-bottom:12px;border-color:rgba(251,191,36,.45)">' +
    '<div class="row"><h2 style="margin:0">خطة تغذيتك النهارده</h2><span class="spacer"></span>' +
    (n.goal ? '<span class="tag y">' + esc(n.goal) + '</span>' : '') + '</div>' +
    '<div class="row" style="margin:12px 0;flex-wrap:wrap;gap:6px">' +
    (n.cal ? '<span class="tag g" style="font-size:13px;padding:7px 14px">' + esc(n.cal) + ' سعرة</span>' : '') +
    (n.protein ? '<span class="tag">بروتين ' + esc(n.protein) + 'جم</span>' : '') +
    (n.carbs ? '<span class="tag c">كارب ' + esc(n.carbs) + 'جم</span>' : '') +
    (n.fat ? '<span class="tag y">دهون ' + esc(n.fat) + 'جم</span>' : '') +
    (n.water ? '<span class="tag">مية ' + esc(n.water) + ' لتر</span>' : '') + '</div>' +
    mealsHtml +
    '<h3 style="margin-top:14px">التزمت النهارده؟</h3><div class="row">' +
    [['التزمت بالكامل',3],['جزئيًا',1],['لا، يوم بايظ',-2]].map(a =>
      '<button class="chip ' + (t.nutriToday === a[0] ? 'on' : '') + '" ' + A('nutriCheck', t.id, a[0], a[1]) + '>' + a[0] + '</button>').join('') + '</div>' +
    '<label class="f" style="margin-top:12px">سجل وزنك النهارده (كجم)</label><div class="row">' +
    '<input class="inp" id="wLog" type="number" step="0.1" placeholder="' + esc(t.ai && t.ai.weight || '') + '" style="flex:1;min-width:140px">' +
    '<button class="btn pri" ' + A('logWeight', t.id) + '>سجل الوزن</button></div>' +
    (t.weightLog && t.weightLog.length ? '<p class="small" style="margin-top:8px">آخر أوزان مسجلة: ' + t.weightLog.slice(0,5).join(' ← ') + ' كجم</p>' : '') +
    '</section>';
};

Object.assign(ACTIONS, {
  chatOpen: async (el, traineeId) => {
    REAL.chat.traineeId = traineeId; REAL.chat.messages = []; render();
    await loadChatThread(traineeId);
  },
  chatSend: async () => {
    const inp = document.getElementById('chatInput');
    const body = inp ? inp.value.trim() : '';
    if(!body){ toast('اكتب الرسالة الأول'); return; }
    const pair = chatPair(REAL.chat.traineeId);
    if(!pair){ toast('مفيش محادثة مفتوحة دلوقتي'); return; }
    const {data, error} = await REAL.sb.from('chat_messages')
      .insert({coach_id: pair.coach, trainee_id: pair.trainee, sender_id: REAL.profile.id, body})
      .select('*').single();
    if(error) throw new Error('الرسالة ما اتبعتتش — ' + errAr(error));
    if(inp) inp.value = '';
    REAL.chat.messages.push(data);
    render();
    const box = document.getElementById('chatMsgs');
    if(box) box.scrollTop = box.scrollHeight;
  },
  nutriPick: (el, traineeId) => {
    nutriReadDraft();
    REAL.nutri.traineeId = traineeId; REAL.nutri.draft = null; REAL.nutri.source = null;
    render();
  },
  nutriNum: () => { nutriReadDraft(); },
  nutriMealName: () => { nutriReadDraft(); },
  nutriMealItems: () => { nutriReadDraft(); },
  nutriAddMeal: () => {
    const d = nutriReadDraft(); if(!d) return;
    d.meals.push({name: 'وجبة ' + (d.meals.length + 1), items: ''}); render();
  },
  nutriDelMeal: (el, i) => {
    const d = nutriReadDraft(); if(!d) return;
    d.meals.splice(i, 1); render();
  },
  nutriAiSuggest: () => {
    const t = trainees.find(x => x.id === REAL.nutri.traineeId);
    if(!t){ toast('اختار متدرب الأول'); return; }
    try{
      const c = aiCalc(t), m = aiMeals(t, c);
      REAL.nutri.draft = {
        cal: c.cal, protein: c.protein, carbs: c.carbs, fat: c.fat, water: c.water,
        goal: (t.ai && t.ai.goal) || '',
        meals: m.meals.map(line => {
          const i = line.indexOf(':');
          return i > 0 ? {name: line.slice(0, i).trim(), items: line.slice(i + 1).trim()}
                       : {name: 'وجبة', items: line};
        })
      };
      REAL.nutri.source = 'ai';
      render();
      toast('الذكاء اقترح خطة — راجعها وعدّلها، ومش هتتبعت غير لما تعتمدها');
    }catch(e){
      toast('اقتراح الذكاء محتاج بيانات المتدرب (وزن وطول وهدف) — كمّل تقييمه الأول أو اعمل الخطة بنفسك');
    }
  },
  nutriRejectAi: () => {
    const t = trainees.find(x => x.id === REAL.nutri.traineeId);
    REAL.nutri.draft = nutriDraftFromPlan(t ? t.nutrition : null);
    REAL.nutri.source = t && t.nutrition ? 'current' : null;
    render();
    toast('اترفض اقتراح الذكاء — اعمل خطتك بنفسك');
  },
  nutriApproveSend: async () => {
    const t = trainees.find(x => x.id === REAL.nutri.traineeId);
    const d = nutriReadDraft();
    if(!t || !d){ toast('اختار متدرب الأول'); return; }
    const meals = d.meals
      .map(m => ({name: String(m.name || 'وجبة').trim(), items: String(m.items || '').trim()}))
      .filter(m => m.items);
    if(!meals.length){ toast('اكتب وجبة واحدة على الأقل بأصنافها قبل ما تبعت'); return; }
    const plan = {
      cal: Number(d.cal) || null, protein: Number(d.protein) || null,
      carbs: Number(d.carbs) || null, fat: Number(d.fat) || null,
      water: d.water || null, goal: d.goal || (t.ai && t.ai.goal) || '',
      mealsArr: meals,
      meals: meals.map(m => m.name + ': ' + m.items.replace(/\n+/g, '، ')).join('\n'),
      approved: true, sent: true
    };
    const {error} = await REAL.sb.from('nutrition_plans').insert({
      coach_id: REAL.profile.id, trainee_id: t.id, title: 'خطة تغذية',
      plan, status: 'published', published_at: new Date().toISOString()});
    if(error) throw new Error('خطة التغذية ما اتبعتتش — ' + errAr(error));
    t.nutrition = plan;
    REAL.nutri.source = 'current';
    render();
    toast('اتعمدت واتبعتت خطة التغذية لـ' + t.name + ' ✓ هيشوفها في حسابه');
  }
});

/* light polling: unread badge + open thread refresh */
setInterval(() => {
  if(!S.account || !REAL.profile) return;
  loadChatUnread();
  if(S.screen === 'chat' && REAL.chat.traineeId) loadChatThread(REAL.chat.traineeId, true);
}, 30000);

/* ---------- master screen routing ---------- */
const _renderReal = render;
render = function(){
  if(S.account && S.screen === 'chat'){
    renderRail();
    document.getElementById('app').innerHTML = pilotBanner() + vChatHtml();
    return;
  }
  if(S.account && S.screen === 'nutrition'){
    renderRail();
    document.getElementById('app').innerHTML = pilotBanner() + vNutritionHtml();
    return;
  }
  if(S.account && S.screen === 'followup'){
    renderRail();
    const app = document.getElementById('app');
    app.innerHTML = pilotBanner() + vFollowupHtml();
    return;
  }
  if(S.account && S.account.isMaster && S.screen === 'master'){
    renderRail();
    const app = document.getElementById('app');
    app.innerHTML = pilotBanner() + masterCoachesHtml();
    return;
  }
  _renderReal();
};

/* ---------- init ---------- */
trainees = [];
S.account = null; S.selTrainee = null; S.aiTrainee = null;
S.coachProfile = {name:'', contact:'', whatsapp:''};
window.__GYMK_REAL_READY__ = true;
window.GYMK_DASHBOARD = {dashCoachMetrics, dashTraineeStage, dashCoachAlerts, dashDailySeries, dashWeeklyVolume, dashWeightPoints, dashWeightStalled, dashStreak, dashIrregularity, followupBadgeCount, traineeAlertInfo, workoutSessionsFor, latestWorkoutSession, workoutFeedback, workoutFeedbackSevere, workoutSessionHtml, workoutHistoryHtml, workoutAiSuggestions, workoutAiSuggestionsHtml, workoutAiDecisionFor, dashCoachDashboardHtml, coachLatestWorkoutsHtml, fxClientStats, fxClientDashboardHtml, fxCoachOverallHtml, fxMasterOverallHtml, fxCoachDashboardHtml};
window.GYMK_FOLLOWUP_BADGE = followupBadgeCount;
window.GYMK_TRAINEE_ALERT = traineeAlertInfo;
window.GYMK_SUBSCRIPTIONS = {subDateKey, subAddDays, subDiffDays, subPeriod, subInfo,
  subRenewal, subPausePeriod, subResumePeriod, currentSubscription, ownSubscriptionLock};
window.GYMK_CRED = {normalizeUsername, usernameError, internalEmail, isInternalEmail,
  normalizeCoachInviteCode, coachInviteCodeError, normalizeTraineeInviteCode, traineeInviteCodeError, coachLoginIdentifier, traineeInviteMessage,
  coachInviteLink, coachInviteMessage, egyptianWhatsApp,
  generateTempPassword, passwordStrength, deviceGateState, coachGateState,
  isMasterProfile, isCoachLikeProfile, roleLabelAr, masterPendingCounts,
  credMessage, errAr, deviceId: REAL.deviceId, deviceLabel: REAL.deviceLabel};
if(!REAL.configured || !window.supabase){
  if(REAL.configured && !window.supabase)
    S.authError = 'مكتبة الاتصال بقاعدة البيانات ما حمّلتش — اتأكد من النت وحدّث الصفحة.';
  render();
} else {
  REAL.sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
    auth: {persistSession: true, autoRefreshToken: true, detectSessionInUrl: true},
    global: {headers: {'x-device-id': REAL.deviceId}}
  });
  REAL.sb.auth.onAuthStateChange(function(event, session){
    REAL.user = session ? session.user : null;
    if(REAL.user) setTimeout(() => loadAccount(false), 0);
    else if(event === 'SIGNED_OUT'){ REAL.profile = null; REAL.gate = null; REAL.credSuccess = null; S.account = null; trainees = []; render(); }
  });
  REAL.sb.auth.getSession().then(function(res){
    REAL.user = res.data && res.data.session ? res.data.session.user : null;
    if(REAL.user) loadAccount(false); else render();
  }).catch(function(){ render(); });
  render();
}
})();
