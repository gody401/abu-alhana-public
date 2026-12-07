const services = ['wordpress', 'tavily', 'claude', 'gemini'];
const serviceNames = {
  wordpress: 'WordPress',
  tavily: 'Tavily',
  claude: 'Claude',
  gemini: 'Gemini',
  mail: 'SMTP'
};

const toast = document.querySelector('#toast');
let toastTimer;

function notify(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3400);
}

function setInlineMessage(element, message, isError = false) {
  element.textContent = message;
  element.classList.toggle('error', isError);
}

function showView(name) {
  for (const view of document.querySelectorAll('.view')) {
    view.classList.toggle('active', view.id === `view-${name}`);
  }
  for (const button of document.querySelectorAll('.nav-item')) {
    button.classList.toggle('active', button.dataset.view === name);
  }
  const labels = {
    dashboard: 'نظرة عامة',
    articles: 'المقالات',
    fihaj: 'فِهاج',
    health: 'الفحص والمراقبة',
    settings: 'الإعدادات'
  };
  document.querySelector('#crumb').textContent = labels[name] || labels.dashboard;
}

function statusLabel(configured) {
  return configured ? 'مهيأ' : 'غير مربوط';
}

function setServiceStatus(name, configured, details) {
  for (const id of [`status-${name}`, `panel-status-${name}`]) {
    const badge = document.getElementById(id);
    if (!badge) continue;
    badge.textContent = statusLabel(configured);
    badge.classList.toggle('success', configured);
  }
  const detail = document.getElementById(`detail-${name}`);
  if (detail) detail.textContent = details || (configured ? 'بيانات الاتصال محفوظة مشفّرة.' : 'لم تُحفظ بيانات الاتصال بعد.');
}

function setWordPressIndicator(state) {
  const indicator = document.querySelector('#wp-indicator');
  if (!indicator) return;
  indicator.dataset.state = state;
  indicator.title = {
    connected: 'WordPress متصل',
    configured: 'بيانات WordPress محفوظة؛ الاتصال غير مختبر',
    error: 'تعذر الاتصال بـ WordPress',
    unknown: 'WordPress غير مربوط'
  }[state];
  indicator.setAttribute('aria-label', indicator.title);
}

function setMailStatus(mail) {
  const status = document.querySelector('#mail-status');
  if (!status) return;
  const configured = Boolean(mail.configured);
  status.textContent = mail.verified ? 'البريد يعمل' : configured ? 'بانتظار الاختبار' : 'غير مُعدّ';
  status.classList.toggle('success', mail.verified);
  status.classList.toggle('warning', configured && !mail.verified);
}

async function loadSettings() {
  const settings = await window.abu.getSettings();
  setServiceStatus('wordpress', settings.wordpress.configured);
  setServiceStatus('tavily', settings.tavily.configured);
  setServiceStatus('claude', settings.claude.configured);
  setServiceStatus('gemini', settings.gemini.configured);
  document.querySelector('#wp-url').value = settings.wordpress.url || '';
  document.querySelector('#wp-user').value = settings.wordpress.username || '';
  setWordPressIndicator(settings.wordpress.configured ? 'configured' : 'unknown');
  const mail = settings.mail;
  document.querySelector('#mail-from').value = mail.from || '';
  document.querySelector('#mail-to').value = mail.to || '';
  document.querySelector('#smtp-host').value = mail.host || '';
  document.querySelector('#smtp-port').value = mail.port || 587;
  document.querySelector('#smtp-user').value = mail.user || '';
  document.querySelector('#smtp-secure').checked = Boolean(mail.secure);
  setMailStatus(mail);
  document.querySelector('#summary-storage').textContent = settings.storage.encrypted ? 'مشفّر' : 'غير متاح';
  document.querySelector('#storage-secure').textContent = settings.storage.encrypted ? 'مفعّل عبر Windows' : 'غير متاح';
  document.querySelector('#storage-mode').textContent = settings.storage.mode === 'portable' ? 'محمول بجانب التطبيق' : 'مجلد المستخدم';
}

