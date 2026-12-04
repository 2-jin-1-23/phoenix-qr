// ==UserScript==
// @name         휘닉스 시즌권 원탭 QR (v3 보안·문자 인증)
// @namespace    phoenix-qr
// @description  휘닉스파크 로그인(iPhone 암호 자동완성) → 시즌권 QR 크게 보기 → QR 없으면 PASS 휴대폰 인증까지 자동 진행
// @match        https://phoenixhnr.co.kr/*
// @match        https://auth.mobilians.co.kr/*
// @run-at       document-idle
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.deleteValue
// @version      3.1
// ==/UserScript==

/*
[출처] 원본: https://github.com/2-jin-1-23/phoenix-qr (v2.0)
       이 버전은 원본을 바탕으로 보안 점검 후 수정한 버전입니다.

[사용법]
- 비밀번호는 이 스크립트에 저장하지 않아요. 로그인은 iPhone 암호 자동완성(Face ID)을 씁니다.
- 처음 한 번: '암호' 앱(iOS 17 이하는 설정 > 암호)에 phoenixhnr.co.kr 아이디·비밀번호를 저장해 두세요.
- 로그인 화면에서 아이디 칸(또는 위쪽 노란 안내)을 탭 → 키보드 위 저장된 암호 선택 → Face ID
  → 로그인 버튼은 자동으로 눌리고 시즌권 QR로 이동합니다.
- 통신사(PASS 인증용)를 바꾸려면 QR 화면 아래 '설정 변경'을 누르세요.

[v3 보안 변경]
- 비밀번호 저장 기능 삭제 (v2에서 저장된 비밀번호는 처음 실행할 때 자동 삭제)
- 사이트 localStorage 사용 중단 (그 사이트의 광고·분석 스크립트도 읽을 수 있음)
- 진짜 로그인 화면(/page/login, /m/page/login)의 진짜 로그인 폼에서만 동작
- PASS 자동 진행은 휘닉스에서 방금 시작한 인증일 때만 (다른 사이트 본인인증에는 손대지 않음)
*/

