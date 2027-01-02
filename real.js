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
  workoutAiDecisions:[], workoutAiDrafts:{}, workoutAiBusy:'', workoutAiError:'', rolePreview:null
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
  if(!sub) return {state:'none', label:'مفيش اشتراك', remaining:null,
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
      ? 'الاشتراكات لسه مش شغالة هنا، ومفيش حفظ هيتم لحد ما تتشغّل.'
      : 'الاشتراكات ما ظهرتش دلوقتي. حدّث وجرب تاني.';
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
  lines.push('ادخل من «دخول المتدرب». أول مرة هتغيّر كلمة السر.');
  lines.push('موبايل جديد؟ استنى موافقة المدرب عليه.');
  if(!o.username) lines.push('حساب قديم — كلّم مدربك.');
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
  REAL.authMsg = 'اتشال اللينك القديم ✓ ادخل من هنا.';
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
  if(/COACH_PENDING_APPROVAL|coachPending/i.test(m)) return 'حسابك مستني موافقة الماستر على الحساب والجهاز.';
  if(/COACH_REJECTED|coachRejected/i.test(m)) return 'طلبك اترفض. كلّم الإدارة لو ده غلط.';
  if(/COACH_NOT_APPROVED/i.test(m)) return 'حسابك لسه مش معتمد، فده مش متاح دلوقتي.';
  if(/MASTER_ONLY/i.test(m)) return 'ده للماستر بس.';
  if(/profiles_coach_whatsapp_unique|coach_whatsapp.*unique/i.test(m)) return 'الرقم ده مستخدم في حساب تاني. كل مدرب له حساب واحد.';
  if(/COACH_INVITE_NOT_FOUND/i.test(m)) return 'الكود مش موجود. راجعه أو اطلب كود جديد.';
  if(/COACH_INVITE_USED/i.test(m)) return 'الكود اتستخدم. كل كود مرة واحدة — اطلب كود جديد.';
  if(/COACH_INVITE_EXPIRED/i.test(m)) return 'الكود خلصت صلاحيته. اطلب كود جديد.';
  if(/COACH_INVITE_REVOKED/i.test(m)) return 'الكود اتلغى. اطلب كود جديد.';
  if(/COACH_INVITE_WHATSAPP_MISMATCH/i.test(m)) return 'الكود مربوط برقم تاني. سجل بنفس الرقم أو اطلب دعوة جديدة.';
  if(/COACH_INVITE_INVALID/i.test(m)) return 'كود الدعوة مش بصيغة صح — انسخه زي ما وصلك بالظبط: GYMK-XXXX-XXXX-XXXX.';
  if(/COACH_INVITE_CLAIMED/i.test(m)) return 'الكود بيُستخدم دلوقتي. استنى دقيقة وجرب تاني.';
  if(/EMAIL_TAKEN/i.test(m)) return 'الإيميل له حساب. ادخل بيه أو كلّم الماستر.';
  if(/WHATSAPP_TAKEN/i.test(m)) return 'الرقم ده مستخدم في حساب تاني. كل مدرب له حساب واحد.';
  if(/USERNAME_RESERVED/i.test(m)) return 'الاسم محجوز. اختار اسم تاني.';
  if(/USERNAME_TAKEN|username.*(taken|exists|already)/i.test(m))
    return ctx === 'coach'
      ? 'الاسم مستخدم. اختار اسم تاني.'
      : 'الاسم مستخدم. اختار اسم تاني للمتدرب.';
  if(/USERNAME_INVALID|INVALID_USERNAME/i.test(m)) return 'اسم المستخدم: 3–32 حرف إنجليزي صغير وأرقام و . _ - بس.';
  if(/ACCESS_DISABLED|ACCOUNT_DISABLED|access_disabled/i.test(m))
    return ctx === 'coach'
      ? 'حسابك موقوف. كلّم الإدارة.'
      : 'حسابك موقوف. كلّم مدربك.';
  if(/DEVICE_PENDING/i.test(m)) return 'الجهاز مستني موافقة المدرب.';
  if(/DEVICE_REJECTED/i.test(m)) return 'الجهاز اترفض. كلّم مدربك لو ده موبايلك.';
  if(/DEVICE_REVOKED/i.test(m)) return 'موافقة الجهاز اتلغت. كلّم مدربك.';
  if(/DEVICE_NOT_APPROVED|device.*not approved/i.test(m))
    return ctx === 'coach'
      ? 'الجهاز لسه مش معتمد. جهاز إضافي محتاج موافقة الماستر.'
      : 'الجهاز لسه مش معتمد. استنى موافقة المدرب.';
  if(/MUST_CHANGE_PASSWORD/i.test(m)) return 'غيّر كلمة السر المؤقتة الأول.';
  if(/TRAINEE_NOT_FOUND/i.test(m)) return 'المتدرب مش موجود أو مش مرتبط بيك. حدّث وجرب تاني.';
  if(/NOT_COACH|COACH_REQUIRED|FORBIDDEN/i.test(m)) return 'ده للمدرب بس.';
  if(/DEVICE_NOT_FOUND/i.test(m)) return 'الجهاز مش في الطلبات. حدّث الصفحة.';
  if(m.indexOf('TRAINEE_INVITE_NOT_FOUND') >= 0) return 'الكود مش موجود. راجعه أو اطلب كود جديد من مدربك.';
  if(m.indexOf('TRAINEE_INVITE_USED') >= 0) return 'الكود اتستخدم. كل كود مرة واحدة — اطلب كود جديد.';
  if(m.indexOf('TRAINEE_INVITE_EXPIRED') >= 0) return 'الكود خلصت صلاحيته. اطلب كود جديد من مدربك.';
  if(m.indexOf('TRAINEE_INVITE_REVOKED') >= 0) return 'الكود اتلغى. اطلب كود جديد من مدربك.';
  if(m.indexOf('TRAINEE_INVITE_WHATSAPP_MISMATCH') >= 0) return 'الكود مربوط برقم تاني. سجل بنفس الرقم أو اطلب دعوة جديدة.';
  if(m.indexOf('TRAINEE_INVITE_CLAIMED') >= 0) return 'الكود بيُستخدم دلوقتي. استنى دقيقة وجرب تاني.';
  if(m.indexOf('COACH_SUBSCRIPTION_LOCKED') >= 0) return 'اشتراك مدربك واقف. كلّمه يجدد، وبعدين سجل بنفس الكود لو لسه صالح.';
  if(m.indexOf('COACH_NOT_AVAILABLE') >= 0) return 'حساب مدربك مش متاح دلوقتي. كلّمه.';
  if(m.indexOf('INVITE_NOT_FOUND') >= 0) return 'اللينك غلط. اطلب لينك جديد من مدربك.';
  if(m.indexOf('INVITE_USED') >= 0) return 'الدعوة اتستخدمت بحساب تاني. اطلب دعوة جديدة.';
  if(m.indexOf('INVITE_EXPIRED') >= 0) return 'الدعوة خلصت. اطلب لينك جديد من مدربك.';
  if(m.indexOf('INVITE_REVOKED') >= 0) return 'الدعوة اتلغت. كلّم مدربك يبعت واحدة جديدة.';
  if(m.indexOf('ALREADY_LINKED') >= 0) return 'حسابك مرتبط بمدرب تاني. كلّم مدربك الحالي الأول.';
  if(m.indexOf('COACH_ONLY') >= 0) return 'الدعوات للمدرب بس.';
  if(m.indexOf('TRAINEE_ONLY') >= 0) return 'انت داخل كمدرب. سجل خروج وادخل كمتدرب، أو افتح اللينك في متصفح خاص.';
  if(m.indexOf('WHATSAPP_INVALID') >= 0) return 'رقم الواتساب مش مظبوط — اكتبه بصيغة 0100…';
  if(/invalid login credentials|invalid.*credentials|wrong password/i.test(m))
    return ctx === 'trainee'
      ? 'اسم المستخدم أو كلمة السر غلط. نسيتها؟ كلّم مدربك يعملك واحدة مؤقتة.'
      : 'الإيميل أو كلمة السر غلط. ما عملتش كلمة سر؟ ادخل بلينك الإيميل واعملها من الإعدادات.';
  if(/email not confirmed|confirm your email|not confirmed/i.test(m)) return 'أكّد إيميلك من لينك التأكيد، وبعدين ادخل.';
  if(/user already registered|already registered|already exists/i.test(m)) return 'الإيميل له حساب. ادخل بكلمة السر أو بلينك الإيميل. نفس الإيميل ما ينفعش مدرب ومتدرب.';
  if(/weak password|password.*(short|weak|least|characters)|should be at least/i.test(m)) return 'كلمة السر قصيرة. اعمل 8 حروف على الأقل، حروف وأرقام.';
  if(/same password|different from.*old|new password.*different/i.test(m)) return 'كلمة السر الجديدة لازم تختلف عن الحالية.';
  if(/signups? not allowed|signup.*disabled|sign ups are disabled/i.test(m)) return 'إنشاء الحسابات مقفول دلوقتي. ادخل بلينك الإيميل أو كلّم المسؤول.';
  if(/auth session missing|session.*missing|not authenticated|jwt.*expired/i.test(m))
    return ctx === 'trainee'
      ? 'جلستك خلصت. ادخل تاني.'
      : 'جلستك خلصت. ادخل تاني.';
  if(/rate limit|too many|email rate/i.test(m)) return 'إيميلات الدخول واقفة مؤقتًا. ادخل بكلمة السر أو استنى واطلب لينك جديد.';
  if(/invalid.*email|email.*invalid/i.test(m)) return 'الإيميل مش مظبوط — راجعه واكتبه صح.';
  if(/token.*expired|otp.*expired|expired/i.test(m)) return 'لينك الدخول خلص. اطلب واحد جديد.';
  if(/failed to fetch|network/i.test(m)) return 'مفيش نت. اتأكد وجرب تاني.';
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
    return '8 حروف على الأقل، حروف وأرقام. ما تستخدمش مثال جاهز.';
  if(confirm != null && password !== confirm) return 'كلمتا السر مش زي بعض.';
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
    S.authError = 'اكتب إيميلك الصح.'; render(); return null;
  }
  if(mode === 'signup' && name.length < 2){ S.authError = 'اكتب اسمك الأول.'; render(); return null; }
  if(mode === 'signup' && !waE164(whats)){ S.authError = 'اكتب واتسابك الصح. كل مدرب له حساب واحد.'; render(); return null; }
  if(whats && !waE164(whats)){ S.authError = 'الرقم غلط. اكتبه 0100… أو سيبه فاضي دلوقتي.'; render(); return null; }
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
    return '<div class="noteBox" style="margin-bottom:12px"><b>لسه محتاج إعداد</b> — الحسابات لسه مش شغالة. كلّم المسؤول.</div>';
  if(REAL.profile && REAL.inviteConflict && REAL.inviteToken)
    return '<div class="errBox" style="margin-bottom:12px"><b>انت داخل كمدرب، وده لينك دعوة قديم.</b> اللينك القديم ما بيعملش حساب. معاك كود GYMT؟ سجل خروج وادخل «دخول المتدرب» ثم «عندي كود دعوة». مدربك عملك حساب؟ ادخل باسم المستخدم وكلمة السر المؤقتة.' +
      '<div class="row" style="margin-top:10px"><button class="btn sm gold" ' + A('realLogoutInvite') + '>خروج ودخول كمتدرب</button>' +
      '<button class="btn sm" ' + A('realCopyInviteLink') + '>انسخ اللينك</button>' +
      '<button class="btn sm ghost" ' + A('realDismissInvite') + '>تجاهل</button></div></div>';
  if(REAL.profile && S.account) return ''; /* كارت الحساب صغّر ونزل تحت خالص */
  return '<div class="noteBox" style="margin-bottom:12px"><b>GYMK Coach</b> — المدرب بكود من الماستر وموافقته. المتدرب بكود من مدربه أو باسم مستخدم وكلمة سر مؤقتة. الإيميل للتأكيد والاستعادة بس.</div>';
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
  if(code === 'DEVICE_NOT_APPROVED') return 'الجهاز لازم يتعتمد الأول.';
  if(code === 'NO_PASSKEY') return 'مفيش بصمة هنا. استخدم كود الاسترداد.';
  if(code === 'RECOVERY_INVALID') return 'الكود غلط أو اتستخدم. جرّب كود تاني.';
  if(name === 'NotAllowedError') return 'البصمة ما كملتش. حاول تاني أو استخدم البديل.';
  if(name === 'InvalidStateError') return 'البصمة شغالة على الجهاز ده.';
  if(name === 'NotSupportedError') return 'الجهاز مش بيدعم البصمة هنا. استخدم البديل.';
  if(name === 'SecurityError') return 'افتح اللينك الرسمي في Chrome وحاول تاني.';
  if(code === 'AUTH_REQUIRED') return 'جلستك خلصت. ادخل تاني وفعّل البصمة.';
  return 'البصمة ما كملتش. اتأكد من النت وحاول تاني.' + (code ? ' (كود الخطأ: ' + code + ')' : '');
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
  REAL.passkeyBusy = true; REAL.passkeyError = ''; REAL.passkeyMsg = 'فعّل بصمتك…'; render();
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
    REAL.passkeyMsg = 'البصمة اشتغلت ✓ بعد كلمة السر هتفتح ببصمتك.';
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
  if(!code){ REAL.passkeyError = 'اكتب كود استرداد من اللي حفظتهم.'; render(); return; }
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
  const ok = await askConfirm('8 أكواد جديدة، والقديمة هتتلغي. أكمل؟',
    {confirmLabel:'اعمل أكواد جديدة'});
  if(!ok) return;
  REAL.passkeyBusy = true; REAL.passkeyError = ''; render();
  try{
    const data = await invokeFunction('passkey-auth', {action:'recovery-generate'});
    REAL.recoveryCodes = data.recoveryCodes || [];
    REAL.passkeyMsg = 'احفظ الأكواد دي. كل كود مرة واحدة.';
  }catch(err){ REAL.passkeyError = passkeyErrorAr(err); }
  REAL.passkeyBusy = false; render();
}
async function deletePasskey(credentialId){
  const ok = await askConfirm('نلغي البصمة؟ الدخول هيبقى بكلمة السر بس. أكمل؟',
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
  let h = '<div class="appUpdateRow"><div><b>البصمة</b>' +
    '<p class="small" style="margin:3px 0 0">بعد كلمة السر، افتح ببصمتك. مش متاحة؟ استخدم كود استرداد' +
    (isMasterProfile(REAL.profile) ? ' أو كود Authenticator' : '') + '.</p>' +
    (REAL.passkeyError ? '<div class="errBox">' + esc(REAL.passkeyError) + '</div>' : '') +
    (REAL.passkeyMsg ? '<div class="okBox">' + esc(REAL.passkeyMsg) + '</div>' : '') +
    (REAL.passkeySupported === false ? '<p class="small">مفيش بصمة ظاهرة هنا. جرّب Chrome من اللينك الرسمي.</p>' : '') +
    (mine.length ? mine.map(c => '<div class="kv"><span>' + esc(c.label || 'بصمة / بصمة وش') +
      (hint && hint.credentialId === c.credential_id ? ' — الجهاز ده ✓' : '') + '</span><b>' +
      (c.last_used_at ? 'آخر استخدام ' + esc(fmtDateTime(c.last_used_at)) : 'مفعّلة') + '</b></div>' +
      '<button class="btn ghost sm" ' + (REAL.passkeyBusy ? 'disabled ' : '') + A('realPasskeyDelete', c.credential_id) + '>إلغاء البصمة دي</button>').join('')
      : '<p class="small">لسه مش شغالة هنا.</p>') +
    (REAL.recoveryCodes && REAL.recoveryCodes.length ?
      '<div class="okBox" style="margin-top:10px"><b>احفظ الأكواد دلوقتي. مش هتظهر تاني:</b><br>' +
      REAL.recoveryCodes.map(c => '<span dir="ltr" style="display:inline-block;margin:4px 8px;font-weight:700">' + esc(c) + '</span>').join('') +
      '<br><button class="btn ghost sm" ' + A('realRecoveryCopy') + '>انسخ الأكواد</button></div>' : '') +
    '</div><div style="display:flex;flex-direction:column;gap:8px">' +
    '<button class="btn pri" ' + (REAL.passkeyBusy ? 'disabled ' : '') + A('realPasskeyRegister') + '>' +
    (mine.length ? 'بصمة جهاز تاني' : 'فعّل البصمة') + '</button>' +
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
      '<p class="sub" style="max-width:560px;margin:0 auto">كلمة السر صح ✓ حط بصمتك عشان تفتح.</p></section>' +
      '<section class="card authForm" style="margin-top:14px;text-align:center">' +
      (REAL.passkeyError ? '<div class="errBox">' + esc(REAL.passkeyError) + '</div>' : '') +
      (REAL.passkeyMsg ? '<div class="okBox" style="margin-bottom:12px">' + esc(REAL.passkeyMsg) + '</div>' : '') +
      '<button class="btn pri" style="width:100%;padding:16px;font-size:16px" ' + (REAL.passkeyBusy ? 'disabled ' : '') + A('realBiometricUnlock') + '>👆 افتح ببصمتك</button>' +
      '<button class="btn ghost" style="width:100%;margin-top:10px" ' + A('realShowFallback') + '>استخدم بديل</button>' +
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
      '<p class="sub" style="max-width:560px;margin:0 auto">أهلًا يا ' + name + ' — اعملها. المؤقتة هتقف بعد التغيير.</p></section>' +
      '<section class="card authForm" style="margin-top:14px">' +
      (S.authError ? '<div class="errBox">' + esc(S.authError) + '</div>' : '') +
      (REAL.authMsg ? '<div class="okBox" style="margin-bottom:12px">' + esc(REAL.authMsg) + '</div>' : '') +
      '<div class="row">' + passwordField('forcePassword', 'كلمة السر الجديدة', 'new-password', 1, true) +
      passwordField('forcePassword2', 'أكد كلمة السر الجديدة', 'new-password', 1) + '</div>' +
      '<p class="small" style="margin:0 0 10px">8 حروف على الأقل، حروف وأرقام. نسيتها؟ ' + (REAL.profile && REAL.profile.role === 'coach' ? 'الماستر يعملك واحدة مؤقتة' : 'مدربك يعملك واحدة مؤقتة') + '.</p>' +
      '<button class="btn pri" style="width:100%;padding:15px;font-size:15px" ' + (REAL.busy ? 'disabled ' : '') + A('realForcePassword') + '>احفظ وكمّل</button>' +
      '<button class="btn ghost" style="width:100%;margin-top:8px" ' + A('realLogout') + '>تسجيل خروج</button>' +
      '</section></div>';
  }
  if(REAL.gate === 'mfaRequired'){
    return head + '<h1>التحقق بخطوتين</h1>' +
      '<p class="sub" style="max-width:560px;margin:0 auto">اكتب كود Authenticator (6 أرقام).</p></section>' +
      '<section class="card authForm" style="margin-top:14px">' +
      (REAL.mfaError ? '<div class="errBox">' + esc(REAL.mfaError) + '</div>' : '') +
      '<input class="inp" id="mfaCode" inputmode="numeric" autocomplete="one-time-code" placeholder="123456" maxlength="6">' +
      '<button class="btn pri" style="width:100%;padding:15px;margin-top:12px" ' + A('realMfaVerify') + '>افتح حسابي</button>' +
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
        ? 'موقوف وفاضل ' + info.remaining + ' يوم محفوظة لحد ما يشتغل تاني.'
        : 'اشتراكك انتهى في ' + fmtSubDate(info.endsOn) + ' — ده كان آخر يوم.';
    const msg = isCoach
      ? 'أهلًا، اشتراكي كمدرب على GYMK Coach انتهى وعايز أجدد.'
      : 'أهلًا كابتن، اشتراكي على GYMK Coach انتهى وعايز أجدد.';
    return head + '<h1>' + title + '</h1>' +
      '<p class="sub" style="max-width:560px;margin:0 auto">أهلًا يا ' + name + ' — ' + dateText +
      ' حسابك مقفول عن ' + (isCoach ? 'لوحتك وبيانات متدربينك' : 'برنامجك وتسجيلاتك') +
      '. بياناتك محفوظة. التجديد يدوي مع ' + managerLabel + ' (' + esc(managerName) + ') بره التطبيق. أول ما يتجدد، حسابك هيفتح.</p></section>' +
      '<section class="card authForm" style="margin-top:14px;text-align:center">' +
      '<p class="sub">حسابك: <b>' + esc(REAL.profile ? REAL.profile.display_name : '') + '</b>' +
      (REAL.profile && REAL.profile.username ? ' • اسم المستخدم: <span dir="ltr">' + esc(REAL.profile.username) + '</span>' : '') + '</p>' +
      '<div class="row" style="justify-content:center;margin-top:16px">' +
      (waNum(lock.managerWhatsapp)
        ? waBtn(lock.managerWhatsapp, msg, 'جدّد مع ' + managerLabel + ' واتساب')
        : '<span class="small">كلّم ' + managerLabel + ' للتجديد، وبعدين حدّث.</span>') +
      '<button class="btn pri" ' + (REAL.busy ? 'disabled ' : '') + A('realGateRefresh') + '>جدّدت — افتح حسابي</button>' +
      '<button class="btn ghost" ' + A('realLogout') + '>تسجيل خروج</button></div>' + foot;
  }
  const map = {
    coachPending: ['حسابك مستني موافقة الماستر', 'طلبك وصل ✓ وجهازك (' + esc(REAL.deviceLabel) + ') اتسجل. اللوحة هتفتح بعد موافقة الماستر على حسابك وجهازك. كل مدرب: حساب واحد وجهاز واحد.'],
    coachRejected: ['طلب حساب المدرب اترفض', 'طلبك اترفض. ده غلط؟ كلّم الإدارة أو ادخل بحسابك الأصلي.'],
    coachDisabled: ['حساب المدرب موقوف', 'حسابك موقوف. بياناتك محفوظة لحد ما الماستر يفتحه تاني.'],
    coachDevicePending: ['الجهاز ده مستني موافقة الماستر', 'دخلت صح ✓ بس الجهاز ده (' + esc(REAL.deviceLabel) + ') مش جهازك المعتمد. كل مدرب له جهاز واحد. جهاز تاني محتاج موافقة الماستر: بديل أو إضافي.'],
    coachDeviceRejected: ['الماستر رفض الجهاز ده', 'طلب الجهاز (' + esc(REAL.deviceLabel) + ') اترفض. ادخل من جهازك المعتمد أو كلّم الماستر.'],
    coachDeviceRevoked: ['موافقة الجهاز اتلغت', 'الماستر لغى موافقة الجهاز (' + esc(REAL.deviceLabel) + '). ادخل من جهازك المعتمد أو اطلب موافقة على الجديد.'],
    disabled: ['حسابك موقوف', 'حسابك موقوف. برنامجك محفوظ. كلّم مدربك يفتحه تاني.'],
    pending: ['الجهاز مستني موافقة مدربك', 'دخلت صح ✓ بس الجهاز ده (' + esc(REAL.deviceLabel) + ') مستني موافقة مدربك. أول ما يوافق، دوس «حدّث» وبرنامجك هيظهر.'],
    rejected: ['الجهاز اترفض', 'المدرب رفض طلب الجهاز (' + esc(REAL.deviceLabel) + '). ده موبايلك؟ كلّم مدربك يوافق، وبعدين حدّث.'],
    revoked: ['موافقة الجهاز اتلغت', 'مدربك لغى موافقة الجهاز (' + esc(REAL.deviceLabel) + '). كلّم مدربك يوافق تاني، وبعدين حدّث.'],
    deviceError: ['ما قدرناش نتأكد من الجهاز', (REAL.gateMsg || 'حصلت مشكلة في تسجيل جهازك.') + ' اتأكد من النت وحدّث. فضلت كده؟ كلّم مدربك.']
  };
  const g = map[REAL.gate] || map.deviceError;
  return head + '<h1>' + g[0] + '</h1><p class="sub" style="max-width:560px;margin:0 auto">' + g[1] + '</p></section>' +
    '<section class="card authForm" style="margin-top:14px;text-align:center">' +
    (S.authError ? '<div class="errBox">' + esc(S.authError) + '</div>' : '') +
    '<p class="sub">حسابك: <b>' + esc(REAL.profile ? REAL.profile.display_name : '') + '</b>' +
    (REAL.profile && REAL.profile.username ? ' • اسم المستخدم: <span dir="ltr">' + esc(REAL.profile.username) + '</span>' : '') +
    (REAL.profile && REAL.profile.role === 'coach' ? ' • حد الأجهزة: ' + esc(REAL.profile.allowed_device_limit || 1) : '') + '</p>' +
    actions + foot;
}
vAuth = function(){
  syncAuthRole();
  const p = pendingProfile() || {};
  if(!REAL.configured){
    return '<div class="authWrap"><section class="card hero authHero"><div class="authLogo">G</div>' +
      '<h1>GYMK Coach</h1><p class="sub">الحسابات لسه مش شغالة.</p></section>' +
      '<section class="card authForm"><h2>لسه محتاج إعداد</h2>' +
      '<p class="sub">كلّم المسؤول يكمل الإعداد.</p>' +
      (REAL.inviteToken ? '<div class="okBox" style="margin-top:12px">ده لينك قديم. ادخل من «دخول المتدرب» باسم المستخدم وكلمة السر المؤقتة.</div>' : '') +
      '<p class="small" style="margin-top:12px">مفيش حسابات شغالة دلوقتي.</p></section></div>';
  }
  if(REAL.gate && (REAL.profile || REAL.gate === 'biometricRequired')) return gateScreenHtml();
  if(REAL.needsProfile){
    const internal = REAL.user && isInternalEmail(REAL.user.email);
    if(internal){
      // A trainee login without a profile: never auto-create one here.
      return '<div class="authWrap"><section class="card hero authHero"><div class="authLogo">G</div>' +
        '<h1>حسابك لسه مش مكتمل</h1><p class="sub" style="max-width:560px;margin:0 auto">حسابك لسه مش مربوط بمدرب. كلّم مدربك يكمله، وبعدين ادخل تاني.</p></section>' +
        '<section class="card authForm" style="margin-top:14px">' +
        (S.authError ? '<div class="errBox">' + esc(S.authError) + '</div>' : '') +
        '<button class="btn pri" style="width:100%;padding:15px" ' + A('realGateRefresh') + '>حدّث وحاول تاني</button>' +
        '<button class="btn ghost" style="width:100%;margin-top:8px" ' + A('realLogout') + '>تسجيل خروج</button>' +
        '</section></div>';
    }
    return '<div class="authWrap"><section class="card hero authHero"><div class="authLogo">G</div>' +
      '<h1>كمّل طلبك</h1><p class="sub">فاضل اسمك وواتسابك. بعد الحفظ هتستنى موافقة الماستر.</p></section>' +
      '<section class="card authForm">' +
      (S.authError ? '<div class="errBox">' + esc(S.authError) + '</div>' : '') +
      '<p class="sub"><b>مستني موافقة الماستر</b> — كل مدرب: حساب واحد وجهاز واحد.</p>' +
      '<div class="row">' + authField('realName', 'اسمك كمدرب', 'مثال: كابتن إسلام', 'text', p.name || '', 1) +
      authField('realWhats', 'رقم الواتساب (للتواصل)', '0100…', 'tel', p.whatsapp || '', 1) + '</div>' +
      '<p class="small" style="margin:10px 0">الواتساب للتواصل بس، وبيظهر لمتدربينك بس. الدخول باسم المستخدم وكلمة السر.</p>' +
      '<button class="btn pri" style="width:100%;padding:15px;font-size:15px" ' + A('realSaveProfile') + '>ابعت الطلب</button>' +
      '<button class="btn ghost" style="width:100%;margin-top:8px" ' + A('realLogout') + '>تسجيل خروج</button>' +
      '</section></div>';
  }
  const inviteNotice = REAL.inviteToken
    ? '<section class="card" style="margin-top:14px;border-color:rgba(251,191,36,.5)"><h2>فتحت لينك دعوة قديم</h2>' +
      '<p class="sub">اللينك القديم ما بيعملش حساب. ادخل من <b>«دخول المتدرب»</b> باسم المستخدم وكلمة السر المؤقتة. ما وصلوكش؟ كلّم مدربك.</p>' +
      '<div class="row" style="margin-top:10px"><button class="btn gold" ' + A('realRole','trainee') + '>دخول المتدرب</button>' +
      '<button class="btn ghost" ' + A('realCancelInvite') + '>تجاهل</button></div></section>'
    : (REAL.inviteInvalid
      ? '<section class="card" style="margin-top:14px;border-color:rgba(251,191,36,.5)"><h2>اللينك ده مش بصيغة صح</h2>' +
        '<p class="sub">اللينك غلط. اختار «دخول المدرب» أو «دخول المتدرب» تحت.</p>' +
        '<button class="btn gold" style="width:100%;margin-top:10px" ' + A('realCancelInvite') + '>تجاهل</button></section>'
      : '');
  const coachModeTabs =
    '<div class="authModes" role="tablist" aria-label="طريقة دخول المدرب">' +
      '<button type="button" class="btn ' + (REAL.authMode === 'signup' ? 'pri' : 'ghost') + '" ' + A('realAuthMode','signup') + '>حساب مدرب جديد</button>' +
      '<button type="button" class="btn ' + (REAL.authMode === 'password' ? 'pri' : 'ghost') + '" ' + A('realAuthMode','password') + '>عندي حساب</button>' +
      '<button type="button" class="btn ' + (REAL.authMode === 'magic' ? 'pri' : 'ghost') + '" ' + A('realAuthMode','magic') + '>لينك الإيميل</button>' +
    '</div>';
  const coachNameWhats =
    '<div class="row">' +
      authField('realName', 'اسمك كمدرب', 'مثال: كابتن إسلام', 'text', authDraftValue('name', p.name || ''), 1) +
      authField('realWhats', 'رقم الواتساب', '0100…', 'tel', authDraftValue('whatsapp', p.whatsapp || ''), 1) +
    '</div>';
  const coachForm = coachModeTabs + (REAL.authMode === 'signup'
    ? '<p class="small" style="margin:0 0 10px">بكود من الماستر بس. <b>الإيميل للتأكيد والاستعادة بس.</b> بعد التسجيل هتستنى موافقة الماستر على حسابك وجهازك.</p>' +
      '<div class="row"><div class="field half"><label class="f" for="coachInviteCode">كود الماستر</label>' +
      '<input class="inp" id="coachInviteCode" type="text" dir="ltr" style="text-align:left" placeholder="GYMK-XXXX-XXXX-XXXX" value="' +
      esc(authDraftValue('inviteCode', '')) + '" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false"></div>' +
      '<div class="field half"><label class="f" for="coachUsername">اسم المستخدم (للدخول)</label>' +
      '<input class="inp" id="coachUsername" type="text" dir="ltr" style="text-align:left" placeholder="coach.name" value="' +
      esc(authDraftValue('coachUsername', '')) + '" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false">' +
      '<span class="small">3–32 حرف إنجليزي صغير وأرقام و . _ -</span></div></div>' +
      coachNameWhats +
      '<div class="row">' +
        authField('realEmail', 'إيميلك (للتأكيد والاستعادة)', 'you@example.com', 'email', authDraftValue('email', p.email || ''), 1) +
      '</div>' +
      '<div class="row">' + passwordField('realPassword', 'كلمة السر', 'new-password', 1, true) +
        passwordField('realPassword2', 'أكد كلمة السر', 'new-password', 1) + '</div>' +
      '<p class="small" style="margin:0 0 10px">8 حروف على الأقل، حروف وأرقام. الكود مرة واحدة وصلاحيته 7 أيام. مربوط برقم؟ سجل بنفس الرقم.</p>' +
      '<button class="btn pri" style="width:100%;padding:15px;font-size:15px" ' + (REAL.busy ? 'disabled ' : '') + A('realPasswordSignup') + '>اعمل حسابي</button>'
    : REAL.authMode === 'password'
    ? '<div class="row"><div class="field half"><label class="f" for="realLoginId">اسم المستخدم أو الإيميل</label>' +
      '<input class="inp" id="realLoginId" type="text" dir="ltr" style="text-align:left" placeholder="username أو you@example.com" value="' +
      esc(authDraftValue('loginId', authDraftValue('coachUsername', p.email || ''))) + '" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false">' +
      '<span class="small">ادخل باسم المستخدم. الإيميل للماستر والحسابات القديمة.</span></div>' +
      passwordField('realPassword', 'كلمة السر', 'current-password', 1) + '</div>' +
      '<button class="btn pri" style="width:100%;padding:15px;font-size:15px" ' + (REAL.busy ? 'disabled ' : '') + A('realPasswordLogin') + '>ادخل</button>' +
      '<p class="small" style="margin:12px 0 6px">ما عندكش حساب؟ اطلب كود من الماستر وسجل من <b>«حساب مدرب جديد»</b>.</p>'
    : coachNameWhats +
      '<div class="row">' +
        authField('realEmail', 'إيميل المدرب', 'you@example.com', 'email', authDraftValue('email', p.email || ''), 1) +
      '</div>' +
      '<button class="btn pri" style="width:100%;padding:15px;font-size:15px" ' + (REAL.busy ? 'disabled ' : '') + A('realSendEmail') + '>ابعت لينك الدخول</button>' +
      '<p class="small" style="margin:12px 0 6px">لينك الإيميل للماستر والحسابات القديمة بس. جديد؟ سجل من <b>«حساب مدرب جديد»</b>.</p>');
  const traineeModeTabs =
    '<div class="authModes" role="tablist" aria-label="طريقة دخول المتدرب">' +
      '<button type="button" class="btn ' + (REAL.traineeAuthMode === 'login' ? 'pri' : 'ghost') + '" ' + A('realTraineeAuthMode','login') + '>عندي حساب</button>' +
      '<button type="button" class="btn ' + (REAL.traineeAuthMode === 'invite' ? 'pri' : 'ghost') + '" ' + A('realTraineeAuthMode','invite') + '>عندي كود دعوة</button>' +
    '</div>';
  const traineeForm = traineeModeTabs + (REAL.traineeAuthMode === 'invite'
    ? '<p class="small" style="margin:0 0 10px">حط الكود واعمل اسم مستخدم وكلمة سر. حسابك هيتربط بمدربك على طول.</p>' +
      '<div class="row"><div class="field half"><label class="f" for="traineeInviteCode">كود الدعوة</label>' +
      '<input class="inp" id="traineeInviteCode" type="text" dir="ltr" style="text-align:left" placeholder="GYMT-XXXX-XXXX-XXXX" value="' +
      esc(authDraftValue('traineeInviteCode', '')) + '" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false">' +
      '<span class="small">الصق رسالة الواتساب كلها وهنطلع الكود.</span></div>' +
      '<div class="field half"><label class="f" for="traineeInviteUsername">اسم المستخدم (للدخول)</label>' +
      '<input class="inp" id="traineeInviteUsername" type="text" dir="ltr" style="text-align:left" placeholder="mohamed.ali" value="' +
      esc(authDraftValue('traineeInviteUsername', '')) + '" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false">' +
      '<span class="small">3–32 حرف إنجليزي صغير وأرقام و . _ -</span></div></div>' +
      '<div class="row">' +
        authField('traineeInviteName', 'اسمك', 'مثال: محمد علي', 'text', authDraftValue('traineeInviteName', ''), 1) +
        authField('traineeInviteWhats', 'رقم الواتساب', '0100…', 'tel', authDraftValue('traineeInviteWhats', ''), 1) +
      '</div>' +
      '<div class="row">' + passwordField('traineeInvitePassword', 'اعمل كلمة سر', 'new-password', 1, true) +
        passwordField('traineeInvitePassword2', 'أكد كلمة السر', 'new-password', 1) + '</div>' +
      '<p class="small" style="margin:0 0 10px">8 حروف على الأقل، حروف وأرقام. الكود مرة واحدة وصلاحيته 7 أيام. مربوط برقم؟ سجل بنفس الرقم. أول جهاز هيتربط بيك، وأي جهاز جديد محتاج موافقة مدربك.</p>' +
      '<button class="btn gold" style="width:100%;padding:15px;font-size:15px" ' + (REAL.busy ? 'disabled ' : '') + A('realTraineeInviteSignup') + '>اعمل حسابي</button>'
    : '<div class="row"><div class="field half"><label class="f" for="traineeUsername">اسم المستخدم</label>' +
      '<input class="inp" id="traineeUsername" type="text" dir="ltr" style="text-align:left" placeholder="username" value="' +
      esc(authDraftValue('username', '')) + '" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false"></div>' +
      passwordField('traineePassword', 'كلمة السر', 'current-password', 1) + '</div>' +
      '<button class="btn gold" style="width:100%;padding:15px;font-size:15px" ' + (REAL.busy ? 'disabled ' : '') + A('realTraineeLogin') + '>ادخل</button>' +
      '<p class="small" style="margin:12px 0 6px">كلمة سر مؤقتة؟ هتغيّرها أول مرة. موبايل جديد؟ استنى موافقة مدربك. نسيتها؟ كلّم مدربك. معاك كود؟ دوس «عندي كود دعوة» فوق.</p>');
  return '<div class="authWrap"><section class="card hero authHero"><div class="authLogo">G</div>' +
    '<h1>GYMK Coach</h1><p class="sub" style="max-width:640px;margin:0 auto">المدرب يبعت البرنامج، والمتدرب يسجل تمرينه.</p></section>' +
    inviteNotice +
    '<section class="card authForm" style="margin-top:14px">' +
    (S.authError ? '<div class="errBox">' + esc(S.authError) + '</div>' : '') +
    (REAL.authMsg ? '<div class="okBox" style="margin-bottom:12px">' + esc(REAL.authMsg) + '</div>' : '') +
    '<div class="grid two authTabs" role="tablist" aria-label="دخول المدرب أو المتدرب" style="margin-bottom:14px">' +
      authTabBtn('coach', 'دخول المدرب', 'بكود من الماستر وموافقته.') +
      authTabBtn('trainee', 'دخول المتدرب', 'عندي حساب، أو عندي كود دعوة أعمل بيه حسابي.') +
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
  else REAL.authMsg = 'اتبعت اللينك ✓ افتحه من نفس الجهاز. حساب أو جهاز جديد؟ هتستنى موافقة الماستر. ما وصلش؟ بص في Spam.';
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
      message: err.message || error.message || 'ما ردتش. اتأكد من النت وجرب تاني.'};
  }
  if(data && (data.error || data.ok === false)){
    const err = data.error || data;
    throw {code: err.code || '', message: err.message || 'ما كملتش. جرب تاني.'};
  }
  return data || {};
}
async function signInPassword(){
  captureAuthDraft();
  const ident = coachLoginIdentifier(fieldVal('realLoginId'));
  const passwordEl = document.getElementById('realPassword');
  const password = passwordEl ? passwordEl.value : '';
  if(!ident.value){ S.authError = 'اكتب اسم المستخدم أو الإيميل.'; render(); return; }
  if(!password){ S.authError = 'اكتب كلمة السر.'; render(); return; }
  let email = ident.value;
  if(ident.kind === 'email'){
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || isInternalEmail(email)){
      S.authError = 'الإيميل غلط. راجعه أو ادخل باسم المستخدم.'; render(); return;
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
      ? 'البيانات غلط. نسيت كلمة السر؟ كلّم الماستر يعملك واحدة مؤقتة.'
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
  if(!waE164(whats)){ S.authError = 'اكتب واتسابك 0100… كل مدرب له حساب واحد.'; render(); return null; }
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || isInternalEmail(email)){
    S.authError = 'اكتب إيميلك الصح. ده للتأكيد والاستعادة بس.';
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
  REAL.authMsg = 'بنعمل حسابك…'; render();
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
    REAL.authMsg = 'اتعمل حسابك ✓ ادخل دلوقتي. حسابك وجهازك مستنيين موافقة الماستر.';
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
  if(!password){ S.authError = 'اكتب كلمة السر.'; render(); return; }
  REAL.authDraft = Object.assign({}, REAL.authDraft, {username});
  REAL.busy = true; S.authError = ''; REAL.authMsg = 'بنفتح حسابك…'; render();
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
  if(!waE164(whats)){ S.authError = 'اكتب واتسابك 0100… الدعوة مربوطة برقم؟ لازم نفس الرقم.'; render(); return; }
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
  REAL.authMsg = 'بنعمل حسابك…'; render();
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
    REAL.authMsg = 'اتعمل حسابك عند مدربك' + (result && result.coach_name ? ' كابتن ' + result.coach_name : '') + ' ✓ ادخل من «عندي حساب».';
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
      ? 'اتغيّرت ✓ ادخل بكلمة السر الجديدة'
      : 'اتغيّرت ✓ ادخل بيها من دلوقتي');
    await loadAccount(true);
  }catch(err){
    REAL.busy = false;
    S.authError = REAL.passwordChangedPendingComplete
      ? 'اتغيّرت، بس التأكيد ما كملش: ' + errAr(err, 'trainee') + ' دوس «احفظ وكمّل» تاني.'
      : errAr(err, REAL.profile && REAL.profile.role === 'coach' ? 'coach' : 'trainee');
    REAL.authMsg = '';
    render();
  }
}
async function setAccountPassword(){
  if(!REAL.user || !REAL.profile){ toast('ادخل الأول'); return; }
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
    ? 'اتحفظت ✓ ادخل بيها المرة الجاية.'
    : 'اتحفظت ✓ ادخل بيها المرة الجاية من غير لينك إيميل.';
  render();
  toast('اتحفظت ✓');
}
async function saveProfile(preset){
  // Coach profile only. Trainee profiles are created by the coach through
  // the coach-trainee-admin Edge Function; this path must never create one.
  if(REAL.user && isInternalEmail(REAL.user.email)){
    S.authError = 'كلّم مدربك يكمل حسابك.';
    REAL.needsProfile = true; render(); return false;
  }
  const p = preset || pendingProfile() || {};
  const name = (preset ? p.name : fieldVal('realName') || p.name || '').trim();
  const whatsRaw = preset ? p.whatsapp : fieldVal('realWhats') || p.whatsapp || '';
  if(name.length < 2){ S.authError = 'اكتب اسمك كمدرب الأول.'; REAL.needsProfile = true; render(); return false; }
  if(!waE164(whatsRaw)){ S.authError = 'اكتب واتسابك 0100… كل مدرب له حساب واحد.'; REAL.needsProfile = true; render(); return false; }
  const row = {id: REAL.user.id, role:'coach', display_name: name, whatsapp_e164: waE164(whatsRaw),
    email: REAL.user.email && !isInternalEmail(REAL.user.email) ? String(REAL.user.email).toLowerCase() : null};
  const {data, error} = await REAL.sb.from('profiles').insert(row).select().single();
  if(error){
    if(String(error.code) === '23505'){
      const got = await REAL.sb.from('profiles').select('*').eq('id', REAL.user.id).maybeSingle();
      if(got.data){ REAL.profile = got.data; REAL.needsProfile = false; return true; }
      S.authError = 'الرقم ده مستخدم في حساب تاني. كل مدرب له حساب واحد.';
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
    if(dec.error) REAL.workoutAiError = 'قراراتك على الاقتراحات لسه مش بتتحفظ هنا.';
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
  if(REAL.rolePreview === 'trainee' && isMasterProfile(REAL.profile)){ S.mode = 'trainee'; S.screen = 'trainee'; }
  else { S.mode = 'coach'; if(S.screen === 'trainee' && !S.selTrainee) S.screen = 'dash'; }
  if(!S.selTrainee || !trainees.find(t => t.id === S.selTrainee)) S.selTrainee = trainees.length ? trainees[0].id : null;
  S.aiTrainee = S.selTrainee;
  loadChatUnread(); /* شارة الشات الحمرا تظهر من أول ما يفتح، مش بعد 30 ثانية */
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
    : {name: 'لسه من غير مدرب', contact:'', whatsapp:''};
  S.account = {role:'trainee', traineeId: me, name: REAL.profile.display_name};
  S.mode = 'trainee'; S.screen = 'trainee'; S.selTrainee = me; S.trialTraineeId = me;
  loadChatUnread(); /* شارة الشات الحمرا تظهر من أول ما يفتح، مش بعد 30 ثانية */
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
      REAL.gateMsg = 'ما قدرناش نتأكد من جهازك، فوقفنا التحميل.';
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
  REAL.rolePreview = null;
  if(REAL.chat) REAL.chat = {traineeId:null, messages:[], unread:0, unreadBy:{}, loading:false, error:''};
  S.account = null; trainees = []; S.screen = 'dash'; S.mode = 'coach'; S.railSection = null;
  REAL.authRole = keepInvite ? 'trainee' : (prevRole === 'trainee' ? 'trainee' : 'coach');
  clearPending();
  if(keepInvite){
    REAL.inviteToken = keepInvite; REAL.authRole = 'trainee';
    savePendingInvite({token: keepInvite, role:'trainee'});
    S.authError = '';
    REAL.authMsg = 'سجلت خروج ✓';
  }
  render(); window.scrollTo({top:0});
}

switchAccount = function(){ if(isMasterProfile(REAL.profile)) cycleRolePreview(); else logout(); };

/* ---------- invite / publish / logs ---------- */
createInvite = async function(){
  const name = fieldVal('inviteName'), phone = fieldVal('invitePhone');
  if(!name){ toast('اكتب اسم العميل الأول'); const el = document.getElementById('inviteName'); if(el) el.focus(); return; }
  if(phone && !waE164(phone)){ toast('الرقم غلط. اكتبه 0100… أو سيبه فاضي'); return; }
  const {data, error} = await REAL.sb.rpc('create_invite', {
    p_trainee_name: name, p_trainee_whatsapp: waE164(phone), p_expires_days: 7});
  if(error){ toast(errAr(error)); return; }
  const row = Array.isArray(data) ? data[0] : data;
  const link = inviteLink(row.token);
  S.pendingInvite = {code: row.token, link, name, phone, traineeId: null,
    coachName: REAL.profile.display_name,
    status: 'صالحة لحد ' + new Date(row.expires_at).toLocaleDateString('ar-EG')};
  S.inviteCode = link; S.authCode = row.token;
  render();
  jumpTo(S.screen === 'assign' ? 'as-new' : 'dash-invite');
  toast('اتعمل لينك قديم لـ ' + name + ' للنسخ بس');
};
inviteText = function(){
  const inv = S.pendingInvite;
  if(!inv) return S.inviteCode;
  const coach = String(inv.coachName || '').replace(/^كابتن\s+/, '');
  return 'أهلًا ' + inv.name + '، أنا كابتن ' + coach + '.\n' +
    'ده لينك برنامجك على GYMK Coach:\n' + inv.link + '\n' +
    'افتح اللينك وسجل.\n' +
    'كود الدعوة:\n' + inv.code;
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
  copyInvitePart(code, 'اتنسخ الكود ✓', 'انسخ الكود يدويًا');
};
copyInviteLink = function(){
  const link = S.pendingInvite ? S.pendingInvite.link : S.inviteCode;
  copyInvitePart(link, 'اتنسخ اللينك ✓', 'انسخ اللينك يدويًا');
};
copyInvite = function(){ copyInviteLink(); };
copyInviteText = function(){
  copyInvitePart(inviteText(), 'اتنسخت الرسالة ✓',
    'انسخها يدويًا');
};
tryInviteAsTrainee = function(){
  toast('اعمل الحساب من «اعمل حساب متدرب» وابعت البيانات واتساب');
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
  setTimeout(() => toast('اتبعت البرنامج ✓ هيظهر عند المتدرب'), 400);
};

const _approveSplitAndSendLocal = approveSplitAndSend;
approveSplitAndSend = async function(ctx, name){
  const key = splitSendKey(ctx, name);
  if(S.splitSendBusy || S.splitSendDone[key]) return;
  const prep = prepareSplitProgramme(ctx, name);
  if(prep.error) throw new Error(prep.error);
  if(!REAL.profile || !isCoachLikeProfile(REAL.profile)){
    throw new Error('ادخل كمدرب معتمد الأول');
  }
  const t = prep.t, programme = prep.programme;
  if(t.programSent){
    const ok = await askConfirm(
      '' + t.name + ' عنده جدول حاليًا. «' + name + '» هيحل محله. تكمل؟',
      {title:'نبدّل الجدول؟', confirmLabel:'احفظ وابعت', cancelLabel:'خليه زي ما هو'});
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
    toast('اتبعت جدول «' + name + '» لـ ' + t.name + ' ✓');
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
    .then(({error}) => { if(error) toast('التسجيل ما اتحفظش — ' + errAr(error)); });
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
    if(error) toast('إنهاء اليوم ما وصلش — ' + errAr(error));
    else toast('وصل لمدربك ✓');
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
    toast('دي معاينة. المتدرب يسجل من حسابه'); return;
  }
  _nutriCheck(tid, label, delta);
  if(REAL.coach){
    const t = trainees.find(x => x.id === tid);
    const {error} = await REAL.sb.from('check_ins').insert({
      trainee_id: tid, coach_id: REAL.coach.id, nutrition_adherence: t ? t.nutriAdh : null, notes: label});
    if(error) toast('المتابعة ما اتحفظتش — ' + errAr(error));
  }
};
logWeight = async function(tid){
  if(!REAL.profile || REAL.profile.role !== 'trainee' || tid !== REAL.profile.id){
    toast('دي معاينة. المتدرب يسجل من حسابه'); return;
  }
  const v = parseFloat(document.getElementById('wLog').value);
  _logWeight(tid);
  if(v && REAL.coach){
    const {error} = await REAL.sb.from('check_ins').insert({trainee_id: tid, coach_id: REAL.coach.id, weight_kg: v});
    if(error) toast('الوزن ما اتحفظش — ' + errAr(error));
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
  if(!a){ toast('اكتب وزن وطول وعمر صح الأول'); return null; }
  const p = S.assess, name = (p.name || '').trim() || 'عميل جديد';
  const whatsapp = String(p.whatsapp || '').trim();
  const list = pendingAssessments().filter(x => x.name !== name);
  list.push({name, whatsapp, goal: a.goal, level: p.exp, days: +p.trainDays || 3,
    constraint: p.medNotes || (p.flags.length ? p.flags.join('، ') : 'جديد — تقييم'),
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
  toast('اتحفظ تقييم ' + saved.name + ' ✓ دوس «اعمل دعوة» وابعتها واتساب. مفيش حاجة اتبعتت لوحدها');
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
  toast('اتحفظ تقييم ' + saved.name + ' ✓ اعمل الحساب وابعت البيانات بنفسك');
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
      '<h2>لسه من غير مدرب</h2>' +
      '<p class="sub" style="max-width:540px;margin:0 auto">حسابك لسه مش مربوط بمدرب. كلّم مدربك يكمله وبعدين حدّث. معاك لينك قديم؟ الصقه تحت.</p>' +
      (S.authError ? '<div class="errBox" style="margin-top:12px">' + esc(S.authError) + '</div>' : '') +
      '<div class="row" style="margin-top:16px"><div class="field" style="flex:1;min-width:200px">' +
      '<label class="f" for="realInviteCode2">لينك قديم أو كود (اختياري)</label>' +
      '<input class="inp" id="realInviteCode2" placeholder="الصق الرسالة أو اللينك أو الكود"></div>' +
      '<button class="btn gold" style="margin-top:18px" ' + A('realRedeemManual') + '>اربط حسابي</button></div>' +
      '<div class="row" style="justify-content:center;margin-top:14px">' +
      '<button class="btn pri" ' + A('realRefresh') + '>حدّث</button>' +
      '<button class="btn" ' + A('go','lib') + '>مكتبة التمارين</button>' +
      '<button class="btn ghost" ' + A('realLogout') + '>تسجيل خروج</button></div></section>';
  }

  if(!trainees.length)
    return '<section class="card waitCard"><h2>لسه مفيش متدربين</h2>' +
      '<p class="sub">اعمل حساب متدرب من الرئيسية وابعت البيانات واتساب.</p>' +
      '<button class="btn pri" style="margin-top:14px" ' + A('go','dash') + '>اعمل حساب متدرب</button></section>';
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
    throw {code: err.code || error.code || '', message: err.message || error.message || 'ما ردتش. جرب تاني.'};
  }
  if(data && (data.error || data.ok === false)){
    const err = data.error || data;
    throw {code: err.code || '', message: err.message || 'ما كملتش. جرب تاني.'};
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
  if(whats && !waE164(whats)){ REAL.credError = 'الرقم غلط. اكتبه 0100… أو سيبه فاضي.'; render(); return; }
  const uErr = usernameError(username);
  if(uErr){ REAL.credError = uErr; render(); return; }
  const pErr = validateNewPassword(temp, null);
  if(pErr){ REAL.credError = 'كلمة السر المؤقتة: ' + pErr + ' أو ولّد واحدة قوية.'; render(); return; }
  await adminAction('create', async () => {
    const data = await invokeAdmin({action:'create_trainee', name, whatsapp: waE164(whats), username, temp_password: temp});
    const traineeId = data.trainee_id || data.id || (data.profile && data.profile.id) ||
      (data.trainee && data.trainee.id) || null;
    // Temp password lives only in this in-memory panel until dismissed.
    REAL.credSuccess = {kind:'create', name, username, tempPassword: temp, whatsapp: whats, traineeId};
    REAL.credDraft = {};
    return data;
  }, 'اتعمل حساب ' + name + ' ✓ ابعت البيانات من الكارت تحت',
  () => jumpTo(S.screen === 'assign' ? 'as-new' : 'dash-invite'));
}
async function resetTraineePassword(id){
  captureResetDraft(id);
  const t = trainees.find(x => x.id === id);
  if(!t) return;
  const temp = String(REAL.resetDraft[id] || '');
  const pErr = validateNewPassword(temp, null);
  if(pErr){ REAL.adminError = 'كلمة السر المؤقتة الجديدة: ' + pErr + ' أو ولّد واحدة قوية.'; render(); return; }
  if(!(await askConfirm('كلمة سر مؤقتة جديدة لـ ' + t.name + '؟ الحالية هتقف، وهيغيّر الجديدة أول دخول.', {confirmLabel:'اعملها', danger:true}))) return;
  await adminAction('reset-' + id, async () => {
    const data = await invokeAdmin({action:'reset_trainee_password', trainee_id: id, temp_password: temp});
    REAL.credSuccess = {kind:'reset', name: t.name, username: t.username || '', tempPassword: temp,
      whatsapp: t.whatsapp || '', traineeId: id};
    REAL.resetFor = null; delete REAL.resetDraft[id];
    return data;
  }, 'اتعملت ✓ ابعتها من الكارت تحت',
  () => jumpTo(S.screen === 'tdetail' ? 'td-account' : 'dash-invite'));
}
async function setTraineeAccess(id, disabled){
  const t = trainees.find(x => x.id === id);
  if(!t) return;
  if(disabled && !(await askConfirm('توقف دخول ' + t.name + '؟ بياناته محفوظة لحد ما تفتحه تاني.', {confirmLabel:'وقف الدخول', danger:true}))) return;
  await adminAction('access-' + id,
    () => invokeAdmin({action:'set_trainee_access', trainee_id: id, disabled: !!disabled}),
    disabled ? 'اتوقف دخول ' + t.name + ''
             : 'اتفتح دخول ' + t.name + ' ✓');
}
async function deviceAction(action, rowId, traineeId){
  const t = trainees.find(x => x.id === traineeId);
  const who = t ? t.name : 'المتدرب';
  if(action === 'reject_device' && !(await askConfirm('ترفض جهاز ' + who + '؟ مش هيقدر يدخل منه.', {confirmLabel:'ارفض', danger:true}))) return;
  if(action === 'revoke_device' && !(await askConfirm('تلغي موافقة جهاز ' + who + '؟ دخوله منه هيقف.', {confirmLabel:'الغي الموافقة', danger:true}))) return;
  const msgs = {approve_device:'اتوافق على جهاز ' + who + ' ✓',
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
    '<p class="small" style="color:#d1fae5;margin:0 0 10px">ابعت البيانات دلوقتي. كلمة السر هنا بس ومش بتتخزن، وهتختفي لما تدوس «بعتها». هيغيّرها أول دخول.</p>' +
    (c.username
      ? '<span class="small" style="display:block">اسم المستخدم:</span>' +
        '<div class="row" style="margin:4px 0 10px"><span class="tag c inviteCodeBig" dir="ltr">' + esc(c.username) + '</span>' +
        '<button class="btn sm" ' + A('realCopyCred','username') + '>انسخ اسم المستخدم</button></div>'
      : '<div class="noteBox" style="margin-bottom:10px">حساب قديم. أكّد هيدخل بإيه الأول.</div>') +
    '<span class="small" style="display:block">كلمة السر المؤقتة:</span>' +
    '<div class="row" style="margin:4px 0 10px"><span class="tag c inviteCodeBig" dir="ltr">' + esc(c.tempPassword) + '</span>' +
    '<button class="btn sm" ' + A('realCopyCred','temp') + '>انسخ كلمة السر</button></div>' +
    '<div class="row">' +
    (waNum(c.whatsapp) ? waBtn(c.whatsapp, msg, 'ابعت البيانات واتساب لـ ' + esc(c.name.split(' ')[0]), 'sm')
      : '<span class="small">مفيش واتساب. انسخ الرسالة وابعتها بنفسك.</span>') + chatBtn(c.traineeId, 'sm') +
    '<button class="btn sm" ' + A('realCopyCred','message') + '>انسخ الرسالة</button>' +
    '<button class="btn sm ghost" ' + A('realDismissCred') + '>بعتها — اخفيها</button>' +
    '</div></div>';
}
function legacyInviteHtml(){
  const inv = S.pendingInvite;
  if(!inv) return '';
  return '<details class="legacyInvite" style="margin-top:14px"><summary>لينك قديم لـ ' + esc(inv.name) + '</summary>' +
    '<p class="small" style="margin:8px 0">الحالة: ' + esc(inv.status) + '. اللينك القديم ما بيعملش حساب جديد. ده للنسخ بس.</p>' +
    '<span class="small" style="display:block">اللينك القديم:</span><span class="tag c inviteCodeBig" dir="ltr">' + esc(inv.link || S.inviteCode) + '</span>' +
    '<span class="small" style="display:block;margin-top:8px">كود الدعوة:</span><span class="tag c inviteCodeBig" dir="ltr">' + esc(inv.code) + '</span>' +
    '<div class="row" style="margin-top:11px">' +
    '<button class="btn sm" ' + A('copyInviteCode') + '>انسخ الكود</button>' +
    '<button class="btn sm" ' + A('copyInviteLink') + '>انسخ اللينك</button>' +
    '<button class="btn sm" ' + A('copyInviteText') + '>انسخ الرسالة</button></div></details>';
}
function traineeInviteMessage(name, code){
  const coach = REAL.profile ? String(REAL.profile.display_name || '').replace(/^كابتن\s+/, '') : '';
  const who = String(name || '').trim();
  return 'أهلًا' + (who ? ' ' + who : '') + '، أنا كابتن ' + coach + '.\n' +
    'اعمل حسابك كمتدرب عندي على GYMK Coach.\n' +
    'اللينك:\n' + coachInviteLink() + '\n' +
    'كود الدعوة:\n' + code + '\n' +
    'كده:\n' +
    '1) افتح اللينك اللي فوق.\n' +
    '2) اختار «دخول المتدرب».\n' +
    '3) دوس «عندي كود دعوة».\n' +
    '4) حط الكود واسمك وواتسابك، واعمل اسم مستخدم وكلمة سر.\n' +
    'الكود مرة واحدة وصلاحيته 7 أيام. أول جهاز هيتربط بيك، وأي جهاز جديد محتاج موافقتي.';
}
function traineeInviteHtml(){
  const d = REAL.traineeInviteDraft || {};
  const link = coachInviteLink();
  const inv = REAL.traineeInviteCode;
  const busy = !!REAL.traineeInviteBusy;
  return '<section class="card hero masterInvite" id="trainee-invite" style="margin-bottom:14px">' +
    '<h3 style="font-size:17px;margin-bottom:6px">1) دعوة لمتدرب</h3>' +
    '<p class="sub">اعمل كود وابعت اللينك والكود واتساب. المتدرب يسجل بنفسه ويتربط بيك على طول. كتبت رقمه؟ الكود هيتربط بيه ولازم يسجل بنفس الرقم.</p>' +
    (REAL.traineeInviteError ? '<div class="errBox" role="alert" style="margin:12px 0 0">' + esc(REAL.traineeInviteError) + '</div>' : '') +
    '<div class="row" style="margin-top:14px;align-items:end">' +
      '<div class="field masterInviteField"><label class="f" for="traineeInviteCoachName">اسم المتدرب (اختياري)</label>' +
      '<input class="inp" id="traineeInviteCoachName" type="text" placeholder="مثال: محمد علي" value="' + esc(d.name || '') + '" autocomplete="off" ' + AIn('realTraineeInviteInput','name') + '></div>' +
      '<div class="field masterInviteField"><label class="f" for="traineeInviteCoachWhats">واتساب المتدرب (اختياري)</label>' +
      '<input class="inp" id="traineeInviteCoachWhats" type="tel" inputmode="tel" placeholder="0100…" value="' + esc(d.whatsapp || '') + '" autocomplete="off" ' + AIn('realTraineeInviteInput','whatsapp') + '></div>' +
    '</div>' +
    '<div class="row" style="margin-top:12px">' +
      '<button type="button" class="btn pri" ' + (busy ? 'disabled ' : '') + A('realTraineeCreateInvite') + '>' +
      (busy ? 'جاري إنشاء الكود…' : 'اعمل دعوة لمتدرب') + '</button>' +
    '</div>' +
    (inv
      ? '<div class="okBox" style="margin-top:14px"><h3 style="margin:0 0 6px">الكود جاهز ✓</h3>' +
        '<p class="small" style="color:#d1fae5;margin:0 0 10px">مرة واحدة، صالح لحد ' + esc(fmtDateTime(inv.expiresAt)) + '.' +
        (inv.whatsapp ? ' مربوط برقمه، ولازم يسجل بنفس الرقم.' : ' مش مربوط برقم، فأي حد معاه الكود يقدر يستخدمه ويرتبط بيك.') +
        ' ابعته دلوقتي، مش هيظهر تاني.</p>' +
        '<span class="small" style="display:block">اللينك:</span>' +
        '<span class="tag c inviteCodeBig" dir="ltr" style="margin:4px 0 10px">' + esc(link) + '</span>' +
        '<span class="small" style="display:block">الكود:</span>' +
        '<span class="tag c inviteCodeBig" dir="ltr" style="margin:4px 0 10px">' + esc(inv.code) + '</span>' +
        '<div class="row">' +
          '<button type="button" class="btn wa" ' + A('realTraineeInviteWhatsApp') + '>ابعت الدعوة واتساب</button>' +
          '<button type="button" class="btn" ' + A('realTraineeInviteCopy','code') + '>انسخ الكود</button>' +
          '<button type="button" class="btn" ' + A('realTraineeInviteCopy','link') + '>انسخ اللينك</button>' +
          '<button type="button" class="btn" ' + A('realTraineeInviteCopy','message') + '>انسخ الرسالة</button>' +
          '<button type="button" class="btn ghost" ' + A('realTraineeDismissInvite') + '>بعتها — اخفيه</button>' +
        '</div></div>'
      : '<p class="small" style="margin:12px 0 0">اعمل الدعوة الأول، وبعدها ابعتها من هنا.</p>') +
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
    REAL.traineeInviteError = 'الرقم غلط. اكتبه 0100… أو سيبه فاضي.';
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
    toast('اتعمل الكود ✓ ابعته من الكارت تحت');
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
      ? 'اكتب رقمه الأول، أو انسخ وابعت بنفسك.'
      : 'الرقم غلط. اكتبه 0100… وبعدين ابعت.';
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
  toast('فتحنا واتساب ✓ راجع ودوس إرسال');
}
function createTraineeHtml(){
  const d = REAL.credDraft || {};
  const busy = REAL.adminBusy === 'create';
  return traineeInviteHtml() + credSuccessHtml() +
    (REAL.credError ? '<div class="errBox">' + esc(REAL.credError) + '</div>' : '') +
    '<h3 id="cred-create" style="font-size:17px">2) حساب بنفسك</h3>' +
    '<p class="sub" style="margin-bottom:11px">اكتب اسمه وواتسابه واسم مستخدم وكلمة سر مؤقتة، وابعتها واتساب. هيغيّرها أول دخول، وجهازه الجديد محتاج موافقتك.</p>' +
    '<div class="row">' +
    '<div class="field" style="flex:2;min-width:160px"><label class="f" for="credName">اسم المتدرب</label>' +
    '<input class="inp" id="credName" placeholder="مثال: محمد علي" value="' + esc(d.name || '') + '" autocomplete="off"></div>' +
    '<div class="field" style="min-width:140px"><label class="f" for="credWhats">رقم واتساب المتدرب</label>' +
    '<input class="inp" id="credWhats" type="tel" placeholder="0100…" value="' + esc(d.whatsapp || '') + '" autocomplete="off"></div></div>' +
    '<div class="row" style="margin-top:8px">' +
    '<div class="field" style="min-width:160px"><label class="f" for="credUsername">اسم المستخدم (للدخول)</label>' +
    '<input class="inp" id="credUsername" type="text" dir="ltr" style="text-align:left" placeholder="mohamed.ali" value="' +
    esc(d.username || '') + '" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false">' +
    '<span class="small">3–32 حرف إنجليزي صغير وأرقام و . _ -</span></div>' +
    '<div class="field" style="min-width:180px"><label class="f" for="credTempPass">كلمة السر المؤقتة</label>' +
    '<div class="passWrap"><input class="inp" id="credTempPass" type="password" dir="ltr" placeholder="••••••••" value="' +
    esc(d.tempPassword || '') + '" autocomplete="new-password">' +
    '<button type="button" class="btn sm ghost passToggle" aria-label="إظهار أو إخفاء كلمة السر المؤقتة" ' + A('realTogglePassword','credTempPass') + '>إظهار</button></div>' +
    '<span class="small">هيغيّرها أول دخول. مش بتتخزن عندك.</span></div></div>' +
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
    'حسابك على GYMK Coach جاهز، هبعتلك بياناته هنا.\n' +
    'اللينك:\n' + (inv.link || appBase()) + '\n' +
    'ادخل من «دخول المتدرب»، وأول مرة هتغيّر كلمة السر.';
};
const DEVICE_STATUS_AR = {approved:'معتمد ✓', pending:'مستني موافقتك', rejected:'اترفض', revoked:'اتلغت موافقته'};
function deviceRowHtml(d, t){
  const busy = !!REAL.adminBusy;
  const tagCls = d.status === 'approved' ? 'g' : d.status === 'pending' ? 'y' : 'r';
  const when = d.status === 'pending'
    ? 'طلب: ' + fmtDateTime(d.created_at)
    : (d.last_seen_at ? 'آخر ظهور: ' + fmtDateTime(d.last_seen_at)
      : d.approved_at ? 'اتعتمد: ' + fmtDateTime(d.approved_at) : 'اتسجل: ' + fmtDateTime(d.created_at));
  let acts = '';
  if(d.status === 'pending')
    acts = '<button class="btn sm pri" ' + (busy ? 'disabled ' : '') + A('realDeviceAction','approve_device',d.id,t.id) + '>وافق على الجهاز</button>' +
      '<button class="btn sm danger" ' + (busy ? 'disabled ' : '') + A('realDeviceAction','reject_device',d.id,t.id) + '>ارفض</button>';
  else if(d.status === 'approved')
    acts = '<button class="btn sm danger" ' + (busy ? 'disabled ' : '') + A('realDeviceAction','revoke_device',d.id,t.id) + '>الغي الموافقة</button>';
  else
    acts = '<button class="btn sm" ' + (busy ? 'disabled ' : '') + A('realDeviceAction','approve_device',d.id,t.id) + '>وافق تاني</button>';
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
      : '<span class="tag y">حساب قديم</span>') +
    '<span class="tag ' + (claimed ? 'g' : 'y') + '">' + (claimed ? 'دخل ✓' : 'لسه ما دخلش') + '</span>' +
    '<span class="tag ' + (t.accessDisabled ? 'r' : 'g') + '">' + (t.accessDisabled ? 'الدخول موقوف' : 'الدخول شغال') + '</span>' +
    (t.mustChangePassword ? '<span class="tag y">لسه ما غيّرش كلمة السر</span>' : '') +
    '</div>' +
    '<div class="kv"><span>آخر دخول</span><b>' + (t.lastLoginAt ? esc(fmtDateTime(t.lastLoginAt)) : 'لسه ما دخلش') + '</b></div>' +
    '<div class="kv"><span>الأجهزة</span><b>' +
    (devices.length ? devices.filter(x => x.status === 'approved').length + ' معتمد من ' + devices.length
                    : 'مفيش جهاز لسه') + '</b></div>';
  if(REAL.devicesError)
    h += '<div class="noteBox" style="margin-top:8px">الأجهزة ما ظهرتش: ' + esc(REAL.devicesError) + '</div>';
  else if(devices.length)
    h += '<div class="deviceList">' + devices.map(d => deviceRowHtml(d, t)).join('') + '</div>';
  else
    h += '<p class="small" style="margin-top:6px">أول دخول هيظهر هنا طلب موافقة على جهازه.</p>';
  h += '<div class="row" style="margin-top:10px">' +
    '<button class="btn sm gold" ' + (busy ? 'disabled ' : '') + A('realResetToggle', t.id) + '>' +
    (REAL.resetFor === t.id ? 'اقفل' : 'كلمة سر مؤقتة جديدة') + '</button>' +
    (t.accessDisabled
      ? '<button class="btn sm pri" ' + (busy ? 'disabled ' : '') + A('realSetAccess', t.id, false) + '>افتح دخوله</button>'
      : '<button class="btn sm danger" ' + (busy ? 'disabled ' : '') + A('realSetAccess', t.id, true) + '>اوقف دخوله</button>') +
    '</div>';
  if(REAL.resetFor === t.id){
    h += '<div class="resetBox"><label class="f" for="resetPass-' + t.id + '">كلمة سر مؤقتة لـ ' + esc(t.name) + '</label>' +
      '<div class="passWrap"><input class="inp" id="resetPass-' + t.id + '" type="password" dir="ltr" placeholder="••••••••" value="' +
      esc(REAL.resetDraft[t.id] || '') + '" autocomplete="new-password">' +
      '<button type="button" class="btn sm ghost passToggle" aria-label="إظهار أو إخفاء كلمة السر المؤقتة" ' + A('realTogglePassword','resetPass-' + t.id) + '>إظهار</button></div>' +
      '<p class="small" style="margin:6px 0">الحالية هتقف، وهيغيّر الجديدة أول دخول. مش بتتخزن عندك.</p>' +
      '<div class="row"><button class="btn sm gold" ' + A('realGenResetTemp', t.id) + '>ولّد كلمة سر قوية</button>' +
      '<button class="btn sm pri" ' + (busy ? 'disabled ' : '') + A('realResetPassword', t.id) + '>اعتمدها</button></div></div>';
  }
  return h + '</div>';
}
function pendingDevicesHtml(){
  if(!REAL.pendingDevices.length) return '';
  return '<section class="card" style="margin-bottom:12px;border-color:rgba(251,191,36,.55)">' +
    '<h2>طلبات أجهزة (' + REAL.pendingDevices.length + ')</h2>' +
    '<p class="sub" style="margin-bottom:10px">وافق بس على جهاز متأكد إنه بتاع المتدرب.</p>' +
    REAL.pendingDevices.map(d => {
      const t = trainees.find(x => x.id === d.user_id) || {id: d.user_id, name: 'متدرب'};
      return '<div class="deviceRow"><div style="flex:1;min-width:150px"><b>' + esc(t.name) + '</b>' +
        (t.username ? ' <span class="small" dir="ltr">' + esc(t.username) + '</span>' : '') +
        '<span class="small" style="display:block">' + esc(d.label || 'جهاز من غير اسم') +
        ' • طلب: ' + esc(fmtDateTime(d.created_at)) + '</span></div>' +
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
     '<div class="kv"><span>الاشتراك</span><b>' + esc(REAL.subscriptionsReady ? subState.label : 'لسه مش شغال') +
      (subState.remaining !== null && subState.state !== 'expired' && subState.state !== 'none'
        ? ' • فاضل ' + subState.remaining + ' يوم' : '') + '</b></div>' +
    '<div style="margin:12px 0 4px" class="row"><span class="small" style="font-weight:800">الالتزام ' + t.adherence + '٪</span><span class="spacer"></span><span class="small">آخر تمرين: ' + esc(t.last) + '</span></div>' +
    '<div class="bar"><i style="width:' + t.adherence + '%"></i></div>' +
    '<div class="kv" style="margin-top:8px"><span>البرنامج الحالي</span><b>' +
    (t.programSent === false ? 'لسه ما اتعملش — مستني جدولك' : esc(t.program.name)) + '</b></div>' +
    '<div class="kv"><span>ملحوظة الحالة</span><b>' + esc(t.constraint) + '</b></div>' +
    traineeAccountHtml(t) +
    '<div class="row" style="margin-top:12px"><button class="btn pri sm" ' + A('openTDetail', t.id) + '>متابعة</button>' +
    '<button class="btn sm" ' + A('previewAs', t.id) + '>شوف شاشته</button>' +
    '<button class="btn sm" ' + A('buildFor', t.id) + '>' + (t.programSent === false ? 'اعمل جدوله' : 'عدّل برنامجه') + '</button></div></article>';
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
          A('realMasterCoachDevice','approve_coach_device',d.id,'replacement') + '>وافق كبديل</button>' +
        '<button class="btn sm gold" ' + (busy ? 'disabled ' : '') +
          A('realMasterCoachDevice','approve_coach_device',d.id,'extra') + '>وافق كإضافي</button>' +
        '<button class="btn sm danger" ' + (busy ? 'disabled ' : '') +
          A('realMasterCoachDevice','reject_coach_device',d.id,'') + '>ارفض</button>';
    else if(d.status === 'approved')
      acts = '<button class="btn sm danger" ' + (busy ? 'disabled ' : '') +
        A('realMasterCoachDevice','revoke_coach_device',d.id,'') + '>الغي الموافقة</button>';
    else
      acts = '<button class="btn sm" ' + (busy ? 'disabled ' : '') +
        A('realMasterCoachDevice','approve_coach_device',d.id,'replacement') + '>وافق كبديل</button>' +
        '<button class="btn sm gold" ' + (busy ? 'disabled ' : '') +
        A('realMasterCoachDevice','approve_coach_device',d.id,'extra') + '>وافق كإضافي</button>';
  }
  return '<div class="deviceRow"><div style="flex:1;min-width:160px">' +
    '<b>' + esc(d.label || 'جهاز من غير اسم') + '</b> <span class="tag ' + tagCls + '">' +
    (DEVICE_STATUS_AR[d.status] || esc(d.status)) + '</span>' +
    '<span class="small" style="display:block">طلب: ' + esc(fmtDateTime(d.created_at)) +
    (d.last_seen_at ? ' • آخر ظهور: ' + esc(fmtDateTime(d.last_seen_at)) : '') +
    (d.device_id ? ' • <span dir="ltr">…' + esc(String(d.device_id).slice(-6)) + '</span>' : '') +
    '</span></div><div class="row">' + acts + '</div></div>';
}
function coachInviteLink(){
  return String(appBase() || '').split('#')[0];
}
function coachInviteMessage(name, code){
  const coachName = String(name || '').trim();
  return 'أهلًا كابتن' + (coachName ? ' ' + coachName : '') + '، بدعوك تجرب GYMK Coach لبرامج متدربينك ومتابعتهم.\n' +
    'ده اللينك:\n' +
    coachInviteLink() + '\n' +
    'كود الدعوة:\n' +
    normalizeCoachInviteCode(code) + '\n' +
    'افتح اللينك، اختار «دخول المدرب» ثم «حساب مدرب جديد»، وحط الكود وبياناتك.\n' +
    'الإيميل للتأكيد والاستعادة بس. الكود مرة واحدة وصلاحيته 7 أيام.\n' +
    'حسابك وجهازك مستنيين موافقة الماستر. كل مدرب: حساب واحد وجهاز واحد، والإضافي بموافقته.';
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
    '<h2 style="margin-bottom:6px">دعوة مدرب</h2>' +
    '<p class="sub">اعمل كود وابعت اللينك والكود واتساب. كتبت رقمه؟ الكود هيتربط بيه ولازم يسجل بنفس الرقم.</p>' +
    (REAL.masterInviteError ? '<div class="errBox" role="alert" style="margin:12px 0 0">' + esc(REAL.masterInviteError) + '</div>' : '') +
    '<div class="row" style="margin-top:14px;align-items:end">' +
      '<div class="field masterInviteField"><label class="f" for="masterInviteName">اسم المدرب (اختياري)</label>' +
      '<input class="inp" id="masterInviteName" type="text" placeholder="مثال: كابتن أحمد" value="' + esc(d.name || '') + '" autocomplete="name" ' + AIn('realMasterInviteInput','name') + '></div>' +
      '<div class="field masterInviteField"><label class="f" for="masterInviteWhats">واتساب المدرب (اختياري)</label>' +
      '<input class="inp" id="masterInviteWhats" type="tel" inputmode="tel" placeholder="0100…" value="' + esc(d.whatsapp || '') + '" autocomplete="tel" ' + AIn('realMasterInviteInput','whatsapp') + '></div>' +
    '</div>' +
    '<div class="row" style="margin-top:12px">' +
      '<button type="button" class="btn pri" ' + (busy ? 'disabled ' : '') + A('realMasterCreateInvite') + '>' +
      (busy ? 'جاري إنشاء الكود…' : 'اعمل كود') + '</button>' +
    '</div>' +
    (inv
      ? '<div class="okBox" style="margin-top:14px"><h3 style="margin:0 0 6px">الكود جاهز ✓</h3>' +
        '<p class="small" style="color:#d1fae5;margin:0 0 10px">مرة واحدة، صالح لحد ' + esc(fmtDateTime(inv.expiresAt)) + '.' +
        (inv.whatsapp ? ' مربوط برقمه، ولازم يسجل بنفس الرقم.' : ' مش مربوط برقم، فأي مدرب معاه الكود يقدر يستخدمه.') +
        ' ابعته دلوقتي، مش هيظهر تاني.</p>' +
        '<span class="small" style="display:block">اللينك:</span>' +
        '<span class="tag c inviteCodeBig" dir="ltr" style="margin:4px 0 10px">' + esc(link) + '</span>' +
        '<span class="small" style="display:block">الكود:</span>' +
        '<span class="tag c inviteCodeBig" dir="ltr" style="margin:4px 0 10px">' + esc(inv.code) + '</span>' +
        '<div class="row">' +
          '<button type="button" class="btn wa" ' + A('realMasterInviteWhatsApp') + '>ابعت الدعوة واتساب</button>' +
          '<button type="button" class="btn" ' + A('realMasterInviteCopy','code') + '>انسخ الكود</button>' +
          '<button type="button" class="btn" ' + A('realMasterInviteCopy','link') + '>انسخ اللينك</button>' +
          '<button type="button" class="btn" ' + A('realMasterInviteCopy','message') + '>انسخ الرسالة</button>' +
          '<button type="button" class="btn ghost" ' + A('realMasterDismissInvite') + '>بعتها — اخفيه</button>' +
        '</div></div>'
      : '<span class="small" style="display:block;margin-top:12px">اللينك:</span>' +
        '<span class="tag c inviteCodeBig" dir="ltr" style="margin-top:4px">' + esc(link) + '</span>' +
        '<div class="row" style="margin-top:12px">' +
          '<button type="button" class="btn" ' + A('realMasterInviteCopy','link') + '>انسخ اللينك</button>' +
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
    REAL.masterInviteError = 'الرقم غلط. اكتبه 0100… أو سيبه فاضي.';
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
    toast('اتعمل الكود ✓ ابعته من الكارت تحت');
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
    REAL.masterInviteError = 'اعمل كود الأول وبعدين ابعته واتساب.';
    render(); toast(REAL.masterInviteError); return;
  }
  const phone = egyptianWhatsApp(d.whatsapp || inv.whatsapp);
  if(phone.empty || !phone.ok){
    REAL.masterInviteError = phone.empty
      ? 'اكتب رقمه الأول، أو انسخ وابعت بنفسك.'
      : 'الرقم غلط. اكتبه 0100… وبعدين ابعت.';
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
  toast('فتحنا واتساب ✓ راجع ودوس إرسال');
}
function masterCredSuccessHtml(){
  const c = REAL.masterCredSuccess;
  if(!c) return '';
  const msg = 'أهلًا كابتن ' + c.name + '، دي كلمة سر مؤقتة جديدة لحسابك على GYMK Coach:\n' +
    appBase() + '\nكلمة السر المؤقتة:\n' + c.tempPassword +
    '\nادخل بيها وهتغيّرها أول دخول. جهازك زي ما هو.';
  return '<div class="okBox credSuccess" style="margin-bottom:14px">' +
    '<h3 style="margin:0 0 6px">كلمة سر مؤقتة لـ ' + esc(c.name) + ' ✓</h3>' +
    '<p class="small" style="color:#d1fae5;margin:0 0 10px">ابعتها دلوقتي. هنا بس ومش بتتخزن، وهيغيّرها أول دخول.</p>' +
    '<span class="small" style="display:block">كلمة السر المؤقتة:</span>' +
    '<div class="row" style="margin:4px 0 10px"><span class="tag c inviteCodeBig" dir="ltr">' + esc(c.tempPassword) + '</span>' +
    '<button class="btn sm" ' + A('realMasterCopyCred','temp') + '>انسخ كلمة السر</button></div>' +
    '<div class="row">' +
    (waNum(c.whatsapp) ? waBtn(c.whatsapp, msg, 'ابعتها واتساب', 'sm')
      : '<span class="small">مفيش رقم واتساب متسجل له — انسخ الرسالة وابعتها بنفسك.</span>') +
    '<button class="btn sm" ' + A('realMasterCopyCred','message') + '>انسخ الرسالة</button>' +
    '<button class="btn sm ghost" ' + A('realMasterDismissCred') + '>بعتها — اخفيها</button>' +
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
    (c.email ? '<span dir="ltr">' + esc(c.email) + '</span>' : 'مفيش إيميل') +
    (c.whatsapp_e164 ? ' • واتساب: <span dir="ltr">' + esc(c.whatsapp_e164) + '</span>' : ' • مفيش واتساب') +
    '</span></div>' + coachStatusTag(c) +
    (c.role === 'coach' ? subStatusTag(subInfo(currentSubscription('coach', c.id))) : '') +
    (c.possible_duplicate_whatsapp ? '<span class="tag r">رقم مكرر — راجع</span>' : '') +
    (c.must_change_password ? '<span class="tag y">لسه ما غيّرش كلمة السر</span>' : '') +
    '</div>' +
    '<div class="kv" style="margin-top:10px"><span>طلب</span><b>' + esc(fmtDateTime(c.created_at)) + '</b></div>' +
    '<div class="kv"><span>أول دخول</span><b>' + (c.claimed_at ? esc(fmtDateTime(c.claimed_at)) : 'لسه') + '</b></div>' +
    '<div class="kv"><span>آخر دخول</span><b>' + (c.last_login_at ? esc(fmtDateTime(c.last_login_at)) : 'لسه ما دخلش') + '</b></div>' +
    '<div class="kv"><span>عدد المتدربين</span><b>' + esc(c.trainee_count || 0) + '</b></div>' +
    '<div class="kv"><span>الأجهزة</span><b>' + approvedCount + ' / ' + esc(c.allowed_device_limit || 1) + '</b></div>' +
    (c.role === 'coach' ? '<div class="row" style="margin-top:10px"><button class="btn pri sm" ' +
      A('fxOpenCoach', c.id) + '>' + (REAL.fxCoachId === c.id ? 'اقفل شارت ' : 'افتح شارت ') +
      esc(String(c.display_name || 'المدرب').split(' ')[0]) + '</button></div>' +
      (REAL.fxCoachId === c.id ? fxCoachDashboardHtml(c) : '') : '');
  if(devices.length)
    h += '<div class="deviceList">' + devices.map(d => masterDeviceHtml(c, d)).join('') + '</div>';
  else
    h += '<p class="small" style="margin-top:8px">مفيش جهاز لسه — أول ما يدخل هيظهر جهازه هنا لموافقتك.</p>';
  if(c.role !== 'master'){
    h += '<div class="row" style="margin-top:12px">';
    if(c.coach_status === 'pending' || c.coach_status === 'rejected')
      h += '<button class="btn pri sm" ' + (busy ? 'disabled ' : '') +
        A('realMasterApproveCoach', c.id) + '>وافق</button>';
    if(c.coach_status === 'pending')
      h += '<button class="btn danger sm" ' + (busy ? 'disabled ' : '') +
        A('realMasterRejectCoach', c.id) + '>ارفض</button>';
    if(c.coach_status === 'approved')
      h += '<button class="btn danger sm" ' + (busy ? 'disabled ' : '') +
        A('realMasterSetCoachAccess', c.id, true) + '>اوقف الحساب</button>';
    if(c.coach_status === 'disabled')
      h += '<button class="btn pri sm" ' + (busy ? 'disabled ' : '') +
        A('realMasterSetCoachAccess', c.id, false) + '>افتح الحساب</button>';
    if(waNum(c.whatsapp_e164))
      h += waBtn(c.whatsapp_e164, 'أهلًا كابتن ' + c.display_name + '، بخصوص حساب المدرب بتاعك على GYMK Coach:', 'كلمه واتساب', 'sm');
    h += '<button class="btn gold sm" ' + (busy ? 'disabled ' : '') +
      A('realMasterResetToggle', c.id) + '>' +
      (REAL.masterResetFor === c.id ? 'اقفل' : 'كلمة سر مؤقتة') + '</button></div>';
    h += '<div class="row" style="margin-top:10px;align-items:end">' +
      '<div class="field" style="min-width:170px"><label class="f" for="masterLimit-' + c.id + '">حد الأجهزة</label>' +
      '<input class="inp" id="masterLimit-' + c.id + '" type="number" min="1" max="10" step="1" value="' + esc(limitVal) + '"></div>' +
      '<button class="btn sm" ' + (busy ? 'disabled ' : '') +
      A('realMasterSetLimit', c.id) + '>احفظ الحد</button>' +
      '<span class="small">الافتراضي جهاز واحد. الزيادة بموافقتك بس.</span></div>';
    if(REAL.masterResetFor === c.id){
      h += '<div class="resetBox"><label class="f" for="masterResetPass-' + c.id + '">كلمة سر مؤقتة لـ ' + esc(c.display_name) + '</label>' +
        '<div class="passWrap"><input class="inp" id="masterResetPass-' + c.id + '" type="password" dir="ltr" placeholder="••••••••" value="' +
        esc(REAL.masterResetDraft[c.id] || '') + '" autocomplete="new-password">' +
        '<button type="button" class="btn sm ghost passToggle" aria-label="إظهار أو إخفاء كلمة السر المؤقتة" ' +
        A('realTogglePassword','masterResetPass-' + c.id) + '>إظهار</button></div>' +
        '<p class="small" style="margin:6px 0">الحالية وجلساته هيقفوا، وهيغيّر المؤقتة أول دخول. جهازه زي ما هو.</p>' +
        '<div class="row"><button class="btn sm gold" ' + A('realMasterGenResetTemp', c.id) + '>ولّد كلمة سر قوية</button>' +
        '<button class="btn sm pri" ' + (busy ? 'disabled ' : '') +
        A('realMasterResetPassword', c.id) + '>اعتمدها</button></div></div>';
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
    '<p class="sub" style="max-width:720px;margin:0 auto">كل مدرب: حساب واحد وجهاز واحد. الجديد والإضافي بموافقتك: بديل أو إضافي.</p>' +
    '<div class="row" style="justify-content:center;margin-top:14px">' +
    '<span class="tag y">طلبات حساب: ' + counts.pendingCoaches + '</span>' +
    '<span class="tag y">طلبات أجهزة: ' + counts.pendingDevices + '</span>' +
    '<span class="tag c">مدربين: ' + counts.coaches + '</span>' +
    '<button class="btn sm" ' + A('realRefresh') + '>حدّث</button></div></section>' +
    masterCoachInviteHtml() +
    masterCredSuccessHtml() +
    (REAL.masterError ? '<div class="errBox">' + esc(REAL.masterError) + '</div>' : '') +
    (REAL.adminError ? '<div class="errBox">' + esc(REAL.adminError) + '</div>' : '') +
    secHead(2, 'طلبات الحسابات', 'وافق على الحساب والجهاز، أو ارفض.', 'master-pending') +
    (pending.length ? pending.map(masterCoachCardHtml).join('')
      : '<section class="card"><p class="sub" style="margin:0">مفيش طلبات حساب.</p></section>') +
    secHead(3, 'طلبات أجهزة المدربين', 'بديل يلغي القديم، إضافي يزود حد أجهزته.', 'master-devices') +
    (pendingDeviceCoaches.length ? pendingDeviceCoaches.map(masterCoachCardHtml).join('')
      : '<section class="card"><p class="sub" style="margin:0">مفيش طلبات أجهزة.</p></section>') +
    secHead(4, 'كل المدربين', 'الحالة وآخر دخول والمتدربين والأجهزة.', 'master-coaches') +
    (coaches.length ? coaches.map(masterCoachCardHtml).join('')
      : '<section class="card"><p class="sub" style="margin:0">لسه مفيش مدربين.</p></section>');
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
  if(!(await askConfirm('توافق على حساب ' + (c ? c.display_name : '') + ' وجهازه؟ هيقدر يدخل لوحته.', {confirmLabel:'وافق'}))) return;
  await masterAction('master-approve-' + id,
    {action:'approve_coach', coach_id:id, approve_first_device:true},
    'اتوافق على الحساب والجهاز ✓');
}
async function rejectCoachAccount(id){
  const c = (REAL.masterCoaches || []).find(x => x.id === id);
  if(!(await askConfirm('ترفض طلب ' + (c ? c.display_name : '') + '؟ مش هيقدر يدخل.', {confirmLabel:'ارفض الطلب', danger:true}))) return;
  await masterAction('master-reject-' + id,
    {action:'reject_coach', coach_id:id}, 'اترفض الطلب');
}
async function setCoachAccessMaster(id, disabled){
  const c = (REAL.masterCoaches || []).find(x => x.id === id);
  if(disabled && !(await askConfirm('توقف حساب ' + (c ? c.display_name : '') + '؟ بياناته محفوظة لحد ما تفتحه تاني.', {confirmLabel:'وقف الحساب', danger:true}))) return;
  await masterAction('master-access-' + id,
    {action:'set_coach_access', coach_id:id, disabled:!!disabled},
    disabled ? 'اتوقف الحساب' : 'اتافتح الحساب ✓');
}
async function masterCoachDeviceAction(action, rowId, mode){
  let confirmMsg = '';
  if(action === 'approve_coach_device' && mode === 'replacement')
    confirmMsg = 'توافق كبديل؟ القديم هيتلغي والحد هيرجع جهاز واحد.';
  else if(action === 'approve_coach_device' && mode === 'extra')
    confirmMsg = 'توافق كإضافي؟ حد أجهزته هيزيد.';
  else if(action === 'reject_coach_device')
    confirmMsg = 'ترفض الجهاز؟ مش هيقدر يدخل منه.';
  else if(action === 'revoke_coach_device')
    confirmMsg = 'تلغي موافقة الجهاز؟ دخوله منه هيقف.';
  const confirmOptions = action === 'approve_coach_device'
    ? {confirmLabel: mode === 'extra' ? 'وافق كإضافي' : 'وافق كبديل'}
    : action === 'reject_coach_device'
      ? {confirmLabel:'ارفض', danger:true}
      : {confirmLabel:'الغي الموافقة', danger:true};
  if(confirmMsg && !(await askConfirm(confirmMsg, confirmOptions))) return;
  const msgs = {
    approve_coach_device: mode === 'extra'
      ? 'اتوافق كإضافي ✓'
      : 'اتوافق كبديل واتلغى القديم ✓',
    reject_coach_device: 'اترفض الجهاز',
    revoke_coach_device: 'اتلغت موافقة الجهاز'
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
  if(limit > 1 && !(await askConfirm('حد الأجهزة يبقى ' + limit + '؟ ده بموافقتك بس.', {confirmLabel:'أكّد'}))) return;
  await masterAction('master-limit-' + id,
    {action:'set_device_limit', coach_id:id, allowed_device_limit:limit},
    'اتحفظ حد الأجهزة: ' + limit + ' ✓');
}
async function resetCoachPasswordMaster(id){
  captureAllDrafts();
  const c = (REAL.masterCoaches || []).find(x => x.id === id);
  if(!c) return;
  const temp = String(REAL.masterResetDraft[id] || '');
  const pErr = validateNewPassword(temp, null);
  if(pErr){ REAL.adminError = 'كلمة السر المؤقتة: ' + pErr + ' أو ولّد واحدة قوية.'; render(); return; }
  if(!(await askConfirm('كلمة سر مؤقتة جديدة لـ ' + c.display_name + '؟ الحالية وجلساته هيقفوا، وهيغيّرها أول دخول.', {confirmLabel:'اعملها', danger:true}))) return;
  await masterAction('master-reset-' + id,
    {action:'reset_coach_password', coach_id:id, temp_password:temp},
    'اتعملت ✓ ابعتها من الكارت تحت',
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
  if(!f || !f.has) return '<p class="small" style="margin:8px 0 0">لسه ما بعتش إحساسه.</p>';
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
    (workoutFeedbackSevere(f) ? '<br><b>تنبيه:</b> ألم/تعب عالي. كلّمه قبل التمرينة الجاية.' : '') +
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
  /* كارت القرار يظهر للمدرب بس بعد ما المتدرب يخلّص اليوم كله ويقفل اليوم ويبعت إحساسه. */
  if(!t || !session || !session.completed || !session.feedback || !session.feedback.has) return [];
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
    add('pain-danger', 'عاجل', 'كلّمه قبل التمرينة الجاية',
      'وقف التمرين المؤلم وما تزودش الحمل. اسأله عن الألم: فين وبدأ إمتى وبيزيد مع إيه. ألم صدر/دوخة/تنميل/ضيق نفس أو ألم شديد مستمر؟ يراجع مختص/طوارئ. ده مش تشخيص.',
      baseReason + ' محتاج تدخل قبل تعديل الجدول.', 'contact');
  } else if(f.painLevel >= 7){
    add('pain-high', 'عالية', 'خفف وبدّل المؤلم',
      'قلل مجموعة وخلي السقف RPE 7، وبدّل حركة ألم ' + (f.painPlace || 'المكان اللي ذكره') +
      ' ببديل مريح. ما نزلش أو زاد؟ وقفها وحوّله لمختص.',
      baseReason, 'builder', 'pain');
  } else if(f.painLevel >= 4){
    add('pain-watch', 'متوسطة', 'ثبّت وراقب الألم',
      'نفس الأوزان أو قلل 5–10٪ في حركة ألم ' + (f.painPlace || 'المكان المذكور') +
      '. راجع الشكل واسأله بعد التمرينة الجاية عن الألم.',
      baseReason, 'builder', 'hold');
  }
  const prevFatigue = prev.length && prev[0].feedback.fatigue ? prev[0].feedback.fatigue : null;
  const highFatigueStreak = [session].concat(prev.slice(0,2)).filter(x => x.feedback && Number(x.feedback.fatigue) >= 8).length;
  if(Number(f.fatigue) >= 8 || Number(f.rpe) >= 9.5 || highFatigueStreak >= 3){
    add('deload-fatigue', Number(f.fatigue) >= 9 ? 'عالية' : 'متوسطة', 'ديلود خفيف',
      'قلل مجموعة من كل تمرين (20–30٪ أقل)، سقف RPE 7 وراحة أطول. راجع نومه وأكله.',
      baseReason + (prevFatigue ? ' التعب اللي قبله كان ' + prevFatigue + '/10.' : '') +
      (highFatigueStreak >= 3 ? ' وده ثالث تسجيل تعب عالي قريب.' : ''), 'builder', 'deload');
  } else if(prevFatigue !== null && Number(f.fatigue) - prevFatigue >= 2){
    add('fatigue-rising', 'متوسطة', 'ثبّت وراجع الاستشفاء',
      'ما تزودش المرة الجاية. اسأله عن النوم والأكل. فضل طالع؟ ديلود أسبوع.',
      baseReason + ' التعب زاد من ' + prevFatigue + '/10 في آخر تمرينة مسجلة إلى ' + f.fatigue + '/10.', 'assistant');
  }
  if(f.soreness >= 7){
    add('soreness-high', 'متوسطة', 'قلل حجم العضلة مؤقتًا',
      'قلل مجموعة أو اتنين، إحماء تدريجي، ومسافة أكبر قبل تكرار العضلة.',
      baseReason, 'builder', 'deload');
  }
  if(workoutAiTextHas(f.sleep, ['قليل','وحش','سيئ','سيء','أقل','متقطع']) ||
     workoutAiTextHas(f.energy, ['قليلة','قليل','وحشة','منخفضة','تعبان']) ||
     workoutAiTextHas(f.note, ['نوم','منامتش','ما نمتش','جوع','جعان','ما اكلتش','ما أكلتش'])){
    add('recovery-basics', 'متوسطة', 'راجع النوم والأكل',
      'اسأله عن نومه وأكله وثبّت الحمل لحد ما يتحسنوا. وجبة قبل التمرين حسب خطته.',
      baseReason, 'assistant');
  }
  if(doneRatio !== null && doneRatio < 0.6 && session.exercises.length >= 3){
    add('completion-low', 'متوسطة', 'قصّر اليوم أو قلل الحجم',
      'أنجز ' + session.doneExercises + ' من ' + session.exercises.length + '. اسأله عن السبب، وفكر تشيل مجموعة من آخر تمرينين.',
      baseReason, 'builder', 'deload');
  }
  if(!out.length && Number(f.rpe) > 0 && Number(f.rpe) <= 6.5 && Number(f.fatigue || 0) <= 5 &&
     f.painLevel <= 2 && (doneRatio === null || doneRatio >= 0.8)){
    add('progress-small', 'منخفضة', 'تقدم صغير',
      'تمرين واحد بس: +1 عدة أو +2.5–5٪ وزن لو الشكل ثابت ومفيش ألم.',
      baseReason + ' في مساحة تقدم صغير.', 'builder', 'progress');
  } else if(!out.length && Number(f.rpe) >= 7 && Number(f.rpe) <= 8.5 &&
     Number(f.fatigue || 0) <= 7 && f.painLevel <= 3){
    add('hold-consolidate', 'منخفضة', 'ثبّت الحمل',
      'نفس الأوزان والمجموعات، شكل أنضف. RPE نزل؟ زود تقدم صغير بعدها.',
      baseReason + ' الحمل مناسب، فالتثبيت أنسب.', 'builder', 'hold');
  }
  if(!out.length){
    add('monitor-next', 'منخفضة', 'راقب قبل تغيير كبير',
      'مفيش تغيير عاجل. ثبّت واسأله بعد اليوم المشابه قبل أي زيادة.',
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
  let h = '<div class="noteBox decisionCard" style="margin-top:10px;text-align:right">' +
    '<div class="row"><b style="flex:1;min-width:170px">' + esc(sug.title) + '</b>' +
    '<span class="tag" style="' + priColor + '">أولوية ' + esc(sug.priority) + '</span></div>' +
    '<p style="margin:7px 0">' + esc(decision && decision.decision === 'modified' && decision.coach_text
      ? decision.coach_text : sug.text) + '</p>' +
    '<p class="small" style="margin:0"><b>ليه؟</b> ' + esc(sug.reason) + '</p>';
  if(decision){
    h += '<div class="okBox" style="margin-top:9px"><b>قرارك:</b> ' +
      (decision.decision === 'modified' ? 'عدّلته واعتمدت نسختك' : 'وافقت عليه') +
      '. مفيش حاجة اتطبقت لوحدها.</div>';
    if(sug.action === 'builder')
      h += '<button class="btn sm" style="margin-top:8px" ' +
        A('workoutAiOpenBuilder', t.id, session.key, sug.key) + '>افتح التعديل</button>';
    else if(sug.action === 'assistant')
      h += '<button class="btn sm" style="margin-top:8px" ' + A('aiFor', t.id) + '>افتح المساعد</button>';
    return h + '</div>';
  }
  if(editing){
    const safeId = 'workoutAiEdit-' + draftKey.replace(/[^a-zA-Z0-9_-]/g, '-');
    h += '<label class="f" style="margin-top:10px" for="' + safeId + '">نسختك — انت تقرر</label>' +
      '<textarea class="inp" id="' + safeId + '" rows="4" ' +
      actAttr('input', 'workoutAiDraft', [t.id, session.key, sug.key]) + '>' +
      esc(REAL.workoutAiDrafts[draftKey]) + '</textarea>' +
      '<div class="row" style="margin-top:8px">' +
      '<button class="btn pri sm" ' + (busy ? 'disabled' : '') + ' ' +
        A('workoutAiSaveModified', t.id, session.key, sug.key) + '>احفظ واعتمد</button>' +
      '<button class="btn ghost sm" ' + A('workoutAiCancelModify', t.id, session.key, sug.key) + '>إلغاء</button></div>';
    return h + '</div>';
  }
  h += '<div class="decisionBtns">' +
    '<button class="btn pri" ' + (busy ? 'disabled' : '') + ' ' +
      A('workoutAiApprove', t.id, session.key, sug.key) + '>✓ أوافق وأطبق</button>' +
    '<button class="btn edit" ' + (busy ? 'disabled' : '') + ' ' +
      A('workoutAiModify', t.id, session.key, sug.key) + '>✎ أعدّل</button>' +
    '<button class="btn reject" ' + (busy ? 'disabled' : '') + ' ' +
      A('workoutAiReject', t.id, session.key, sug.key) + '>✕ أرفض</button></div>' +
    '<p class="small" style="margin:7px 0 0">الذكاء يقترح، وانت تقرر. مفيش تطبيق أو إرسال من غيرك.</p>';
  return h + '</div>';
}
function workoutAiSuggestionsHtml(t, session, compact){
  if(!S.account || S.account.role !== 'coach') return '';
  if(!session || !session.completed || !session.feedback || !session.feedback.has) return '';
  const suggestions = workoutAiSuggestions(t, session);
  const rejected = suggestions.filter(sug => {
    const d = workoutAiDecisionFor(t, session, sug.key);
    return d && d.decision === 'rejected';
  }).length;
  const visible = suggestions.map(sug => workoutAiSuggestionHtml(t, session, sug, compact)).join('');
  return '<section style="margin-top:12px"><h4 style="margin:0">خلّص اليوم ✓ — اقتراحات الذكاء</h4>' +
    '<p class="small" style="margin:5px 0 0">ظهرت بعد ما قفل يومه وبعت إحساسه. انت تقرر: أوافق، أعدّل، أو أرفض.</p>' +
    (REAL.workoutAiError ? '<div class="errBox" style="margin-top:9px">' + esc(REAL.workoutAiError) + '</div>' : '') +
    (visible || '<p class="small" style="margin-top:9px">رفضت كل الاقتراحات دي.</p>') +
    (rejected && visible ? '<p class="small" style="margin-top:8px">في ' + rejected + ' اقتراح مرفوض ومخفي.</p>' : '') +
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
  if(!found.t || !found.session || !found.sug){ toast('الاقتراح مش موجود. حدّث وجرب تاني'); return null; }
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
    render(); toast('قرارك ما اتحفظش'); return null;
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
  if(!found.t || !found.session || !found.sug){ toast('مش لاقي الاقتراح. حدّث'); return; }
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
  toast('فتحت التعديل. راجعه واحفظ وابعت بنفسك');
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
    : '<p class="small">بعت إحساسه، ولسه مفيش مجموعات مسجلة.</p>';
  return '<section class="card" style="margin-bottom:12px' + (severe ? ';border-color:rgba(248,113,113,.75)' : '') + '">' +
    '<div class="row"><div style="flex:1;min-width:170px"><h3 style="margin:0">' +
    (compact ? 'آخر تمرينة — ' : '') + esc(t && t.name || 'المتدرب') + '</h3>' +
    '<span class="small">' + esc(fmtDay(session.date)) + ' • ' + esc(session.dayName) + ' • ' +
    session.doneExercises + '/' + session.exercises.length + ' تمرين • ' + session.doneSets + ' مجموعة</span></div>' +
    (severe ? '<span class="tag" style="background:rgba(220,38,38,.25);color:#fecaca">ألم/تعب عالي</span>'
      : session.completed ? '<span class="tag g">اليوم مكتمل ✓</span>' : '<span class="tag y">لسه ما قفلش اليوم</span>') +
     (compact && t && t.id ? '<button class="btn pri sm" ' + A('openTDetail', t.id) + '>افتح شارت ' + esc(String(t.name || 'العميل').split(' ')[0]) + '</button>' : '') +
    '</div>' + ex + workoutFeedbackHtml(session.feedback) +
    workoutAiSuggestionsHtml(t, session, compact) + '</section>';
}
function coachLatestWorkoutsHtml(){
  if(!(trainees || []).length)
    return '<section class="card"><p class="sub" style="margin:0">لسه مفيش متدربين.</p></section>';
  return '<div class="grid two">' + trainees.map(t => workoutSessionHtml(t, latestWorkoutSession(t), true)).join('') + '</div>';
}
function workoutHistoryHtml(t, limit){
  const sessions = workoutSessionsFor(t).slice(0, limit || 10);
  return secHead(3, 'تمرينه وإحساسه', 'آخر تمرينات ' + esc(t && t.name || 'المتدرب') +
    ' — آخر تمريناته وإحساسه.', 'td-workouts') +
    (sessions.length ? sessions.map(s => workoutSessionHtml(t, s, false)).join('')
      : '<section class="card"><p class="sub" style="margin:0">لسه مفيش تمرينات. أول ما يقفل يوم هتظهر هنا.</p></section>');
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
      label:'لسه ما بدأش', logAge:null, checkinAge:null, maxGap:null};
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
        label:'لسه ما بدأش', logAge, checkinAge, maxGap};
    if(programmeAge === null || programmeAge > maxGap){
      irregular = true;
      reasons.push('لسه ما بدأش من ساعة ما البرنامج اتبعت');
    }else{
      watch = true;
      reasons.push('لسه مفيش تمرين مكتمل');
    }
  }else if(logAge > maxGap){
    irregular = true;
    reasons.push('آخر تمرين من ' + logAge + ' يوم');
  }else if(logAge >= Math.max(3, maxGap - 1)){
    watch = true;
    reasons.push('آخر تمرين من ' + logAge + ' أيام');
  }
  const todayIdx = (new Date(at).getDay() + 1) % 7; // Saturday = 0
  const expectedByToday = (t.trainDays || []).filter(d => d < todayIdx).length;
  const doneThisWeek = (t.weekDone || []).filter(Boolean).length;
  const missedThisWeek = Math.max(0, expectedByToday - doneThisWeek);
  if(missedThisWeek >= 2){
    irregular = true;
    reasons.push('فاته ' + missedThisWeek + ' أيام الأسبوع ده');
  }else if(missedThisWeek === 1){
    watch = true;
    reasons.push('فاته يوم الأسبوع ده');
  }
  if(checkinAge === null){
    if(programmeAge === null || programmeAge >= 7){
      watch = true;
      reasons.push('لسه مفيش تسجيل وزن');
    }
  }else if(checkinAge >= 14){
    irregular = true;
    reasons.push('آخر تسجيل من ' + checkinAge + ' يوم');
  }else if(checkinAge >= 7){
    watch = true;
    reasons.push('آخر تسجيل من ' + checkinAge + ' أيام');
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
  let stage = 'active', reason = 'شغال ومتابع';
  if(!t.programSent){
    stage = 'new';
    reason = t.claimedAt ? 'مستني تقييمك وجدوله' : 'لسه ما دخلش أو مستني جدول';
  }else if(t.accessDisabled){
    stage = 'late'; reason = 'حسابه موقوف';
  }else if(irregularity.irregular){
    stage = 'late';
    reason = irregularity.reasons[0] || 'غير منتظم في التمرين';
  }else if(pendingDevice || irregularity.watch || dashWeightStalled(checkins, now)){
    stage = 'follow';
    reason = pendingDevice ? 'طلب جهاز مستنيك'
      : dashWeightStalled(checkins, now) ? 'وزنه شبه ثابت'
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
      alerts.push({kind:'device', urgent:true, trainee:t, title:'طلب جهاز من ' + t.name,
        text:'وافق لو متأكد إنه جهازه، أو ارفض.', action:'dash-devices', label:'راجع الجهاز'});
    if(!t.programSent)
      alerts.push({kind:'programme', urgent:false, trainee:t, title:t.name + ' مستني جدول',
        text:'لسه مفيش برنامج. ابنِ جدوله وراجع قبل الإرسال.', action:'build', label:'ابنِ جدوله'});
    else if(info.irregularity && info.irregularity.irregular)
      alerts.push({kind:'irregular', urgent:true, trainee:t, title:t.name + ' غير منتظم',
        text:info.irregularity.reasons.join(' • ') + ' — كلّمه واعرف السبب.',
        action:'detail', label:'افتح ملفه'});
    else if(info.irregularity && info.irregularity.watch)
      alerts.push({kind:'irregular', urgent:false, trainee:t, title:'انتظام ' + t.name,
        text:info.irregularity.reasons.join(' • ') + '.', action:'detail', label:'افتح ملفه'});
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
          ? 'انتهى ' + fmtSubDate(subState.endsOn) + '. مقفول لحد ما تجدد يدويًا.'
          : subState.state === 'paused'
            ? 'مقفول مؤقتًا وأيامه محفوظة.'
            : 'ينتهي ' + fmtSubDate(subState.endsOn) + ' — فاضل ' + subState.remaining + ' يوم.',
        action:'subscriptions', label:'راجع الاشتراك'});
    const latestWorkout = latestWorkoutSession(t);
    if(latestWorkout && workoutFeedbackSevere(latestWorkout.feedback)){
      const f = latestWorkout.feedback;
      alerts.push({kind:'workout-feel', urgent:true, trainee:t,
        title:t.name + ' — ألم/تعب عالي',
        text:fmtDay(latestWorkout.date) + ' • ' + latestWorkout.dayName + ' — مجهود ' +
          (f.rpe || '—') + '/10، تعب ' + (f.fatigue || '—') + '/10، ألم ' +
          (f.painPlace || 'غير محدد') + ' ' + f.painLevel + '/10. راجع الحمل وكلمه قبل التمرينة الجاية.',
        action:'detail', label:'شوف تمرينته'});
    }
    if(dashWeightStalled(checkins, now))
      alerts.push({kind:'weight', urgent:false, trainee:t, title:'وزن ' + t.name + ' شبه ثابت',
        text:'وزنه ثابت أسبوعين+. راجع الالتزام قبل تعديل السعرات.',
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
    return '<div class="chartEmpty">لسه مفيش خطة بسعرات محددة.</div>';
  const target = Number(n.cal);
  const adherence = Math.max(0, Math.min(100, Number(trainee.nutriAdh) || 0));
  const hasAdherence = dashCheckinsFor(trainee).some(c => c.nutrition_adherence != null);
  const estimated = hasAdherence ? Math.round(target * adherence / 100) : null;
  const pct = estimated === null ? 0 : Math.min(100, Math.round(estimated / target * 100));
  return '<div class="kv"><span>هدف السعرات</span><b>' + target.toLocaleString('en') + ' سعرة</b></div>' +
    '<div class="kv"><span>تقدير آخر التزام</span><b>' +
    (estimated === null ? 'لسه مفيش التزام تغذية مسجل' : estimated.toLocaleString('en') + ' سعرة (' + adherence + '٪)') + '</b></div>' +
    '<div class="bar" style="margin:12px 0 6px"><i style="width:' + pct + '%"></i></div>' +
    '<p class="small" style="margin:0">تقدير من آخر التزام، مش عدّ وجبات فعلي.</p>' +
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
    ['new', 'جدد', 'لسه من غير برنامج'],
    ['active', 'برنامج شغال', 'تسجيل ومتابعة قريبة'],
    ['follow', 'محتاج متابعة', 'محتاج قرارك'],
    ['late', 'متأخر', 'مفيش تسجيل من أسبوع+']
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
          '<span>آخر تمرين: ' + esc(t.last) + ' • التزام 28 يوم: ' + t.adherence + '٪</span>' +
           '<span>الاشتراك: ' + esc(REAL.subscriptionsReady ? subState.label : 'لسه مش شغال') +
            (subState.remaining !== null && subState.state !== 'expired' ? ' • فاضل ' + subState.remaining + ' يوم' : '') +
          '</span></button>';
      }).join('') : '<div class="pipeEmpty">مفيش حد هنا.</div>') + '</section>';
  }).join('') + '</div></div>';
}
function dashAlertsHtml(alerts){
  const rows = (alerts || []).map(a => {
    const trainee = a && (a.trainee || (trainees || []).find(t => t.id === (a.traineeId || a.actionArg)));
    return Object.assign({}, a, {trainee});
  }).filter(a => a && a.trainee && a.trainee.id);
  if(!rows.length)
    return '<section class="card"><div class="alertList"><div class="alertItem ok"><span class="alertIco">✓</span>' +
      '<div class="alertBody"><b>مفيش متابعات دلوقتي</b><p>الكل متابع.</p></div></div></div></section>';
  return '<section class="card"><div class="alertList">' + rows.slice(0, 12).map(a => {
    const urgent = !!(a.urgent || a.severity === 'urgent' || a.severity === 'bad');
    const action = a.action === 'build' ? A('buildFor', a.trainee.id)
      : a.action === 'ai' ? A('aiFor', a.trainee.id)
      : a.action === 'dash-devices' ? A('railGo', 'dash', 'dash-devices')
      : a.action === 'subscriptions' ? A('railGo', 'followup', 'dash-subscriptions')
      : A('openTDetail', a.trainee.id);
    return '<div class="alertItem' + (urgent ? ' urgent' : '') + '" ' + action + ' role="button" tabindex="0"><span class="alertIco">' + (urgent ? '!' : '•') + '</span>' +
      '<div class="alertBody"><b>' + esc(a.title || 'متابعة') + '</b><p>' + esc(a.text || a.detail || '') + '</p></div>' +
      '<button class="btn sm ' + (urgent ? 'gold' : '') + '" ' + action + '>' + esc(a.label || a.actionLabel || 'افتح') + '</button></div>';
  }).join('') + '</div>' +
    (rows.length > 12 ? '<p class="small" style="margin:10px 0 0">وفي ' + (rows.length - 12) + ' متابعة تانية تحت.</p>' : '') +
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
  const isMaster = effectiveRole() === 'master';
  const masterCounts = isMaster ? masterPendingCounts(REAL.masterCoaches || []) : null;
  const masterTrainees = isMaster ? (REAL.masterCoaches || []).reduce((n, c) => n + (Number(c.trainee_count) || 0), 0) : 0;
  return '<div id="dash-glassy">' + fxCoachOverallHtml() +
    dashTopBar(isMaster ? 'المتابعة' : 'المتابعة',
      isMaster ? 'اللي محتاج قرارك النهارده' : 'اللي محتاج قرارك النهارده',
      'دوّر باسم متدرب', 'عميل جديد', A('go', 'assess')) +
    '<div class="kpiGrid">' +
      dashKpi('◉', isMaster ? 'متدربينك' : 'المتدربين', metrics.trainees,
        isMaster ? 'متدربينك انت' : 'مرتبطين بيك',
        isMaster ? masterCounts.coaches + ' مدرب • ' + masterTrainees + ' متدرب عند المدربين' : '', '', A('railGo', 'followup', 'dash-pipeline')) +
      dashKpi('✓', 'التزام 7 أيام', dashFmt(metrics.adherence7, '٪'),
        metrics.exerciseLogs7 ? metrics.completedExercise7 + ' من ' + metrics.exerciseLogs7 + ' اكتمل' : 'لسه مفيش تسجيلات',
        metrics.adherence7 === null ? 'بيانات قليلة' : metrics.adherence7 >= 80 ? 'إيقاع كويس' : 'محتاج متابعة',
        metrics.adherence7 === null ? 'warn' : metrics.adherence7 >= 80 ? '' : 'warn', A('railGo', 'followup', 'dash-charts')) +
      dashKpi('↗', 'تمارين مكتملة', metrics.workouts7,
        'أيام مقفولة آخر 7 أيام', '', '', A('railGo', 'followup', 'dash-workouts')) +
      dashKpi('!', 'متابعات مستحقة', metrics.followUps,
        metrics.urgentFollowUps ? metrics.urgentFollowUps + ' منها عاجلة' : 'مفيش عاجل',
        isMaster && (masterCounts.pendingCoaches || masterCounts.pendingDevices)
          ? masterCounts.pendingCoaches + ' طلب حساب و' + masterCounts.pendingDevices + ' طلب جهاز' : '',
        metrics.urgentFollowUps ? 'bad' : metrics.followUps ? 'warn' : '', A('railGo', 'followup', 'dash-alerts')) +
    '</div>' +
    secHead(1, 'مراحل المتدربين', 'حسب البرنامج وآخر تسجيل وطلبات الأجهزة.', 'dash-pipeline') +
    dashPipelineHtml(metrics) +
    secHead(2, 'محتاج قرارك', 'العاجل الأول.', 'dash-alerts') +
    dashAlertsHtml(metrics.alerts) +
    secHead(3, 'آخر تمرينة', 'تمرين كل متدرب وإحساسه.', 'dash-workouts') +
    coachLatestWorkoutsHtml() +
    coachSubscriptionsHtml() +
    secHead(4, 'أرقام التقدم', 'من تسجيلات متدربينك.', 'dash-charts') +
    '<div class="chartGrid">' +
      '<section class="card chartCard" id="chart-card-1" ' + A('jump', 'chart-card-1') + ' role="button" tabindex="0"><div class="chartHead"><div style="flex:1"><h3>تمارين مكتملة آخر 7 أيام</h3>' +
      '<p class="small">متدربين قفلوا يومهم</p></div><span class="tag">تمرينات</span></div>' +
      dashBarChart(daily, 'workouts', 'تمرين', 'لسه مفيش أيام مكتملة.') +
      '<div class="chartLegend"><span><i></i>أيام مكتملة</span></div></section>' +
      '<section class="card chartCard" id="chart-card-2" ' + A('jump', 'chart-card-2') + ' role="button" tabindex="0"><div class="chartHead"><div style="flex:1"><h3>حجم التدريب الأسبوعي</h3>' +
      '<p class="small">مجموعات آخر 6 أسابيع</p></div><span class="tag">مجموعات</span></div>' +
      dashBarChart(volume, 'sets', 'مجموعة', 'لسه مفيش مجموعات مسجلة.') +
      '<div class="chartLegend"><span><i></i>مجموعات منجزة</span></div></section>' +
      '<section class="card chartCard" id="chart-card-3" ' + A('jump', 'chart-card-3') + ' role="button" tabindex="0"><div class="chartHead"><div style="flex:1"><h3>اتجاه وزن ' + (selected ? esc(selected.name) : 'المتدرب') + '</h3>' +
      '<p class="small">اختار متدرب من تحت لتغييره</p></div><span class="tag">وزن</span></div>' +
      dashLineChart(weightPoints, 'كجم', selected ? 'محتاج قياسين وزن على الأقل.' : 'لسه مفيش متدربين.') +
      '<div class="chartLegend"><span><i></i>الوزن المسجل</span></div></section>' +
      '<section class="card chartCard" id="chart-card-4" ' + A('jump', 'chart-card-4') + ' role="button" tabindex="0"><div class="chartHead"><div style="flex:1"><h3>سعرات ' + (selected ? esc(selected.name) : 'المتدرب') + ' مقابل الهدف</h3>' +
      '<p class="small">الهدف وآخر التزام</p></div><span class="tag">تغذية</span></div>' +
      (selected ? dashCaloriesChart(selected) : '<div class="chartEmpty">لسه مفيش متدربين.</div>') +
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
    ['pending', 'طلبات حساب', 'مستنية موافقتك'],
    ['device', 'طلبات أجهزة', 'جهاز جديد'],
    ['active', 'شغالين', 'مفيش طلبات'],
    ['stopped', 'مرفوض / موقوف', 'مش هيقدروا يدخلوا']
  ];
  return fxMasterOverallHtml() + dashTopBar('لوحة الماستر', 'اللي محتاج قرارك', '', 'اعمل كود', A('railGo', 'master', 'master-invite')) +
    '<div class="kpiGrid">' +
      dashKpi('◉', 'المدربين', counts.coaches, approved + ' مدرب شغال', '', '', A('railGo', 'followup', 'master-pipeline')) +
      dashKpi('!', 'طلبات مستنية', counts.pendingCoaches + counts.pendingDevices,
        counts.pendingCoaches + ' حساب و' + counts.pendingDevices + ' جهاز',
        counts.pendingCoaches + counts.pendingDevices ? 'محتاجة قرارك' : 'مفيش طلبات',
        counts.pendingCoaches + counts.pendingDevices ? 'warn' : '', A('railGo', 'master', counts.pendingDevices && !counts.pendingCoaches ? 'master-devices' : 'master-pending')) +
      dashKpi('✓', 'معتمدين', approved, 'يقدروا يدخلوا', '', '', A('railGo', 'master', 'master-coaches')) +
      dashKpi('↗', 'كل المتدربين', totalTrainees, 'عند كل المدربين', '', '', A('railGo', 'followup', 'fx-master')) +
    '</div>' +
    secHead(1, 'مراحل المدربين', 'حسب حالة الحساب وطلبات الأجهزة.', 'master-pipeline') +
    '<div class="pipeWrap"><div class="pipeGrid">' + defs.map(def => {
      const rows = stages[def[0]] || [];
      return '<section class="card pipeCol" data-stage="' + (def[0] === 'active' ? 'active' : def[0] === 'stopped' ? 'late' : 'follow') + '">' +
        '<div class="pipeHead"><span class="pipeDot"></span><h3>' + def[1] + '</h3><span class="pipeCount">' + rows.length + '</span></div>' +
        '<p class="pipeHint">' + def[2] + '</p>' +
        (rows.length ? rows.map(c => {
          const subState = subInfo(currentSubscription('coach', c.id));
          return '<button class="pipeCard" ' + A('fxOpenCoachGo', c.id) + '>' +
          '<b>' + redDotHtml(subState.urgent ? 1 : 0, subState.label, true) + esc(c.display_name) + '</b>' +
          '<span>' + esc(c.username || c.email || 'من غير اسم مستخدم') + '</span>' +
          '<span>' + (Number(c.trainee_count) || 0) + ' متدرب • آخر دخول: ' + (c.last_login_at ? esc(fmtDateTime(c.last_login_at)) : 'لسه') + '</span>' +
           '<span>الاشتراك: ' + esc(REAL.subscriptionsReady ? subState.label : 'لسه مش شغال') +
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
    dashTopBar('تقدمك', 'أرقامك انت بس', '',
      t.programSent ? 'تمرين النهارده' : 'حدّث البيانات',
      t.programSent ? A('railGo', 'trainee', 'tr-ex') : A('realRefresh')) +
    '<div class="kpiGrid">' +
      dashKpi('✓', 'إنجاز الأسبوع', weekDone + ' / ' + weekTarget,
        weekPct + '٪ من أيام أسبوعك', weekPct >= 100 ? 'أسبوعك كامل ✓' : 'كمّل على نفس الإيقاع', weekPct >= 100 ? '' : 'warn', A('railGo', 'trainee', 'tr-ex')) +
      dashKpi('↗', 'التزام 28 يوم', t.adherence + '٪',
        'من تمريناتك المسجلة', '', t.adherence >= 80 ? '' : 'warn', A('railGo', 'followup', 'tr-charts')) +
      dashKpi('◉', 'استمرارية الأيام', streak,
        streak ? 'يوم ورا بعض' : 'لسه مفيش يوم مكتمل', '', streak ? '' : 'warn', A('railGo', 'followup', 'tr-charts')) +
      dashKpi('•', 'آخر وزن مسجل', latestWeight === null ? '—' : latestWeight + ' كجم',
        weightDelta === null ? 'سجل وزنك في التغذية' : 'التغير: ' + (weightDelta > 0 ? '+' : '') + weightDelta + ' كجم',
        n && n.sent ? 'هدفك ' + Number(n.cal).toLocaleString('en') + ' سعرة' : 'لسه مفيش خطة أكل', '', A('railGo', 'trainee', 'tr-food')) +
    '</div>' +
    traineeSubscriptionHtml(t) +
    secHead(2, 'تقدمك', 'من تسجيلاتك انت.', 'tr-charts') +
    '<div class="chartGrid">' +
      '<section class="card chartCard" id="chart-card-5" ' + A('jump', 'chart-card-5') + ' role="button" tabindex="0"><div class="chartHead"><div style="flex:1"><h3>تمارينك آخر 7 أيام</h3>' +
      '<p class="small">أيام قفلتها</p></div><span class="tag">أيام</span></div>' +
      dashBarChart(daily, 'workouts', 'تمرين', 'لسه مفيش أيام مكتملة. أول يوم تقفله هيظهر هنا.') +
      '<div class="chartLegend"><span><i></i>أيام مكتملة</span></div></section>' +
      '<section class="card chartCard" id="chart-card-6" ' + A('jump', 'chart-card-6') + ' role="button" tabindex="0"><div class="chartHead"><div style="flex:1"><h3>حجم تدريبك الأسبوعي</h3>' +
      '<p class="small">مجموعاتك آخر 6 أسابيع</p></div><span class="tag">مجموعات</span></div>' +
      dashBarChart(volume, 'sets', 'مجموعة', 'لسه مفيش مجموعات مسجلة.') +
      '<div class="chartLegend"><span><i></i>مجموعات منجزة</span></div></section>' +
      '<section class="card chartCard" id="chart-card-7" ' + A('jump', 'chart-card-7') + ' role="button" tabindex="0"><div class="chartHead"><div style="flex:1"><h3>اتجاه وزنك</h3>' +
      '<p class="small">من أوزانك المسجلة</p></div><span class="tag">وزن</span></div>' +
      dashLineChart(weightPoints, 'كجم', 'محتاج قياسين وزن على الأقل.') +
      '<div class="chartLegend"><span><i></i>الوزن المسجل</span></div></section>' +
      '<section class="card chartCard" id="chart-card-8" ' + A('jump', 'chart-card-8') + ' role="button" tabindex="0"><div class="chartHead"><div style="flex:1"><h3>سعراتك مقابل الهدف</h3>' +
      '<p class="small">هدف مدربك وآخر التزام</p></div><span class="tag">تغذية</span></div>' +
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
    return '<div class="chartEmpty" style="min-height:92px">لسه مفيش تمرينات مكتملة.</div>';
  return '<div class="fxWeeks" role="img" aria-label="رسم آخر الأسابيع">' + weeks.map((w, i) =>
    '<figure><b>' + w.value + '</b><i style="height:' + Math.max(5, Math.round(58 * w.value / max)) +
    'px;animation-delay:' + (i * 45) + 'ms" title="' + esc(w.label + ': ' + w.value + ' ' + unit) + '"></i>' +
    '<figcaption>' + esc(w.label) + '</figcaption></figure>').join('') + '</div>' +
    '<p class="small" style="margin:7px 0 0">' + esc(unit) + ' كل أسبوع.</p>';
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
  if(!f) return 'لسه ما بعتش إحساس';
  return 'مجهود ' + (f.rpe || '—') + '/10 • تعب ' + (f.fatigue || '—') + '/10 • ألم ' +
    (f.painPlace ? esc(f.painPlace) + ' ' : '') + (f.painLevel || 0) + '/10';
}
function fxClientDashboardHtml(t){
  if(!t) return '';
  const s = fxClientStats(t);
  const f = s.latest ? s.latest.feedback : null;
  const branches = [
    ['sessions', 'تمرينات', s.sessions28 + (s.planned28 ? ' / ' + s.planned28 : ''),
      s.planned28 ? 'من المخطط • الفجوة ' + s.gap : 'لسه من غير برنامج',
      s.adherence, '#a78bfa'],
    ['feeling', 'آخر إحساس', f ? ('ألم ' + (f.painLevel || 0) + '/10') : 'لسه',
      s.latest ? fmtDay(s.latest.date) + ' • ' + s.latest.dayName : 'أول يوم مقفول هيظهر هنا',
      f ? (f.painLevel || 0) * 10 : null, f && workoutFeedbackSevere(f) ? '#fb7185' : '#34d399'],
    ['change', 'التغير', (s.change > 0 ? '+' : '') + s.change,
      'مقابل اللي قبلهم (' + s.sessionsPrev + ')',
      s.sessionsPrev ? fxClampPct(50 + s.change * 10) : null, '#38bdf8'],
    ['sub', 'الاشتراك', REAL.subscriptionsReady ? s.sub.label : 'لسه',
      s.sub.remaining !== null && s.sub.state !== 'expired' ? 'فاضل ' + s.sub.remaining + ' يوم' : 'حالة اشتراكه',
      s.sub.remaining !== null ? fxClampPct(s.sub.remaining / 30 * 100) : null, '#fbbf24']
  ];
  return '<section class="card fxDash" id="fx-client" aria-label="شارت متابعة ' + esc(t.name) + '">' +
    '<div class="fxHead"><div style="flex:1;min-width:170px"><h2>شارت ' + esc(t.name) + '</h2>' +
    '<p>أرقامه هو بس. دوس أي فرع للتفاصيل.</p></div>' +
    '<button type="button" class="btn sm ghost" ' + A('fxReplay') + '>↻ إعادة الحركة</button></div>' +
    '<div class="fxStage" data-fx="' + REAL.fxNonce + '">' +
    fxRingHtml(s.adherence, 'التزام 28 يوم',
      s.planned28 ? s.sessions28 + ' من ' + s.planned28 + ' مخططة' : 'لسه من غير برنامج',
      [{pct: s.adherence || 0, color: s.adherence !== null && s.adherence < 50 ? '#fb7185' : '#a78bfa'}]) +
    '<div class="fxBranches">' + branches.map((b, i) =>
      fxBranchHtml(b[0], b[1], b[2], b[3], b[4], b[5],
        A('railGo', 'tdetail', b[0] === 'feeling' ? 'td-workouts' : b[0] === 'sub' ? 'td-adherence' : 'td-volume'), i * 90)).join('') +
    '</div></div>' +
    '<div class="fxDetail"><h3>آخر 12 أسبوع</h3>' + fxWeeksHtml(s.weeks, 'تمرينة مكتملة') +
    '<div class="fxGrid">' +
    '<div class="fxStat" ' + A('fxStatFlash') + ' role="button" tabindex="0"><b>' + s.exDone28 + ' / ' + s.ex28 + '</b><span>تمرين مكتمل آخر 28 يوم</span></div>' +
    '<div class="fxStat" ' + A('fxStatFlash') + ' role="button" tabindex="0"><b>' + esc(t.last || 'لسه') + '</b><span>آخر تمرين</span></div>' +
    '<div class="fxStat" ' + A('fxStatFlash') + ' role="button" tabindex="0"><b>' + (s.irregularity.irregular ? 'غير منتظم' : s.irregularity.watch ? 'محتاج متابعة' : 'منتظم') +
      '</b><span>' + esc(s.irregularity.reasons[0] || s.stage.reason) + '</span></div>' +
    '<div class="fxStat" ' + A('fxStatFlash') + ' role="button" tabindex="0"><b>' + esc(REAL.subscriptionsReady ? s.sub.label : 'لسه مش شغال') + '</b><span>حالة الاشتراك</span></div>' +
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
      ['severe', 'ألم/تعب عالي', severe.length, 'آخر تمرينة لكل عميل', fxClampPct(severe.length / total * 100), '#fb7185'],
      ['rpe', 'متوسط المجهود', avg('rpe') === null ? '—' : avg('rpe') + '/10', 'آخر إحساس لكل عميل', avg('rpe') === null ? null : avg('rpe') * 10, '#a78bfa'],
      ['fatigue', 'متوسط التعب', avg('fatigue') === null ? '—' : avg('fatigue') + '/10', 'آخر إحساس لكل عميل', avg('fatigue') === null ? null : avg('fatigue') * 10, '#38bdf8'],
      ['sent', 'بعتوا إحساسهم', rows.length + ' / ' + trainees.length, 'بعتوا تمرينة وإحساس', fxClampPct(rows.length / total * 100), '#34d399']
    ];
    const byBranch = {
      severe: severe.map(x => x.t),
      rpe: rows.slice().sort((a, b) => (b.s.feedback.rpe || 0) - (a.s.feedback.rpe || 0)).map(x => x.t),
      fatigue: rows.slice().sort((a, b) => (b.s.feedback.fatigue || 0) - (a.s.feedback.fatigue || 0)).map(x => x.t),
      sent: rows.map(x => x.t)
    };
    detail = fxPeopleHtml(byBranch[REAL.fxBranch] || byBranch.severe,
      REAL.fxBranch === 'rpe' ? 'الأعلى مجهود الأول. دوس العميل'
      : REAL.fxBranch === 'fatigue' ? 'الأعلى تعب الأول. دوس العميل'
      : REAL.fxBranch === 'sent' ? 'دوس العميل تشوف إحساسه'
      : 'محتاجين قرارك قبل التمرينة الجاية');
  } else if(tab === 'subs'){
    const infos = trainees.map(t => ({t, i: subInfo(currentSubscription('trainee', t.id))}));
    const active = infos.filter(x => x.i.state === 'active' || x.i.state === 'expiring');
    const soon = infos.filter(x => x.i.soon);
    const stopped = infos.filter(x => x.i.state === 'expired' || x.i.state === 'paused');
    const none = infos.filter(x => x.i.state === 'none');
    branches = [
      ['active', 'اشتراكات شغالة', active.length, 'من عملائك', fxClampPct(active.length / total * 100), '#34d399'],
      ['renewal', 'قرب التجديد', soon.length, 'قربوا يخلصوا', fxClampPct(soon.length / total * 100), '#fbbf24'],
      ['stopped', 'منتهي / موقوف', stopped.length, 'مقفولين لحد التجديد', fxClampPct(stopped.length / total * 100), '#fb7185'],
      ['none', 'من غير اشتراك', none.length, 'لسه من غير اشتراك', fxClampPct(none.length / total * 100), '#38bdf8']
    ];
    const subGroups = {active, renewal: soon, stopped, none};
    detail = fxPeopleHtml((subGroups[REAL.fxBranch] || soon).map(x => x.t),
      REAL.fxBranch === 'active' ? 'دوس العميل تشوف اشتراكه'
      : REAL.fxBranch === 'stopped' ? 'دوس العميل تجدد له'
      : REAL.fxBranch === 'none' ? 'دوس العميل تعمله اشتراك'
      : 'كلّمهم للتجديد');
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
      'آخر 28 يوم', fxClampPct(x.sets / maxSets * 100),
      ['#a78bfa', '#34d399', '#38bdf8', '#fbbf24'][i]])
      : [['none', 'لسه مفيش بيانات', '—', 'أول مجموعات هتظهر هنا', null, '#a78bfa']];
    const pickedEx = top[Number(String(REAL.fxBranch).replace('ex', ''))] || top[0];
    detail = '<div class="fxDetail" id="fx-overall-detail"><h3>' + (pickedEx ? esc(pickedEx.name) + ' — ' + pickedEx.sets + ' مجموعة' : 'أكتر تمارين اتعملت') +
      '</h3><p class="sub">آخر 28 يوم. دوس أي تمرين تشوف رقمه.</p></div>';
  } else {
    branches = [
      ['attention', 'محتاجينك', groups.attention.length, alerts.length + ' تنبيه مفتوح', fxClampPct(groups.attention.length / total * 100), '#fb7185'],
      ['ontrack', 'تمام', groups.ontrack.length, 'شغالين ومتابعين', fxClampPct(groups.ontrack.length / total * 100), '#34d399'],
      ['irregular', 'غير منتظمين', groups.irregular.length, 'متأخرين في التمرين', fxClampPct(groups.irregular.length / total * 100), '#fbbf24'],
      ['renewal', 'قرب التجديد', groups.renewal.length, 'اشتراكهم قرب يخلص', fxClampPct(groups.renewal.length / total * 100), '#38bdf8']
    ];
    const chosen = groups[REAL.fxBranch] || groups.attention;
    detail = fxPeopleHtml(chosen, 'دوس أي عميل يفتح شارته');
  }
  const tabs = [['clients', 'العملاء'], ['muscles', 'التمارين'], ['feeling', 'الإحساس'], ['subs', 'الاشتراكات']];
  return '<section class="card fxDash" id="fx-overall" aria-label="متابعة عملائك">' +
    '<div class="fxHead"><div style="flex:1;min-width:170px"><h2>متابعة عملائك</h2>' +
    '<p>عملائك انت بس. دوس فرع، وبعدين العميل.</p></div>' +
    '<button type="button" class="btn sm ghost" ' + A('fxReplay') + '>↻ إعادة الحركة</button></div>' +
    '<div class="fxTabs" role="tablist">' + tabs.map(x =>
      '<button type="button" class="fxTab' + (tab === x[0] ? ' on' : '') + '" ' + A('fxTab', x[0]) + '>' + x[1] + '</button>').join('') + '</div>' +
    '<div class="fxStage" data-fx="' + REAL.fxNonce + '">' +
    fxRingHtml(metrics.adherence7, 'التزام 7 أيام',
      metrics.exerciseLogs7 ? metrics.completedExercise7 + ' من ' + metrics.exerciseLogs7 + ' اكتمل' : 'لسه مفيش تسجيلات',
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
    return '<div class="fxDetail" id="' + did + '"><h3>مفيش حد هنا</h3><p class="sub">' + esc(hint) + '</p></div>';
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
    ['clients', 'عملاؤه', s.clients, s.withProgramme === null ? 'عنده' : s.withProgramme + ' عندهم برنامج',
      s.clients ? fxClampPct((s.withProgramme || 0) / s.clients * 100) : null, '#a78bfa'],
    ['active', 'نشطين 7 أيام', s.active7 === null ? '—' : s.active7 + ' / ' + s.clients,
      'قفلوا تمرينة آخر أسبوع', s.clients && s.active7 !== null ? fxClampPct(s.active7 / s.clients * 100) : null, '#34d399'],
    ['alerts', 'تنبيهات', (s.irregular || 0) + (s.severe || 0),
      (s.irregular === null ? '—' : s.irregular) + ' غير منتظم • ' + (s.severe === null ? '—' : s.severe) + ' ألم/تعب عالي',
      s.clients ? fxClampPct(((s.irregular || 0) + (s.severe || 0)) / s.clients * 100) : null, '#fb7185'],
    ['sub', 'اشتراك المدرب', REAL.subscriptionsReady ? s.sub.label : 'لسه',
      s.sub.remaining !== null && s.sub.state !== 'expired' ? 'فاضل ' + s.sub.remaining + ' يوم' : 'حالة حسابه',
      s.sub.remaining !== null ? fxClampPct(s.sub.remaining / 30 * 100) : null, '#fbbf24']
  ];
  return '<section class="card fxDash" id="fx-coach-' + esc(c.id) + '" aria-label="شارت المدرب ' + esc(c.display_name) + '">' +
    '<div class="fxHead"><div style="flex:1;min-width:170px"><h2>شارت ' + esc(c.display_name) + '</h2>' +
    '<p>أرقامه مجمعة بس، من غير تفاصيل عملائه.</p></div>' +
    '<button type="button" class="btn sm ghost" ' + A('fxReplay') + '>↻ إعادة الحركة</button></div>' +
    '<div class="fxStage" data-fx="' + REAL.fxNonce + '">' +
    fxRingHtml(s.adherence28, 'التزام عملائه 28 يوم',
      s.sessions28 === null ? 'لسه مفيش تمرينات' : s.sessions28 + ' مكتملة',
      [{pct: s.adherence28 || 0, color: s.adherence28 !== null && s.adherence28 < 50 ? '#fb7185' : '#a78bfa'}]) +
    '<div class="fxBranches">' + branches.map((b, i) =>
      fxBranchHtml(b[0], b[1], b[2], b[3], b[4], b[5], A('fxCoachBranch', b[0], c.id), i * 90)).join('') + '</div></div>' +
    '<div class="fxDetail" id="fx-coach-detail-' + esc(c.id) + '"><h3>' +
    (REAL.fxCoachBranch === 'active' ? 'نشاطهم' : REAL.fxCoachBranch === 'alerts' ? 'تنبيهات' : REAL.fxCoachBranch === 'sub' ? 'اشتراكه وحسابه' : 'عملاؤه') +
    '</h3><p class="sub">' +
    (REAL.fxCoachBranch === 'active' ? (s.active7 === null ? 'لسه مفيش نشاط.' : s.active7 + ' من ' + s.clients + ' قفلوا تمرينة آخر 7 أيام.')
    : REAL.fxCoachBranch === 'alerts' ? (s.irregular || 0) + ' غير منتظم و' + (s.severe || 0) + ' ألم/تعب عالي.'
    : REAL.fxCoachBranch === 'sub' ? 'الاشتراك: ' + esc(REAL.subscriptionsReady ? s.sub.label : 'لسه مش شغال') + ' • الحساب: ' + esc(c.coach_status || '—') + ' • طلبات أجهزة: ' + (c.pending_device_count || 0)
    : s.clients + ' عميل عنده' + (s.withProgramme === null ? '' : '، ' + s.withProgramme + ' عندهم برنامج') + '.') +
    '</p><h3>تمرينات عملائه</h3>' +
    (s.weekly.length ? fxWeeksHtml(s.weekly, 'تمرينة مكتملة') :
      '<div class="chartEmpty" style="min-height:92px">لسه مفيش تمرينات عند عملائه.</div>') +
    '<div class="fxGrid">' +
    '<div class="fxStat" ' + A('fxStatFlash') + ' role="button" tabindex="0"><b>' + (change === null ? '—' : (change > 0 ? '+' : '') + change) + '</b><span>التغير عن اللي قبلهم</span></div>' +
    '<div class="fxStat" ' + A('fxStatFlash') + ' role="button" tabindex="0"><b>' + (s.lastActivity ? esc(fmtDateTime(s.lastActivity)) : 'لسه') + '</b><span>آخر دخول</span></div>' +
    '<div class="fxStat" ' + A('fxStatFlash') + ' role="button" tabindex="0"><b>' + esc(c.coach_status === 'approved' ? 'شغال' : c.coach_status === 'pending' ? 'مستني موافقتك' : c.coach_status || '—') + '</b><span>حالة الحساب</span></div>' +
    '<div class="fxStat" ' + A('fxStatFlash') + ' role="button" tabindex="0"><b>' + (c.pending_device_count || 0) + '</b><span>طلبات أجهزة</span></div>' +
    '</div>' + (!s.hasStats ? '<p class="small" style="margin:10px 0 0">الأرقام لسه ما وصلتش. حدّث.</p>' : '') +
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
    ['coaches', 'شغالين', approved.length + ' / ' + coaches.length, totalClients + ' عميل عند المدربين',
      coaches.length ? fxClampPct(approved.length / coaches.length * 100) : null, '#34d399'],
    ['pending', 'طلبات مستنية', counts.pendingCoaches + counts.pendingDevices,
      counts.pendingCoaches + ' حساب • ' + counts.pendingDevices + ' جهاز', null, '#fbbf24'],
    ['renewal', 'قرب التجديد', renewal.length, 'مدربين اشتراكهم قرب يخلص',
      coaches.length ? fxClampPct(renewal.length / coaches.length * 100) : null, '#fb7185'],
    ['clients', 'عملاء كل المدربين', totalClients, 'عند كل المدربين', null, '#38bdf8']
  ];
  const chosen = coaches.find(c => c.id === REAL.fxCoachId) || approved[0] || coaches[0] || null;
  return '<section class="card fxDash" id="fx-master" aria-label="متابعة المدربين">' +
    '<div class="fxHead"><div style="flex:1;min-width:170px"><h2>متابعة المدربين</h2>' +
    '<p>دوس أي مدرب تشوف شارته.</p></div>' +
    '<button type="button" class="btn sm ghost" ' + A('fxReplay') + '>↻ إعادة الحركة</button></div>' +
    '<div class="fxStage" data-fx="' + REAL.fxNonce + '">' +
    fxRingHtml(adherence, 'التزام 28 يوم',
      weighted.total ? weighted.done + ' من ' + weighted.total + ' اكتمل' : 'لسه مفيش تمرينات',
      [{pct: coaches.length ? fxClampPct(approved.length / coaches.length * 100) || 0 : 0, color:'#34d399'},
       {pct: coaches.length ? fxClampPct(renewal.length / coaches.length * 100) || 0 : 0, color:'#fb7185'}]) +
    '<div class="fxBranches">' + branches.map((b, i) =>
      fxBranchHtml(b[0], b[1], b[2], b[3], b[4], b[5], A('fxBranch', b[0], 'master'), i * 90, REAL.fxMasterBranch === b[0])).join('') + '</div></div>' +
    (coaches.length ? '<div class="fxDetail" id="fx-master-detail"><h3>' +
      (REAL.fxMasterBranch === 'pending' ? 'عندهم طلبات'
      : REAL.fxMasterBranch === 'renewal' ? 'المدربين اللي اشتراكهم قرب يخلص'
      : REAL.fxMasterBranch === 'clients' ? 'مرتبين بعدد العملاء'
      : 'اختار مدرب') + '</h3><div class="fxPeople">' +
      (REAL.fxMasterBranch === 'pending' ? coaches.filter(c => c.coach_status === 'pending' || (c.devices || []).some(d => d.status === 'pending'))
      : REAL.fxMasterBranch === 'renewal' ? renewal
      : REAL.fxMasterBranch === 'clients' ? coaches.slice().sort((a, b) => (Number(b.trainee_count) || 0) - (Number(a.trainee_count) || 0))
      : approved.length ? approved : coaches).map(c => { const s = fxCoachStats(c);
        return '<button type="button" class="fxPerson" ' + A('fxOpenCoach', c.id) + '>' +
          '<span class="avatar">' + initials(c.display_name) + '</span>' +
          '<span style="flex:1;min-width:0"><b>' + esc(c.display_name) + '</b><small>' + s.clients +
          ' عميل • ' + (s.active7 === null ? '—' : s.active7) + ' نشط • الاشتراك: ' +
          esc(REAL.subscriptionsReady ? s.sub.label : 'لسه') + '</small></span>' +
          '<span class="fxMini"><b>' + (s.adherence28 === null ? '—' : s.adherence28 + '٪') +
          '</b><br><span>التزام عملائه</span></span></button>'; }).join('') + '</div></div>' +
      (chosen ? fxCoachDashboardHtml(chosen) : '')
      : '<div class="fxDetail"><h3>لسه مفيش مدربين</h3><p class="sub">أول مدرب هيظهر هنا.</p></div>') +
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
  if(!REAL.subscriptionsReady) return '<span class="tag y">لسه مش شغال</span>';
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
    return '<p class="small" style="margin:8px 0 0">مفيش اشتراك، فالحساب مش مقفول. النهاية آخر يوم شغال، والقفل من اللي بعده.</p>';
  return '<div class="kv" style="margin-top:8px"><span>الباقة</span><b>' + esc(sub.plan_name || 'اشتراك') + '</b></div>' +
    '<div class="kv"><span>بدأ</span><b>' + fmtSubDate(info.startsOn) + '</b></div>' +
    '<div class="kv"><span>ينتهي (آخر يوم)</span><b>' + fmtSubDate(info.endsOn) + '</b></div>' +
    '<div class="kv"><span>المدة</span><b>' + info.total + ' يوم</b></div>' +
    '<div class="kv"><span>المتبقي</span><b>' +
      (info.state === 'expired' ? 'منتهي من ' + info.expiredDays + ' يوم — مقفول لحد التجديد'
        : info.remaining + ' يوم') + '</b></div>' +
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
    '<p class="small">الدفع بره التطبيق. النهاية آخر يوم شغال، والقفل من اللي بعده. التجديد يدوي بس.</p>' +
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
    '<input class="inp" type="text" placeholder="ملاحظة" value="' + esc(d.note) + '" ' +
    'data-sub-field="note" ' + AIn('realSubDraft', type, id, 'note') + '></div>' +
    '<p class="small" style="margin:9px 0">' + (period
      ? 'هيبدأ ' + fmtSubDate(period.starts_on) + ' وينتهي ' + fmtSubDate(period.ends_on) +
        ' — ' + period.duration_days + ' يوم.'
      : 'اكتب بداية ومدة صح (1–3650 يوم).') + '</p>' +
    '<div class="row"><button class="btn pri sm" ' + (busy || !REAL.subscriptionsReady ? 'disabled ' : '') +
      A('realSubSave', type, id) + '>' + (cur ? 'احفظ الاشتراك' : 'حدّد الاشتراك') + '</button>' +
    (cur && info.state !== 'expired'
      ? '<button class="btn sm ' + (info.state === 'paused' ? 'pri' : 'danger') + '" ' +
        (busy || !REAL.subscriptionsReady ? 'disabled ' : '') + A('realSubPauseToggle', type, id) + '>' +
        (info.state === 'paused' ? 'افتح الحساب' : 'اوقف واقفل') + '</button>' : '') +
    '</div>' +
    '<div class="subRenew"><h3>تجديد يدوي</h3>' +
    '<div class="row">' + renewQuick +
      '<div class="field" style="flex:0 1 150px"><label class="f">أيام</label>' +
      '<input class="inp" type="number" min="1" max="3650" step="1" dir="ltr" value="' + esc(d.renewDays) + '" ' +
      'data-sub-field="renewDays" ' + AIn('realSubDraft', type, id, 'renewDays') + '></div></div>' +
    '<div class="row" style="margin-top:9px">' +
      '<button type="button" class="chip' + (d.renewMode === 'end' ? ' on' : '') + '" ' +
      A('realSubDraftValue', type, id, 'renewMode', 'end') + '>من نهاية الحالي</button>' +
      '<button type="button" class="chip' + (d.renewMode === 'today' ? ' on' : '') + '" ' +
      A('realSubDraftValue', type, id, 'renewMode', 'today') + '>ابدأ من النهارده</button></div>' +
    '<p class="small" style="margin:9px 0">' + (renewal
      ? 'بعد التجديد: ' + fmtSubDate(renewal.starts_on) + ' وينتهي ' + fmtSubDate(renewal.ends_on) +
        ' — ' + renewal.duration_days + ' يوم، والحساب هيفتح.'
      : 'اكتب أيام صح.') + '</p>' +
    '<button class="btn gold sm" ' + (busy || !REAL.subscriptionsReady ? 'disabled ' : '') +
      A('realSubRenew', type, id) + '>جدّد وافتح</button></div></div>';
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
      (REAL.subOpenFor === key ? 'اقفل' : 'إدارة الاشتراك') + '</button></div>' +
      subManageHtml(type, person.id, person.name) : '') + '</article>';
}
function subscriptionsSetupHtml(){
  return REAL.subscriptionsReady ? '' :
    '<div class="noteBox" style="margin-bottom:12px"><b>الاشتراكات لسه مش شغالة هنا.</b> ' +
    esc(REAL.subscriptionsError) + '</div>';
}
function coachSubscriptionsHtml(){
  const own = REAL.profile && REAL.profile.role === 'coach'
    ? '<h3 style="margin:14px 0 8px">اشتراكك كمدرب</h3>' +
      subPersonCardHtml('coach', {id:REAL.profile.id, name:REAL.profile.display_name,
        hint:'الماستر يجدد لك بره التطبيق'}, false)
    : '';
  const cards = (trainees || []).length
    ? '<div class="subGrid">' + trainees.map(t => subPersonCardHtml('trainee',
        {id:t.id, name:t.name, hint:(t.username ? t.username + ' • ' : '') + t.goal}, true)).join('') + '</div>'
    : '<section class="card"><p class="sub" style="margin:0">لسه مفيش متدربين.</p></section>';
  return '<div id="dash-subscriptions">' +
    secHead(3, 'الاشتراكات', 'المنتهي أو الموقوف مقفول لحد ما تجدد يدويًا.', 'dash-subscriptions-head') +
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
    : '<section class="card"><p class="sub" style="margin:0">لسه مفيش مدربين.</p></section>';
  return '<div id="master-subscriptions">' +
    secHead(2, 'اشتراكات المدربين', 'انت بس تجدد للمدربين بره التطبيق. المنتهي أو الموقوف مقفول لحد التجديد. متدربين كل مدرب أعداد بس.', 'master-subscriptions-head') +
    subscriptionsSetupHtml() + cards + '</div>';
}
function traineeSubscriptionHtml(t){
  if(!t) return '';
  const previewByCoach = S.account && S.account.role === 'coach';
  return '<div id="tr-subscription">' +
    secHead(1, 'اشتراكك', previewByCoach
      ? 'زي ما المتدرب هيشوفها. التجديد يدوي معاك بره التطبيق.'
      : 'لو انتهى أو اتوقف، حسابك هيتقفل لحد ما تجدد مع مدربك.', 'tr-subscription-head') +
    subscriptionsSetupHtml() +
    subPersonCardHtml('trainee', {id:t.id, name:t.name,
      hint:previewByCoach ? 'معاينة' : 'اشتراكك'}, false) + '</div>';
}
async function saveSubscriptionPeriod(type, id, period, extra){
  if(!REAL.subscriptionsReady){
    toast(REAL.subscriptionsError || 'الاشتراكات لسه مش شغالة هنا');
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
      if(!period) throw {message:'اكتب بداية ومدة صح (1–3650 يوم).'};
      await saveSubscriptionPeriod(type, id, period,
        {plan_name:String(d.plan || '').trim() || null,
         note:String(d.note || '').trim() || null, status:'active', paused_at:null,
         forceInsert:!!(cur && subInfo(cur).state === 'expired')});
      toast('اتحفظ ✓ ينتهي ' + fmtSubDate(period.ends_on) + '');
    }else if(mode === 'renew'){
      const renewal = subRenewal(cur, d.renewDays, d.renewMode);
      if(!renewal) throw {message:'اكتب أيام صح (1–3650).'};
      const expired = cur && subInfo(cur).state === 'expired';
      await saveSubscriptionPeriod(type, id, renewal,
        {plan_name:String(d.plan || '').trim() || (cur && cur.plan_name) || null,
         note:String(d.note || '').trim() || (cur && cur.note) || null,
         forceInsert:!!expired});
      toast('اتجدد واتفتح ✓ ينتهي ' + fmtSubDate(renewal.ends_on));
    }else if(mode === 'pauseToggle'){
      const info = subInfo(cur);
      const period = info.state === 'paused' ? subResumePeriod(cur) : subPausePeriod(cur);
      if(!period) throw {message:'ما ينفعش يتوقف أو يشتغل دلوقتي.'};
      await saveSubscriptionPeriod(type, id, period, {});
      toast(info.state === 'paused'
        ? 'اتفتح ✓ ينتهي ' + fmtSubDate(period.ends_on)
        : 'اتوقف واتقفل، وأيامه محفوظة');
    }
    REAL.subBusy = ''; render();
  }catch(err){
    REAL.subBusy = '';
    toast(subscriptionMissingTable(err)
      ? 'الاشتراكات لسه مش شغالة هنا — مفيش حاجة اتحفظت.'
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
    title = 'المتابعة';
    text = 'المدربين والطلبات ومتدربينك وتنبيهاتهم.';
    tag = (counts.pendingCoaches + counts.pendingDevices) + ' طلب مدرب • ' +
      metrics.irregularTrainees + ' متدرب غير منتظم • ' + metrics.followUps + ' متابعة';
  }else if(kind === 'coach'){
    const metrics = dashCoachMetrics();
    title = 'المتابعة';
    text = 'متدربينك وتنبيهاتهم وشارتاتهم.';
    tag = metrics.irregularTrainees + ' غير منتظم • ' + metrics.followUps + ' متابعة مستحقة' +
      (metrics.urgentFollowUps ? ' • ' + metrics.urgentFollowUps + ' عاجلة' : '');
  }else{
    const t = trainee || trainees[0];
    const weekDone = t ? (t.weekDone || []).filter(Boolean).length : 0;
    const weekTarget = t ? Math.max(1, Number(t.days) || 1) : 1;
    title = 'تقدمك';
    text = 'أسبوعك ووزنك وسعراتك.';
    tag = 'أنجزت ' + weekDone + ' من ' + weekTarget + ' أيام الأسبوع ده';
  }
  return '<section class="card hero" style="margin-bottom:12px"><div class="row">' +
    '<span class="kpiIco" style="width:46px;height:46px;border-radius:16px;font-size:22px">↗</span>' +
    '<div style="flex:1;min-width:170px"><h2 style="margin:0">' + title + '</h2>' +
    '<p class="sub" style="margin:3px 0 0">' + text + '</p></div>' +
    '<span class="tag y">' + tag + '</span>' +
    '<button class="btn pri" ' + A('go', 'followup') + '>افتح المتابعة</button></div></section>';
}
function vFollowupHtml(){
  if(S.mode === 'trainee' && trainees.length){
    const preview = trainees.find(x => x.id === S.selTrainee) || trainees[0];
    return '<div id="followup-top">' + dashTraineeDashboardHtml(preview) + '</div>';
  }
  if(REAL.profile && isCoachLikeProfile(REAL.profile)){
    return '<div id="followup-top">' +
      (effectiveRole() === 'master' ? dashMasterDashboardHtml() : '') +
      dashCoachDashboardHtml() + '</div>';
  }
  if(REAL.profile && REAL.profile.role === 'trainee'){
    if(REAL.needsInvite)
      return '<div id="followup-top"><section class="card waitCard"><h2>لسه من غير مدرب</h2>' +
        '<p class="sub">أول ما مدربك يربطك وينشر برنامجك، تقدمك هيظهر هنا.</p>' +
        '<button class="btn pri" style="margin-top:14px" ' + A('realRefresh') + '>حدّث</button></section></div>';
    const t = trainees.find(x => x.id === S.selTrainee) || trainees[0] || null;
    return '<div id="followup-top">' + (t ? dashTraineeDashboardHtml(t) :
      '<section class="card waitCard"><h2>لسه مفيش بيانات</h2><p class="sub">حدّث بعد ما مدربك ينشر برنامجك.</p></section>') + '</div>';
  }
  return '<section class="card waitCard"><h2>سجل دخولك الأول</h2><p class="sub">ادخل الأول عشان تشوف متابعتك.</p></section>';
}

/* ---------- account settings: set/change password ---------- */
async function enrollMasterMfa(){
  if(!REAL.sb || !isMasterProfile(REAL.profile)) return;
  REAL.mfaError = ''; REAL.mfaMsg = 'بنجهز التحقق…'; render();
  try{
    const listed = await REAL.sb.auth.mfa.listFactors();
    if(listed.error) throw listed.error;
    const verified = ((listed.data && listed.data.totp) || [])
      .find(f => f.status === 'verified');
    if(verified){
      REAL.mfaVerified = true;
      REAL.mfaMsg = 'التحقق شغال على حسابك ✓';
      render(); return;
    }
    const {data, error} = await REAL.sb.auth.mfa.enroll({
      factorType:'totp', friendlyName:'GYMK Coach Master'
    });
    if(error) throw error;
    REAL.mfaFactorId = data.id;
    REAL.mfaQr = data.totp && data.totp.qr_code ? data.totp.qr_code : '';
    REAL.mfaSecret = data.totp && data.totp.secret ? data.totp.secret : '';
    REAL.mfaMsg = 'امسح الكود واكتب الرقم اللي هيظهر.';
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
    REAL.mfaError = 'اكتب كود Authenticator (6 أرقام).';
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
    REAL.mfaMsg = 'التحقق اشتغل ✓';
    if(REAL.gate === 'mfaRequired' || REAL.gate === 'biometricRequired'){
      REAL.biometricUnlockedFor = REAL.user ? REAL.user.id : null;
      REAL.gate = null;
      render();
      await loadAccount(true);
      return;
    }
  }catch(err){
    REAL.mfaError = 'الكود غلط أو خلص. جرّب الجديد.';
    REAL.mfaMsg = '';
  }
  render();
}
function accountSettingsHtml(){
  if(!REAL.profile || !REAL.user) return '';
  const isCoach = isCoachLikeProfile(REAL.profile);
  let h = secHead(9, 'إعدادات حسابك',
      isCoach ? 'غيّر كلمة سرك من غير لينك إيميل.'
              : 'كلمة السر والواتساب.',
      'account-settings') +
    '<section class="card accountSettings"><h2>' + (isCoach ? 'كلمة السر' : 'حسابك') + '</h2>' +
    '<p class="sub">حسابك: <b>' + esc(REAL.profile.display_name) + '</b> (' + roleLabelAr(REAL.profile.role) + ')' +
    (isCoach && REAL.user.email && !isInternalEmail(REAL.user.email)
      ? ' • <span dir="ltr">' + esc(REAL.user.email) + '</span>' : '') +
    (!isCoach && REAL.profile.username
      ? ' • اسم المستخدم: <span dir="ltr">' + esc(REAL.profile.username) + '</span>' : '') +
    (!isCoach && !REAL.profile.username ? ' • حساب قديم' : '') + '</p>';
  if(!isCoach){
    h += '<div class="kv" style="margin-top:8px"><span>جهازك الحالي</span><b>' + esc(REAL.deviceLabel) +
      (REAL.deviceStatus === 'approved' ? ' — معتمد ✓' : '') + '</b></div>' +
      '<div class="kv"><span>آخر دخول</span><b>' +
      (REAL.profile.last_login_at ? esc(fmtDateTime(REAL.profile.last_login_at)) : 'ده أول دخول') + '</b></div>' +
      '<div class="row" style="margin-top:12px"><div class="field" style="flex:1;min-width:200px">' +
      '<label class="f" for="traineeWaInp">واتسابك</label>' +
      '<input class="inp" id="traineeWaInp" type="tel" placeholder="0100…" value="' +
      esc(REAL.profile.whatsapp_e164 || '') + '" autocomplete="off"></div>' +
      '<button class="btn wa" style="margin-top:18px" ' + A('saveTraineeWa', REAL.profile.id) + '>احفظ الرقم</button></div>' +
      '<p class="small" style="margin:8px 0">الواتساب للتواصل بس. الدخول باسم المستخدم وكلمة السر.</p>';
  }else{
    h += '<p class="small" style="margin:8px 0">دخلت بلينك الإيميل؟ اعمل كلمة سر هنا مرة واحدة. مش بتظهر ولا بتتخزن على جهازك.</p>';
  }
  h += (REAL.passwordError ? '<div class="errBox">' + esc(REAL.passwordError) + '</div>' : '') +
    (REAL.passwordMsg ? '<div class="okBox" style="margin-bottom:12px">' + esc(REAL.passwordMsg) + '</div>' : '') +
    '<div class="row">' + passwordField('setPassword', isCoach ? 'كلمة سر جديدة' : 'كلمة سر جديدة', 'new-password', 1, true) +
    passwordField('setPassword2', 'أكد كلمة السر', 'new-password', 1) + '</div>' +
    '<p class="small" style="margin:0 0 10px">8 حروف على الأقل، حروف وأرقام.</p>' +
    '<div class="row"><button class="btn pri" ' + (REAL.busy ? 'disabled ' : '') + A('realSetPassword') + '>احفظ كلمة السر</button>' +
    '<button class="btn ghost" ' + A('realLogout') + '>تسجيل خروج</button></div>' +
    (isMasterProfile(REAL.profile) ?
      '<div class="appUpdateRow"><div><b>التحقق بخطوتين</b>' +
      '<p class="small" style="margin:3px 0 0">فعّله عشان حسابك ما يدخلش بكلمة السر بس.</p>' +
      (REAL.mfaError ? '<div class="errBox">' + esc(REAL.mfaError) + '</div>' : '') +
      (REAL.mfaMsg ? '<div class="okBox">' + esc(REAL.mfaMsg) + '</div>' : '') +
      (REAL.mfaQr ? '<div style="margin:12px 0;max-width:240px">' + REAL.mfaQr + '</div>' +
        '<p class="small">امسح الكود واكتب الرقم (6 أرقام).</p>' +
        '<div class="row"><input class="inp" id="mfaCode" inputmode="numeric" autocomplete="one-time-code" placeholder="123456" maxlength="6">' +
        '<button class="btn pri" ' + A('realMfaVerify') + '>أكّد</button></div>' : '') +
      '</div><button class="btn ghost" ' + A('realMfaEnroll') + '>فعّل التحقق</button></div>' : '') +
    passkeySettingsHtml() +
    '<div class="appUpdateRow"><div><b>تحديث التطبيق</b><p class="small" style="margin:3px 0 0">دوس هنا تتأكد من آخر تحديث.</p></div>' +
    '<button type="button" class="btn ghost" onclick="return window.gymkUpdateApp(this)">↻ حدّث التطبيق</button></div></section>';
  return h;
}
const _vDashReal = vDash;
vDash = function(){
  if(!(REAL.profile && isCoachLikeProfile(REAL.profile))) return _vDashReal();
  return '<div id="dash-devices">' + pendingDevicesHtml() + '</div>' +
    (REAL.adminError ? '<div class="errBox">' + esc(REAL.adminError) + '</div>' : '') +
    dashFollowupEntryHtml(effectiveRole() === 'master' ? 'master' : 'coach') + _vDashReal() + accountSettingsHtml();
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
      'الدخول والأجهزة وكلمة السر.',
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
  const where = stage === 'upload' ? 'رفع الفيديو'
    : stage === 'share' ? 'مشاركة التمرين'
    : stage === 'load' ? 'تحميل تمارينك'
    : stage === 'delete' ? 'حذف التمرين'
    : stage === 'signed-url' ? 'تشغيل الفيديو'
    : 'حفظ التمرين';
  let msg;
  if(/bucket not found/i.test(m))
    msg = 'مكان الفيديوهات لسه مش جاهز. شغّل supabase/custom_exercises.sql وجرب تاني.';
  else if(/PGRST205|42P01|relation .* does not exist|could not find the table|schema cache/i.test(m))
    msg = 'التمارين الخاصة لسه مش جاهزة. شغّل supabase/custom_exercises.sql وجرب تاني.';
  else if(/permission denied for (table|schema|function)|42501/i.test(m) && !/row-level security/i.test(m))
    msg = 'الصلاحيات ناقصة أثناء ' + where + '. شغّل supabase/custom_exercises.sql وجرب تاني.';
  else if(/row-level security/i.test(m))
    msg = 'الخصوصية رفضت ' + where + '. اتأكد إنك صاحب التمرين. انت المدرب؟ شغّل supabase/custom_exercises.sql وجرب تاني.';
  else if(/23503|foreign key/i.test(m))
    msg = 'حسابك ناقص. سجل خروج وادخل وكمّل ملفك الأول.';
  else if(/23514|check constraint/i.test(m))
    msg = 'في قيمة غلط في التمرين. راجع الخانات وحاول تاني.';
  else if(err && err.gymkCompress)
    msg = err.message;
  else if(/payload too large|file size|exceeded|413/i.test(m))
    msg = 'الفيديو لسه فوق 50 ميجا. قصّه وجرب تاني.';
  else if(/mime|invalid.*type|415/i.test(m))
    msg = 'نوع الملف مش مدعوم. فيديو MP4/MOV/WebM، وصورة JPG/PNG/WebP.';
  else if(/already exists|duplicate|409/i.test(m))
    msg = 'موجود قبل كده. احفظ تاني.';
  else if(/jwt|token.*expired|not authenticated|401/i.test(m))
    msg = 'جلستك خلصت. ادخل تاني واحفظ.';
  else if(/failed to fetch|network|load failed/i.test(m))
    msg = 'النت قطع أثناء ' + where + '. التمرين ما اتحفظش.';
  else
    msg = 'حصلت مشكلة أثناء ' + where + '. التمرين ما اتحفظش.';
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
  if(!REAL.profile || !isCoachLikeProfile(REAL.profile)){ toast('ده للمدرب المعتمد بس'); return; }
  const e = editId ? exById(editId) : null;
  if(editId && (!e || !e.custom || !e.mine)){ toast('التمرين مش بتاعك أو مش موجود'); return; }
  REAL.customDraft = {editId: e ? e.customId : null, returnTo: returnTo || 'lib',
    videoFile:null, thumbFile:null, videoUrl:null, thumbUrl:null,
    removeVideo:false, removeThumb:false, busy:false};
  const muscles = allMuscleNames().slice(1);
  const presetMuscle = e ? e.muscle : (presetSection || '');
  const subs = [...new Set(Object.values(SUBS).flat())];
  const equips = [...new Set(EXERCISES.map(x => x.equip))];
  const shared = e ? (e.sharedTraineeIds || []) : [];
  openSheet('<div class="row"><div style="flex:1;min-width:160px"><h2 style="margin:0">' +
    (e ? 'عدّل التمرين' : 'تمرين جديد') + '</h2>' +
    '<p class="sub" style="margin:6px 0 0">اسم وتعليمات وفيديو من عندك.</p></div>' +
    '<button class="iconBtn" ' + A('closeSheet') + ' aria-label="إغلاق">✕</button></div>' +
    '<div class="okBox" style="margin:12px 0"><b>خاص بيك:</b> مش ظاهر لمدرب تاني. المتدرب يشوفه بس لو في برنامجه أو شاركته معاه.</div>' +
    (S.customLoadError ? '<div class="errBox">' + esc(S.customLoadError) + '</div>' : '') +
    '<div class="customForm">' +
    customField('ceName','اسم التمرين *','<input class="inp" id="ceName" placeholder="اسم التمرين" value="' + esc(e ? e.name : '') + '">') +
    '<div class="row">' +
    customField('ceMuscle','القسم / العضلة *','<input class="inp" id="ceMuscle" list="ceMuscles" placeholder="عضلة أو قسمك الخاص" value="' + esc(presetMuscle) + '"><datalist id="ceMuscles">' + muscles.map(m => '<option value="' + esc(m) + '">').join('') + '</datalist>','اسم جديد = قسم خاص بيك.') +
    customField('ceSub','الجزء من العضلة','<input class="inp" id="ceSub" list="ceSubs" placeholder="مثال: علوي / بايسبس / جلوتس" value="' + esc(e ? e.sub : '') + '"><datalist id="ceSubs">' + subs.map(x => '<option value="' + esc(x) + '">').join('') + '</datalist>') +
    '</div><div class="row">' +
    customField('ceEquip','الأداة','<input class="inp" id="ceEquip" list="ceEquips" placeholder="مثال: دمبل / كابل / وزن الجسم" value="' + esc(e ? e.equip : '') + '"><datalist id="ceEquips">' + equips.map(x => '<option value="' + esc(x) + '">').join('') + '</datalist>') +
    customField('ceLevel','المستوى','<select class="inp" id="ceLevel">' + ['مبتدئ','متوسط','متقدم'].map(x => '<option ' + (e && e.level === x ? 'selected' : '') + '>' + x + '</option>').join('') + '</select>') +
    '</div>' +
    customField('ceTarget','بيستهدف إيه؟','<input class="inp" id="ceTarget" placeholder="مثال: صدر علوي مع ثبات كتف" value="' + esc(e ? e.target : '') + '">') +
    customField('ceInstructions','تعليمات الأداء *','<textarea class="inp" id="ceInstructions" rows="6" dir="rtl" placeholder="اكتب كل خطوة في سطر لوحدها…\nمثال:\nاقف ثابت وخد نفس\nانزل بتحكم\nاطلع واعصر العضلة">' + esc(e ? (e.instructions || (e.steps || []).join('\n')) : '') + '</textarea>','كل سطر خطوة.') +
    '<div class="row">' +
    customField('ceMistakes','أخطاء شائعة','<textarea class="inp" id="ceMistakes" rows="3" dir="rtl" placeholder="إيه اللي المتدرب يخلي باله منه؟">' + esc(e ? e.mistakes : '') + '</textarea>') +
    customField('ceBreath','التنفس والتيمبو','<textarea class="inp" id="ceBreath" rows="3" dir="rtl" placeholder="مثال: زفير وانت طالع، نزول 3 ثواني">' + esc(e ? e.breath : '') + '</textarea>') +
    '</div><div class="row">' +
    customField('ceEasier','بديل أسهل','<input class="inp" id="ceEasier" value="' + esc(e ? e.easier : '') + '">') +
    customField('ceHarder','بديل أصعب','<input class="inp" id="ceHarder" value="' + esc(e ? e.harder : '') + '">') +
    '</div>' +
    customField('ceSafety','ملحوظة أمان','<textarea class="inp" id="ceSafety" rows="2" dir="rtl" placeholder="وقف لو في وجع مفصل…">' + esc(e ? e.safety : '') + '</textarea>') +
    '<section class="card" style="padding:14px"><h3 style="margin-top:0">فيديوك</h3>' +
    '<p class="sub">ارفع فيديو أو صوّر نفسك. الكبير بيتصغّر على موبايلك قبل الرفع — سيب الشاشة مفتوحة.</p>' +
    '<div class="filePick">' +
    '<label class="btn pri" for="ceVideoFile">ارفع فيديو</label>' +
    '<label class="btn gold" for="ceVideoRecord">صوّر نفسك</label>' +
    '<label class="btn" for="ceThumbFile">صورة (اختياري)</label></div>' +
    '<input id="ceVideoFile" type="file" accept="video/*" hidden ' + ACh('customFile','video') + '>' +
    '<input id="ceVideoRecord" type="file" accept="video/*" capture="environment" hidden ' + ACh('customFile','video') + '>' +
    '<input id="ceThumbFile" type="file" accept="image/*" hidden ' + ACh('customFile','thumb') + '>' +
    '<div id="ceMediaPreview" style="margin-top:12px">' +
    (e && e.videoPath ? '<div class="noteBox">في فيديو مرفق. بدّله أو شيله.</div><div class="row" style="margin-top:9px"><button class="btn sm" ' + A('customPreviewExisting') + '>شوف الفيديو</button><button class="btn sm danger" ' + A('customRemoveMedia','video') + '>شيل الفيديو</button></div>' : '<p class="small">مفيش فيديو. احفظ بالتعليمات وضيفه بعدين.</p>') +
    '</div></section>' +
    '<section class="card" style="padding:14px"><h3 style="margin-top:0">شارك مع متدرب (اختياري)</h3>' +
    '<p class="sub">اختار بالاسم. مش هيتشارك مع الكل ولا يظهر لمدرب تاني. في برنامج متدرب؟ هيشوفه.</p>' +
    (trainees.length ? '<div class="shareList">' + trainees.map(t =>
      '<label><input type="checkbox" class="ceShare" value="' + t.id + '" ' + (shared.includes(t.id) ? 'checked' : '') + '> شارك مع ' + esc(t.name) + ' بس</label>').join('') + '</div>'
      : '<p class="small">لسه مفيش متدربين. احفظه خاص بيك.</p>') +
    '</section>' +
    '<div id="ceSaveMsg"></div>' +
    '<div class="row"><button class="btn pri" id="ceSaveBtn" style="flex:1;padding:15px" ' + A('saveCustomExercise') + '>' +
    (e ? 'احفظ التعديل' : 'احفظ التمرين') + '</button>' +
    '<button class="btn ghost" ' + A('closeSheet') + '>إلغاء</button></div></div>');
}
function customMediaPreview(){
  const d = REAL.customDraft, box = document.getElementById('ceMediaPreview');
  if(!d || !box) return;
  const parts = [];
  if(d.videoFile) parts.push('<video class="customVideo" controls playsinline preload="metadata" src="' + d.videoUrl + '"></video>' +
    '<p class="small" style="margin-top:8px">الفيديو المختار: ' + esc(d.videoFile.name) + ' • ' + fmtBytes(d.videoFile.size) +
    '<span id="ceVideoDuration"></span>' + (d.videoFile.size > CUSTOM_VIDEO_TARGET ? ' • هيتضغط تلقائي قبل الرفع' : '') + '</p><button class="btn sm danger" ' + A('customRemoveMedia','video') + '>شيل الفيديو المختار</button>');
  else if(d.removeVideo) parts.push('<div class="noteBox">الفيديو هيتشال لما تحفظ.</div>');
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
      toast('الفيديو كبير أوي. اختار أقصر'); input.value = ''; return;
    }
    if(file.size > CUSTOM_VIDEO_TARGET)
      toast('الفيديو ' + fmtBytes(file.size) + ' — هيتصغّر قبل الرفع ✓');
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
    throw compressErr('المتصفح مش بيدعم تصغير الفيديو. افتح Chrome أو قصّه لأقل من 50 ميجا.');
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.src = url; video.playsInline = true; video.preload = 'auto';
  video.setAttribute('playsinline', ''); video.crossOrigin = 'anonymous';
  let audioCtx = null, raf = 0;
  try{
    await new Promise((res, rej) => {
      video.onloadedmetadata = res;
      video.onerror = () => rej(compressErr('مش قادرين نقرا الفيديو. جرّب MP4 أو صوّره تاني.'));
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
      throw compressErr('الفيديو طويل (' + Math.round(duration / 60) + ' دقيقة). قصّه لـ25 دقيقة أو أقل.');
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
      try{ await video.play(); }catch(e2){ throw compressErr('دوس حفظ تاني.'); }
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
    if(!blob.size) throw compressErr('ما طلعش فيديو. جرّب تاني أو قصّه.');
    if(blob.size > CUSTOM_VIDEO_MAX)
      throw compressErr('الفيديو بعد التصغير ' + fmtBytes(blob.size) + ' ولسه فوق 50 ميجا. قصّه وجرب تاني.');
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
  if(!REAL.profile || !isCoachLikeProfile(REAL.profile)){ toast('ده للمدرب المعتمد بس'); return; }
  const name = fieldVal('ceName'), muscle = fieldVal('ceMuscle'), instructions = fieldVal('ceInstructions');
  if(name.length < 2){ toast('اكتب اسم التمرين الأول'); document.getElementById('ceName').focus(); return; }
  if(muscle.length < 2 || muscle.length > 60){ toast('اكتب اسم القسم أو العضلة (من حرفين لـ60 حرف)'); document.getElementById('ceMuscle').focus(); return; }
  if(instructions.length < 2){ toast('اكتب تعليمات الأداء'); document.getElementById('ceInstructions').focus(); return; }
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
    if(cmsg) cmsg.innerHTML = '<div class="noteBox">بنصغّر الفيديو… سيب الشاشة مفتوحة.</div>';
    try{
      const small = await compressVideoToFit(d.videoFile, pct => {
        if(cbtn) cbtn.textContent = 'بنصغّر الفيديو… ' + pct + '%';
      });
      toast('الفيديو صغّر من ' + fmtBytes(d.videoFile.size) + ' لـ ' + fmtBytes(small.size) + ' ✓');
      d.videoFile = small;
    }catch(err){
      d.busy = false;
      if(cbtn){ cbtn.disabled = false; cbtn.textContent = d.editId ? 'احفظ التعديل' : 'احفظ التمرين'; }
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
  if(btn){ btn.disabled = true; btn.textContent = d.videoFile ? 'بنرفع ونحفظ…' : 'بنحفظ…'; }
  if(msg) msg.innerHTML = '<div class="noteBox">بنحفظ التمرين' + (d.videoFile ? ' وبنرفع الفيديو' : '') + '… سيب الشاشة مفتوحة.</div>';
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
    toast('اتحفظ «' + name + '» ✓ خاص بيك');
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
    if(btn && document.body.contains(btn)){ btn.disabled = false; btn.textContent = d.editId ? 'احفظ التعديل' : 'احفظ التمرين'; }
  }
}
async function deleteCustomExercise(id){
  const e = exById(id);
  if(!e || !e.custom || !e.mine){ toast('تقدر تحذف تمارينك بس'); return; }
  if(!(await askConfirm('تحذف «' + e.name + '»؟ البرامج القديمة هتفضل بنسختها، والفيديو هيتشال.', {confirmLabel:'احذف التمرين', danger:true}))) return;
  const {error} = await REAL.sb.from('custom_exercises').delete()
    .eq('id', e.customId).eq('coach_id', REAL.profile.id);
  if(error){ toast(customErrAr(error, 'delete')); return; }
  await removeCustomObjects([e.videoPath, e.thumbnailPath]);
  S.customExercises = S.customExercises.filter(x => x.id !== id);
  closeSheet(); render(); toast('اتحذف التمرين');
}

function openNewCustomSection(){
  if(!REAL.profile || !isCoachLikeProfile(REAL.profile)){ toast('ده للمدرب المعتمد بس'); return; }
  openSheet('<div class="row"><div style="flex:1;min-width:160px"><h2 style="margin:0">قسم خاص جديد</h2>' +
    '<p class="sub" style="margin:6px 0 0">اسم على تخصصك، زي كالستنيكس. في مكتبتك الخاصة بس.</p></div>' +
    '<button class="iconBtn" ' + A('closeSheet') + ' aria-label="إغلاق">✕</button></div>' +
    '<div class="field" style="margin-top:14px"><label class="f" for="newSectionName">اسم القسم *</label>' +
    '<input class="inp" id="newSectionName" placeholder="مثال: كالستنيكس" maxlength="60"></div>' +
    '<div class="row" style="margin-top:14px"><button class="btn pri" style="flex:1;padding:14px" ' + A('saveCustomSection') + '>اعمل القسم</button>' +
    '<button class="btn ghost" ' + A('closeSheet') + '>إلغاء</button></div>');
  const inp = document.getElementById('newSectionName'); if(inp) inp.focus();
}
function saveCustomSection(){
  const name = fieldVal('newSectionName');
  if(name.length < 2 || name.length > 60){ toast('اكتب اسم القسم (من حرفين لـ60 حرف)'); return; }
  if(MUSCLES.includes(name)){ toast('ده قسم موجود. اختاره وانت بتعمل التمرين'); return; }
  rememberCustomSection(name);
  S.myLibSection = name;
  toast('اتعمل قسم «' + name + '» ✓ ضيف أول تمرين');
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
      '<p class="small" style="margin-top:8px">فيديو خاص بيك.</p>';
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
  {id:'basics', title:'بياناتك وهدفك', desc:'عشان مدربك يبني سعراتك وجدولك.', fields:[
    ['goal','هدفك الأساسي','select',['خسارة دهون','بناء عضل','إعادة تكوين','أداء وقوة'],'',0,1],
    ['sex','الجنس','select',['ذكر','أنثى'],'',0,1],
    ['age','السن','number','','بالسنين',0,1,12,90,1],
    ['height','الطول (سم)','number','','مثال: 175',0,1,120,220,1],
    ['weight','الوزن الحالي (كجم)','number','','اوزن الصبح لو تقدر',0,1,35,250,.1],
    ['waist','محيط الوسط (سم) — اختياري','number','','عند السرة، من غير ما تشد بطنك',0,0,40,220,.1],
    ['targetW','الوزن اللي عايز توصله (كجم)','number','','تقريبي، والمدرب هيراجعه معاك',0,0,35,250,.1],
    ['weeks','عايز توصله في كام أسبوع؟','number','','لو مش عارف سيبها فاضية',0,0,2,104,1]
  ]},
  {id:'health', title:'صحتك وإصاباتك', desc:'أسئلة أمان، مش تشخيص.', fields:[
    ['heart','عندك مشكلة قلب أو ألم صدر مع المجهود؟','select',['لا','أيوه','مش عارف'],'',0,1],
    ['bloodPressure','ضغط الدم','select',['طبيعي','عالي','واطي','مش عارف'],'',0,1],
    ['medications','بتاخد أدوية بانتظام؟ اكتبها','textarea','','اكتب «لا يوجد» لو ما بتاخدش',1,1],
    ['injuries','إصابات أو عمليات سابقة؟','textarea','','اكتب مكانها ولسه بتأثر عليك ولا لا، أو «لا يوجد»',1,1],
    ['painNow','في ألم حاليًا؟ فين وشدته كام من 10؟','textarea','','اكتب «لا يوجد» لو تمام. ما تعملش أي اختبار بيوجعك',1,1],
    ['flags','عندك أي حاجة من دول؟','chips',['سكري','مرض كلى','حمل','اضطراب أكل','أدوية مزمنة','ألم/إصابة','لا يوجد'],'اختار كل اللي ينطبق',1,0],
    ['doctorClearance','الدكتور قالك حدود معينة للتمرين أو الأكل؟','textarea','','اكتبها زي ما قالها، أو «لا يوجد»',1,0]
  ]},
  {id:'history', title:'خبرتك وسرعة تقدمك', desc:'الأهم: بتتقدم كل قد إيه؟', fields:[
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
  {id:'strength', title:'قوتك الحالية', desc:'ما تجربش أقصى وزن. اكتب وزن آمن 3–6 عدات، أو «ما جربتش».', fields:[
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
  {id:'performance', title:'تحملك وحركتك', desc:'اعمل اللي تعرفه بأمان. ما جربتش أو بيوجعك؟ سيبه فاضي.', fields:[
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
  {id:'lifestyle', title:'وقتك وأكلك', desc:'عشان الجدول والأكل يناسبوا حياتك.', fields:[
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
    warnings.push('التقدم واقف. راجع آخر أسابيع قبل الحكم.');
  if(a.progressionRate === 'لسه ما أعرفش') gaps.push('سرعة التقدم هتتضح بعد 3–4 أسابيع.');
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
      'من ' + liftScores.length + ' تمرين أساسي، أرقام آمنة 3–6 عدات.');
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
    'اتقاس من اللي جاوب عليه بس.');
  const moveScores = [];
  if(a.technique) moveScores.push({'لسه بتعلم':1,'متوسطة':1.7,'كويسة':2.4,'ممتازة وبصور نفسي وبصحح':3}[a.technique] || 1.5);
  if(a.rir) moveScores.push(a.rir === '4 عدات' ? 2.5 : 1.2);
  if(a.ankleMobility === 'أيوه، والكعب ثابت') moveScores.push(2.5);
  if(a.ankleMobility === 'لا، الكعب بيترفع') moveScores.push(1.2);
  if(moveScores.length) addDomain('التكنيك والحركة وفهم الجهد', moveScores.reduce((x,y)=>x+y,0)/moveScores.length, 1.5,
    a.rir === '4 عدات' ? 'فاهم RIR: لو وقف عند 10 وكان يقدر يعمل 14، فاضل 4 عدات.' : 'لسه محتاج يتعلم RIR عمليًا مع المدرب.');
  if(a.ankleMobility === 'لا، الكعب بيترفع') warnings.push('الكعب بيترفع. راجع الكاحل والسكوات قبل تحميل تقيل.');
  if(a.ankleMobility === 'بيوجعني') warnings.push('الاختبار بيوجعه. وقفه وراجع الألم.');
  if(a.weakSide && a.weakSide !== 'لا' && a.weakSide !== 'مش عارف')
    warnings.push('ناحية أضعف (' + a.weakSide + '). ضيف شغل أحادي وراقب الفرق.');
  const waist = levelNum(a.waist), height = levelNum(a.height);
  if(waist && height && waist > height / 2)
    warnings.push('الوسط أكبر من نص الطول. تابع صحيًا، ده مش تشخيص.');
  if(a.heart === 'أيوه' || a.bloodPressure === 'عالي')
    warnings.push('علامة قلب/ضغط. خليك محافظ وحوّله لمختص قبل الشدة العالية.');
  if(a.painNow && !/لا يوجد|تمام|مفيش/.test(a.painNow))
    warnings.push('في ألم حالي. ما تبنيش تمرين فوقه.');
  if((a.flags || []).some(f => f !== 'لا يوجد'))
    warnings.push('علامات طبية مختارة. المساعد ما بيشخصش — راجع وحوّل لمختص عند الحاجة.');
  if(a.spotter === 'لا') warnings.push('ما عندوش حد يسنده. أرقام آمنة بس.');
  const totalWeight = domains.reduce((s,d)=>s+d.weight,0);
  const score = totalWeight ? domains.reduce((s,d)=>s+d.score*d.weight,0)/totalWeight : 1;
  const answeredTests = liftScores.length + endurance.length + moveScores.length;
  let confidence = 35 + Math.min(30, domains.length * 7) + Math.min(25, answeredTests * 3);
  if(a.progressionRate === 'لسه ما أعرفش') confidence -= 12;
  if(!liftScores.length) confidence -= 15;
  confidence = Math.max(20, Math.min(92, Math.round(confidence)));
  const suggested = levelName(score);
  reasons.push('«' + suggested + '» من مجالات مختلفة، مش السنين بس.');
  reasons.push('الأدق بعد 3–4 أسابيع متابعة.');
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
  if(row.status === 'submitted') t.constraint = 'إجاباته وصلت — مستنية مراجعتك';
  else if(row.status === 'reviewed') t.constraint = 'المستوى النهائي: ' + (row.final_level || t.level);
  else if(row.status === 'draft') t.constraint = 'بدأ الأسئلة ولسه ما بعتش';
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
    '<h1 style="margin-top:10px">أسئلة مستواك</h1>'+
    '<p class="sub">جاوب بأمان. إجاباتك لمدربك بس، وهو يحدد مستواك وجدولك. المساعد يقترح، والمدرب يقرر.</p>'+
    '<div class="levelProgress" aria-label="تقدم الاستبيان"><i style="width:'+prog.pct+'%"></i></div>'+
    '<p class="small">خلصت '+prog.done+' من '+prog.total+' سؤال ('+prog.pct+'٪). بتتحفظ على موبايلك وانت بتكتب.</p>'+
    (row&&row.status==='draft'?'<div class="okBox" style="margin-top:10px">عندك مسودة عند مدربك. كمّل من مكان ما وقفت.</div>':'')+
    (REAL.levelError?'<div class="errBox" style="margin-top:10px">مشكلة في الأسئلة: '+esc(REAL.levelError)+' — إجاباتك محفوظة على موبايلك.</div>':'')+
    (REAL.levelMsg?'<div class="okBox" style="margin-top:10px">'+esc(REAL.levelMsg)+'</div>':'')+
    '</section>'+
    '<nav class="levelSteps" aria-label="خطوات الاستبيان">'+LEVEL_SECTIONS.map((s,i)=>
      '<button type="button" class="levelStepBtn'+(i===REAL.levelStep?' on':'')+(!levelValidateSection(i,a)?' done':'')+
      '" '+A('levelGoStep',i)+'>'+(i+1)+'. '+esc(s.title)+'</button>').join('')+'</nav>'+
    '<section class="card"><h2>'+esc(sec.title)+'</h2><p class="sub" style="margin-bottom:14px">'+esc(sec.desc)+'</p>'+
    '<div class="levelGrid">'+sec.fields.map(f=>levelFieldHtml(f,a)).join('')+'</div>'+
    '<div class="noteBox" style="margin-top:14px">ما تجربش أقصى وزن أو حاجة بتوجعك. «ما جربتش» إجابة كويسة.</div>'+
    '<div class="levelSticky"><div class="row">'+
      (REAL.levelStep>0?'<button class="btn" '+A('levelPrev')+'>→ اللي قبلها</button>':'')+
      '<button class="btn" '+(REAL.levelBusy?'disabled ':'')+A('levelSaveDraft')+'>احفظ مسودة</button>'+
      (REAL.levelStep<LEVEL_SECTIONS.length-1
        ?'<button class="btn pri" '+(REAL.levelBusy?'disabled ':'')+A('levelNext')+'>التالي ←</button>'
        :'<button class="btn gold" '+(REAL.levelBusy?'disabled ':'')+A('levelSubmit')+'>'+(REAL.levelBusy?'جاري الإرسال…':'ابعت لمدربي ✓')+'</button>')+
    '</div></div>'+
    '<div class="row" style="margin-top:12px">'+
      (waNum(coachWa())?waBtn(coachWa(),'أهلًا يا '+S.coachProfile.name+'، أنا '+String(t.name||'المتدرب').split(' ')[0]+'. أنا بجاوب أسئلة المستوى.','كلّم مدربك واتساب','sm'):'')+chatBtn(t.id,'sm')+
      '<button class="btn ghost sm" '+A('realLogout')+'>تسجيل خروج</button></div></section>';
}
function levelStatusCardHtml(t){
  const row=t.levelAssessment || REAL.ownLevelAssessment;
  if(!row) return '';
  const sug=t.levelSuggestion || levelSuggestion(row.answers || {});
  if(row.status==='submitted'){
    return '<section class="card" style="border-color:rgba(251,191,36,.55)"><span class="tag y">وصلت للمدرب ✓</span>'+
      '<h2 style="margin-top:10px">وصلت لمدربك ✓</h2>'+
      '<p class="sub">المقترح: <b style="color:#fff">'+esc(row.suggested_level||sug.level)+'</b> (ثقة '+sug.confidence+'٪). المستوى النهائي والجدول قرار مدربك. افتكرت حاجة؟ عدّل وابعت تاني.</p>'+
      '<div class="row" style="margin-top:12px"><button class="btn" '+A('levelEdit')+'>عدّل إجاباتي</button>'+
      (waNum(coachWa())?waBtn(coachWa(),'أهلًا يا '+S.coachProfile.name+'، أنا '+String(t.name||'المتدرب').split(' ')[0]+'. بعت إجابات المستوى ✓','قول لمدربك واتساب','sm'):'')+chatBtn(t.id,'sm')+'</div></section>';
  }
  if(row.status==='reviewed'){
    return '<section class="card" style="border-color:rgba(52,211,153,.55)"><span class="tag g">المدرب راجع إجاباتك ✓</span>'+
      '<h2 style="margin-top:10px">مستواك النهائي: '+esc(row.final_level||t.level)+'</h2>'+
      (row.coach_note?'<div class="okBox">'+esc(row.coach_note)+'</div>':'<p class="sub">مدربك هيبني جدولك على المستوى ده.</p>')+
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
    return '<section class="card" style="margin-top:14px"><h2>أسئلة المستوى</h2>'+
      '<p class="sub">لسه ما بعتش. الأسئلة في وشه قبل البرنامج، وإجاباته هتوصلك هنا انت بس.</p>'+
      (REAL.levelError?'<div class="errBox" style="margin-top:10px">'+esc(REAL.levelError)+'</div>':'')+'</section>';
  }
  const a=levelCleanAnswers(row.answers||{}), sug=levelSuggestion(a);
  const finalDraft=REAL.levelFinalDraft[t.id] || {};
  const finalLevel=finalDraft.level || row.final_level || row.suggested_level || sug.level;
  const coachNote=finalDraft.note !== undefined ? finalDraft.note : (row.coach_note || '');
  const statusTag=row.status==='submitted'?'<span class="tag y">وصلت — مستنية مراجعتك</span>'
    :row.status==='reviewed'?'<span class="tag g">حددت المستوى ✓</span>'
    :'<span class="tag c">مسودة — لسه ما بعتش</span>';
  return '<section class="card" id="td-level" style="margin-top:14px;border-color:rgba(251,191,36,.45)">'+statusTag+
    '<h2 style="margin-top:10px">إجابات '+esc(t.name)+'</h2>'+
    '<p class="sub">المقترح: <b style="color:#fff">'+esc(sug.level)+'</b> (ثقة '+sug.confidence+'٪). انت تختار النهائي. مفيش إرسال لوحده.</p>'+
    '<div class="grid two" style="margin-top:12px"><div class="levelAnswer"><span>المجالات</span><b>'+
      sug.domains.map(d=>esc(d.name)+': '+esc(d.level)+' ('+d.score+')').join('<br>')+'</b></div>'+
    '<div class="levelAnswer"><span>ليه؟</span><b>'+sug.reasons.map(esc).join('<br>')+'</b></div></div>'+
    (sug.lifts.length?'<h3 style="margin-top:14px">القوة التقديرية</h3><div class="levelAnswerGrid">'+
      sug.lifts.map(l=>'<div class="levelAnswer"><span>'+esc(l.label)+'</span><b>'+l.kg+' كجم × '+l.reps+' عدات<br>أقصى تقديري '+l.estimated1rm+' كجم = '+l.ratio+'× وزن جسمه • '+esc(l.level)+'</b></div>').join('')+'</div>':'')+
    (sug.warnings.length?'<div class="noteBox" style="margin-top:12px"><b>تحذيرات:</b><br>'+sug.warnings.map(esc).join('<br>')+'</div>':'')+
    (sug.gaps.length?'<div class="okBox" style="margin-top:12px"><b>نواقص:</b><br>'+sug.gaps.map(esc).join('<br>')+'</div>':'')+
    LEVEL_SECTIONS.map(sec=>'<h3 style="margin-top:16px">'+esc(sec.title)+'</h3><div class="levelAnswerGrid">'+
      sec.fields.map(f=>'<div class="levelAnswer"><span>'+esc(f[1])+'</span><b>'+esc(levelAnswerValue(a,f))+'</b></div>').join('')+'</div>').join('')+
    '<div class="levelGrid" style="margin-top:16px"><div class="field"><label class="f">المستوى النهائي — قرارك</label>'+
      '<select class="inp" '+ACh('levelFinalInput',t.id)+' aria-label="المستوى النهائي">'+
      ['مبتدئ','متوسط','متقدم'].map(l=>'<option value="'+l+'"'+(finalLevel===l?' selected':'')+'>'+l+'</option>').join('')+'</select>'+
      '<span class="levelHint">المقترح: '+esc(sug.level)+' — تقدر تغيّره.</span></div>'+
      '<div class="field"><label class="f">ملحوظة للمتدرب (اختياري)</label>'+
      '<input class="inp" value="'+esc(coachNote)+'" '+AIn('levelCoachNote',t.id)+' placeholder="مثال: هنبدأ محافظ ونراجع بعد 3 أسابيع"></div></div>'+
    '<div class="row" style="margin-top:12px"><button class="btn pri" '+(REAL.levelBusy?'disabled ':'')+A('levelSaveFinal',t.id)+'>اعتمد المستوى</button>'+
    '<button class="btn gold" '+A('aiFor',t.id)+'>افتح المساعد</button></div>'+
    '<p class="small" style="margin-top:10px">آخر تحديث: '+esc(row.updated_at?new Date(row.updated_at).toLocaleString('ar-EG'):'—')+
    (row.submitted_at?' • اتبعتت: '+esc(new Date(row.submitted_at).toLocaleString('ar-EG')):'')+'</p></section>';
}
function levelAiSummaryHtml(t){
  const row=t && (t.levelAssessment || REAL.levelByTrainee[t.id]);
  if(!row || row.status==='draft') return '';
  const sug=t.levelSuggestion || levelSuggestion(row.answers||{});
  const final=row.final_level || '';
  return '<section class="card" style="margin-bottom:14px;border-color:rgba(34,211,238,.45)"><span class="tag c">من إجاباته</span>'+
    '<h2 style="margin-top:10px">المساعد شغال بإجابات '+esc(t.name)+'</h2>'+
    '<p class="sub">المستوى '+(final?'النهائي: <b style="color:#fff">'+esc(final)+'</b>':'المقترح: <b style="color:#fff">'+esc(sug.level)+'</b> — اعتمده أو غيّره من ملفه')+
    ' • ثقة '+sug.confidence+'٪. اللي تحت مبني على إجاباته. راجع وعدّل قبل ما تعتمد أو تبعت.</p>'+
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
      REAL.levelMsg='اتحفظت مسودتك ✓';
      levelSaveLocal();
    }catch(e){ REAL.levelError=errAr(e); toast('محفوظة على موبايلك، بس ما وصلتش لمدربك. اتأكد من النت وحاول تاني.'); }
    REAL.levelBusy=false; render(); window.scrollTo(0,0);
  },
  async levelSaveDraft(){
    levelSaveLocal(); REAL.levelBusy=true; REAL.levelMsg=''; render();
    try{ await levelSaveBackend('draft'); REAL.levelMsg='اتحفظت المسودة ✓ ارجع كمّل أي وقت.'; }
    catch(e){ REAL.levelError=errAr(e); toast('محفوظة على موبايلك، بس ما وصلتش لمدربك. اتأكد من النت وحاول تاني.'); }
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
      toast('وصلت لمدربك ✓ هو يحدد مستواك وجدولك.');
    }catch(e){
      REAL.levelError=errAr(e); levelSaveLocal();
      toast('محفوظة على موبايلك، بس ما اتبعتتش. اتأكد من النت وابعت تاني.');
    }
    REAL.levelBusy=false; render(); window.scrollTo(0,0);
  },
  levelEdit(){
    const row=REAL.ownLevelAssessment;
    REAL.levelDraft=levelCleanAnswers(row?row.answers:levelEnsureDraft());
    REAL.levelStep=0; REAL.levelEditing=true; REAL.levelMsg='عدّل وابعت تاني.';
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
    if(!t||!row){ toast('لسه ما وصلتش.'); return; }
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
      toast('اعتمدت مستوى '+t.name+': '+level+' ✓');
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
    '<h2 style="margin-top:10px">إجابات المستوى وصلت</h2>'+
    pending.map(t=>'<div class="row" style="margin-top:10px"><div style="flex:1;min-width:170px"><b>'+esc(t.name)+'</b><br><span class="small">المقترح: '+esc(t.levelAssessment.suggested_level||t.level)+' — راجع وحدد النهائي.</span></div>'+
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
      title:'إجابات المستوى وصلت من '+t.name,
      text:'راجع وحدد مستواه النهائي.',
      detail:'راجع وحدد مستواه النهائي.',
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
    info.irregularity.reasons=['إجابات المستوى وصلت ومستنية مراجعتك']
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
  const ai = top ? '<div class="noteBox" style="margin-top:10px"><b>اقتراح الذكاء:</b> ' +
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
    else if(found.sug.action === 'assistant'){ S.aiTrainee = tid; go('ai'); toast('اتحفظ ✓ فتحت المساعد'); }
    else { render(); toast('اتحفظ ✓ مفيش حاجة اتطبقت لوحدها'); }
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
    if(!text){ toast('اكتب نسختك الأول'); return; }
    const saved = await workoutAiSaveDecision(tid, sessionKey, suggestionKey, 'modified', text);
    if(!saved) return;
    if(saved.sug.action === 'builder') workoutAiOpenBuilder(tid, sessionKey, suggestionKey);
    else if(saved.sug.action === 'assistant'){ S.aiTrainee = tid; go('ai'); toast('اتحفظ ✓ فتحت المساعد'); }
    else { render(); toast('اتحفظ ✓ انت تقرر'); }
  },
  workoutAiReject: async (el, tid, sessionKey, suggestionKey) => {
    const found = await workoutAiSaveDecision(tid, sessionKey, suggestionKey, 'rejected', null);
    if(found){ render(); toast('اترفض ومش هيظهر تاني'); }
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
    box.innerHTML = '<div id="customVideoBox"><div class="noteBox">بنجهز الفيديو…</div></div>';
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
  realTraineeDismissInvite: () => { REAL.traineeInviteCode = null; render(); toast('اتخفى الكود ✓'); },
  realTraineeInviteWhatsApp: () => sendTraineeInviteWhatsApp(),
  realTraineeInviteCopy: (el, part) => {
    const d = captureTraineeInviteDraft();
    const inv = REAL.traineeInviteCode;
    if(!inv){ toast('اعمل دعوة لمتدرب الأول وبعدين انسخها'); return; }
    if(part === 'link') copyText(coachInviteLink(), 'اتنسخ اللينك ✓');
    else if(part === 'code') copyText(inv.code, 'اتنسخ الكود ✓');
    else copyText(traineeInviteMessage(d.name || inv.name, inv.code),
      'اتنسخت الرسالة ✓');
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
    toast('اتولدت ✓ راجعها ودوس «اعمل حساب المتدرب»');
  },
  realGenResetTemp: (el, id) => {
    captureAllDrafts();
    REAL.resetDraft[id] = generateTempPassword();
    REAL.adminError = ''; render();
    const inp = document.getElementById('resetPass-' + id);
    if(inp){ inp.type = 'text'; inp.focus(); }
    toast('اتولدت ✓ راجعها واعتمدها');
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
    else if(part === 'temp') copyText(c.tempPassword, 'اتنسخت كلمة السر ✓');
    else copyText(credMessage({name: c.name, username: c.username, tempPassword: c.tempPassword,
      link: appBase(), reset: c.kind === 'reset'}), 'اتنسخت الرسالة ✓');
  },
  realDismissCred: () => { REAL.credSuccess = null; render(); toast('اتخفت كلمة السر ✓'); },
  realMasterInviteInput: (el, field) => {
    const d = captureMasterInviteDraft();
    if(field === 'name' || field === 'whatsapp') d[field] = el.value;
    REAL.masterInviteDraft = d;
    if(field === 'whatsapp') REAL.masterInviteError = '';
  },
  realMasterCreateInvite: () => createMasterCoachInvite(),
  realMasterDismissInvite: () => { REAL.masterInviteCode = null; render(); toast('اتخفى الكود ✓'); },
  realMasterInviteWhatsApp: () => sendMasterCoachInviteWhatsApp(),
  realMasterInviteCopy: (el, part) => {
    const d = captureMasterInviteDraft();
    const inv = REAL.masterInviteCode;
    if(part === 'link') copyText(coachInviteLink(), 'اتنسخ اللينك ✓');
    else if(!inv) toast('اعمل كود الأول وبعدين انسخه');
    else if(part === 'code') copyText(inv.code, 'اتنسخ الكود ✓');
    else copyText(coachInviteMessage(d.name || inv.name, inv.code),
      'اتنسخت الرسالة ✓');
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
    toast('اتولدت ✓ راجعها واعتمدها');
  },
  realMasterResetPassword: (el, id) => resetCoachPasswordMaster(id),
  realMasterCopyCred: (el, part) => {
    const c = REAL.masterCredSuccess;
    if(!c) return;
    if(part === 'temp') copyText(c.tempPassword, 'اتنسخت كلمة السر ✓');
    else copyText('أهلًا كابتن ' + c.name + '، دي كلمة سر مؤقتة جديدة لحسابك على GYMK Coach:\n' +
      appBase() + '\nكلمة السر المؤقتة:\n' + c.tempPassword +
      '\nادخل بيها وهتغيّرها أول دخول.',
      'اتنسخت الرسالة ✓');
  },
  realMasterDismissCred: () => { REAL.masterCredSuccess = null; render(); toast('اتخفت كلمة السر ✓'); },
  realLogoutInvite: () => logout(),
  realCopyInviteLink: () => {
    if(!REAL.inviteToken) return;
    const link = inviteLink(REAL.inviteToken);
    const done = () => toast('اتنسخ اللينك ✓');
    if(navigator.clipboard && navigator.clipboard.writeText)
      navigator.clipboard.writeText(link).then(done).catch(() => copyFallback(link, done, () => toast('انسخ اللينك يدويًا')));
    else copyFallback(link, done, () => toast('انسخ اللينك يدويًا'));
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
  realRecoveryCopy: () => copyText((REAL.recoveryCodes || []).join('\n'), 'اتنسخت الأكواد ✓ احفظها'),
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
    if(!code){ toast('الكود غلط. الصق الرسالة أو اللينك كامل'); return; }
    REAL.inviteToken = code; savePendingInvite({token: code, role:'trainee'});
    if(await redeemInvite(code)) loadAccount(true); else render();
  },
  coachQuick: () => { captureAuthDraft(); REAL.authRole = 'coach'; render(); },
  coachReturn: () => { captureAuthDraft(); REAL.authRole = 'coach'; render(); },
  traineeQuick: () => { captureAuthDraft(); REAL.authRole = 'trainee'; render(); },
  traineeReturn: () => { captureAuthDraft(); REAL.authRole = 'trainee'; render(); },
  switchAccount: () => { if(isMasterProfile(REAL.profile)) cycleRolePreview(); else logout(); },
  saveCoachWa: async () => {
    const v = fieldVal('coachWaInp');
    if(!waE164(v)){ toast('اكتب رقم واتساب مظبوط بصيغة 0100…'); return; }
    const {error} = await REAL.sb.from('profiles')
      .update({whatsapp_e164: waE164(v)}).eq('id', REAL.profile.id);
    if(error){ toast(errAr(error)); return; }
    REAL.profile.whatsapp_e164 = waE164(v);
    S.coachProfile.whatsapp = waE164(v); S.coachProfile.contact = waE164(v);
    render(); toast('اتحفظ رقمك ✓');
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
      render(); toast('اتحفظ رقمك ✓');
      return;
    }
    toast('المتدرب بيضيف رقمه بنفسه من إعداداته');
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
window.GYMK_OPEN_CHAT = true; /* زرار الشات جنب واتساب يظهر في الحساب الحقيقي بس */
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
    /* غير المقروء = رسايل جاية لي أنا (مش أنا اللي بعتها) ولسه ما اتقرتش.
       بنفلتر بجهتي صراحة: المدرب coach_id، والمتدرب trainee_id. */
    let q = REAL.sb.from('chat_messages')
      .select('coach_id,trainee_id,sender_id')
      .is('read_at', null).neq('sender_id', REAL.profile.id);
    q = chatIsCoach() ? q.eq('coach_id', REAL.profile.id) : q.eq('trainee_id', REAL.profile.id);
    const {data, error} = await q.limit(500);
    if(error) return;
    const by = {};
    (data || []).forEach(m => { const k = chatIsCoach() ? m.trainee_id : m.coach_id; by[k] = (by[k] || 0) + 1; });
    const total = (data || []).length;
    const changed = total !== REAL.chat.unread ||
      JSON.stringify(by) !== JSON.stringify(REAL.chat.unreadBy || {});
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
  if(REAL.chat.loading) h += '<p class="sub">بنحمّل الرسايل…</p>';
  else if(REAL.chat.error) h += '<div class="noteBox">الرسايل ما ظهرتش: ' + esc(REAL.chat.error) + '</div>';
  else if(!msgs.length) h += '<p class="sub">لسه مفيش رسايل مع ' + esc(otherName) + '. ابعت أول رسالة 👇</p>';
  /* رسايلي أنا يمين وبنفسجي، ورسايل الطرف التاني شمال وفاتحة،
     واسم اللي بعت باين فوق كل رسالة عشان المحادثة تتقرى على طول. */
  h += msgs.map(m => {
    const mine = m.sender_id === me;
    return '<div style="align-self:' + (mine ? 'flex-start' : 'flex-end') + ';max-width:82%;' +
      'background:' + (mine ? 'linear-gradient(135deg,rgba(124,58,237,.92),rgba(76,29,149,.92))' : '#ece7ff') + ';' +
      'color:' + (mine ? '#fff' : '#241547') + ';' +
      'border:1px solid ' + (mine ? 'rgba(196,181,253,.45)' : 'rgba(124,58,237,.35)') + ';' +
      'border-radius:' + (mine ? '16px 16px 4px 16px' : '16px 16px 16px 4px') + ';padding:9px 13px">' +
      '<div style="font-size:11.5px;font-weight:800;opacity:.8;margin-bottom:3px">' +
      esc(mine ? 'انت' : otherName) + '</div>' +
      '<div style="white-space:pre-wrap;word-break:break-word">' + esc(m.body) + '</div>' +
      '<div class="small" style="margin-top:4px;opacity:.75;color:inherit">' + chatTime(m.created_at) +
      (mine ? (m.read_at ? ' • اتقرت ✓✓' : ' • وصلت ✓') : '') + '</div></div>';
  }).join('') + '</div>';
  h += '<div class="row" style="margin-top:12px;align-items:flex-end">' +
    '<textarea class="inp" id="chatInput" rows="2" maxlength="2000" placeholder="اكتب رسالتك لـ' + esc(otherName) + '…" style="flex:1;min-width:180px"></textarea>' +
    '<button class="btn pri" ' + A('chatSend') + '>ابعت</button></div>' +
    '<p class="small" style="margin-top:8px">خاصة بينك وبين ' + esc(otherName) + ' بس.</p>';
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
      '<p class="sub">اختار متدرب واكتب له. المحادثة خاصة.</p></section>';
    if(!trainees.length)
      return h + '<section class="card"><p class="sub">لسه مفيش متدربين.</p></section>';
    h += '<section class="card" style="margin-bottom:12px"><h2>متدربينك</h2><div class="row" style="flex-wrap:wrap;gap:8px">' +
      trainees.map(x => {
        const un = REAL.chat.unreadBy[x.id] || 0;
        return '<button class="chip ' + (x.id === sel ? 'on' : '') + '" ' + A('chatOpen', x.id) + '>' +
          esc(x.name) + (un ? ' <span class="redDot" aria-label="' + un + ' رسالة جديدة">' + (un > 9 ? '9+' : un) + '</span>' : '') + '</button>';
      }).join('') + '</div></section>';
    if(t) h += '<section class="card" id="chat-thread"><h2 style="margin-top:0">مع ' + esc(t.name) + '</h2>' +
      chatThreadHtml(t.name) + '</section>';
    return h;
  }
  const coachName = REAL.coach ? REAL.coach.display_name : 'مدربك';
  if(REAL.coach && !REAL.chat.messages.length && !REAL.chat.loading && !REAL.chat.error)
    setTimeout(() => loadChatThread(REAL.profile.id), 0);
  return '<section class="card hero" style="margin-bottom:12px" id="chat-top"><h1>💬 كلم مدربك</h1>' +
    '<p class="sub">خاصة بينك وبين ' + esc(coachName) + ' بس.</p></section>' +
    '<section class="card" id="chat-thread"><h2 style="margin-top:0">' + esc(coachName) + '</h2>' +
    (REAL.coach ? chatThreadHtml(coachName)
      : '<p class="sub">لسه من غير مدرب، فمفيش محادثة دلوقتي.</p>') + '</section>';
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
    return '<section class="card"><p class="sub">خطتك في «تغذيتك» بشاشة النهارده.</p></section>';
  const sel = REAL.nutri.traineeId && trainees.some(t => t.id === REAL.nutri.traineeId)
    ? REAL.nutri.traineeId : (trainees[0] ? trainees[0].id : null);
  let h = '<section class="card hero" style="margin-bottom:12px" id="nutri-top"><h1>🥗 التغذية</h1>' +
    '<p class="sub">اعمل الخطة بنفسك أو خلي الذكاء يقترح. مفيش حاجة بتتبعت غير باعتمادك.</p></section>';
  if(!trainees.length)
    return h + '<section class="card"><p class="sub">لسه مفيش متدربين.</p></section>';
  const t = trainees.find(x => x.id === sel);
  const d = nutriEnsureDraft(t);
  h += '<section class="card" style="margin-bottom:12px"><h2>اختار المتدرب</h2><div class="row" style="flex-wrap:wrap;gap:8px">' +
    trainees.map(x => '<button class="chip ' + (x.id === sel ? 'on' : '') + '" ' + A('nutriPick', x.id) + '>' +
      esc(x.name) + (x.nutrition && x.nutrition.sent ? ' ✓' : '') + '</button>').join('') + '</div>' +
    (t.nutrition && t.nutrition.sent
      ? '<p class="small" style="margin-top:8px">الخطة الحالية لـ' + esc(t.name) + ': ' +
        esc(t.nutrition.cal) + ' سعرة • بروتين ' + esc(t.nutrition.protein) + 'جم. الجديدة هتحل محلها.</p>'
      : '<p class="small" style="margin-top:8px">لسه مفيش خطة أكل لـ' + esc(t.name) + '.</p>') + '</section>';
  h += '<section class="card" id="nutri-builder"><h2 style="margin-top:0">خطة أكل ' + esc(t.name) + '</h2>';
  if(REAL.nutri.source === 'ai')
    h += '<div class="noteBox" style="margin-bottom:12px"><b>اقتراح الذكاء</b> — راجع وعدّل، وبعدين اعتمد وابعت أو ارفض. لسه ما اتبعتتش.</div>';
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
    '<button class="btn gold" ' + A('nutriAiSuggest') + '>✨ اقتراح الذكاء</button>' +
    (REAL.nutri.source === 'ai' ? '<button class="btn danger" ' + A('nutriRejectAi') + '>ارفض الاقتراح</button>' : '') +
    '</div>' +
    '<div class="row" style="margin-top:16px">' +
    '<button class="btn pri" style="flex:1;min-width:200px" ' + A('nutriApproveSend') + '>✅ اعتمد الخطة وابعتها لـ' + esc(t.name.split(' ')[0]) + '</button></div>' +
    '<p class="small" style="margin-top:8px">المتدرب ده بس هيشوفها.</p></section>';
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
    '<div class="row"><h2 style="margin:0">تغذيتك النهارده</h2><span class="spacer"></span>' +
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
    (t.weightLog && t.weightLog.length ? '<p class="small" style="margin-top:8px">آخر أوزان: ' + t.weightLog.slice(0,5).join(' ← ') + ' كجم</p>' : '') +
    '</section>';
};

Object.assign(ACTIONS, {
  openChatWith: async (el, traineeId) => {
    if(chatIsCoach()){
      if(!trainees.some(x => x.id === traineeId)){ toast('العميل ده مش من عملائك'); return; }
      REAL.chat.traineeId = traineeId;
    }else{
      if(!REAL.coach){ toast('لسه من غير مدرب، فمفيش محادثة دلوقتي'); return; }
      REAL.chat.traineeId = REAL.profile.id;
    }
    REAL.chat.messages = []; REAL.chat.error = '';
    closeSheet();
    S.screen = 'chat'; S.railSection = null; render();
    await loadChatThread(REAL.chat.traineeId);
    jumpTo('chat-thread');
  },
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
    if(error) throw new Error('ما اتبعتتش — ' + errAr(error));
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
      toast('اقترح خطة. راجعها — مش هتتبعت غير باعتمادك');
    }catch(e){
      toast('محتاج وزن وطول وهدف. كمّل تقييمه أو اعملها بنفسك');
    }
  },
  nutriRejectAi: () => {
    const t = trainees.find(x => x.id === REAL.nutri.traineeId);
    REAL.nutri.draft = nutriDraftFromPlan(t ? t.nutrition : null);
    REAL.nutri.source = t && t.nutrition ? 'current' : null;
    render();
    toast('اترفض الاقتراح. اعمل خطتك');
  },
  nutriApproveSend: async () => {
    const t = trainees.find(x => x.id === REAL.nutri.traineeId);
    const d = nutriReadDraft();
    if(!t || !d){ toast('اختار متدرب الأول'); return; }
    const meals = d.meals
      .map(m => ({name: String(m.name || 'وجبة').trim(), items: String(m.items || '').trim()}))
      .filter(m => m.items);
    if(!meals.length){ toast('اكتب وجبة واحدة على الأقل'); return; }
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
    toast('اتبعتت الخطة لـ' + t.name + ' ✓');
  }
});

/* light polling: unread badge + open thread refresh */
function chatPollTick(){
  if(!S.account || !REAL.profile || document.hidden) return;
  loadChatUnread();
  if(S.screen === 'chat' && REAL.chat.traineeId) loadChatThread(REAL.chat.traineeId, true);
}
setInterval(chatPollTick, 10000); /* شارة الشات تبان بسرعة مع أي رسالة جديدة */
/* أول ما يرجع للتطبيق الشارة تتحدث على طول، من غير ريفريش */
document.addEventListener('visibilitychange', () => { if(!document.hidden) chatPollTick(); });
window.addEventListener('focus', chatPollTick);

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



/* ===== تبديل الدور للتجربة — حصري للماستر =====
   السويتش اللي تحت بيبدل: ماستر ← مدرب ← متدرب ← ماستر.
   الشاشة بتتبدل بس: الصلاحيات والبيانات الحقيقية زي ما هي،
   والكتابة بتتحفظ وتتبعت بجد بنفس صلاحيات الحساب الحقيقي
   (إسلام قال «خليها تتحفظ وبعد كده نبقي نمسح ونعملهم تاني»). */
function rolePreviewActive(){ return !!(REAL.rolePreview && isMasterProfile(REAL.profile)); }
function effectiveRole(){
  if(rolePreviewActive()) return REAL.rolePreview;
  if(isMasterProfile(REAL.profile)) return 'master';
  if(isCoachLikeProfile(REAL.profile)) return 'coach';
  return 'trainee';
}
function cycleRolePreview(){
  if(!isMasterProfile(REAL.profile)) return;
  S.railSection = null;
  if(!REAL.rolePreview){
    REAL.rolePreview = 'coach'; S.mode = 'coach'; S.screen = 'dash';
    render(); window.scrollTo({top:0,behavior:'instant'});
    toast('وضع تجربة: دي شاشة المدرب، واللي هتعمله هيتحفظ بجد. دوس السويتش تاني لشاشة المتدرب');
  }else if(REAL.rolePreview === 'coach'){
    REAL.rolePreview = 'trainee';
    if(!S.selTrainee || !trainees.find(t => t.id === S.selTrainee))
      S.selTrainee = trainees.length ? trainees[0].id : null;
    S.mode = 'trainee'; S.screen = 'trainee';
    render(); window.scrollTo({top:0,behavior:'instant'});
    toast('وضع تجربة: دي شاشة المتدرب، واللي هتعمله هيتحفظ بجد. دوس السويتش تاني عشان ترجع للماستر');
  }else{
    REAL.rolePreview = null; S.mode = 'coach'; S.screen = 'dash';
    render(); window.scrollTo({top:0,behavior:'instant'});
    toast('رجعت للماستر ✓');
  }
}
function exitRolePreview(){
  if(!rolePreviewActive()) return;
  REAL.rolePreview = null; S.mode = 'coach'; S.screen = 'dash'; S.railSection = null;
  render(); window.scrollTo({top:0,behavior:'instant'});
  toast('رجعت للماستر ✓');
}
function rolePreviewBarHtml(){
  if(!rolePreviewActive()) return '';
  const who = REAL.rolePreview === 'coach' ? 'المدرب' : 'المتدرب';
  const next = REAL.rolePreview === 'coach' ? 'دوس السويتش اللي تحت لشاشة المتدرب' : 'دوس السويتش اللي تحت عشان ترجع للماستر';
  return '<section class="card previewBar" role="status"><b>وضع تجربة — دي شاشة ' + who +
    ' للتجربة، واللي هتعمله هيتحفظ بجد. ' + next + '.</b>' +
    '<button class="btn sm" ' + A('rolePreviewExit') + '>ارجع للماستر</button></section>';
}
Object.assign(ACTIONS, { rolePreviewExit: () => exitRolePreview() });

/* ===== هيدر بالتخصص + شريط العملاء + بحث وفلتر سريع =====
   الماستر هيدر إدارة، المدرب هيدر تنبيه، المتدرب هيدر تمرين النهاردة.
   الأرقام حقيقية من البيانات. كارت الحساب صغير تحت خالص. */
function clientFlags(t){
  const info = traineeAlertInfo(t.id);
  const sub = info ? info.subscription : subInfo(null);
  const attention = !!(info && ((info.irregularity && info.irregularity.irregular) || info.workoutSevere ||
    (t.levelAssessment && t.levelAssessment.status === 'submitted')));
  const soon = !!(sub && (sub.soon || sub.urgent));
  return {attention, soon};
}
function roleStatHtml(n, label){
  return '<div class="roleStat"><b>' + n + '</b><span>' + label + '</span></div>';
}
function roleHeadHtml(){
  const p = REAL.profile;
  const first = esc(String(p.display_name || '').split(' ')[0] || 'كابتن');
  const logo = '<img class="roleLogo" src="icons/icon-192.png" alt="" onerror="this.style.display=\'none\'">';
  if(effectiveRole() === 'master'){
    const counts = masterPendingCounts(REAL.masterCoaches || []);
    const pending = counts.pendingCoaches + counts.pendingDevices;
    const subSoon = (REAL.masterCoaches || []).filter(c => c.role === 'coach')
      .filter(c => { const i = subInfo(currentSubscription('coach', c.id)); return i.soon || i.urgent; }).length;
    return '<section class="card hero roleHead"><div class="roleHeadTop">' + logo +
      '<div style="flex:1;min-width:150px"><h1>أهلًا يا ' + first + '</h1>' +
      '<p class="sub">انت الماستر — كل حاجة تحت إيدك.</p></div>' +
      (pending ? '<span class="tag y">مستني موافقتك ' + pending + '</span>' : '<span class="tag g">مفيش طلبات</span>') +
      '</div><div class="roleStats">' +
      roleStatHtml(counts.coaches, 'مدربين') + roleStatHtml(pending, 'طلبات') +
      roleStatHtml(subSoon, 'اشتراكات قربت') + '</div>' +
      '<button class="btn pri roleHeadBtn" ' + A('railGo', 'master', '') + '>إدارة المدربين</button></section>';
  }
  if(effectiveRole() === 'coach'){
    const alerts = dashCoachAlerts();
    const top = alerts.find(a => a.urgent) || alerts[0] || null;
    const committed = (trainees || []).filter(t => t.adherence >= 80).length;
    let alertHtml;
    if(!trainees.length){
      alertHtml = '<div class="roleAlert ok"><b>لسه مفيش عملاء — ابدأ بأول عميل.</b>' +
        '<button class="btn pri sm" ' + A('go', 'assess') + '>+ عميل جديد</button></div>';
    }else if(top){
      const t = top.trainee;
      let btn = '';
      if(t && waNum(t.whatsapp)) btn = waBtn(t.whatsapp, 'أهلًا يا ' + String(t.name || '').split(' ')[0] + '، عامل إيه؟', 'كلّمه واتساب', 'sm') + chatBtn(t.id, 'sm');
      else if(t && top.action === 'build') btn = '<button class="btn pri sm" ' + A('buildFor', t.id) + '>ابنِ جدوله</button>';
      else if(top.action === 'subscriptions') btn = '<button class="btn pri sm" ' + A('railGo', 'followup', 'dash-subscriptions') + '>راجع الاشتراك</button>';
      else if(top.action === 'dash-devices') btn = '<button class="btn pri sm" ' + A('railGo', 'dash', 'dash-devices') + '>راجع الجهاز</button>';
      else if(t) btn = '<button class="btn pri sm" ' + A('openTDetail', t.id) + '>افتح ملفه</button>';
      alertHtml = '<div class="roleAlert"><b>يحتاج انتباهك: ' + esc(top.title || '') + '</b>' + btn + '</div>';
    }else{
      alertHtml = '<div class="roleAlert ok"><b>كل حاجة تمام — مفيش تنبيهات، عملاؤك على المسار.</b></div>';
    }
    return '<section class="card hero roleHead"><div class="roleHeadTop">' + logo +
      '<div style="flex:1;min-width:150px"><h1>أهلًا يا ' + first + '</h1>' +
      '<p class="sub">شغلك وعملاؤك في مكان واحد.</p></div></div>' + alertHtml +
      '<div class="roleStats">' + roleStatHtml(trainees.length, 'عملاء') +
      roleStatHtml(committed, 'ملتزمين') + roleStatHtml(alerts.length, 'تنبيهات') +
      '</div></section>';
  }
  const t = trainees.find(x => x.id === S.selTrainee) || trainees[0] || null;
  if(!t || !t.programSent || !t.program || !t.program.days || !t.program.days.length){
    return '<section class="card hero roleHead"><div class="roleHeadTop">' + logo +
      '<div style="flex:1;min-width:150px"><h1>أهلًا يا ' + first + '</h1>' +
      '<p class="sub">مستني برنامجك — هيظهر هنا أول ما مدربك يبعته.</p></div></div>' +
      '<button class="btn pri roleHeadBtn" ' + A('realRefresh') + '>حدّث — وصل برنامجي؟</button></section>';
  }
  const dayIdx = Math.min(Math.max(0, Number(S.traineeDayIdx) || 0), t.program.days.length - 1);
  const day = t.program.days[dayIdx];
  const weekDone = (t.weekDone || []).filter(Boolean).length;
  const weekTarget = Math.max(1, Number(t.days) || t.program.days.length);
  const doneToday = !!(S.dayCompleted && S.dayCompleted[t.id]);
  return '<section class="card hero roleHead"><div class="roleHeadTop">' + logo +
    '<div style="flex:1;min-width:150px"><h1>تمرين النهاردة — ' + esc(day.name) + '</h1>' +
    '<p class="sub">تقدم أسبوعك: ' + weekDone + ' من ' + weekTarget + ' أيام.</p></div>' +
    (doneToday ? '<span class="tag g">خلصت النهاردة ✓</span>' : '') + '</div>' +
    '<button class="btn pri roleHeadBtn" ' + A('railGo', 'trainee', 'tr-ex') + '>' +
    (doneToday ? 'شوف تمرينك' : 'ابدأ') + '</button></section>';
}
function clientStripHtml(){
  if(!trainees.length) return '';
  const f = REAL.clientFilter || (REAL.clientFilter = {q:'', chip:'all'});
  const openId = S.screen === 'tdetail' ? S.detailTrainee :
    (S.screen === 'trainee' ? S.selTrainee : null);
  const flags = trainees.map(t => ({t, fl: clientFlags(t)}));
  const attCount = flags.filter(x => x.fl.attention).length;
  const soonCount = flags.filter(x => x.fl.soon).length;
  const chip = (key, label) => '<button class="chip' + (f.chip === key ? ' on' : '') + '" ' +
    A('clientChip', key) + ' aria-pressed="' + (f.chip === key) + '">' + label + '</button>';
  return '<section class="card clientStripWrap" aria-label="عملاؤك">' +
    '<div class="clientSearchRow"><input class="inp" id="clientSearch" type="search" placeholder="دوّر على عميل" value="' +
    esc(f.q) + '" ' + AIn('clientSearch') + ' aria-label="دوّر على عميل">' +
    '<div class="clientChips">' + chip('all', 'الكل (' + trainees.length + ')') +
    chip('attention', 'محتاج انتباه (' + attCount + ')') +
    chip('soon', 'قرب التجديد (' + soonCount + ')') + '</div></div>' +
    '<div class="clientStrip">' + flags.map(x => {
      const t = x.t;
      const dot = x.fl.attention ? '<span class="clientFlag red" title="محتاج انتباه"></span>' :
        x.fl.soon ? '<span class="clientFlag yellow" title="اشتراكه قرب"></span>' : '';
      return '<button class="clientDot' + (t.id === openId ? ' on' : '') + '" data-client-id="' + esc(t.id) +
        '" data-name="' + esc(String(t.name || '').toLowerCase()) + '" data-att="' + (x.fl.attention ? 1 : 0) +
        '" data-soon="' + (x.fl.soon ? 1 : 0) + '" ' + A('openTDetail', t.id) +
        ' aria-label="افتح ' + esc(t.name) + '"><span class="clientCircle">' + esc(initials(t.name || '؟')) + dot +
        '</span><span class="clientName">' + esc(String(t.name || '').split(' ')[0]) + '</span></button>';
    }).join('') + '</div>' +
    '<p class="small clientNone" id="clientNone">مفيش عميل مطابق — جرّب اسم تاني أو «الكل».</p></section>';
}
function applyClientFilter(){
  const f = REAL.clientFilter || {q:'', chip:'all'};
  const q = String(f.q || '').trim().toLowerCase();
  const match = el => {
    if(q && String(el.dataset.name || '').indexOf(q) < 0) return false;
    if(f.chip === 'attention' && el.dataset.att !== '1') return false;
    if(f.chip === 'soon' && el.dataset.soon !== '1') return false;
    return true;
  };
  let shown = 0;
  document.querySelectorAll('.clientDot').forEach(el => {
    const ok = match(el); el.style.display = ok ? '' : 'none'; if(ok) shown++;
  });
  const none = document.getElementById('clientNone');
  if(none) none.style.display = shown ? 'none' : 'block';
  /* القائمة اللي تحت تتفلتر مع الشريط: كروت العملاء ومراحل المتابعة */
  document.querySelectorAll('.tCard, .pipeCard').forEach(el => {
    if(el.dataset.clientTagged !== '1'){
      let id = null;
      try{ const args = JSON.parse(el.dataset.args || '[]'); if(el.dataset.act === 'openTDetail') id = args[0]; }catch(e){}
      const t = id ? trainees.find(x => x.id === id) : null;
      if(!t) return;
      const fl = clientFlags(t);
      el.dataset.name = String(t.name || '').toLowerCase();
      el.dataset.att = fl.attention ? '1' : '0';
      el.dataset.soon = fl.soon ? '1' : '0';
      el.dataset.clientTagged = '1';
    }
    el.style.display = match(el) ? '' : 'none';
  });
}
function accountFootHtml(){
  const p = REAL.profile;
  const email = isCoachLikeProfile(p) && REAL.user && REAL.user.email && !isInternalEmail(REAL.user.email)
    ? ' • <span dir="ltr">' + esc(REAL.user.email) + '</span>' : '';
  const user = p.username ? ' • <span dir="ltr">' + esc(p.username) + '</span>' : '';
  return '<section class="card accountFoot"><span class="who"><b>داخل بحسابك ✓</b> ' +
    esc(p.display_name) + ' (' + roleLabelAr(p.role) + ')' + email + user + '</span>' +
    '<button class="btn sm" ' + A('realRefresh') + '>حدّث</button>' +
    '<button class="btn sm ghost" ' + A('realLogout') + '>تسجيل خروج</button></section>';
}
function injectRoleHeaderStrip(){
  const app = document.getElementById('app');
  if(!app || !S.account || !REAL.profile) return;
  if(app.querySelector('.accountFoot')) return;
  const headScreens = ['dash', 'master', 'followup', 'trainee', 'tdetail'];
  const coachLike = isCoachLikeProfile(REAL.profile) && effectiveRole() !== 'trainee';
  const stripScreens = ['dash', 'followup', 'tdetail', 'trainee'];
  let top = rolePreviewBarHtml();
  if(headScreens.indexOf(S.screen) >= 0) top += roleHeadHtml();
  if(coachLike && stripScreens.indexOf(S.screen) >= 0) top += clientStripHtml();
  if(top) app.insertAdjacentHTML('afterbegin', top);
  app.insertAdjacentHTML('beforeend', accountFootHtml());
  if(coachLike && stripScreens.indexOf(S.screen) >= 0){
    applyClientFilter();
    const on = app.querySelector('.clientDot.on');
    if(on && on.scrollIntoView) on.scrollIntoView({block:'nearest', inline:'center'});
  }
}
Object.assign(ACTIONS, {
  clientSearch: (el) => {
    const f = REAL.clientFilter || (REAL.clientFilter = {q:'', chip:'all'});
    f.q = el.value;
    REAL.dashboardSearch = el.value; /* بحث المتابعة الحالي يمشي معاه */
    const dash = document.getElementById('dashSearch');
    if(dash) dash.value = el.value;
    applyClientFilter();
  },
  clientChip: (el, key) => {
    const f = REAL.clientFilter || (REAL.clientFilter = {q:'', chip:'all'});
    f.chip = key;
    document.querySelectorAll('.clientChips .chip').forEach(c => c.classList.remove('on'));
    el.classList.add('on');
    applyClientFilter();
  }
});
const _renderRoleHeader = render;
render = function(){
  _renderRoleHeader();
  try{ injectRoleHeaderStrip(); }catch(e){}
};


/* ---------- weekly check-in: photos, measurements, habits ----------
   Trainee sends weight/waist/photos(sleep/steps/water/food adherence);
   linked coach sees latest, change, before/after and overdue alert.
   Photos are private (bucket progress-photos, signed URLs only) and
   compressed on the phone to <= ~350 KB each before upload.
   Role-preview writes save for real (Eslam 2027-01-02). */
const WC_BUCKET = 'progress-photos';
const WC_MAX_BYTES = 350 * 1024;
REAL.wcPhotos = {};      /* kind -> {file, url, kb} pending upload */
REAL.wcSigned = {};      /* path -> signed url */
REAL.wcSignedBusy = {};
REAL.wcBusy = false;
function wcWeeklyRows(t){
  return dashCheckinsFor(t).filter(c => c && (c.kind === 'weekly' ||
    c.waist_cm != null || c.photo_front || c.photo_side || c.photo_back ||
    c.sleep_hours != null || c.steps != null || c.water_l != null))
    .slice().sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
}
function wcDaysSince(row, now){
  if(!row || !row.created_at) return null;
  const d = Math.floor(((now || Date.now()) - new Date(row.created_at).getTime()) / 86400000);
  return isFinite(d) ? d : null;
}
function wcOverdue(t, now){
  const rows = wcWeeklyRows(t);
  if(!rows.length) return {overdue:true, days:null, last:null};
  const days = wcDaysSince(rows[0], now);
  return {overdue: days !== null && days > 7, days, last: rows[0]};
}
function wcDelta(rows, key){
  const vals = rows.filter(r => r[key] != null && isFinite(Number(r[key])));
  if(vals.length < 2) return null;
  return Math.round((Number(vals[0][key]) - Number(vals[vals.length - 1][key])) * 10) / 10;
}
function wcFmtDelta(v, unit){
  if(v === null) return '';
  return ' (' + (v > 0 ? '+' : '') + v + ' ' + unit + ' من أول تشيك إن)';
}
function wcDateAr(row){
  if(!row || !row.created_at) return '';
  try{ return new Date(row.created_at).toLocaleDateString('ar-EG',
    {day:'numeric', month:'long'}); }catch(e){ return String(row.created_at).slice(0, 10); }
}
function wcPhotoHtml(path, label, row){
  if(!path) return '';
  const url = REAL.wcSigned[path];
  if(!url) wcSign(path);
  return '<figure style="margin:0;flex:1;min-width:110px">' +
    (url ? '<img src="' + esc(url) + '" alt="' + esc(label) + '" loading="lazy" ' +
      'style="width:100%;aspect-ratio:3/4;object-fit:cover;border-radius:14px;border:1px solid rgba(167,139,250,.35)">' :
      '<div style="aspect-ratio:3/4;border-radius:14px;background:rgba(139,92,246,.14);display:flex;align-items:center;justify-content:center" class="small">بنجهز الصورة…</div>') +
    '<figcaption class="small" style="text-align:center;margin-top:5px">' + esc(label) +
    (row ? ' • ' + esc(wcDateAr(row)) : '') + '</figcaption></figure>';
}
function wcSign(path){
  if(!REAL.sb || REAL.wcSigned[path] || REAL.wcSignedBusy[path]) return;
  REAL.wcSignedBusy[path] = true;
  REAL.sb.storage.from(WC_BUCKET).createSignedUrl(path, 3600).then(res => {
    delete REAL.wcSignedBusy[path];
    if(res && res.data && res.data.signedUrl){
      REAL.wcSigned[path] = res.data.signedUrl; render();
    }
  }).catch(() => { delete REAL.wcSignedBusy[path]; });
}
function wcCompareHtml(rows){
  const kinds = [['photo_front','أمامي'],['photo_side','جانبي'],['photo_back','خلفي']];
  for(const [key, label] of kinds){
    const withPhoto = rows.filter(r => r[key]);
    if(withPhoto.length >= 2){
      const latest = withPhoto[0], first = withPhoto[withPhoto.length - 1];
      return '<h3 style="margin:14px 0 8px">قبل وبعد — ' + label + '</h3>' +
        '<div class="row" style="align-items:flex-start;gap:10px">' +
        wcPhotoHtml(first[key], 'قبل', first) + wcPhotoHtml(latest[key], 'بعد', latest) +
        '</div><p class="small" style="margin:8px 0 0">الوزن: ' +
        (first.weight_kg != null ? first.weight_kg + ' كجم' : '—') + ' ← ' +
        (latest.weight_kg != null ? latest.weight_kg + ' كجم' : '—') +
        ' • الوسط: ' + (first.waist_cm != null ? first.waist_cm + ' سم' : '—') + ' ← ' +
        (latest.waist_cm != null ? latest.waist_cm + ' سم' : '—') + '</p>';
    }
  }
  const one = rows.find(r => r.photo_front || r.photo_side || r.photo_back);
  if(one) return '<h3 style="margin:14px 0 8px">صور التقدم</h3><div class="row" style="align-items:flex-start;gap:10px">' +
    wcPhotoHtml(one.photo_front, 'أمامي', one) + wcPhotoHtml(one.photo_side, 'جانبي', one) +
    wcPhotoHtml(one.photo_back, 'خلفي', one) +
    '</div><p class="small">تشيك إن كمان بالصور والمقارنة قبل وبعد هتظهر هنا.</p>';
  return '';
}
function wcLatestHtml(t, forCoach){
  const rows = wcWeeklyRows(t);
  const od = wcOverdue(t);
  if(!rows.length)
    return '<p class="sub">' + (forCoach
      ? esc(String(t.name || 'العميل').split(' ')[0]) + ' لسه ما عملش تشيك إن أسبوعي بالصور والمقاسات.'
      : 'لسه ما عملتش تشيك إن أسبوعي. اعمله مرة كل أسبوع عشان مدربك يشوف تقدمك.') + '</p>';
  const r = rows[0];
  const habits = [
    r.sleep_hours != null ? 'نوم ' + r.sleep_hours + ' ساعة' : '',
    r.steps != null ? 'خطوات ' + Number(r.steps).toLocaleString('en') : '',
    r.water_l != null ? 'مية ' + r.water_l + ' لتر' : '',
    r.nutrition_adherence != null ? 'التزام أكل ' + r.nutrition_adherence + '٪' : ''
  ].filter(Boolean).join(' • ');
  return '<div class="row" style="gap:8px;flex-wrap:wrap">' +
    '<span class="tag ' + (od.overdue ? 'y' : 'g') + '">' +
    (od.days === 0 ? 'آخر تشيك إن النهارده ✓'
      : 'آخر تشيك إن من ' + od.days + ' يوم' + (od.overdue ? ' — اتأخر عن أسبوع' : ' ✓')) + '</span>' +
    (r.weight_kg != null ? '<span class="tag">الوزن ' + r.weight_kg + ' كجم' + wcFmtDelta(wcDelta(rows, 'weight_kg'), 'كجم') + '</span>' : '') +
    (r.waist_cm != null ? '<span class="tag">الوسط ' + r.waist_cm + ' سم' + wcFmtDelta(wcDelta(rows, 'waist_cm'), 'سم') + '</span>' : '') +
    '</div>' +
    (habits ? '<p class="small" style="margin:10px 0 0">' + esc(habits) + '</p>' : '') +
    (r.notes ? '<p class="small" style="margin:6px 0 0">ملحوظة: ' + esc(r.notes) + '</p>' : '') +
    wcCompareHtml(rows);
}
function wcCoachHtml(t){
  if(!t) return '';
  return secHead(8, 'تشيك إن الأسبوع', 'صور ومقاسات وعادات ' +
      esc(String(t.name || 'العميل').split(' ')[0]) + ' — خاصة بيك وبينه بس.', 'wc-coach') +
    '<section class="card">' + wcLatestHtml(t, true) + '</section>';
}
function wcFormHtml(t, own){
  const od = wcOverdue(t);
  const photoField = (kind, label) => {
    const p = REAL.wcPhotos[kind];
    return '<div class="field"><label class="f">صورة ' + label + ' (اختياري)</label>' +
      (p ? '<img src="' + esc(p.url) + '" alt="صورة ' + label + '" style="width:100%;aspect-ratio:3/4;object-fit:cover;border-radius:14px">' +
        '<span class="small">جاهزة • ' + p.kb + ' كيلوبايت بعد الضغط</span>' : '') +
      '<input class="inp" type="file" accept="image/*" capture="environment" ' +
      ACh('wcPhoto', kind) + ' aria-label="صورة ' + label + '"></div>';
  };
  return secHead(6, 'تشيك إن الأسبوع', 'وزنك ووسطك وصورك وعاداتك — لمدربك بس، ومفيش حد تاني يشوفها.', 'tr-checkin') +
    '<section class="card">' +
    (od.overdue ? '<span class="tag y">' + (od.last
      ? 'اتأخرت: آخر تشيك إن من ' + od.days + ' يوم'
      : 'أول تشيك إن ليك — اعمله دلوقتي') + '</span>' : '<span class="tag g">تشيك إن الأسبوع ده وصل ✓ تقدر تحدثه</span>') +
    '<div class="grid two" style="margin-top:12px">' +
    '<div class="field"><label class="f">الوزن (كجم)</label><input class="inp" id="wcWeight" type="number" step="0.1" min="21" max="399" inputmode="decimal" placeholder="مثال: 78.5"></div>' +
    '<div class="field"><label class="f">مقاس الوسط (سم)</label><input class="inp" id="wcWaist" type="number" step="0.5" min="31" max="249" inputmode="decimal" placeholder="عند السرة"></div>' +
    '<div class="field"><label class="f">نومك (ساعة)</label><input class="inp" id="wcSleep" type="number" step="0.5" min="0" max="24" inputmode="decimal" placeholder="مثال: 7"></div>' +
    '<div class="field"><label class="f">خطواتك</label><input class="inp" id="wcSteps" type="number" min="0" max="200000" inputmode="numeric" placeholder="مثال: 8000"></div>' +
    '<div class="field"><label class="f">المية (لتر)</label><input class="inp" id="wcWater" type="number" step="0.25" min="0" max="20" inputmode="decimal" placeholder="مثال: 2.5"></div>' +
    '<div class="field"><label class="f">التزامك بالأكل ٪</label><input class="inp" id="wcFood" type="number" min="0" max="100" inputmode="numeric" placeholder="مثال: 80"></div>' +
    photoField('front', 'أمامي') + photoField('side', 'جانبي') + photoField('back', 'خلفي') +
    '</div>' +
    '<p class="small">الصور اختيارية، وبتتضغط على موبايلك قبل الرفع (أقصى حاجة حوالي 350 كيلوبايت للصورة). خاصة بينك وبين مدربك بس.</p>' +
    '<label class="f">ملحوظة لمدربك</label><textarea class="inp" id="wcNote" rows="2" placeholder="مثال: النوم اتحسن والجوع أقل"></textarea>' +
    '<button class="btn pri" style="width:100%;margin-top:14px;padding:15px;font-size:15px" ' +
    (REAL.wcBusy ? 'disabled' : A('wcSubmit', t.id)) + '>' +
    (REAL.wcBusy ? 'بنبعت…' : 'ابعت تشيك إن الأسبوع ✓') + '</button>' +
    '<div style="margin-top:16px">' + wcLatestHtml(t, false) + '</div></section>';
}
window.weeklyCheckinHtml = function(t, own){
  if(!t || !REAL.profile) return '';
  return wcFormHtml(t, own);
};
async function wcCompress(file){
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1080 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  for(const q of [0.78, 0.68, 0.58, 0.48, 0.4]){
    const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', q));
    if(blob && blob.size <= WC_MAX_BYTES)
      return new File([blob], 'progress.jpg', {type:'image/jpeg'});
    if(q === 0.4 && blob) return new File([blob], 'progress.jpg', {type:'image/jpeg'});
  }
  throw new Error('الصورة ما اتضغطتش');
}
window.wcPhotoPicked = async function(el, kind){
  const file = el.files && el.files[0];
  if(!file) return;
  try{
    toast('بنضغط الصورة…');
    const small = await wcCompress(file);
    if(small.size > 1024 * 1024){ toast('الصورة لسه كبيرة، جرّب صورة تانية'); return; }
    if(REAL.wcPhotos[kind]) URL.revokeObjectURL(REAL.wcPhotos[kind].url);
    REAL.wcPhotos[kind] = {file: small, url: URL.createObjectURL(small),
      kb: Math.max(1, Math.round(small.size / 1024))};
    render();
  }catch(e){ toast('الصورة دي ما اتقرتش، جرّب غيرها'); }
};
function wcNum(id){
  const el = document.getElementById(id);
  const v = el ? parseFloat(el.value) : NaN;
  return isFinite(v) ? v : null;
}
window.wcSubmit = async function(tid){
  if(REAL.wcBusy) return;
  const t = trainees.find(x => x.id === tid);
  if(!t || !REAL.profile || !REAL.sb){ toast('سجل دخولك الأول'); return; }
  const ownTrainee = REAL.profile.role === 'trainee' && tid === REAL.profile.id;
  const coachId = ownTrainee ? (REAL.coach && REAL.coach.id) : REAL.profile.id;
  if(!coachId){ toast('لسه من غير مدرب مرتبط'); return; }
  const row = {kind:'weekly', trainee_id: tid, coach_id: coachId,
    weight_kg: wcNum('wcWeight'), waist_cm: wcNum('wcWaist'),
    sleep_hours: wcNum('wcSleep'), steps: wcNum('wcSteps'),
    water_l: wcNum('wcWater'), nutrition_adherence: wcNum('wcFood'),
    notes: (document.getElementById('wcNote') || {}).value || null};
  if(row.weight_kg === null && row.waist_cm === null &&
     !Object.keys(REAL.wcPhotos).length){
    toast('اكتب وزنك أو وسطك أو حط صورة على الأقل'); return;
  }
  REAL.wcBusy = true; render();
  const uploaded = [];
  try{
    for(const kind of ['front','side','back']){
      const p = REAL.wcPhotos[kind];
      if(!p) continue;
      const path = tid + '/' + Date.now() + '-' + kind + '.jpg';
      const up = await REAL.sb.storage.from(WC_BUCKET).upload(path, p.file,
        {contentType:'image/jpeg', upsert:false});
      if(up.error) throw up.error;
      uploaded.push(path);
      row['photo_' + kind] = path;
    }
    const ins = await REAL.sb.from('check_ins').insert(row).select().single();
    if(ins.error) throw ins.error;
    if(REAL.dashboardData) REAL.dashboardData.checkins =
      [ins.data].concat(REAL.dashboardData.checkins || []);
    Object.values(REAL.wcPhotos).forEach(p => URL.revokeObjectURL(p.url));
    REAL.wcPhotos = {};
    toast('وصل تشيك إن الأسبوع لمدربك ✓');
  }catch(err){
    if(uploaded.length)
      try{ await REAL.sb.storage.from(WC_BUCKET).remove(uploaded); }catch(e){}
    toast('التشيك إن ما اتبعتش — ' + errAr(err));
  }
  REAL.wcBusy = false; render();
};
/* coach follow-up alert: weekly check-in overdue (> 7 days or never) */
const baseWcDashCoachAlerts = dashCoachAlerts;
dashCoachAlerts = function(now){
  const alerts = baseWcDashCoachAlerts(now);
  (trainees || []).forEach(t => {
    if(!t.programSent) return;
    const od = wcOverdue(t, now);
    if(od.overdue) alerts.push({kind:'weekly-checkin', urgent:false, trainee:t,
      traineeId:t.id, traineeName:t.name,
      title:'تشيك إن ' + t.name + ' الأسبوعي ' + (od.last ? 'اتأخر' : 'لسه ما اتعملش'),
      text: od.last ? 'آخر تشيك إن بالصور والمقاسات من ' + od.days + ' يوم — كلّمه يعمله.'
                    : 'لسه ما عملش تشيك إن بالصور والمقاسات — كلّمه يعمله.',
      label:'افتح ملفه', actionLabel:'افتح ملفه', action:'detail', actionArg:t.id});
  });
  return alerts;
};
/* client profile: weekly check-in card under the client dashboard */
const baseWcTDetail = vTDetail;
vTDetail = function(){
  const base = baseWcTDetail();
  const t = trainees.find(x => x.id === S.detailTrainee) || trainees[0];
  if(!t || !(REAL.profile && isCoachLikeProfile(REAL.profile))) return base;
  return base + wcCoachHtml(t);
};
window.GYMK_WEEKLY = {wcWeeklyRows, wcOverdue, wcDelta, wcCompareHtml, wcLatestHtml};


/* ---------- init ---------- */
trainees = [];
S.account = null; S.selTrainee = null; S.aiTrainee = null;
S.coachProfile = {name:'', contact:'', whatsapp:''};
window.__GYMK_REAL_READY__ = true;
window.GYMK_DASHBOARD = {dashCoachMetrics, dashTraineeStage, dashCoachAlerts, dashDailySeries, dashWeeklyVolume, dashWeightPoints, dashWeightStalled, dashStreak, dashIrregularity, followupBadgeCount, traineeAlertInfo, workoutSessionsFor, latestWorkoutSession, workoutFeedback, workoutFeedbackSevere, workoutSessionHtml, workoutHistoryHtml, workoutAiSuggestions, workoutAiSuggestionsHtml, workoutAiDecisionFor, dashCoachDashboardHtml, coachLatestWorkoutsHtml, fxClientStats, fxClientDashboardHtml, fxCoachOverallHtml, fxMasterOverallHtml, fxCoachDashboardHtml};
window.GYMK_FOLLOWUP_BADGE = followupBadgeCount;
window.GYMK_ROLE_PREVIEW = function(){ return rolePreviewActive() ? REAL.rolePreview : null; };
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
    S.authError = 'ما قدرناش نتصل. اتأكد من النت وحدّث.';
  render();
} else {
  REAL.sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
    auth: {persistSession: true, autoRefreshToken: true, detectSessionInUrl: true},
    global: {headers: {'x-device-id': REAL.deviceId}}
  });
  REAL.sb.auth.onAuthStateChange(function(event, session){
    REAL.user = session ? session.user : null;
    if(REAL.user) setTimeout(() => loadAccount(false), 0);
    else if(event === 'SIGNED_OUT'){ REAL.profile = null; REAL.gate = null; REAL.credSuccess = null; if(REAL.chat) REAL.chat = {traineeId:null, messages:[], unread:0, unreadBy:{}, loading:false, error:''}; S.account = null; trainees = []; render(); }
  });
  REAL.sb.auth.getSession().then(function(res){
    REAL.user = res.data && res.data.session ? res.data.session.user : null;
    if(REAL.user) loadAccount(false); else render();
  }).catch(function(){ render(); });
  render();
}
})();