async function saveService(service) {
  const message = document.querySelector('#service-message');
  setInlineMessage(message, 'جارٍ حفظ الإعدادات…');
  const settings = {};

  if (service === 'wordpress') {
    settings.wordpress = {
      url: document.querySelector('#wp-url').value.trim(),
      username: document.querySelector('#wp-user').value.trim(),
      password: document.querySelector('#wp-password').value
    };
  } else {
    settings[`${service}Key`] = document.querySelector(`#${service}-key`).value;
  }

  try {
    await window.abu.saveSettings(settings);
    if (service === 'wordpress') document.querySelector('#wp-password').value = '';
    else document.querySelector(`#${service}-key`).value = '';
    await loadSettings();
    setInlineMessage(message, `حُفظت إعدادات ${serviceNames[service]} بأمان.`);
    notify('تم حفظ الإعدادات المشفّرة.');
  } catch (error) {
    setInlineMessage(message, error.message, true);
  }
}

async function clearSecret(service) {
  const message = document.querySelector(service === 'mail' ? '#mail-message' : '#service-message');
  if (!window.confirm(`هل تريد حذف بيانات الدخول المحفوظة لخدمة ${serviceNames[service]}؟`)) return;
  try {
    await window.abu.clearSecret(service);
    if (service === 'wordpress') document.querySelector('#wp-password').value = '';
    else if (service === 'mail') document.querySelector('#smtp-password').value = '';
    else document.querySelector(`#${service}-key`).value = '';
    await loadSettings();
    setInlineMessage(message, service === 'mail'
      ? 'حُذفت كلمة مرور SMTP؛ أُوقفت تنبيهات البريد.'
      : `حُذفت بيانات الدخول المحفوظة لـ${serviceNames[service]}.`);
  } catch (error) {
    setInlineMessage(message, error.message, true);
  }
}

async function testConnection(service, button) {
  const message = document.querySelector('#service-message');
  button.disabled = true;
  const original = button.textContent;
  button.textContent = 'جارٍ الاختبار…';
  setInlineMessage(message, `جارٍ اختبار اتصال ${serviceNames[service]}…`);
  try {
    const result = await window.abu.testService(service);
    setInlineMessage(message, result.message);
    if (service === 'wordpress') setWordPressIndicator('connected');
    notify(result.message);
  } catch (error) {
    setInlineMessage(message, error.message, true);
    if (service === 'wordpress') setWordPressIndicator('error');
    await loadNotifications();
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

function renderScan(result) {
  const list = document.querySelector('#scan-results');
  document.querySelector('#scan-time').textContent = new Date(result.at).toLocaleString('ar');
  list.replaceChildren();
  for (const check of result.checks) {
    const row = document.createElement('div');
    row.className = 'result-row';
    const mark = document.createElement('span');
    mark.className = `result-mark${check.ok ? '' : ' fail'}`;
    mark.textContent = check.ok ? '✓' : '!';
    const content = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = check.name;
    const detail = document.createElement('small');
    detail.textContent = check.detail;
    content.append(title, detail);
    row.append(mark, content);
    list.append(row);
  }
  notify(result.ok ? 'اكتمل الفحص دون ملاحظات.' : 'اكتمل الفحص، راجع النتائج.');
}

async function refreshMonitor() {
  const result = await window.abu.getMonitor();
  document.querySelector('#summary-monitor').textContent = result.enabled ? 'نشطة' : 'غير نشطة';
  document.querySelector('#monitor-status').textContent = result.enabled ? 'نشطة' : 'غير نشطة';
  const list = document.querySelector('#monitor-events');
  list.replaceChildren();
  if (!result.activity.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = 'لا توجد أحداث بعد.';
    list.append(empty);
    return;
  }
  for (const item of result.activity) {
    const row = document.createElement('div');
    row.className = 'event-row';
    const label = document.createElement('span');
    label.textContent = item.file ? `${item.action} — ${item.file}` : item.action;
    const time = document.createElement('time');
    time.textContent = new Date(item.at).toLocaleTimeString('ar');
    row.append(label, time);
    list.append(row);
  }
}

async function loadAppInfo() {
  const info = await window.abu.getAppInfo();
  document.querySelector('#app-version').textContent = info.version;
  document.querySelector('#footer-version').textContent = `الإصدار ${info.version}`;
}

async function initializeAuth() {
  const gate = document.querySelector('#auth-gate');
  const shell = document.querySelector('#app-shell');
  const title = document.querySelector('#auth-title');
  const description = document.querySelector('#auth-description');
  const confirmWrap = document.querySelector('#auth-confirm-wrap');
  const submit = document.querySelector('#auth-submit');
  const password = document.querySelector('#auth-password');
  const confirm = document.querySelector('#auth-confirm');
  const message = document.querySelector('#auth-message');
  let needsSetup;

  try {
    const status = await window.abu.getAuthStatus();
    if (!status.secureStorageAvailable) throw new Error('Windows لا يوفّر التخزين الآمن؛ لم يتم فتح الإعدادات.');
    needsSetup = !status.initialized;
  } catch (error) {
    gate.hidden = false;
    setInlineMessage(message, error.message, true);
    submit.disabled = true;
    return;
  }

  gate.hidden = false;
  shell.hidden = true;
  confirmWrap.hidden = !needsSetup;
  title.textContent = needsSetup ? 'إعداد كلمة المرور' : 'أبو الهنا';
  description.textContent = needsSetup
    ? 'أنشئ كلمة مرور رئيسية لحماية الخدمات على هذا الجهاز.'
    : 'أدخل كلمة المرور الرئيسية لفتح مساحة العمل الخاصة.';
  submit.textContent = needsSetup ? 'إنشاء كلمة المرور وفتح التطبيق' : 'فتح التطبيق';
  password.autocomplete = needsSetup ? 'new-password' : 'current-password';
  password.minLength = needsSetup ? 12 : 0;

  document.querySelector('#auth-form').addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    setInlineMessage(message, needsSetup ? 'جارٍ إعداد الحماية…' : 'جارٍ التحقق…');
    try {
      if (needsSetup) {
        await window.abu.setupAuth({ password: password.value, confirm: confirm.value });
      } else {
        await window.abu.login({ password: password.value });
      }
      gate.hidden = true;
      shell.hidden = false;
      password.value = '';
      confirm.value = '';
      await Promise.all([loadSettings(), loadAppInfo(), refreshMonitor(), loadNotifications()]);
    } catch (error) {
      setInlineMessage(message, error.message, true);
      password.focus();
    } finally {
      submit.disabled = false;
    }
  });

  password.focus();
}