(async function () {
  'use strict';

  const AUTH_METHOD = 'sms';    // 'push'(PASS 앱) | 'sms'(문자)

  // 확장 프로그램 저장소 키 (전부 민감하지 않은 값)
  const K_CARRIER    = 'phoenixQR.carrier';       // 통신사 코드
  const K_AUTH_GATE  = 'phoenixQR.authGateAt';    // 휘닉스에서 휴대폰 인증을 시작한 시각 → PASS 자동 진행 허가
  const K_AUTH_CLICK = 'phoenixQR.authClickAt';   // 휴대폰 인증 버튼 누른 시각 → 1분 안 재클릭 방지
  const K_LOGIN_AT   = 'phoenixQR.loginAt';       // 로그인 버튼 누른 시각 → 성공 시 QR로 이동 / 실패 감지
  const K_REDIRECTED = 'phoenixQR.redirectedFor'; // 어느 로그인에 대해 QR로 이동했는지 (무한 이동 방지)
  const K_RELOADED   = 'phoenixQR.reloadedFor';   // 어느 인증에 대해 새로고침했는지 (인증당 1번만)
  const AUTH_GATE_MS = 3 * 60 * 1000;

  // 사이트 내부 통신사 코드 ↔ 화면 이름
  const CARRIERS = [
    ['SKT', 'SKT'], ['KTF', 'KT'], ['LGT', 'LG U+'],
    ['SKR', 'SKT 알뜰폰'], ['KTR', 'KT 알뜰폰'], ['LGR', 'LG U+ 알뜰폰'],
  ];
  const validCarrier = v => (CARRIERS.some(c => c[0] === v) ? v : null);

  /* ===== 저장소: 확장 프로그램 저장소(GM)만 사용 =====
     사이트 localStorage는 그 사이트에서 도는 모든 스크립트가 읽을 수 있어서 쓰지 않음.
     GM이 없는 환경에서만 탭을 닫으면 사라지는 sessionStorage에 상태값을 둠
     (이 경우 도메인 간 공유가 안 돼서 PASS 자동 진행은 꺼짐 = 안전한 쪽). */
  const hasGM = typeof GM !== 'undefined' && GM && typeof GM.getValue === 'function';
  const store = {
    async get(k) {
      if (hasGM) { try { return await GM.getValue(k, null); } catch (e) { return null; } }
      try { return JSON.parse(sessionStorage.getItem(k)); } catch (e) { return null; }
    },
    async set(k, v) {
      if (hasGM) { try { await GM.setValue(k, v); } catch (e) {} return; }
      try { sessionStorage.setItem(k, JSON.stringify(v)); } catch (e) {}
    },
    async del(k) {
      if (hasGM) {
        try {
          if (typeof GM.deleteValue === 'function') await GM.deleteValue(k);
          else await GM.setValue(k, null);
        } catch (e) {}
        return;
      }
      try { sessionStorage.removeItem(k); } catch (e) {}
    },
  };

  /* ===== v2 정리: 평문 비밀번호 삭제, 통신사 설정은 확장 저장소로 옮김 ===== */
  try {
    const legacy = validCarrier(JSON.parse(localStorage.getItem(K_CARRIER)));
    if (legacy && !validCarrier(await store.get(K_CARRIER))) await store.set(K_CARRIER, legacy);
  } catch (e) {}
  try {
    localStorage.removeItem('phoenixQR.account');
    localStorage.removeItem(K_CARRIER);
    ['pqr.loginAt', 'pqr.redirected', 'pqr.skip', 'authClickedAt'].forEach(k => sessionStorage.removeItem(k));
  } catch (e) {}
  if (hasGM) await store.del('phoenixQR.account');

  const visible = el => !!el && el.getClientRects().length > 0;

  /* ===== 상단 안내 띠 ===== */
  let banner = null, bannerKey = '';
  function showBanner(text, { error = false, sub = '', onTap = null } = {}) {
    if (banner && banner.isConnected && bannerKey === text) return;
    hideBanner();
    banner = document.createElement('div');
    banner.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;padding:12px 16px;' +
      'font:15px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;text-align:center;' +
      (error ? 'background:#ffe3e3;color:#c92a2a;' : 'background:#fff3bf;color:#333;');
    banner.textContent = text;
    if (sub) {
      const s = document.createElement('div');
      s.textContent = sub;
      s.style.cssText = 'font-size:12px;color:#777;margin-top:4px;';
      banner.appendChild(s);
    }
    if (onTap) banner.addEventListener('click', e => { if (e.isTrusted) onTap(); });
    bannerKey = text;
    document.body.appendChild(banner);
  }
  function hideBanner() { if (banner) banner.remove(); banner = null; bannerKey = ''; }

  /* =====================================================================
     PASS 인증 사이트 (auth.mobilians.co.kr)
     여러 사이트가 함께 쓰는 본인인증 서비스라, 휘닉스에서 방금(3분 안) 시작한 인증일 때만 자동 진행.
     (휘닉스가 iframe으로 띄울 수도 있어서 여기서는 iframe 안에서도 동작)
     ===================================================================== */
  if (location.hostname === 'auth.mobilians.co.kr') {
    const gateAt = Number(await store.get(K_AUTH_GATE)) || 0;
    if (!(Date.now() - gateAt < AUTH_GATE_MS)) return;   // 휘닉스에서 시작한 인증이 아님 → 아무것도 안 함

    let commid = validCarrier(await store.get(K_CARRIER));

    // 사용자가 직접 통신사를 누르면 기억 (설정 안 했을 때 / 바꾸고 싶을 때)
    document.addEventListener('click', e => {
      if (!e.isTrusted) return;
      const li = e.target.closest && e.target.closest('.tel_list li[data-commid]');
      const v = li && validCarrier(li.dataset.commid);
      if (v) { commid = v; store.set(K_CARRIER, v); hideBanner(); }
    }, true);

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
            if (visible(document.querySelector('.tel_list'))) {
              showBanner('처음 한 번만 통신사를 직접 눌러주세요. 다음부터는 자동으로 선택돼요.');
            } else hideBanner();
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
          hideBanner();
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
      if (done.size === steps.length || (elapsed += 400) >= 120000) {
        clearInterval(ct);
        store.del(K_AUTH_GATE);   // 허가는 한 번 쓰면 폐기
      }
    }, 400);
    return;
  }

  /* =====================================================================
     휘닉스 사이트 (phoenixhnr.co.kr)
     ===================================================================== */
  if (window.top !== window.self) return;   // 다른 사이트가 휘닉스를 iframe에 넣어도 동작하지 않음

  const SNOWPARK = 'https://phoenixhnr.co.kr/m/page/mypage/history/snowpark';
  const LOGIN_PATH = /^\/(m\/)?page\/login\/?$/;
  const STEP = 400, MAX = 15000;
  const AUTH_COOLDOWN = 60000;   // 1분 안에 다시 이 화면으로 오면 인증 버튼 재클릭 안 함(무한 반복 방지)

  const num = async k => Number(await store.get(k)) || 0;
  const loginAt = await num(K_LOGIN_AT);
  const redirectedFor = await num(K_REDIRECTED);
  const authClickAt = await num(K_AUTH_CLICK);
  const reloadedFor = await num(K_RELOADED);
  const justLoggedIn = Date.now() - loginAt < 30000;

  // 로그인 직후 스노우파크가 아닌 곳에 떨어졌으면 스노우파크로 이동 (로그인 1번당 1회만 → 무한 이동 방지)
  if (justLoggedIn && redirectedFor !== loginAt && !LOGIN_PATH.test(location.pathname) &&
      !document.querySelector('input[type="password"]') && !location.pathname.includes('snowpark')) {
    await store.set(K_REDIRECTED, loginAt);
    location.replace(SNOWPARK);
    return;
  }

  /* ----- 진짜 로그인 화면의 진짜 로그인 폼일 때만 반환 -----
     - 주소가 /page/login 또는 /m/page/login
     - 아이디·비밀번호 칸과 로그인 버튼이 모두 form.login-main-form 안에 있음
     - 폼 전송 대상이 같은 도메인 (실제 폼은 action="" 또는 "about:blank")
     → 게시판 등에 가짜 로그인 폼을 심어도 반응하지 않음 */
  function getLoginForm() {
    if (!LOGIN_PATH.test(location.pathname)) return null;
    const form = document.querySelector('form.login-main-form');
    if (!form) return null;
    const id = form.querySelector('#userid');
    const pw = form.querySelector('#passwd');
    const btn = form.querySelector('button.btn-submit');
    if (!id || !pw || !btn || pw.type !== 'password' || !visible(pw)) return null;
    const action = (form.getAttribute('action') || '').trim();
    let sameOrigin = action === '' || action === 'about:blank';
    if (!sameOrigin) {
      try { sameOrigin = new URL(action, location.href).origin === location.origin; } catch (e) {}
    }
    return sameOrigin ? { form, id, pw, btn } : null;
  }

  /* ----- 로그인: 암호 자동완성으로 채워지면 로그인 버튼만 대신 누름 -----
     스크립트는 비밀번호를 저장·입력하지 않음. 칸이 채워졌는지(빈칸 여부)만 봄. */
  const isAutofilled = el => [':autofill', ':-webkit-autofill'].some(s => {
    try { return el.matches(s); } catch (e) { return false; }
  });
  const LOGIN_FAIL_MSG = '로그인에 실패했어요. 아이디·비밀번호를 확인한 뒤 로그인 버튼을 직접 눌러주세요.';

  function watchLogin(f) {
    let touched = false;   // 사용자가 직접 폼을 만졌는지 (스크립트가 넣은 값이나 가짜 입력에는 반응 안 함)
    let typed = false;     // 비밀번호를 손으로 치는 중인지 (그땐 자동으로 누르지 않음)
    let clicked = false;   // 이 화면에서 로그인 버튼은 최대 1번만 자동으로 누름 (실패 반복 → 계정 잠금 방지)

    const onLoginClicked = async () => {
      await store.set(K_LOGIN_AT, Date.now());
      // 화면 이동 없이 로그인 화면에 그대로 있으면 실패로 판단
      setTimeout(() => {
        if (getLoginForm()) { store.del(K_LOGIN_AT); showBanner(LOGIN_FAIL_MSG, { error: true, onTap: hideBanner }); }
      }, 10000);
    };
    f.btn.addEventListener('click', e => {
      if (e.isTrusted) { clicked = true; hideBanner(); onLoginClicked(); }   // 사용자가 직접 누른 경우
    }, true);

    if (justLoggedIn) {   // 방금 로그인 버튼을 눌렀는데 다시 로그인 화면 → 실패. 이번엔 자동으로 누르지 않음
      store.del(K_LOGIN_AT);
      showBanner(LOGIN_FAIL_MSG, { error: true, onTap: hideBanner });
      return;
    }

    showBanner('아이디 칸을 탭 → 키보드 위 저장된 암호 선택 → Face ID', {
      sub: '로그인 버튼은 자동으로 눌려요. 저장된 암호가 없으면 \'암호\' 앱에서 먼저 추가해 주세요.',
      onTap() { touched = true; hideBanner(); f.id.focus(); },   // 탭(사용자 동작) 안에서 focus → 키보드가 열림
    });

    const onTouch = e => { if (e.isTrusted) { touched = true; hideBanner(); } };
    const onType  = e => { if (e.isTrusted) { touched = true; typed = true; } };
    f.form.addEventListener('pointerdown', onTouch, true);
    f.form.addEventListener('touchstart', onTouch, { capture: true, passive: true });
    f.pw.addEventListener('keydown', onType, true);
    f.pw.addEventListener('beforeinput', onType, true);

    // 300ms마다 칸 상태를 확인 → 조건이 맞으면 로그인 버튼 클릭
    const t = setInterval(() => {
      if (!f.pw.value) typed = false;                 // 다 지우면 처음부터 다시 판단
      if (clicked) { clearInterval(t); return; }      // 이미 눌렀으면 확인 중단

      // ① 사용자가 폼을 직접 만졌는지 + 아이디·비밀번호 칸이 채워져 있는지 확인
      if (!touched || !f.id.value.trim() || !f.pw.value) return;

      // ② 자동완성인지 확인 (손으로 입력 중이면 사용자가 직접 누름)
      if (typed && !isAutofilled(f.pw)) return;

      // ③ 조건 통과 → 한 번만 누르도록 표시하고 확인 중단
      clicked = true;
      clearInterval(t);
      setTimeout(async () => {                        // 자동완성이 두 칸을 다 채울 시간
        if (!f.btn.isConnected || !f.pw.value) return; // 그사이 버튼이 사라졌거나 칸이 비었으면 취소
        hideBanner();
        await onLoginClicked();                        // 누른 시각 저장 + 10초 뒤 실패 감지 예약
        f.btn.click();                                 // ④ 실제 로그인 버튼 클릭
      }, 300);
    }, 300);
  }

  /* ----- 설정 화면 (통신사만) ----- */
  let settingsEl = null;
  async function showSettings() {
    if (settingsEl && settingsEl.isConnected) return;
    const cur = validCarrier(await store.get(K_CARRIER));
    const wrap = document.createElement('div');
    wrap.id = 'pqr-setup';
    // 고정 문자열만 넣음 (사이트·저장소 값은 innerHTML에 넣지 않음)
    wrap.innerHTML = `
      <style>
        #pqr-setup{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.55);
          display:flex;align-items:center;justify-content:center;padding:20px;
          font-family:-apple-system,BlinkMacSystemFont,sans-serif;}
        #pqr-setup .box{background:#fff;color:#222;border-radius:16px;padding:24px 20px;
          width:100%;max-width:360px;box-sizing:border-box;}
        #pqr-setup h3{margin:0 0 6px;font-size:20px;}
        #pqr-setup label{display:block;margin:12px 0 0;font-size:14px;color:#555;}
        #pqr-setup select{display:block;width:100%;box-sizing:border-box;margin-top:6px;
          padding:12px;font-size:16px;border:1px solid #ccc;border-radius:10px;background:#fff;color:#222;
          -webkit-appearance:none;appearance:none;}
        #pqr-setup button{display:block;width:100%;margin-top:12px;padding:14px;font-size:16px;
          border:0;border-radius:10px;}
        #pqr-setup .save{background:#e8344e;color:#fff;font-weight:600;margin-top:20px;}
        #pqr-setup .close{background:#f1f3f5;color:#555;}
        #pqr-setup .note{margin:14px 0 0;font-size:12px;color:#888;line-height:1.5;}
      </style>
      <div class="box">
        <h3>휘닉스 원탭 QR 설정</h3>
        <label>통신사 (PASS 인증용)<select class="carrier">
          <option value="">선택 안 함 (처음 한 번 직접 선택)</option>
          ${CARRIERS.map(([v, n]) => `<option value="${v}">${n}</option>`).join('')}
        </select></label>
        <button type="button" class="save">저장</button>
        <button type="button" class="close">닫기</button>
        <p class="note">로그인은 iPhone 암호 자동완성(Face ID)을 사용해요.
          비밀번호는 이 스크립트에 저장되지 않아요.<br>
          처음이라면 '암호' 앱에 phoenixhnr.co.kr 계정을 저장해 두세요.</p>
      </div>`;
    const $ = s => wrap.querySelector(s);
    $('.carrier').value = cur || '';
    $('.save').addEventListener('click', async () => {
      const v = validCarrier($('.carrier').value);
      if (v) await store.set(K_CARRIER, v); else await store.del(K_CARRIER);
      wrap.remove();
    });
    $('.close').addEventListener('click', () => wrap.remove());
    settingsEl = wrap;
    document.body.appendChild(wrap);
  }

  /* ----- QR 크게 보기 ----- */
  function findQR() {
    const qr = document.querySelector('#content-main .qr');
    return (qr && qr.querySelector('img, canvas, svg')) ? qr : null;
  }

  let qrShown = false;
  function showBig(qr) {
    if (qrShown) return;
    qrShown = true;
    const overlay = document.createElement('div');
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
    settings.addEventListener('click', e => { e.stopPropagation(); overlay.remove(); showSettings(); });
    overlay.append(node, hint, settings);
    overlay.addEventListener('click', () => overlay.remove());
    document.body.appendChild(overlay);
  }

  /* ----- QR이 없으면 "휴대번호 인증" 버튼 자동 클릭 ----- */
  const AUTH_TEXT = /휴대(번호|폰)\s*인증/;

  // 휘닉스의 진짜 인증 버튼: <a href="javascript:phoneAuth();" class="btn-action ...">
  // PASS 자동 진행 허가는 이 버튼으로 시작했을 때만 냄 (외부 주소로 가는 가짜 링크는 제외)
  const isPhoenixAuthLink = el => {
    const a = el && el.closest && el.closest('a[href*="phoneAuth"]');
    return !!a && /^\s*javascript:/i.test(a.getAttribute('href') || '');
  };
  async function markAuthStart(el) {
    const ts = Date.now();
    await store.set(K_AUTH_CLICK, ts);
    if (isPhoenixAuthLink(el)) await store.set(K_AUTH_GATE, ts);
  }
  // 사용자가 직접 인증 버튼을 눌러도 허가 (pointerdown이 click보다 먼저 와서 저장할 시간이 있음)
  const onManualAuth = e => { if (e.isTrusted && isPhoenixAuthLink(e.target)) markAuthStart(e.target); };
  document.addEventListener('pointerdown', onManualAuth, true);
  document.addEventListener('click', onManualAuth, true);

  // 1순위: 실제 버튼 / 2순위(사이트 개편 대비): 글자로 찾아서 가장 안쪽 요소 (이 경우 PASS 자동 진행은 안 함)
  function findAuthBtn() {
    if (!location.pathname.includes('snowpark')) return null;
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
    if (Date.now() - authClickAt < AUTH_COOLDOWN) return false;
    const btn = findAuthBtn();
    if (!btn) return false;
    markAuthStart(btn).then(() => setTimeout(() => {   // 클릭 직전 QR 재확인
      if (!findQR()) btn.click(); else store.del(K_AUTH_GATE);
    }, 300));
    return true;
  }

  /* ----- 휴대폰 인증 직후 돌아왔는데 QR이 없으면 한 번 새로고침 -----
     인증을 마치고 스노우파크로 돌아와도 새로고침 전에는 QR이 안 뜨는 경우가 있음.
     최근 5분 안에 인증을 시작했고, 2초 기다려도 QR이 없으면 그 인증에 대해 딱 1번만 새로고침. */
  const RELOAD_WINDOW = 5 * 60 * 1000, RELOAD_WAIT = 2000;
  let reloading = false;
  function tryReloadAfterAuth() {
    if (reloading) return true;
    if (!location.pathname.includes('snowpark')) return false;
    if (!authClickAt || Date.now() - authClickAt > RELOAD_WINDOW) return false;   // 최근 인증 없음
    if (reloadedFor === authClickAt) return false;                                 // 이 인증으로 이미 새로고침함
    if (waited < RELOAD_WAIT) return false;                                        // QR이 늦게 뜰 수도 있으니 잠깐 대기
    reloading = true;
    store.set(K_RELOADED, authClickAt).then(() => location.reload());
    return true;
  }

  let waited = 0;
  const t = setInterval(() => {
    const lf = getLoginForm();
    if (lf) { clearInterval(t); watchLogin(lf); return; }   // 로그인 화면: 자동완성되면 로그인 버튼 클릭
    const qr = findQR();
    if (qr) { clearInterval(t); showBig(qr); return; }       // 스노우파크면 QR 확대
    if (tryReloadAfterAuth()) { clearInterval(t); return; }  // 인증 직후인데 QR 없으면 한 번 새로고침
    if (tryAuth()) { clearInterval(t); return; }             // QR 없고 인증 버튼 있으면 클릭
    if ((waited += STEP) >= MAX) clearInterval(t);           // 아무것도 없으면 조용히 종료
  }, STEP);
})();
