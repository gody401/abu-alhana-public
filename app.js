const serviceNames = { wordpress: 'WordPress', tavily: 'Tavily', claude: 'Claude', gemini: 'Gemini', mail: 'SMTP' };
const loginView = document.querySelector('#login-view');
const shell = document.querySelector('#app-shell');
const toastBox = document.querySelector('#toast');
let toastTimer;
let articleData = { published: [], drafts: [] };
let articleFilter = 'all';

function toast(message) {
  toastBox.textContent = message;
  toastBox.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastBox.classList.remove('show'), 3200);
}

function message(id, text, isError = false) {
  const element = document.querySelector(`#${id}`);
  element.textContent = text;
  element.classList.toggle('error', isError);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function showView(name) {
  for (const view of document.querySelectorAll('.view')) view.classList.toggle('active', view.id === `view-${name}`);
  for (const item of document.querySelectorAll('.nav-item')) item.classList.toggle('active', item.dataset.view === name);
  document.querySelector('#crumb').textContent = { dashboard: 'نظرة عامة', articles: 'المقالات', settings: 'الإعدادات' }[name];
  if (name === 'articles') loadArticles();
}

function updateService(name, configured) {
  for (const id of [`status-${name}`, `panel-status-${name}`]) {
    const badge = document.querySelector(`#${id}`);
    if (!badge) continue;
    badge.textContent = configured ? 'مهيأ' : 'غير مربوط';
    badge.classList.toggle('success', configured);
  }
}

async function loadSettings() {
  const data = await api('/api/settings');
  for (const name of Object.keys(serviceNames).filter(name => name !== 'mail')) {
    updateService(name, data[name].configured);
  }
  document.querySelector('#wp-url').value = data.wordpress.url || '';
  document.querySelector('#wp-user').value = data.wordpress.username || '';
  document.querySelector('#wp-indicator').dataset.state = data.wordpress.configured ? 'configured' : 'unknown';
  document.querySelector('#wp-indicator').title = data.wordpress.configured
    ? 'بيانات WordPress محفوظة؛ الاتصال غير مختبر'
    : 'WordPress غير مربوط';

  const mail = data.mail;
  document.querySelector('#mail-from').value = mail.from || '';
  document.querySelector('#mail-to').value = mail.to || '';
  document.querySelector('#smtp-host').value = mail.host || '';
  document.querySelector('#smtp-port').value = mail.port || 587;
  document.querySelector('#smtp-user').value = mail.user || '';
  document.querySelector('#smtp-secure').checked = Boolean(mail.secure);
  const status = document.querySelector('#mail-status');
  status.textContent = mail.verified ? 'البريد يعمل' : mail.configured ? 'بانتظار الاختبار' : 'غير مُعدّ';
  status.classList.toggle('success', mail.verified);
  status.classList.toggle('warning', mail.configured && !mail.verified);
}

async function loadNotifications() {
  const list = document.querySelector('#notification-list');
  try {
    const { items } = await api('/api/notifications');
    const badge = document.querySelector('#notification-count');
    badge.textContent = items.length > 99 ? '99+' : String(items.length);
    badge.hidden = items.length === 0;
    list.replaceChildren();
    if (!items.length) {
      const empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = 'لا توجد إشعارات.';
      list.append(empty);
      return;
    }
    for (const item of items) {
      const row = document.createElement('article');
      row.className = 'notification-item';
      const source = document.createElement('strong');
      source.textContent = item.source || 'النظام';
      const details = document.createElement('p');
      details.textContent = item.message || '';
      const at = document.createElement('time');
      at.textContent = new Date(item.at).toLocaleString('ar');
      row.append(source, details, at);
      list.append(row);
    }
  } catch (error) {
    list.replaceChildren();
    const failure = document.createElement('p');
    failure.className = 'empty';
    failure.textContent = error.message;
    list.append(failure);
  }
}

function titleOf(post) {
  return typeof post.title === 'string' ? post.title : post.title?.rendered || post.title?.raw || 'مقال بلا عنوان';
}

function dateOf(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('ar');
}

function safeArticleLink(value) {
  try {
    const url = new URL(value);
    const site = new URL(articleData.site);
    return url.protocol === 'https:' && url.origin === site.origin ? url.href : '';
  } catch {
    return '';
  }
}

function drawArticles() {
  const list = document.querySelector('#article-list');
  const query = document.querySelector('#article-search').value.trim().toLocaleLowerCase('ar');
  const sortBy = document.querySelector('#article-sort').value;
  const items = [
    ...(articleFilter === 'draft' ? [] : articleData.published.map(post => ({ post, status: 'منشور' }))),
    ...(articleFilter === 'publish' ? [] : articleData.drafts.map(post => ({ post, status: 'مسودة' })))
  ].filter(item => titleOf(item.post).toLocaleLowerCase('ar').includes(query));

  items.sort((a, b) => {
    if (sortBy === 'title') return titleOf(a.post).localeCompare(titleOf(b.post), 'ar');
    const field = sortBy === 'date' ? 'date' : 'modified';
    return new Date(b.post[field] || 0) - new Date(a.post[field] || 0);
  });

  list.replaceChildren();
  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = 'لا توجد مقالات تطابق التصفية.';
    list.append(empty);
    return;
  }
  for (const item of items) {
    const row = document.createElement('article');
    row.className = 'article-row';
    const detail = document.createElement('div');
    const title = document.createElement('a');
    title.className = 'article-title';
    title.textContent = titleOf(item.post);
    const link = safeArticleLink(item.status === 'مسودة' && articleData.site
      ? new URL(`/wp-admin/post.php?post=${encodeURIComponent(item.post.id)}&action=edit`, articleData.site).href
      : item.post.link);
    if (link) {
      title.href = link;
      title.target = '_blank';
      title.rel = 'noopener noreferrer';
    }
    const meta = document.createElement('div');
    meta.className = 'article-meta';
    meta.textContent = `${item.status}${dateOf(item.post.modified || item.post.date) ? ` · ${dateOf(item.post.modified || item.post.date)}` : ''}`;
    detail.append(title, meta);
    const status = document.createElement('span');
    status.className = 'article-status';
    status.textContent = item.status;
    row.append(detail, status);
    list.append(row);
  }
}

