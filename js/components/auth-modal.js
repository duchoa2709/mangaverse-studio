import { uid, getSettings, saveSettings, getCurrentUser, hashPassword } from '../db.js';
import { showToast } from '../jobs.js';

// In-memory OTP store for Gmail password recovery: email -> { code, userId, expiresAt }
const otpStore = new Map();

function esc(s = '') {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function isValidGmail(email = '') {
  return /^[^\s@]+@gmail\.com$/i.test(email.trim());
}

async function sendRecoveryEmailViaEmailJS(settings, { toEmail, displayName, code }) {
  if (!settings.emailjsServiceId || !settings.emailjsTemplateId || !settings.emailjsPublicKey) {
    return { sentReal: false };
  }
  const res = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_id: settings.emailjsServiceId,
      template_id: settings.emailjsTemplateId,
      user_id: settings.emailjsPublicKey,
      template_params: {
        to_email: toEmail,
        to_name: displayName,
        otp_code: code,
        site_name: settings.siteName || 'MangaVerse',
      },
    }),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Không thể gửi Gmail (${res.status}): ${txt.slice(0, 120)}`);
  }
  return { sentReal: true };
}

export function openAuthModal({ initialTab = 'login', onAuthSuccess }) {
  const modalRoot = document.getElementById('modalRoot');
  if (!modalRoot) return;

  let tab = initialTab; // 'login' | 'register' | 'forgot'
  let forgotState = { step: 1, email: '', devCode: '' };
  let loginFailedOnce = false;
  let lastLoginInput = '';

  const close = () => {
    modalRoot.classList.add('hidden');
    modalRoot.innerHTML = '';
  };

  const render = () => {
    modalRoot.classList.remove('hidden');
    modalRoot.innerHTML = `
      <div class="modal-card modal-pop" style="width:430px">
        <div class="row-between" style="margin-bottom:14px">
          <h2 style="margin:0">${
            tab === 'login'
              ? 'Đăng nhập'
              : tab === 'register'
              ? 'Tạo tài khoản mới'
              : 'Lấy lại mật khẩu qua Gmail'
          }</h2>
          <button id="closeAuthModal" class="btn-icon" aria-label="Đóng">✕</button>
        </div>

        ${
          tab !== 'forgot'
            ? `
          <div class="seg-tabs" style="margin-bottom:16px;width:100%;display:grid;grid-template-columns:1fr 1fr">
            <button type="button" class="seg-tab ${tab === 'login' ? 'active' : ''}" data-atab="login">Đăng nhập</button>
            <button type="button" class="seg-tab ${tab === 'register' ? 'active' : ''}" data-atab="register">Đăng ký</button>
          </div>
        `
            : ''
        }

        ${
          tab === 'login'
            ? `
          <form id="loginForm" class="col-gap">
            <div class="field">
              <label>Tên đăng nhập hoặc Gmail</label>
              <input id="loginUser" class="input" required autocomplete="username" value="${esc(lastLoginInput)}" placeholder="Nhập tên đăng nhập hoặc Gmail..." />
            </div>
            <div class="field">
              <label>Mật khẩu</label>
              <input id="loginPass" type="password" class="input" required autocomplete="current-password" placeholder="Nhập mật khẩu..." />
              ${
                loginFailedOnce
                  ? `<div class="row-between" style="margin-top:4px">
                      <span style="font-size:12px;color:#fca5a5">Sai thông tin đăng nhập.</span>
                      <button type="button" id="goForgotBtn" class="btn btn-ghost btn-xs" style="padding:0;color:var(--secondary)">Quên mật khẩu?</button>
                    </div>`
                  : ''
              }
            </div>
            <button type="submit" class="btn btn-primary" style="width:100%;margin-top:4px">Đăng nhập</button>
          </form>
        `
            : tab === 'register'
            ? `
          <form id="registerForm" class="col-gap">
            <div class="field">
              <label>Tên hiển thị *</label>
              <input id="regDisplay" class="input" required placeholder="VD: Minh Anh" />
            </div>
            <div class="field">
              <label>Tên đăng nhập *</label>
              <input id="regUser" class="input" required autocomplete="username" placeholder="VD: minhanh99" />
            </div>
            <div class="field">
              <label>Địa chỉ Gmail * (dùng để lấy lại mật khẩu)</label>
              <input id="regEmail" type="email" class="input" required placeholder="tenban@gmail.com" />
            </div>
            <div class="field">
              <label>Mật khẩu *</label>
              <input id="regPass" type="password" class="input" required minlength="4" autocomplete="new-password" placeholder="Tối thiểu 4 ký tự" />
            </div>
            <div class="field">
              <label>Xác nhận mật khẩu *</label>
              <input id="regConfirmPass" type="password" class="input" required minlength="4" autocomplete="new-password" placeholder="Nhập lại mật khẩu..." />
            </div>
            <button type="submit" class="btn btn-primary" style="width:100%;margin-top:4px">Đăng ký tài khoản</button>
          </form>
        `
            : forgotState.step === 1
            ? `
          <form id="forgotStep1Form" class="col-gap">
            <p class="muted-xs" style="margin:0">Nhập địa chỉ Gmail đã liên kết với tài khoản của bạn. Hệ thống sẽ gửi mã xác nhận gồm 6 chữ số để đặt lại mật khẩu.</p>
            <div class="field">
              <label>Địa chỉ Gmail đã đăng ký</label>
              <input id="forgotEmailInp" type="email" class="input" required placeholder="tenban@gmail.com" value="${esc(forgotState.email)}" />
            </div>
            <div class="row-between" style="margin-top:4px">
              <button type="button" id="backToLoginBtn" class="btn btn-ghost btn-sm">← Quay lại</button>
              <button type="submit" class="btn btn-primary btn-sm">Gửi mã xác nhận Gmail</button>
            </div>
          </form>
        `
            : `
          <form id="forgotStep2Form" class="col-gap">
            <div style="padding:10px 12px;border-radius:8px;background:rgba(34,211,238,0.1);border:1px solid rgba(34,211,238,0.3);font-size:12.5px">
              Mã xác nhận 6 số đã được tạo cho <strong>${esc(forgotState.email)}</strong>.
              ${
                forgotState.devCode
                  ? `<div style="margin-top:6px;color:#fcd34d">Mã xác nhận (chế độ cục bộ chưa gắn EmailJS): <strong style="font-size:15px;letter-spacing:2px">${forgotState.devCode}</strong></div>`
                  : `<div style="margin-top:4px">Vui lòng kiểm tra hộp thư đến (hoặc Spam) trên Gmail của bạn.</div>`
              }
            </div>
            <div class="field">
              <label>Mã xác nhận 6 số</label>
              <input id="forgotOtpInp" class="input" required maxlength="6" placeholder="Nhập 6 chữ số..." />
            </div>
            <div class="field">
              <label>Mật khẩu mới *</label>
              <input id="forgotNewPassInp" type="password" class="input" required minlength="4" placeholder="Nhập mật khẩu mới (≥ 4 ký tự)" />
            </div>
            <div class="field">
              <label>Xác nhận mật khẩu mới *</label>
              <input id="forgotConfirmPassInp" type="password" class="input" required minlength="4" placeholder="Nhập lại mật khẩu mới" />
            </div>
            <div class="row-between" style="margin-top:4px">
              <button type="button" id="backToLoginBtn" class="btn btn-ghost btn-sm">← Quay lại</button>
              <button type="submit" class="btn btn-primary btn-sm">Đặt lại mật khẩu</button>
            </div>
          </form>
        `
        }
      </div>
    `;

    modalRoot.querySelector('#closeAuthModal')?.addEventListener('click', close);
    modalRoot.onclick = (e) => {
      if (e.target === modalRoot) close();
    };

    modalRoot.querySelectorAll('[data-atab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        tab = btn.dataset.atab;
        render();
      });
    });

    modalRoot.querySelector('#goForgotBtn')?.addEventListener('click', () => {
      tab = 'forgot';
      forgotState = { step: 1, email: '', devCode: '' };
      render();
    });

    modalRoot.querySelector('#backToLoginBtn')?.addEventListener('click', () => {
      tab = 'login';
      render();
    });

    // Login submit
    modalRoot.querySelector('#loginForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const rawUser = modalRoot.querySelector('#loginUser').value.trim();
      const identifier = rawUser.toLowerCase();
      const password = modalRoot.querySelector('#loginPass').value;
      const settings = await getSettings();
      const hash = await hashPassword(password);
      const user = (settings.users || []).find(
        (u) =>
          (u.username.toLowerCase() === identifier || (u.email || '').toLowerCase() === identifier) &&
          u.passwordHash === hash
      );
      if (!user) {
        lastLoginInput = rawUser;
        loginFailedOnce = true;
        showToast('Sai tên đăng nhập/Gmail hoặc mật khẩu.', 'error');
        render();
        modalRoot.querySelector('#loginPass')?.focus();
        return;
      }
      await saveSettings({ currentUserId: user.id });
      close();
      showToast(`Xin chào <strong>${esc(user.displayName || user.username)}</strong>!`, 'success');
      if (onAuthSuccess) onAuthSuccess(user);
    });

    // Register submit (Always regular member with allow18Plus: false — only Admin grants permissions)
    modalRoot.querySelector('#registerForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const displayName = modalRoot.querySelector('#regDisplay').value.trim();
      const username = modalRoot.querySelector('#regUser').value.trim();
      const email = modalRoot.querySelector('#regEmail').value.trim().toLowerCase();
      const password = modalRoot.querySelector('#regPass').value;
      const confirmPass = modalRoot.querySelector('#regConfirmPass').value;

      if (!username || password.length < 4) {
        showToast('Tên đăng nhập không hợp lệ hoặc mật khẩu quá ngắn.', 'warning');
        return;
      }
      if (password !== confirmPass) {
        showToast('Mật khẩu và Xác nhận mật khẩu không khớp nhau.', 'warning');
        return;
      }
      if (!isValidGmail(email)) {
        showToast('Vui lòng nhập địa chỉ Gmail hợp lệ (đuôi @gmail.com).', 'warning');
        return;
      }

      const settings = await getSettings();
      const dupUser = (settings.users || []).some(
        (u) => u.username.toLowerCase() === username.toLowerCase()
      );
      if (dupUser) {
        showToast('Tên đăng nhập này đã tồn tại.', 'error');
        return;
      }
      const dupEmail = (settings.users || []).some(
        (u) => (u.email || '').toLowerCase() === email
      );
      if (dupEmail) {
        showToast('Địa chỉ Gmail này đã được đăng ký cho tài khoản khác.', 'error');
        return;
      }

      const newUser = {
        id: uid('usr'),
        username,
        displayName: displayName || username,
        email,
        passwordHash: await hashPassword(password),
        role: 'member',
        allow18Plus: false,
        canManageContent: false,
        createdAt: Date.now(),
      };
      const users = [...(settings.users || []), newUser];
      await saveSettings({ users, currentUserId: newUser.id });
      close();
      showToast(`Đăng ký thành công! Chào mừng <strong>${esc(newUser.displayName)}</strong>.`, 'success');
      if (onAuthSuccess) onAuthSuccess(newUser);
    });

    // Forgot Step 1: Send OTP to Gmail
    modalRoot.querySelector('#forgotStep1Form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = modalRoot.querySelector('#forgotEmailInp').value.trim().toLowerCase();
      if (!isValidGmail(email)) {
        showToast('Vui lòng nhập đúng định dạng địa chỉ @gmail.com.', 'warning');
        return;
      }
      const settings = await getSettings();
      const user = (settings.users || []).find((u) => (u.email || '').toLowerCase() === email);
      if (!user) {
        showToast('Không tìm thấy tài khoản nào liên kết với địa chỉ Gmail này.', 'error');
        return;
      }

      const code = String(Math.floor(100000 + Math.random() * 900000));
      otpStore.set(email, {
        code,
        userId: user.id,
        expiresAt: Date.now() + 10 * 60 * 1000,
      });

      try {
        const res = await sendRecoveryEmailViaEmailJS(settings, {
          toEmail: email,
          displayName: user.displayName || user.username,
          code,
        });
        forgotState = { step: 2, email, devCode: res.sentReal ? '' : code };
        showToast(
          res.sentReal
            ? `Đã gửi mã xác nhận 6 số tới ${email}!`
            : `Đã tạo mã xác nhận cho ${email}.`,
          'success'
        );
        render();
      } catch (err) {
        showToast(err.message, 'error', 5000);
      }
    });

    // Forgot Step 2: Verify OTP & Reset Password
    modalRoot.querySelector('#forgotStep2Form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const otp = modalRoot.querySelector('#forgotOtpInp').value.trim();
      const newPass = modalRoot.querySelector('#forgotNewPassInp').value;
      const confirmPass = modalRoot.querySelector('#forgotConfirmPassInp').value;

      const record = otpStore.get(forgotState.email);
      if (!record || Date.now() > record.expiresAt) {
        showToast('Mã xác nhận đã hết hạn. Vui lòng gửi lại mã mới.', 'error');
        forgotState = { step: 1, email: forgotState.email, devCode: '' };
        render();
        return;
      }
      if (otp !== record.code) {
        showToast('Mã xác nhận 6 số không chính xác.', 'error');
        return;
      }
      if (newPass.length < 4 || newPass !== confirmPass) {
        showToast('Mật khẩu mới cần tối thiểu 4 ký tự và phải khớp nhau.', 'warning');
        return;
      }

      const settings = await getSettings();
      const newHash = await hashPassword(newPass);
      const users = (settings.users || []).map((u) =>
        u.id === record.userId ? { ...u, passwordHash: newHash } : u
      );
      await saveSettings({ users });
      otpStore.delete(forgotState.email);

      showToast('Đặt lại mật khẩu thành công! Hãy đăng nhập với mật khẩu mới.', 'success');
      tab = 'login';
      render();
    });
  };

  render();
}

// Centered Account Profile Popup: Change Display Name, Gmail & Password (for BOTH Admin and Members)
export async function openAccountProfileModal({ onProfileUpdated, onLogout }) {
  const modalRoot = document.getElementById('modalRoot');
  const user = await getCurrentUser();
  if (!modalRoot || !user) return;

  const close = () => {
    modalRoot.classList.add('hidden');
    modalRoot.innerHTML = '';
  };

  modalRoot.classList.remove('hidden');
  modalRoot.innerHTML = `
    <div class="modal-card modal-pop" style="width:460px">
      <div class="row-between" style="margin-bottom:14px">
        <div>
          <h2 style="margin:0">Tài khoản cá nhân</h2>
          <div class="muted-xs">@${esc(user.username)} • ${user.role === 'admin' ? 'Quản trị viên (Admin)' : 'Thành viên'}</div>
        </div>
        <button id="closeProfileModal" class="btn-icon" aria-label="Đóng">✕</button>
      </div>

      <form id="profileInfoForm" class="col-gap" style="padding-bottom:14px;border-bottom:1px solid var(--border)">
        <strong style="font-size:13.5px">1. Thông tin hiển thị & Gmail khôi phục</strong>
        <div class="field">
          <label>Tên hiển thị</label>
          <input id="profDisplayName" class="input" required value="${esc(user.displayName || user.username)}" />
        </div>
        <div class="field">
          <label>Địa chỉ Gmail (dùng để lấy lại mật khẩu)</label>
          <input id="profEmail" type="email" class="input" required value="${esc(user.email || '')}" placeholder="tenban@gmail.com" />
        </div>
        <div>
          <button type="submit" class="btn btn-primary btn-sm">Lưu tên & Gmail</button>
        </div>
      </form>

      <form id="profilePassForm" class="col-gap" style="margin-top:14px">
        <strong style="font-size:13.5px">2. Đổi mật khẩu</strong>
        <div class="field">
          <label>Mật khẩu hiện tại</label>
          <input id="profOldPass" type="password" class="input" required placeholder="Nhập mật khẩu hiện tại..." />
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div class="field">
            <label>Mật khẩu mới</label>
            <input id="profNewPass" type="password" class="input" required minlength="4" placeholder="≥ 4 ký tự" />
          </div>
          <div class="field">
            <label>Nhập lại mật khẩu mới</label>
            <input id="profConfirmPass" type="password" class="input" required minlength="4" placeholder="Khớp mật khẩu mới" />
          </div>
        </div>
        <div class="row-between" style="margin-top:4px">
          <button type="submit" class="btn btn-secondary btn-sm">Cập nhật mật khẩu</button>
          <button type="button" id="profileLogoutBtn" class="btn btn-danger btn-sm">Đăng xuất</button>
        </div>
      </form>
    </div>
  `;

  modalRoot.querySelector('#closeProfileModal')?.addEventListener('click', close);
  modalRoot.onclick = (e) => {
    if (e.target === modalRoot) close();
  };

  modalRoot.querySelector('#profileInfoForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const displayName = modalRoot.querySelector('#profDisplayName').value.trim();
    const email = modalRoot.querySelector('#profEmail').value.trim().toLowerCase();
    if (!displayName) {
      showToast('Tên hiển thị không được để trống.', 'warning');
      return;
    }
    if (!isValidGmail(email)) {
      showToast('Vui lòng nhập địa chỉ Gmail hợp lệ (@gmail.com).', 'warning');
      return;
    }
    const settings = await getSettings();
    const dupEmail = (settings.users || []).some(
      (u) => u.id !== user.id && (u.email || '').toLowerCase() === email
    );
    if (dupEmail) {
      showToast('Gmail này đã được sử dụng bởi tài khoản khác.', 'error');
      return;
    }
    const users = (settings.users || []).map((u) =>
      u.id === user.id ? { ...u, displayName, email } : u
    );
    await saveSettings({ users });
    showToast('Đã cập nhật Tên hiển thị & Gmail!', 'success');
    if (onProfileUpdated) onProfileUpdated();
  });

  modalRoot.querySelector('#profilePassForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const oldPass = modalRoot.querySelector('#profOldPass').value;
    const newPass = modalRoot.querySelector('#profNewPass').value;
    const confirmPass = modalRoot.querySelector('#profConfirmPass').value;

    const settings = await getSettings();
    const freshUser = (settings.users || []).find((u) => u.id === user.id);
    if (!freshUser) return;

    const oldHash = await hashPassword(oldPass);
    if (oldHash !== freshUser.passwordHash) {
      showToast('Mật khẩu hiện tại không đúng.', 'error');
      return;
    }
    if (newPass.length < 4 || newPass !== confirmPass) {
      showToast('Mật khẩu mới cần ≥ 4 ký tự và phải khớp nhau.', 'warning');
      return;
    }

    const newHash = await hashPassword(newPass);
    const users = (settings.users || []).map((u) =>
      u.id === user.id ? { ...u, passwordHash: newHash } : u
    );
    await saveSettings({ users });
    modalRoot.querySelector('#profOldPass').value = '';
    modalRoot.querySelector('#profNewPass').value = '';
    modalRoot.querySelector('#profConfirmPass').value = '';
    showToast('Đã đổi mật khẩu thành công!', 'success');
  });

  modalRoot.querySelector('#profileLogoutBtn')?.addEventListener('click', async () => {
    close();
    if (onLogout) onLogout();
  });
}
