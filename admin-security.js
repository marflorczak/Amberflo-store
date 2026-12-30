// Tokeny i dane konfiguracji żyją tylko w tej karcie do odświeżenia strony.
(() => {
  const IDLE = 15 * 60 * 1000;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const passwordForm = $('#loginForm');
  const codeForm = $('#mfaForm');
  const factors = $('#factorId');
  const code = $('#totpCode');
  const check = $('#checkPhone');
  const cancel = $('#cancelLogin');
  let session, lastAction, lastPing, expiresAt, pendingPing;
  let attempt = 0;
  let busy = false;
  sessionStorage.removeItem('amberflo-admin-session');

  function screen(step) {
    passwordForm.hidden = step !== 'password';
    codeForm.hidden = step !== 'code';
    $('#approvePhone').hidden = step !== 'approval';
    cancel.hidden = step === 'password';
    if (step !== 'code') {
      $('#totpQr').removeAttribute('src');
      $('#totpSecret').textContent = '';
      $('#enrolment').hidden = true;
      $('#enrolment details').open = false;
      code.value = '';
    }
    if (step !== 'approval') $('#approvalSql').textContent = '';
    setLoginStatus('');
  }

  async function request(path, data, method='POST', token=session?.access_token) {
    const headers = {apikey:config.supabaseAnonKey,'Content-Type':'application/json'};
    if (token) headers.Authorization = 'Bearer ' + token;
    const response = await fetchWithTimeout(config.supabaseUrl + path, {
      method,headers,cache:'no-store',body:data === undefined ? undefined : JSON.stringify(data)
    });
    const result = await response.json().catch(()=>null);
    if (response.status === 429) throw new Error('Zbyt wiele prób. Odczekaj kilka minut przed ponownym logowaniem.');
    if (!response.ok) {
      if (path.includes('/token?')) throw new Error('Sprawdź e-mail i hasło.');
      if (response.status === 401) throw new Error('Sesja wygasła. Wróć do logowania.');
      if (path.endsWith('/verify')) throw new Error('Kod nie został przyjęty. Wpisz nowy kod z aplikacji.');
      if (path.startsWith('/rest/')) throw new Error('Sprawdź uprawnienia i instalację admin-security.sql w Supabase.');
      throw new Error('Błąd konfiguracji 2FA. Sprawdź ustawienia TOTP w Supabase.');
    }
    return result;
  }

  function logout(message='') {
    const token = session?.access_token;
    attempt++;
    session = null;
    const wasOpen = !!state.session;
    state.session = null;
    $('#adminView').hidden = true;
    $('#loginView').hidden = false;
    document.querySelectorAll('dialog[open]').forEach(dialog=>dialog.close());
    passwordForm.reset();
    factors.replaceChildren();
    screen('password');
    setLoginStatus(message);
    if (token) {
      const close = path => fetch(config.supabaseUrl+path, {
        method:'POST',keepalive:true,headers:{apikey:config.supabaseAnonKey, Authorization:'Bearer '+token,
          'Content-Type':'application/json'},body:'{}'
      }).catch(()=>{});
      if (wasOpen) close('/rest/v1/rpc/admin_close');
      close('/auth/v1/logout?scope=local');
    }
    if (wasOpen) {
      // Wyczyść także treść formularzy, dane zamówień i aktywną zakładkę.
      sessionStorage.setItem('amberflo-logout-message',message);
      location.reload();
    }
  }

  async function login() {
    setLoginStatus('Sprawdzanie hasła…');
    const email = passwordForm.elements.email.value.trim();
    const password = passwordForm.elements.password.value;
    passwordForm.elements.password.value = '';
    const data = await request('/auth/v1/token?grant_type=password',{email,password});
    if (!data?.access_token || !uuid.test(data.user?.id)) throw new Error('Brak sesji Supabase.');
    session = {access_token:data.access_token,user:data.user};
    lastAction = Date.now();
    expiresAt = lastAction + Math.min(900,Number(data.expires_in)||900)*1000;
    const roles = await request('/rest/v1/admin_users?select=id&id=eq.'+data.user.id,undefined,'GET');
    if (!roles?.some(row=>row.id === data.user.id)) throw new Error('Brak uprawnień administratora.');
    const user = await request('/auth/v1/user',undefined,'GET');
    const all = user.factors || [];
    const verified = all.filter(f=>f.status==='verified' && f.factor_type==='totp');
    factors.replaceChildren();
    if (!verified.length) {
      // Usuń wyłącznie niedokończone rejestracje tego panelu.
      for (const f of all.filter(f=>f.status==='unverified' && f.friendly_name==='Amberflo')) {
        await request('/auth/v1/factors/'+f.id,undefined,'DELETE');
      }
      const factor = await request('/auth/v1/factors',{factor_type:'totp',friendly_name:'Amberflo',issuer:'Amberflo'});
      if (!factor?.totp?.qr_code || !factor.totp.secret) throw new Error('Nie udało się wygenerować kodu QR.');
      const svg = factor.totp.qr_code;
      $('#totpQr').src = svg.startsWith('data:image/svg+xml') ? svg : 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
      $('#totpSecret').textContent = factor.totp.secret;
      $('#enrolment').hidden = false;
      factors.add(new Option('Amberflo',factor.id));
    } else {
      verified.forEach((f,i)=>factors.add(new Option(f.friendly_name||'Telefon '+(i+1),f.id)));
    }
    $('#factorChoice').hidden = verified.length < 2;
    screen('code');
    code.focus();
  }

  async function verifyCode() {
    const path = '/auth/v1/factors/'+factors.value;
    setLoginStatus('Sprawdzanie kodu…');
    const value = code.value;
    code.value = '';
    const challenge = await request(path+'/challenge',{});
    const result = await request(path+'/verify',{challenge_id:challenge.id,code:value});
    const uid = session.user.id;
    if (!result?.access_token || !uuid.test(factors.value)) throw new Error('Wróć do logowania i spróbuj ponownie.');
    session.access_token = result.access_token;
    expiresAt = Date.now() + (Number(result.expires_in)||3600)*1000;
    $('#enrolment').hidden = true;
    $('#totpSecret').textContent = '';
    $('#totpQr').removeAttribute('src');
    $('#approvalSql').textContent =
      "insert into amberflo_private.phones (user_id, factor_id)\n"+
      "select user_id, id from auth.mfa_factors\n"+
      "where user_id = '"+uid+"'\n"+
      "  and id = '"+factors.value+"'\n"+
      "  and status = 'verified' and factor_type = 'totp'\n"+
      "on conflict (user_id) do nothing returning factor_id;";
    try { await enterPanel(); }
    catch (error) {
      if (!state.session) screen('approval');
      throw error;
    }
  }

  async function enterPanel() {
    setLoginStatus('Sprawdzanie uprawnień…');
    if (await request('/rest/v1/rpc/admin_activity',{}) !== true) {
      screen('approval');
      setLoginStatus('Brak zatwierdzenia telefonu lub sesja wygasła. Po zatwierdzeniu spróbuj ponownie.');
      return;
    }
    screen('done');
    lastAction = lastPing = Date.now();
    state.session = session;
    await showDashboard();
  }

  function action(handler) {
    return async event=>{
      event.preventDefault();
      if (busy) return;
      busy = true;
      const run = attempt;
      const buttons = [passwordForm.querySelector('button'),codeForm.querySelector('button'),check,cancel];
      buttons.forEach(b=>b.disabled=true);
      try { await handler(); }
      catch (error) {
        if (run!==attempt) return;
        if (!passwordForm.hidden || state.session) logout(error.message);
        else { setLoginStatus(error.message); if (!codeForm.hidden) code.focus(); }
      } finally {
        busy = false;
        buttons.forEach(b=>b.disabled=false);
      }
    };
  }

  function expired() {
    if (!session) return false;
    if (Date.now()-lastAction < IDLE && Date.now() < expiresAt-5000) return false;
    logout('Sesja wygasła. Zaloguj się ponownie.');
    return true;
  }
  async function ping() {
    if (!state.session || pendingPing || lastAction<=lastPing || expired()) return;
    const run = attempt;
    pendingPing = true;
    const now = Date.now();
    try {
      const active = await request('/rest/v1/rpc/admin_activity',{});
      if (run!==attempt) return;
      if (active!==true) logout('Sesja zakończona. Zaloguj się ponownie.');
      else lastPing = now;
    } catch {
      if (run===attempt) logout('Nie udało się potwierdzić sesji. Zaloguj się ponownie.');
    } finally { pendingPing=false; }
  }

  window.logout = logout;
  passwordForm.addEventListener('submit',action(login));
  codeForm.addEventListener('submit',action(verifyCode));
  check.onclick = action(enterPanel);
  cancel.onclick = ()=>logout();
  $('#logoutButton').onclick = ()=>logout();
  for (const type of ['pointerdown','keydown','input','wheel','touchstart']) {
    document.addEventListener(type,event=>{
      if (!session || !event.isTrusted || expired()) return;
      lastAction = Date.now();
      if (lastAction-lastPing>60000) ping();
    },{capture:true,passive:true});
  }
  setInterval(()=>{if (!expired() && Date.now()-lastPing>=60000) ping();},1000);
  document.addEventListener('visibilitychange',expired);
  window.addEventListener('pageshow',expired);
  window.addEventListener('pagehide',()=>{
    if (session) {
      $('#adminView').hidden=true;
      $('#loginView').hidden=true;
      document.querySelectorAll('dialog[open]').forEach(dialog=>dialog.close());
      fetch(config.supabaseUrl+'/auth/v1/logout?scope=local',{
        method:'POST',keepalive:true,headers:authHeadersForExit()
      }).catch(()=>{});
    }
  });
  function authHeadersForExit() {
    return {apikey:config.supabaseAnonKey,Authorization:'Bearer '+session.access_token};
  }
  window.addEventListener('pageshow',event=>{if(event.persisted && session) logout();});

  const link = document.createElement('button');
  link.className='admin-tab';
  link.dataset.tab='history';
  link.textContent='Historia';
  $('.admin-sidebar a').before(link);
  $('.admin-content').insertAdjacentHTML('beforeend',`
    <div class="panel" id="historyPanel">
      <div class="panel-head"><div><p class="eyebrow">Bezpieczeństwo</p><h1>Historia</h1>
      <p>Logowania i zmiany cen od włączenia zabezpieczeń. Czas polski.</p></div>
      <button class="ghost" id="refreshHistory">Odśwież</button></div>
      <div id="auditList" aria-live="polite"></div>
      <div class="history-pages"><button class="ghost" id="newer">Nowsze</button>
      <button class="ghost" id="older">Starsze</button></div>
    </div>`);
  let page=0, seq=0;
  const money = new Intl.NumberFormat('pl-PL',{style:'currency',currency:'PLN'});
  async function historyPage(index) {
    const list=$('#auditList');
    const serial=++seq;
    $('#newer').disabled=$('#older').disabled=true;
    list.textContent='Wczytywanie…';
    try {
      const rows=await api('/rest/v1/rpc/admin_history',{method:'POST',body:JSON.stringify({page_number:index})});
      if (seq!==serial) return;
      page=index;
      list.innerHTML=rows.slice(0,30).map(row=>{
        const date=new Date(row.event_time).toLocaleString('pl-PL',{timeZone:'Europe/Warsaw'});
        const actor=row.actor===session.user.id ? session.user.email : row.actor||'System / SQL';
        const title=row.kind==='login'?'Logowanie do panelu':(row.kind==='product'?'Produkt · ':'Dostawa · ')+row.item;
        const change=row.kind==='login'?'':money.format(row.old_price)+' → '+money.format(row.new_price);
        return '<article><div><small>'+escapeHtml(date)+'</small><h3>'+escapeHtml(title)+'</h3><span>'+
          escapeHtml(actor)+'</span></div><div><strong>'+change+'</strong><small>E-mail · '+
          escapeHtml(row.mail_status)+'</small></div></article>';
      }).join('')||'Brak wpisów.';
      $('#newer').disabled=!page;
      $('#older').disabled=rows.length<=30;
    } catch (error) {list.textContent=error.message;}
  }
  link.onclick=$('#refreshHistory').onclick=()=>historyPage(0);
  $('#newer').onclick=()=>historyPage(page-1);
  $('#older').onclick=()=>historyPage(page+1);
  if (!config.supabaseUrl || !config.supabaseAnonKey) { $('#setupWarning').hidden=false; return; }
  passwordForm.querySelector('button').disabled=false;
  setLoginStatus(sessionStorage.getItem('amberflo-logout-message')||'');
  sessionStorage.removeItem('amberflo-logout-message');
})();