async function loadArticles() {
  const button = document.querySelector('#refresh-articles');
  button.disabled = true;
  try {
    message('article-message', 'جارٍ تحميل المقالات…');
    articleData = await api('/api/wordpress/articles');
    drawArticles();
    document.querySelector('#articles-updated').textContent = `آخر تحديث: ${new Date(articleData.fetchedAt).toLocaleString('ar')}`;
    message('article-message', `المنشورة: ${articleData.published.length} · المسودات: ${articleData.drafts.length}`);
  } catch (error) {
    message('article-message', error.message, true);
    await loadNotifications();
  } finally {
    button.disabled = false;
  }
}

async function saveService(service) {
  const data = {};
  if (service === 'wordpress') {
    data.wordpress = {
      url: document.querySelector('#wp-url').value.trim(),
      username: document.querySelector('#wp-user').value.trim(),
      password: document.querySelector('#wp-password').value
    };
  } else {
    data[`${service}Key`] = document.querySelector(`#${service}-key`).value;
  }
  try {
    await api('/api/settings', { method: 'POST', body: JSON.stringify(data) });
    if (service === 'wordpress') document.querySelector('#wp-password').value = '';
    else document.querySelector(`#${service}-key`).value = '';
    await loadSettings();
    message('service-message', `حُفظت إعدادات ${serviceNames[service]} مشفّرة.`);
  } catch (error) {
    message('service-message', error.message, true);
  }
}

async function clearSecret(service) {
  if (!window.confirm(`هل تريد حذف كلمة مرور ${serviceNames[service]} المحفوظة؟`)) return;
  try {
    await api('/api/settings/clear-secret', { method: 'POST', body: JSON.stringify({ service }) });
    if (service === 'wordpress') document.querySelector('#wp-password').value = '';
    else if (service === 'mail') document.querySelector('#smtp-password').value = '';
    else document.querySelector(`#${service}-key`).value = '';
    await loadSettings();
  } catch (error) {
    toast(error.message);
  }
}

for (const form of document.querySelectorAll('[data-save]')) {
  form.addEventListener('click', () => saveService(form.dataset.save));
}
for (const button of document.querySelectorAll('[data-test]')) {
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const result = await api('/api/services/test', {
        method: 'POST',
        body: JSON.stringify({ service: button.dataset.test })
      });
      message('service-message', result.message);
      if (button.dataset.test === 'wordpress') {
        document.querySelector('#wp-indicator').dataset.state = 'connected';
        document.querySelector('#wp-indicator').title = 'WordPress متصل';
      }
    } catch (error) {
      message('service-message', error.message, true);
      if (button.dataset.test === 'wordpress') {
        document.querySelector('#wp-indicator').dataset.state = 'error';
        document.querySelector('#wp-indicator').title = 'تعذر الاتصال بـ WordPress';
      }
    } finally {
      button.disabled = false;
      await loadNotifications();
    }
  });
}
for (const button of document.querySelectorAll('[data-clear]')) {
  button.addEventListener('click', () => clearSecret(button.dataset.clear));
}