let articleData = { published: [], drafts: [] };
let articleFilter = 'all';

function articleTitle(post) {
  if (typeof post.title === 'string') return post.title;
  return post.title?.rendered || post.title?.raw || 'مقال بلا عنوان';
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

function articleDate(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('ar');
}

function drawArticles() {
  const list = document.querySelector('#article-list');
  if (!list) return;
  const query = document.querySelector('#article-search').value.trim().toLocaleLowerCase('ar');
  const sortBy = document.querySelector('#article-sort').value;
  const rows = [
    ...(articleFilter === 'draft' ? [] : articleData.published.map(post => ({ post, status: 'منشور' }))),
    ...(articleFilter === 'publish' ? [] : articleData.drafts.map(post => ({ post, status: 'مسودة' })))
  ].filter(({ post }) => articleTitle(post).toLocaleLowerCase('ar').includes(query));

  rows.sort((a, b) => {
    if (sortBy === 'title') return articleTitle(a.post).localeCompare(articleTitle(b.post), 'ar');
    const field = sortBy === 'date' ? 'date' : 'modified';
    return new Date(b.post[field] || 0) - new Date(a.post[field] || 0);
  });

  list.replaceChildren();
  if (!rows.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = articleData.published.length || articleData.drafts.length
      ? 'لا توجد مقالات تطابق البحث.'
      : 'لا توجد مقالات في هذا القسم.';
    list.append(empty);
    return;
  }

  for (const { post, status } of rows) {
    const row = document.createElement('article');
    row.className = 'article-row';
    const content = document.createElement('div');
    const title = document.createElement('a');
    const link = safeArticleLink(status === 'مسودة' && articleData.site
      ? new URL(`/wp-admin/post.php?post=${encodeURIComponent(post.id)}&action=edit`, articleData.site).href
      : post.link);
    title.className = 'article-title';
    title.textContent = articleTitle(post);
    if (link) {
      title.href = link;
      title.addEventListener('click', async event => {
        event.preventDefault();
        try {
          await window.abu.openExternal(link);
        } catch (error) {
          notify(error.message);
        }
      });
    }
    const meta = document.createElement('div');
    meta.className = 'article-meta';
    meta.textContent = `${status}${articleDate(post.modified || post.date) ? ` · ${articleDate(post.modified || post.date)}` : ''}`;
    content.append(title, meta);
    const badge = document.createElement('span');
    badge.className = `badge${status === 'منشور' ? ' success' : ' warning'}`;
    badge.textContent = status;
    const actions = document.createElement('div');
    actions.className = 'article-actions';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'button secondary';
    edit.textContent = 'تعديل';
    edit.addEventListener('click', async () => {
      const currentTitle = articleTitle(post);
      const currentContent = typeof post.content === 'object' ? post.content.raw || post.content.rendered || '' : post.content || '';
      const titleValue = window.prompt('عنوان المقال', currentTitle);
      if (titleValue === null) return;
      const contentValue = window.prompt('محتوى المقال بصيغة HTML', currentContent);
      if (contentValue === null) return;
      try {
        await window.abu.updateWordPressArticle({ id: post.id, title: titleValue, content: contentValue });
        notify('تم حفظ التعديلات في ووردبريس.');
        await loadArticles();
      } catch (error) {
        notify(error.message);
      }
    });
    const trash = document.createElement('button');
    trash.type = 'button';
    trash.className = 'button danger';
    trash.textContent = 'إلى السلة';
    trash.addEventListener('click', async () => {
      if (!window.confirm(`هل تريد نقل «${articleTitle(post)}» إلى سلة ووردبريس؟`)) return;
      try {
        await window.abu.deleteWordPressArticle({ id: post.id, force: false });
        notify('نُقل المقال إلى سلة ووردبريس.');
        await loadArticles();
      } catch (error) {
        notify(error.message);
      }
    });
    actions.append(edit, trash);
    row.append(content, badge, actions);
    list.append(row);
  }
}

async function loadArticles() {
  const button = document.querySelector('#refresh-articles');
  const message = document.querySelector('#article-message');
  button.disabled = true;
  button.textContent = 'جارٍ التحديث…';
  setInlineMessage(message, 'جارٍ تحميل المقالات من WordPress…');
  try {
    articleData = await window.abu.getWordPressArticles();
    drawArticles();
    document.querySelector('#articles-updated').textContent =
      `آخر تحديث: ${new Date(articleData.fetchedAt).toLocaleString('ar')}`;
    setInlineMessage(message, `تم تحميل ${articleData.published.length} منشور و${articleData.drafts.length} مسودة.`);
  } catch (error) {
    setInlineMessage(message, error.message, true);
    await loadNotifications();
    notify(error.message);
  } finally {
    button.disabled = false;
    button.textContent = 'تحديث القائمة';
  }
}

function renderNotifications(items) {
  const badge = document.querySelector('#notification-count');
  const list = document.querySelector('#notification-list');
  badge.textContent = items.length > 99 ? '99+' : String(items.length);
  badge.hidden = items.length === 0;
  list.replaceChildren();
  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = 'لا توجد إشعارات.';
    list.append(empty);
    return;
  }
  for (const item of items) {
    const row = document.createElement('article');
    row.className = 'notification-item';
    const source = document.createElement('strong');
    source.textContent = item.source || 'النظام';
    const message = document.createElement('p');
    message.textContent = item.message || '';
    const time = document.createElement('time');
    time.textContent = new Date(item.at).toLocaleString('ar');
    row.append(source, message, time);
    list.append(row);
  }
}

