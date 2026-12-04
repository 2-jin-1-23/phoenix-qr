// ==UserScript==
// @name         휘닉스 시즌권 원탭 QR (v2 클래식)
// @namespace    phoenix-qr
// @description  휘닉스파크 자동 로그인 → 시즌권 QR 크게 보기 → QR 없으면 PASS 휴대폰 인증까지 자동 진행
// @match        https://phoenixhnr.co.kr/*
// @match        https://auth.mobilians.co.kr/*
// @run-at       document-idle
// @grant        GM.getValue
// @grant        GM.setValue
// @version      2.0
// ==/UserScript==

/*
 * 코드 수정 필요 없음!
 * 처음 실행하면 아이디 / 비밀번호 / 통신사 입력 화면이 뜹니다.
 * 입력한 정보는 이 아이폰의 확장 프로그램 안에만 저장되며, 휘닉스 로그인 외에는 어디로도 전송되지 않습니다.
 * 설정을 바꾸고 싶으면 QR 화면 아래 '설정 변경'을 누르세요.
 */

(async function () {
  'use strict';

  const AUTH_METHOD = 'push';   // 'push'(PASS 앱) | 'sms'(문자)
  const K_ACCOUNT = 'phoenixQR.account';   // { id, pw }
  const K_CARRIER = 'phoenixQR.carrier';   // 'SKT' | 'KTF' | 'LGT' | 'SKR' | 'KTR' | 'LGR'

  // 사이트 내부 통신사 코드 ↔ 화면 이름
  const CARRIERS = [
    ['SKT', 'SKT'], ['KTF', 'KT'], ['LGT', 'LG U+'],
    ['SKR', 'SKT 알뜰폰'], ['KTR', 'KT 알뜰폰'], ['LGR', 'LG U+ 알뜰폰'],
  ];

  /* ===== 저장소: 확장 프로그램 저장소(GM) 우선, 없으면 사이트 localStorage ===== */
  const hasGM = typeof GM !== 'undefined' && GM && typeof GM.getValue === 'function';
  const store = {
    async get(k) {
      if (hasGM) { try { const v = await GM.getValue(k, null); if (v != null) return v; } catch (e) {} }
      try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; }
    },
    async set(k, v) {
      if (hasGM) { try { await GM.setValue(k, v); } catch (e) {} }
      try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {}
    },
  };

  const visible = el => !!el && el.getClientRects().length > 0;

  /* =====================================================================
   *  PASS 인증 사이트 (auth.mobilians.co.kr)
   * ===================================================================== */
  if (location.hostname === 'auth.mobilians.co.kr') {
    let commid = await store.get(K_CARRIER);

    // 사용자가 직접 통신사를 누르면 기억 (설정 안 했을 때 / 바꾸고 싶을 때)
    document.addEventListener('click', e => {
      if (!e.isTrusted) return;
      const li = e.target.closest && e.target.closest('.tel_list li[data-commid]');
      if (li) { commid = li.dataset.commid; store.set(K_CARRIER, commid); hideHint(); }
    }, true);

    // 통신사 미설정 시 안내 띠
    function showHint() {
      if (document.getElementById('pqr-hint')) return;
      const h = document.createElement('div');
      h.id = 'pqr-hint';
      h.textContent = '처음 한 번만 통신사를 직접 눌러주세요. 다음부터는 자동으로 선택돼요.';
      h.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:999999;padding:12px 16px;' +
        'background:#fff3bf;color:#333;font:15px/1.4 -apple-system,sans-serif;text-align:center;';
      document.body.appendChild(h);
    }
    function hideHint() { document.getElementById('pqr-hint')?.remove(); }

    const norm = s => (s || '').replace(/\s+/g, '').toUpperCase();

    // 1순위: data-commid로 정확히 찾기
    // 2순위(사이트 개편 대비): 글자가 정확히 일치하는 가장 안쪽 요소 ('KT'가 'KT알뜰폰'을 잘못 누르지 않음)
    function findCarrierBtn() {
      if (!commid) return null;
      const exact = document.querySelector(`.tel_list li[data-commid="${commid}"] button`);
      if (visible(exact)) return exact;
      const name = norm((CARRIERS.find(c => c[0] === commid) || [])[1]);
      if (!name) return null;
      const hits = [...document.body.querySelectorAll('*')].filter(el =>
        norm(el.textContent) === name && visible(el));
      const leaf = hits.find(el => ![...el.children].some(c => hits.includes(c)));
      return leaf ? (leaf.closest('button, a, label, li, [role="button"]') || leaf) : null;
    }

    // 화면(section)이 같은 주소 안에서 바뀌므로, 보이는 화면의 단계를 하나씩 한 번만 실행
    const steps = [
      { // 통신사 선택
        run() {
          if (!commid) {
            if (visible(document.querySelector('.tel_list'))) showHint(); else hideHint();
            return false;
          }
          const btn = findCarrierBtn();
          if (!btn) return false;
          btn.click();
          return true;
        }
      },
      { // 인증방법 화면 — 화면 상태를 보고 한 동작씩 진행
        //   ① PASS 선택      → li.cert_item 에 'on', .group_bottom 에 'on'(동의 영역 등장)
        //   ② 본인확인 동의  → #agreeAll / #agreeAllLabel 에 'checked' 클래스
        //   ③ 다음           → 동의 후에야 #btnAuthSelect 에 'show' 붙으며 나타남
        last: 0, clicks: 0,
        run() {
          const method = document.querySelector(`.cert_list button[value="${AUTH_METHOD}"]`);
          if (!visible(method)) return false;
          hideHint();
          if (Date.now() - this.last < 500) return false;   // 직전 동작에 화면이 반응할 시간
          if (this.clicks >= 8) return true;                // 안전장치: 무한 클릭 방지

          const item  = method.closest('.cert_item');
          const box   = document.querySelector('.group_bottom');
          const agree = document.querySelector('#agreeAll');
          const label = document.querySelector('#agreeAllLabel');
          const next  = document.querySelector('#btnAuthSelect');
          const has = (el, c) => !!el && el.classList.contains(c);
          const agreed = has(agree, 'checked') || has(label, 'checked');
          const act = el => { this.last = Date.now(); this.clicks++; el.click(); };

          if (item && !has(item, 'on')) { act(method); return false; }          // ①
          if (!agreed) {                                                         // ②
            if (box && !has(box, 'on')) return false;
            if (label) act(label);
            return false;
          }
          if (has(next, 'show') && visible(next)) { act(next); return true; }    // ③
          return false;
        }
      },
    ];

    const done = new Set();
    let elapsed = 0;
    const ct = setInterval(() => {
      steps.forEach((s, i) => { if (!done.has(i) && s.run()) done.add(i); });
      if (done.size === steps.length || (elapsed += 400) >= 120000) clearInterval(ct);
    }, 400);
    return;
  }

  /* =====================================================================
   *  휘닉스 사이트 (phoenixhnr.co.kr)
   * ===================================================================== */
  const SNOWPARK = 'https://phoenixhnr.co.kr/m/page/mypage/history/snowpark';
  const STEP = 400, MAX = 15000;
  const LOGIN_FLAG = 'pqr.loginAt';   // 자동 로그인 버튼 누른 시각
  let waited = 0, loginTried = false;
  let account = await store.get(K_ACCOUNT);

  const loginAt = Number(sessionStorage.getItem(LOGIN_FLAG) || 0);
  const justLoggedIn = () => Date.now() - Number(sessionStorage.getItem(LOGIN_FLAG) || 0) < 30000;
  const onLoginPage = () => !!(document.querySelector('#userid') && document.querySelector('#passwd'));

  // 로그인 직후, 스노우파크가 아닌 곳에 떨어졌으면 스노우파크로 이동 (로그인 1번당 1회만 → 무한 이동 방지)
  if (justLoggedIn() && sessionStorage.getItem('pqr.redirected') !== String(loginAt) &&
      !document.querySelector('input[type="password"]') && !location.href.includes('snowpark')) {
    sessionStorage.setItem('pqr.redirected', String(loginAt));
    location.replace(SNOWPARK);
    return;
  }

  // 프레임워크 입력값 반영용 — 그냥 value만 바꾸면 사이트가 못 알아챔
  function setValue(el, val) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /* ----- 설정 화면 ----- */
  async function showSetup(message) {
    if (document.getElementById('pqr-setup')) return;
    const curCarrier = await store.get(K_CARRIER);
    const wrap = document.createElement('div');
    wrap.id = 'pqr-setup';
    wrap.innerHTML = `
      <style>
        #pqr-setup{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.55);
          display:flex;align-items:center;justify-content:center;padding:20px;
          font-family:-apple-system,BlinkMacSystemFont,sans-serif;}
        #pqr-setup .box{background:#fff;color:#222;border-radius:16px;padding:24px 20px;
          width:100%;max-width:360px;box-sizing:border-box;}
        #pqr-setup h3{margin:0 0 6px;font-size:20px;}
        #pqr-setup .msg{margin:0 0 14px;font-size:14px;color:#e03131;min-height:0;}
        #pqr-setup .msg:empty{display:none;}
        #pqr-setup label{display:block;margin:12px 0 0;font-size:14px;color:#555;}
        #pqr-setup input,#pqr-setup select{display:block;width:100%;box-sizing:border-box;margin-top:6px;
          padding:12px;font-size:16px;border:1px solid #ccc;border-radius:10px;background:#fff;color:#222;
          -webkit-appearance:none;appearance:none;}
        #pqr-setup button{display:block;width:100%;margin-top:12px;padding:14px;font-size:16px;
          border:0;border-radius:10px;}
        #pqr-setup .save{background:#e8344e;color:#fff;font-weight:600;margin-top:20px;}
        #pqr-setup .skip{background:#f1f3f5;color:#555;}
        #pqr-setup .note{margin:14px 0 0;font-size:12px;color:#888;line-height:1.5;}
      </style>
      <div class="box">
        <h3>휘닉스 원탭 QR 설정</h3>
        <p class="msg"></p>
        <label>휘닉스 아이디<input class="id" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
        <label>휘닉스 비밀번호<input class="pw" type="password" autocomplete="off"></label>
        <label>통신사 (PASS 인증용)<select class="carrier">
          <option value="">선택 안 함 (처음 한 번 직접 선택)</option>
          ${CARRIERS.map(([v, n]) => `<option value="${v}">${n}</option>`).join('')}
        </select></label>
        <button type="button" class="save">저장하고 시작</button>
        <button type="button" class="skip">이번엔 건너뛰기</button>
        <p class="note">입력한 정보는 이 아이폰의 확장 프로그램 안에만 저장되고,
          휘닉스 로그인 외에는 어디로도 전송되지 않아요.</p>
      </div>`;
    const $ = s => wrap.querySelector(s);
    $('.msg').textContent = message || '';
    $('.id').value = (account && account.id) || '';
    $('.pw').value = (account && account.pw) || '';
    $('.carrier').value = curCarrier || '';

    $('.save').addEventListener('click', async () => {
      const id = $('.id').value.trim(), pw = $('.pw').value;
      if (!id || !pw) { $('.msg').textContent = '아이디와 비밀번호를 입력해주세요.'; return; }
      account = { id, pw };
      await store.set(K_ACCOUNT, account);
      if ($('.carrier').value) await store.set(K_CARRIER, $('.carrier').value);
      wrap.remove();
      loginTried = false;
      if (onLoginPage()) tryLogin(); else location.replace(SNOWPARK);
    });
    $('.skip').addEventListener('click', () => {
      sessionStorage.setItem('pqr.skip', '1');
      wrap.remove();
    });
    document.body.appendChild(wrap);
  }

  /* ----- 자동 로그인 ----- */
  function tryLogin() {
    if (loginTried || !onLoginPage()) return false;
    loginTried = true;
    if (!account || !account.id || !account.pw) {
      if (!sessionStorage.getItem('pqr.skip')) { showSetup(); return true; }
      return false;
    }
    // 방금(30초 내) 자동 로그인했는데 다시 로그인 화면 → 실패 (같은 비번으로 무한 재시도 방지)
    if (justLoggedIn()) {
      sessionStorage.removeItem(LOGIN_FLAG);
      showSetup('로그인에 실패했어요. 아이디와 비밀번호를 확인해주세요.');
      return true;
    }
    setValue(document.querySelector('#userid'), account.id);
    setValue(document.querySelector('#passwd'), account.pw);
    sessionStorage.setItem(LOGIN_FLAG, String(Date.now()));

    // 로그인 버튼은 type="button" + 자체 이벤트 → 클릭으로 처리
    const btn = document.querySelector('.login-main-form .btn-submit') ||
      [...document.querySelectorAll('button')].find(b => /로그인/.test(b.textContent || ''));
    setTimeout(() => { if (btn) btn.click(); }, 150);

    // 페이지 이동 없이 로그인 화면에 그대로 남아 있으면 실패로 판단
    setTimeout(() => {
      if (onLoginPage() && visible(document.querySelector('#passwd'))) {
        sessionStorage.removeItem(LOGIN_FLAG);
        showSetup('로그인에 실패했어요. 아이디와 비밀번호를 확인해주세요.');
      }
    }, 8000);
    return true;
  }

  /* ----- QR 크게 보기 ----- */
  function findQR() {
    const qr = document.querySelector('#content-main .qr');
    return (qr && qr.querySelector('img, canvas, svg')) ? qr : null;
  }

  function showBig(qr) {
    if (document.getElementById('qr-overlay')) return;
    const overlay = document.createElement('div');
    overlay.id = 'qr-overlay';
    Object.assign(overlay.style, {
      position: 'fixed', inset: '0', zIndex: '999999', background: '#fff',
      display: 'flex', flexDirection: 'column',
      alignItems: 'center', justifyContent: 'center', gap: '16px'
    });
    let node;
    const canvas = qr.querySelector('canvas');
    if (canvas) {
      node = new Image();
      try { node.src = canvas.toDataURL('image/png'); } catch (e) { node = qr.cloneNode(true); }
    } else {
      node = qr.cloneNode(true);
    }
    Object.assign(node.style, { width: 'min(85vw, 85vh)', height: 'auto' });
    const hint = document.createElement('div');
    hint.textContent = '화면을 탭하면 닫혀요';
    hint.style.cssText = 'font-size:14px;color:#999;font-family:-apple-system,sans-serif;';
    const settings = document.createElement('button');
    settings.textContent = '설정 변경';
    settings.style.cssText = 'position:absolute;bottom:24px;border:0;background:none;' +
      'font-size:13px;color:#bbb;text-decoration:underline;font-family:-apple-system,sans-serif;';
    settings.addEventListener('click', e => { e.stopPropagation(); overlay.remove(); showSetup(); });
    overlay.append(node, hint, settings);
    overlay.addEventListener('click', () => overlay.remove());
    document.body.appendChild(overlay);
  }

  /* ----- QR이 없으면 "휴대번호 인증" 버튼 자동 클릭 ----- */
  const AUTH_TEXT = /휴대(번호|폰)\s*인증/;
  const AUTH_KEY = 'authClickedAt';
  const AUTH_COOLDOWN = 60000; // 1분 안에 다시 이 화면으로 오면 재클릭 안 함(무한 반복 방지)

  // 1순위: 실제 버튼 <a href="javascript:phoneAuth();" class="btn-action ...">
  // 2순위(사이트 개편 대비): 글자로 찾아서 가장 안쪽 요소 선택
  function findAuthBtn() {
    if (!location.href.includes('snowpark')) return null;
    const exact = document.querySelector('.page-foot a[href*="phoneAuth"]') ||
                  document.querySelector('a[href*="phoneAuth"]');
    if (visible(exact)) return exact;
    const hits = [...document.body.querySelectorAll('*')].filter(el => {
      const txt = (el.textContent || '').trim();
      return txt.length < 20 && AUTH_TEXT.test(txt) && visible(el);
    });
    const leaf = hits.find(el => ![...el.children].some(c => hits.includes(c)));
    return leaf ? (leaf.closest('button, a, [role="button"]') || leaf) : null;
  }

  function tryAuth() {
    const last = Number(sessionStorage.getItem(AUTH_KEY) || 0);
    if (Date.now() - last < AUTH_COOLDOWN) return false;
    const btn = findAuthBtn();
    if (!btn) return false;
    sessionStorage.setItem(AUTH_KEY, String(Date.now()));
    setTimeout(() => { if (!findQR()) btn.click(); }, 300); // 클릭 직전 QR 재확인
    return true;
  }

  const t = setInterval(() => {
    if (tryLogin()) { clearInterval(t); return; }       // 로그인 화면이면 자동 로그인(미설정이면 설정 화면)
    const qr = findQR();
    if (qr) { clearInterval(t); showBig(qr); return; }   // 스노우파크면 QR 확대
    if (tryAuth()) { clearInterval(t); return; }         // QR 없고 인증 버튼 있으면 클릭
    if ((waited += STEP) >= MAX) clearInterval(t);       // 아무것도 없으면 조용히 종료
  }, STEP);
})();