for (const button of document.querySelectorAll('[data-view], [data-go]')) {
  button.addEventListener('click', () => showView(button.dataset.view || button.dataset.go));
}
document.querySelector('#refresh-articles').addEventListener('click', loadArticles);
document.querySelector('#article-search').addEventListener('input', drawArticles);
document.querySelector('#article-sort').addEventListener('change', drawArticles);
for (const button of document.querySelectorAll('[data-filter]')) {
  button.addEventListener('click', () => {
    articleFilter = button.dataset.filter;
    for (const item of document.querySelectorAll('[data-filter]')) item.classList.toggle('active', item === button);
    drawArticles();
  });
}
document.querySelector('#wp-indicator').addEventListener('click', () => showView('settings'));
document.querySelector('#notification-bell').addEventListener('click', async event => {
  const panel = document.querySelector('#notification-panel');
  panel.hidden = !panel.hidden;
  event.currentTarget.setAttribute('aria-expanded', String(!panel.hidden));
  if (!panel.hidden) {
    try {
      await loadNotifications();
    } catch (error) {
      toast(error.message);
    }
  }
});
document.querySelector('#clear-notifications').addEventListener('click', async () => {
  if (!window.confirm('هل تريد مسح سجل الإشعارات؟')) return;
  try {
    await api('/api/notifications', { method: 'DELETE' });
    await loadNotifications();
  } catch (error) {
    toast(error.message);
  }
});
document.querySelector('#save-mail').addEventListener('click', async () => {
  const mail = {
    from: document.querySelector('#mail-from').value.trim(),
    to: document.querySelector('#mail-to').value.trim(),
    host: document.querySelector('#smtp-host').value.trim(),
    port: document.querySelector('#smtp-port').value,
    secure: document.querySelector('#smtp-secure').checked,
    user: document.querySelector('#smtp-user').value.trim(),
    password: document.querySelector('#smtp-password').value
  };
  try {
    await api('/api/settings', { method: 'POST', body: JSON.stringify({ mail }) });
    document.querySelector('#smtp-password').value = '';
    await loadSettings();
    message('mail-message', 'حُفظت إعدادات البريد مشفّرة. أرسل رسالة اختبار لتفعيل التنبيهات.');
  } catch (error) {
    message('mail-message', error.message, true);
  }
});
document.querySelector('#test-mail').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const result = await api('/api/mail/test', { method: 'POST', body: '{}' });
    message('mail-message', result.message);
    await loadSettings();
  } catch (error) {
    message('mail-message', error.message, true);
    await loadNotifications();
  } finally {
    button.disabled = false;
  }
});
document.querySelector('#logout-button').addEventListener('click', async () => {
  try {
    await api('/api/logout', { method: 'POST', body: '{}' });
    shell.hidden = true;
    loginView.hidden = false;
  } catch (error) {
    toast(error.message);
  }
});

async function enterApp() {
  loginView.hidden = true;
  shell.hidden = false;
  const results = await Promise.allSettled([loadSettings(), loadNotifications()]);
  const error = results.find(result => result.status === 'rejected');
  if (error) toast(error.reason.message);
}

async function restoreWebSession() {
  const token = new URLSearchParams(location.hash.slice(1)).get('token');
  if (location.hash) history.replaceState(null, '', location.pathname);
  try {
    if (token) {
      await api('/api/login', { method: 'POST', body: JSON.stringify({ token }) });
    } else {
      await api('/api/session');
    }
    await enterApp();
  } catch (error) {
    try {
      await api('/api/session');
      await enterApp();
    } catch {
      message('login-message', error.message);
      loginView.hidden = false;
    }
  }
}

document.querySelector('#retry-session').addEventListener('click', restoreWebSession);
restoreWebSession().catch(error => {
  message('login-message', error.message, true);
  loginView.hidden = false;
});

if (location.protocol === 'https:' && 'serviceWorker' in navigator) {
  let reloadingForUpdate = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloadingForUpdate) return;
    reloadingForUpdate = true;
    location.reload();
  });
  navigator.serviceWorker.register('/sw.js').then(registration => {
    registration.update().catch(error => console.error('تعذر التحقق من تحديث نسخة الهاتف:', error));
    setInterval(() => {
      registration.update().catch(error => console.error('تعذر التحقق من تحديث نسخة الهاتف:', error));
    }, 5 * 60 * 1000);
  }).catch(error => console.error('تعذر تفعيل تثبيت نسخة الهاتف:', error));
}