async function loadNotifications() {
  try {
    renderNotifications(await window.abu.getNotifications());
  } catch (error) {
    const list = document.querySelector('#notification-list');
    list.replaceChildren();
    const failure = document.createElement('p');
    failure.className = 'empty-state error-text';
    failure.textContent = error.message;
    list.append(failure);
  }
}

async function saveMailSettings() {
  const message = document.querySelector('#mail-message');
  const input = {
    from: document.querySelector('#mail-from').value.trim(),
    to: document.querySelector('#mail-to').value.trim(),
    host: document.querySelector('#smtp-host').value.trim(),
    port: document.querySelector('#smtp-port').value,
    secure: document.querySelector('#smtp-secure').checked,
    user: document.querySelector('#smtp-user').value.trim(),
    password: document.querySelector('#smtp-password').value
  };
  try {
    await window.abu.saveSettings({ mail: input });
    document.querySelector('#smtp-password').value = '';
    await loadSettings();
    setInlineMessage(message, 'حُفظت إعدادات البريد مشفّرة. أرسل رسالة اختبار لتفعيل التنبيهات.');
  } catch (error) {
    setInlineMessage(message, error.message, true);
  }
}

async function testMailSettings(button) {
  const message = document.querySelector('#mail-message');
  button.disabled = true;
  try {
    const result = await window.abu.testMail();
    await loadSettings();
    setInlineMessage(message, result.message);
    notify(result.message);
  } catch (error) {
    setInlineMessage(message, error.message, true);
    await loadNotifications();
  } finally {
    button.disabled = false;
  }
}

for (const button of document.querySelectorAll('[data-view], [data-go]')) {
  button.addEventListener('click', () => {
    const view = button.dataset.view || button.dataset.go;
    showView(view);
    if (view === 'articles') loadArticles();
    if (view === 'fihaj') loadFihaj();
  });
}

for (const button of document.querySelectorAll('[data-save]')) {
  button.addEventListener('click', () => saveService(button.dataset.save));
}

for (const button of document.querySelectorAll('[data-test]')) {
  button.addEventListener('click', () => testConnection(button.dataset.test, button));
}

for (const button of document.querySelectorAll('[data-clear]')) {
  button.addEventListener('click', () => clearSecret(button.dataset.clear));
}

document.querySelector('#wp-indicator').addEventListener('click', () => {
  showView('settings');
  document.querySelector('#wp-url').scrollIntoView({ behavior: 'smooth', block: 'center' });
});

document.querySelector('#notification-bell').addEventListener('click', async event => {
  const panel = document.querySelector('#notification-panel');
  panel.hidden = !panel.hidden;
  event.currentTarget.setAttribute('aria-expanded', String(!panel.hidden));
  if (!panel.hidden) await loadNotifications();
});

document.querySelector('#clear-notifications').addEventListener('click', async () => {
  if (!window.confirm('هل تريد مسح سجل الإشعارات؟')) return;
  try {
    await window.abu.clearNotifications();
    renderNotifications([]);
  } catch (error) {
    notify(error.message);
  }
});

document.querySelector('#refresh-articles').addEventListener('click', loadArticles);
document.querySelector('#article-search').addEventListener('input', drawArticles);
document.querySelector('#article-sort').addEventListener('change', drawArticles);
for (const button of document.querySelectorAll('[data-article-filter]')) {
  button.addEventListener('click', () => {
    articleFilter = button.dataset.articleFilter;
    for (const filter of document.querySelectorAll('[data-article-filter]')) {
      filter.classList.toggle('active', filter === button);
    }
    drawArticles();
  });
}

document.querySelector('#save-mail').addEventListener('click', saveMailSettings);
document.querySelector('#test-mail').addEventListener('click', event => testMailSettings(event.currentTarget));
document.querySelector('#open-web').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await window.abu.openWeb();
    notify('فُتحت نسخة الويب المحلية في المتصفح.');
  } catch (error) {
    notify(error.message);
  } finally {
    button.disabled = false;
  }
});

document.querySelector('#setup-phone').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  button.textContent = 'جارٍ تجهيز الاتصال الآمن…';
  try {
    const info = await window.abu.setupPhoneAccess();
    document.querySelector('#phone-certificate-url').value = info.certificateUrl;
    document.querySelector('#phone-app-url').value = info.url;
    document.querySelector('#phone-fingerprint').textContent = `بصمة الشهادة للتحقق: ${info.fingerprint}`;
    document.querySelector('#phone-setup').hidden = false;
    document.querySelector('#phone-message').textContent = `الخادم جاهز على ${info.address}. أبقِ التطبيق مفتوحًا واتصل بالـWi-Fi نفسه من الهاتف.`;
  } catch (error) {
    notify(error.message);
  } finally {
    button.disabled = false;
    button.textContent = 'تجهيز iPhone محليًا';
  }
});

for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', async () => {
    const input = document.querySelector(`#${button.dataset.copy}`);
    try {
      await navigator.clipboard.writeText(input.value);
      notify('نُسخ الرابط.');
    } catch (error) {
      notify(`تعذر نسخ الرابط: ${error.message}`);
    }
  });
}

document.querySelector('#scan-button').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  button.textContent = 'جارٍ الفحص…';
  try {
    renderScan(await window.abu.runIntegrityScan());
    await refreshMonitor();
  } catch (error) {
    notify(error.message);
  } finally {
    button.disabled = false;
    button.textContent = 'افحص الآن';
  }
});

document.querySelector('#update-button').addEventListener('click', async () => {
  const result = await window.abu.checkUpdates();
  setInlineMessage(document.querySelector('#update-message'), result.message);
});

function fihajRow(post, kind) {
  const row = document.createElement('article');
  row.className = 'fihaj-list-row';
  const content = document.createElement('div');
  content.className = 'fihaj-list-content';
  const title = document.createElement('strong');
  title.textContent = post.title || 'مقال بلا عنوان';
  content.append(title);
  const actions = document.createElement('div');
  actions.className = 'fihaj-row-actions';
  if (kind === 'formatting') {
    const apply = document.createElement('button');
    apply.type = 'button';
    apply.className = 'button secondary';
    apply.textContent = 'تطبيق النسق';
    apply.addEventListener('click', async () => {
      apply.disabled = true;
      try {
        const result = await window.abu.applyFihajStyle(post.id);
        notify(result.message);
        await loadFihaj();
      } catch (error) {
        notify(error.message);
      } finally {
        apply.disabled = false;
      }
    });
    actions.append(apply);
  } else {
    const publish = document.createElement('button');
    publish.type = 'button';
    publish.className = 'button primary';
    publish.textContent = 'نشر';
    publish.addEventListener('click', async () => {
      if (!window.confirm(`هل تريد نشر «${post.title || 'المقال'}»؟`)) return;
      publish.disabled = true;
      try {
        const result = await window.abu.publishFihajArticle(post.id);
        if (!result.published) throw new Error((result.errors || []).join('؛ ') || 'تعذر نشر المقال.');
        notify('تم نشر المقال بنجاح.');
        await loadFihaj();
      } catch (error) {
        notify(error.message);
      } finally {
        publish.disabled = false;
      }
    });
    actions.append(publish);
  }
  if (post.edit) {
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'button secondary';
    edit.textContent = 'فتح في ووردبريس';
    edit.addEventListener('click', async () => {
      try {
        await window.abu.openExternal(post.edit);
      } catch (error) {
        notify(error.message);
      }
    });
    actions.append(edit);
  }
  row.append(content, actions);
  return row;
}

async function loadFihaj() {
  const formatting = document.querySelector('#fihaj-formatting-list');
  const publishing = document.querySelector('#fihaj-publish-list');
  try {
    const state = await window.abu.getFihajState();
    document.querySelector('#fihaj-active-preset').textContent = `النمط النشط: ${state.activePreset}`;
    document.querySelector('#fihaj-formatting-count').textContent = String(state.formatting.length);
    document.querySelector('#fihaj-publish-count').textContent = String(state.publishing.length);
    formatting.replaceChildren();
    publishing.replaceChildren();
    if (!state.formatting.length) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = 'لا توجد مقالات.';
      formatting.append(empty);
    } else {
      state.formatting.forEach(post => formatting.append(fihajRow(post, 'formatting')));
    }
    if (!state.publishing.length) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = 'لا توجد مسودات جاهزة للنشر.';
      publishing.append(empty);
    } else {
      state.publishing.forEach(post => publishing.append(fihajRow(post, 'publish')));
    }
  } catch (error) {
    formatting.replaceChildren();
    publishing.replaceChildren();
    const failure = document.createElement('p');
    failure.className = 'empty-state error-text';
    failure.textContent = error.message;
    formatting.append(failure);
  }
}

document.querySelector('#refresh-fihaj').addEventListener('click', loadFihaj);
document.querySelector('#create-fihaj').addEventListener('click', async event => {
  const button = event.currentTarget;
  const message = document.querySelector('#fihaj-create-message');
  button.disabled = true;
  setInlineMessage(message, 'جارٍ اعتماد المقال في ووردبريس…');
  try {
    const result = await window.abu.createFihajArticle({
      title: document.querySelector('#fihaj-title').value,
      content: document.querySelector('#fihaj-content').value
    });
    document.querySelector('#fihaj-title').value = '';
    document.querySelector('#fihaj-content').value = '';
    setInlineMessage(message, `أُنشئ المقال «${result.title}» كمسودة${result.tags?.length ? ` وبوسم ${result.tags.length} وسوم` : ''}.`);
    notify('تم إنشاء مسودة فِهاج بنجاح.');
    await loadFihaj();
  } catch (error) {
    setInlineMessage(message, error.message, true);
  } finally {
    button.disabled = false;
  }
});

window.addEventListener('DOMContentLoaded', async () => {
  try {
    await loadAppInfo();
    await initializeAuth();
  } catch (error) {
    notify(`تعذر تحميل حالة التطبيق: ${error.message}`);
  }
});
