const { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } = require('electron');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { promisify } = require('node:util');
const nodemailer = require('nodemailer');
const {
  clearSecret,
  DEFAULT_MAIL_SETTINGS,
  mergeSettings,
  validateMasterPassword
} = require('./core.cjs');
const scrypt = promisify(crypto.scrypt);

const APP_VERSION = app.getVersion();
const DEFAULT_SETTINGS = {
  auth: null,
  wordpress: { url: '', username: '', password: '' },
  tavilyKey: '',
  claudeKey: '',
  geminiKey: '',
  mail: { ...DEFAULT_MAIL_SETTINGS }
};

const portableDirectory = process.env.PORTABLE_EXECUTABLE_DIR ||
  (app.isPackaged ? path.dirname(app.getPath('exe')) : '');
if (portableDirectory) app.setPath('userData', path.join(portableDirectory, 'أبو الهنا-Data'));

let mainWindow;
let monitorEnabled = false;
let watchers = [];
let activity = [];
let unlocked = false;
let failedLogins = 0;
let loginLockedUntil = 0;
let webServer;
let webServerStarting;
const webSessions = new Map();
const webBootstrapTokens = new Map();
let notificationWriteQueue = Promise.resolve();

const settingsPath = () => path.join(app.getPath('userData'), 'settings.dat');
const integrityPath = () => path.join(app.getPath('userData'), 'integrity.json');
const notificationsPath = () => path.join(app.getPath('userData'), 'notifications.dat');

function recordActivity(action, file = '') {
  activity.unshift({
    at: new Date().toISOString(),
    action,
    file
  });
  activity = activity.slice(0, 40);
}

function monitoredExecutable() {
  return process.env.PORTABLE_EXECUTABLE_FILE || app.getPath('exe');
}

async function readSettings() {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('التخزين الآمن غير متاح في هذا الحساب على Windows.');
  }

  try {
    const encrypted = await fsp.readFile(settingsPath());
    const text = safeStorage.decryptString(encrypted);
    const settings = JSON.parse(text);
    if (!settings || typeof settings !== 'object' || !settings.wordpress) {
      throw new Error('بنية الإعدادات غير صالحة.');
    }
    return {
      ...DEFAULT_SETTINGS,
      ...settings,
      wordpress: { ...DEFAULT_SETTINGS.wordpress, ...settings.wordpress },
      mail: { ...DEFAULT_MAIL_SETTINGS, ...(settings.mail || {}) }
    };
  } catch (error) {
    if (error.code === 'ENOENT') return structuredClone(DEFAULT_SETTINGS);
    if (error.message && error.message.startsWith('تعذر')) throw error;
    throw new Error('تعذرت قراءة الإعدادات المشفّرة؛ لم يتم استبدالها.');
  }
}

async function writeSettings(settings) {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('التخزين الآمن غير متاح في هذا الحساب على Windows.');
  }

  const directory = app.getPath('userData');
  await fsp.mkdir(directory, { recursive: true });
  const encrypted = safeStorage.encryptString(JSON.stringify(settings));
  const temporary = `${settingsPath()}.${crypto.randomUUID()}.tmp`;
  try {
    await fsp.writeFile(temporary, encrypted, { flag: 'wx' });
    await fsp.rename(temporary, settingsPath());
  } catch (error) {
    await fsp.rm(temporary, { force: true });
    throw new Error(`تعذر حفظ الإعدادات بأمان: ${error.message}`);
  }
  recordActivity('حُفظت الإعدادات المشفّرة', 'settings.dat');
}

function publicSettings(settings) {
  return {
    wordpress: {
      url: settings.wordpress.url,
      username: settings.wordpress.username,
      configured: Boolean(settings.wordpress.url && settings.wordpress.username && settings.wordpress.password)
    },
    tavily: { configured: Boolean(settings.tavilyKey) },
    claude: { configured: Boolean(settings.claudeKey) },
    gemini: { configured: Boolean(settings.geminiKey) },
    mail: {
      from: settings.mail.from,
      to: settings.mail.to,
      host: settings.mail.host,
      port: settings.mail.port,
      secure: settings.mail.secure,
      user: settings.mail.user,
      configured: Boolean(settings.mail.host && settings.mail.from && settings.mail.to && settings.mail.user && settings.mail.password),
      verified: Boolean(settings.mail.verified)
    },
    storage: {
      encrypted: safeStorage.isEncryptionAvailable(),
      mode: app.isPackaged ? 'portable' : 'user'
    }
  };
}

function requireUnlocked() {
  if (!unlocked) throw new Error('افتح التطبيق بكلمة المرور الرئيسية أولًا.');
}

async function derivePasswordVerifier(password, salt) {
  return scrypt(password, salt, 64, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 128 * 1024 * 1024
  });
}

async function verifyMasterPassword(password, settings) {
  if (!settings.auth?.salt || !settings.auth?.verifier) throw new Error('أنشئ كلمة المرور الرئيسية أولًا.');
  if (Date.now() < loginLockedUntil) throw new Error('توقفت محاولات الدخول مؤقتًا. انتظر قليلًا ثم أعد المحاولة.');
  if (typeof password !== 'string' || password.length > 256) throw new Error('كلمة المرور غير صحيحة.');

  const salt = Buffer.from(settings.auth.salt, 'base64');
  const expected = Buffer.from(settings.auth.verifier, 'base64');
  const actual = await derivePasswordVerifier(password, salt);
  const matches = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  if (!matches) {
    failedLogins += 1;
    if (failedLogins >= 5) {
      failedLogins = 0;
      loginLockedUntil = Date.now() + 30000;
      throw new Error('أُوقفت المحاولات لمدة 30 ثانية بعد محاولات غير صحيحة.');
    }
    throw new Error('كلمة المرور غير صحيحة.');
  }

  failedLogins = 0;
  loginLockedUntil = 0;
}

async function fetchWithTimeout(url, options, timeout = 12000) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(timeout) });
}

async function testWordPress(settings) {
  const { url, username, password } = settings.wordpress;
  if (!url || !username || !password) throw new Error('أدخل رابط الموقع واسم المستخدم وكلمة مرور التطبيق أولًا.');
  const token = Buffer.from(`${username}:${password}`).toString('base64');
  const response = await fetchWithTimeout(`${url}/wp-json/wp/v2/users/me?context=edit`, {
    headers: { Authorization: `Basic ${token}`, Accept: 'application/json' }
  });
  if (!response.ok) throw new Error(`رفض WordPress الاتصال (HTTP ${response.status}). تحقق من الرابط والصلاحيات.`);
  return 'تم التحقق من اتصال WordPress.';
}

async function testTavily(settings) {
  if (!settings.tavilyKey) throw new Error('احفظ مفتاح Tavily أولًا.');
  const response = await fetchWithTimeout('https://api.tavily.com/search', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${settings.tavilyKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({ query: 'اختبار اتصال أبو الهنا', max_results: 1 })
  }, 15000);
  if (!response.ok) throw new Error(`رفضت Tavily الطلب (HTTP ${response.status}). تحقق من المفتاح وحد الاستخدام.`);
  return 'تم التحقق من اتصال Tavily. قد يحتسب الاختبار ضمن استخدام الخدمة.';
}

async function testClaude(settings) {
  if (!settings.claudeKey) throw new Error('احفظ مفتاح Claude أولًا.');
  const response = await fetchWithTimeout('https://api.anthropic.com/v1/models?limit=1', {
    headers: {
      'x-api-key': settings.claudeKey,
      'anthropic-version': '2023-06-01',
      Accept: 'application/json'
    }
  });
  if (!response.ok) throw new Error(`رفض Claude الاتصال (HTTP ${response.status}). تحقق من المفتاح وصلاحيات API.`);
  return 'تم التحقق من اتصال Claude.';
}

async function testGemini(settings) {
  if (!settings.geminiKey) throw new Error('احفظ مفتاح Gemini أولًا.');
  const response = await fetchWithTimeout('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', {
    headers: {
      'x-goog-api-key': settings.geminiKey,
      Accept: 'application/json'
    }
  });
  if (!response.ok) throw new Error(`رفض Gemini الاتصال (HTTP ${response.status}). تحقق من المفتاح وصلاحيات API.`);
  return 'تم التحقق من اتصال Gemini.';
}

async function testService(service) {
  try {
    const settings = await readSettings();
    if (service === 'wordpress') return await testWordPress(settings);
    if (service === 'tavily') return await testTavily(settings);
    if (service === 'claude') return await testClaude(settings);
    if (service === 'gemini') return await testGemini(settings);
    throw new Error('الخدمة المطلوبة غير معروفة.');
  } catch (error) {
    await addNotification(service, error.message);
    throw error;
  }
}

async function sendEmail(settings, message, requireVerified = true) {
  const mail = settings.mail;
  if (!mail?.host || !mail.from || !mail.to || !mail.user || !mail.password) {
    throw new Error('أكمل إعدادات SMTP والبريد المرسل والمستلم أولًا.');
  }
  if (requireVerified && !mail.verified) throw new Error('اختبر إعدادات SMTP قبل تفعيل إشعارات البريد.');

  const transport = nodemailer.createTransport({
    host: mail.host,
    port: mail.port,
    secure: mail.secure,
    requireTLS: !mail.secure,
    auth: { user: mail.user, pass: mail.password },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000
  });
  try {
    return await transport.sendMail({
      from: { name: 'أبو الهنا', address: mail.from },
      to: mail.to,
      subject: message.subject,
      text: message.text
    });
  } finally {
    transport.close();
  }
}

async function readNotifications() {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('التخزين الآمن غير متاح لقراءة الإشعارات.');
  try {
    const encrypted = await fsp.readFile(notificationsPath());
    const items = JSON.parse(safeStorage.decryptString(encrypted));
    if (!Array.isArray(items)) throw new Error('صيغة سجل الإشعارات غير صالحة.');
    return items.slice(0, 100);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw new Error('تعذرت قراءة سجل الإشعارات المشفّر؛ لم يتم استبداله.');
  }
}

async function writeNotifications(items) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('التخزين الآمن غير متاح لحفظ الإشعارات.');
  const directory = app.getPath('userData');
  await fsp.mkdir(directory, { recursive: true });
  const temporary = `${notificationsPath()}.${crypto.randomUUID()}.tmp`;
  try {
    await fsp.writeFile(temporary, safeStorage.encryptString(JSON.stringify(items)), { flag: 'wx' });
    await fsp.rename(temporary, notificationsPath());
  } catch (error) {
    await fsp.rm(temporary, { force: true });
    throw new Error(`تعذر حفظ سجل الإشعارات بأمان: ${error.message}`);
  }
}

async function addNotification(source, message, sendEmailOnError = true) {
  const save = notificationWriteQueue.then(async () => {
    const items = await readNotifications();
    const item = {
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      source: String(source || 'النظام').slice(0, 80),
      message: String(message || 'حدث خطأ غير معروف.').slice(0, 1200)
    };
    await writeNotifications([item, ...items].slice(0, 100));
    return item;
  });
  notificationWriteQueue = save.catch(() => {});
  const item = await save;

  if (sendEmailOnError) {
    const settings = await readSettings();
    if (settings.mail.verified) {
      try {
        await sendEmail(settings, {
          subject: `أبو الهنا | تنبيه من ${item.source}`,
          text: `حدث تنبيه في أبو الهنا.\n\nالوقت: ${item.at}\nالمصدر: ${item.source}\nالتفاصيل: ${item.message}`
        });
      } catch (error) {
        await addNotification('البريد', `تعذر إرسال تنبيه البريد: ${error.message}`, false);
      }
    }
  }
  return item;
}

async function clearNotifications() {
  const save = notificationWriteQueue.then(() => writeNotifications([]));
  notificationWriteQueue = save.catch(() => {});
  await save;
}

async function getWordPressArticles() {
  const settings = await readSettings();
  const { url, username, password } = settings.wordpress;
  if (!url || !username || !password) throw new Error('اربط WordPress من الإعدادات أولًا.');
  const authorization = Buffer.from(`${username}:${password}`).toString('base64');
  const fetchPosts = async status => {
    const endpoint = new URL('/wp-json/wp/v2/posts', url);
    endpoint.searchParams.set('status', status);
    endpoint.searchParams.set('context', 'edit');
    endpoint.searchParams.set('per_page', '100');
    endpoint.searchParams.set('_fields', 'id,title,content,excerpt,link,status,date,modified,slug,categories,tags,featured_media,meta');
    const response = await fetchWithTimeout(endpoint, {
      headers: { Authorization: `Basic ${authorization}`, Accept: 'application/json' }
    }, 15000);
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.message || result.code || `أعاد WordPress الحالة HTTP ${response.status}.`);
    }

    async function wordPressRequest(settings, pathname, options = {}) {
      const { url, username, password } = settings.wordpress;
      if (!url || !username || !password) throw new Error('اربط WordPress من الإعدادات أولًا.');
      const authorization = Buffer.from(`${username}:${password}`).toString('base64');
      const response = await fetchWithTimeout(`${url}${pathname}`, {
        ...options,
        headers: {
          Authorization: `Basic ${authorization}`,
          Accept: 'application/json',
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
          ...(options.headers || {})
        }
      }, 15000);
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(result.message || result.code || `أعاد WordPress الحالة HTTP ${response.status}.`);
      }
      return result;
    }

    async function getFihajState() {
      const settings = await readSettings();
      const authorization = Buffer.from(`${settings.wordpress.username}:${settings.wordpress.password}`).toString('base64');
      const draftsResponse = await fetchWithTimeout(`${settings.wordpress.url}/wp-json/wp/v2/posts?status=draft&context=edit&per_page=100&_fields=id,title,content,meta,status,modified`, {
        headers: { Authorization: `Basic ${authorization}`, Accept: 'application/json' }
      }, 15000);
      const drafts = await draftsResponse.json().catch(() => []);
      if (!draftsResponse.ok) throw new Error(drafts.message || drafts.code || `أعاد WordPress الحالة HTTP ${draftsResponse.status}.`);
      const formatting = drafts
        .filter(post => !post.meta?._mirqa_article_styled)
        .map(post => ({ id: post.id, title: typeof post.title === 'object' ? post.title.rendered : post.title }));
      const publishing = drafts
        .filter(post => post.meta?._mirqa_article_styled === '1')
        .map(post => ({ id: post.id, title: typeof post.title === 'object' ? post.title.rendered : post.title }));
      return {
        activePreset: 'النمط النشط في ووردبريس',
        formattingMode: 'sync',
        publishMode: 'manual',
        formatting,
        publishing
      };
    }

    async function createFihajArticle(input) {
      const settings = await readSettings();
      const title = String(input?.title || '').trim();
      const content = String(input?.content || '').trim();
      if (!title && !/<h1\b[^>]*>/i.test(content)) {
        throw new Error('أدخل عنوانًا للمقال، أو أدرج عنوان H1 داخل المحتوى.');
      }
      if (!content || !content.replace(/<[^>]*>/g, '').trim()) {
        throw new Error('أدخل محتوى المقال.');
      }
      const contentSource = /<(h1|h2)\b/i.test(content) ? content : `<h1>${escapeWordPressHtml(title)}</h1>${content}`;
      return wordPressRequest(settings, '/wp-json/wp/v2/posts', {
        method: 'POST',
        body: JSON.stringify({ title, content: contentSource, status: 'draft' })
      });
    }

    function escapeWordPressHtml(value) {
      return String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
    }

    async function updateWordPressArticle(input) {
      const settings = await readSettings();
      const id = Number(input?.id);
      if (!Number.isInteger(id) || id < 1) throw new Error('معرّف المقال غير صالح.');
      const body = {};
      if (typeof input.title === 'string') body.title = input.title;
      if (typeof input.content === 'string') body.content = input.content;
      if (typeof input.status === 'string' && ['draft', 'publish', 'pending', 'private'].includes(input.status)) body.status = input.status;
      if (Array.isArray(input.categories)) body.categories = input.categories.map(Number).filter(Number.isInteger);
      if (Array.isArray(input.tags)) body.tags = input.tags.map(Number).filter(Number.isInteger);
      if (typeof input.featuredMedia === 'number') body.featured_media = input.featuredMedia;
      if (Object.keys(body).length === 0) throw new Error('لم ترسل أي تغييرات للمقال.');
      return wordPressRequest(settings, `/wp-json/wp/v2/posts/${id}`, { method: 'POST', body: JSON.stringify(body) });
    }

    async function deleteWordPressArticle(postId, force = false) {
      const settings = await readSettings();
      const id = Number(postId);
      if (!Number.isInteger(id) || id < 1) throw new Error('معرّف المقال غير صالح.');
      return wordPressRequest(settings, `/wp-json/wp/v2/posts/${id}?force=${force ? 'true' : 'false'}`, { method: 'DELETE' });
    }

    async function applyFihajStyle(postId) {
      const settings = await readSettings();
      const id = Number(postId);
      if (!Number.isInteger(id) || id < 1) throw new Error('معرّف المقال غير صالح.');
      return wordPressRequest(settings, `/wp-json/wp/v2/posts/${id}`, {
        method: 'POST',
        body: JSON.stringify({
          status: 'draft',
          meta: {
            _mirqa_article_styled: '1'
          }
        })
      });
    }

    async function publishFihajArticle(postId) {
      const settings = await readSettings();
      const id = Number(postId);
      if (!Number.isInteger(id) || id < 1) throw new Error('معرّف المقال غير صالح.');
      return wordPressRequest(settings, `/wp-json/wp/v2/posts/${id}`, {
        method: 'POST',
        body: JSON.stringify({ status: 'publish' })
      });
    }
    if (!Array.isArray(result)) throw new Error('أعاد WordPress قائمة مقالات بصيغة غير متوقعة.');
    return result;
  };

  try {
    const [published, drafts] = await Promise.all([
      fetchPosts('publish'),
      fetchPosts('draft')
    ]);
    return {
      site: url,
      published,
      drafts,
      fetchedAt: new Date().toISOString()
    };
  } catch (error) {
    await addNotification('WordPress', `تعذر تحميل قائمة المقالات: ${error.message}`);
    throw error;
  }
}

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function runIntegrityScan() {
  const checks = [];
  const executable = monitoredExecutable();
  const userData = app.getPath('userData');
  const hasSecureStorage = safeStorage.isEncryptionAvailable();
  checks.push({
    name: 'التخزين الآمن في Windows',
    ok: hasSecureStorage,
    detail: hasSecureStorage ? 'متاح لحماية مفاتيح الخدمات.' : 'غير متاح؛ لن تُحفظ الأسرار.'
  });

  try {
    const stat = await fsp.stat(executable);
    const currentHash = await hashFile(executable);
    let baseline;
    try {
      baseline = JSON.parse(await fsp.readFile(integrityPath(), 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('ملف خط الأساس غير صالح.');
    }

    if (!baseline) {
      await fsp.mkdir(userData, { recursive: true });
      await fsp.writeFile(integrityPath(), JSON.stringify({
        version: APP_VERSION,
        sha256: currentHash,
        establishedAt: new Date().toISOString()
      }, null, 2), { flag: 'wx' });
      checks.push({
        name: 'ملف التطبيق التنفيذي',
        ok: true,
        detail: `تم إنشاء خط أساس للمقارنة (${Math.round(stat.size / 1024 / 1024)} MB).`
      });
    } else {
      const matches = baseline.sha256 === currentHash;
      checks.push({
        name: 'ملف التطبيق التنفيذي',
        ok: matches,
        detail: matches ? 'لم يتغير منذ إنشاء خط الأساس.' : 'اكتُشف اختلاف عن خط الأساس المحفوظ.'
      });
    }
  } catch (error) {
    checks.push({ name: 'ملف التطبيق التنفيذي', ok: false, detail: error.message });
  }

  try {
    await readSettings();
    checks.push({
      name: 'مخزن الإعدادات',
      ok: true,
      detail: 'الإعدادات قابلة للفك والتحليل، أو لم تُنشأ بعد.'
    });
  } catch (error) {
    checks.push({ name: 'مخزن الإعدادات', ok: false, detail: error.message });
  }

  try {
    await readNotifications();
    checks.push({
      name: 'سجل الإشعارات المشفّر',
      ok: true,
      detail: 'سجل الإشعارات قابل للقراءة بأمان، أو لم يُنشأ بعد.'
    });
  } catch (error) {
    checks.push({ name: 'سجل الإشعارات المشفّر', ok: false, detail: error.message });
  }

  return {
    at: new Date().toISOString(),
    checks,
    ok: checks.every(check => check.ok)
  };
}

function startFileMonitor() {
  for (const watcher of watchers) watcher.close();
  watchers = [];
  const userData = app.getPath('userData');
  const watched = [
    { directory: userData, allowed: new Set(['settings.dat', 'integrity.json', 'notifications.dat']) },
    { directory: path.dirname(monitoredExecutable()), allowed: new Set([path.basename(monitoredExecutable())]) }
  ];

  for (const item of watched) {
    try {
      const watcher = fs.watch(item.directory, { persistent: false }, (_event, fileName) => {
        const name = fileName && fileName.toString();
        if (name && item.allowed.has(name)) {
          recordActivity('رُصد تغيير في ملف التطبيق', name);
        }
      });
      watcher.on('error', error => recordActivity(`تعذرت مراقبة الملفات: ${error.message}`));
      watchers.push(watcher);
    } catch (error) {
      recordActivity(`تعذرت مراقبة مجلد التطبيق: ${error.message}`);
    }
  }

  monitorEnabled = watchers.length > 0;
  recordActivity(
    monitorEnabled ? 'بدأت مراقبة ملفات التطبيق المحددة' : 'لم تبدأ مراقبة ملفات التطبيق',
    'settings.dat, integrity.json, executable'
  );
}

ipcMain.handle('auth:status', async () => {
  const settings = await readSettings();
  return {
    initialized: Boolean(settings.auth?.salt && settings.auth?.verifier),
    secureStorageAvailable: safeStorage.isEncryptionAvailable()
  };
});

ipcMain.handle('auth:setup', async (_event, input) => {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('التخزين الآمن في Windows غير متاح.');
  const settings = await readSettings();
  if (settings.auth?.salt && settings.auth?.verifier) throw new Error('تم إعداد كلمة المرور الرئيسية مسبقًا.');
  const password = validateMasterPassword(input?.password);
  if (password !== input?.confirm) throw new Error('تأكيد كلمة المرور غير مطابق.');
  const salt = crypto.randomBytes(16);
  const verifier = await derivePasswordVerifier(password, salt);
  settings.auth = {
    salt: salt.toString('base64'),
    verifier: verifier.toString('base64')
  };
  await writeSettings(settings);
  unlocked = true;
  failedLogins = 0;
  recordActivity('تم إعداد كلمة المرور الرئيسية');
  return { ok: true };
});

ipcMain.handle('auth:login', async (_event, input) => {
  const settings = await readSettings();
  await verifyMasterPassword(input?.password, settings);
  unlocked = true;
  recordActivity('تم فتح التطبيق');
  return { ok: true };
});

ipcMain.handle('settings:get', async () => {
  requireUnlocked();
  return publicSettings(await readSettings());
});

ipcMain.handle('settings:save', async (_event, input) => {
  requireUnlocked();
  const current = await readSettings();
  const next = mergeSettings(current, input);
  await writeSettings(next);
  return publicSettings(next);
});

ipcMain.handle('settings:clear-secret', async (_event, service) => {
  requireUnlocked();
  const current = await readSettings();
  const next = clearSecret(current, service);
  await writeSettings(next);
  return publicSettings(next);
});

ipcMain.handle('service:test', async (_event, service) => {
  requireUnlocked();
  const message = await testService(service);
  recordActivity(`نجح اختبار اتصال ${service}`);
  return { ok: true, message };
});

ipcMain.handle('wordpress:articles', async () => {
  requireUnlocked();
  return getWordPressArticles();
});

ipcMain.handle('wordpress:article:update', async (_event, input) => {
  requireUnlocked();
  try {
    const result = await updateWordPressArticle(input);
    recordActivity('تم تعديل مقال ووردبريس', String(result.id || input?.id || ''));
    return result;
  } catch (error) {
    await addNotification('WordPress', `تعذر تعديل المقال: ${error.message}`);
    throw error;
  }
});

ipcMain.handle('wordpress:article:delete', async (_event, input) => {
  requireUnlocked();
  const id = typeof input === 'object' ? input.id : input;
  const force = typeof input === 'object' ? Boolean(input.force) : false;
  try {
    const result = await deleteWordPressArticle(id, force);
    recordActivity(force ? 'حُذف مقال نهائيًا من ووردبريس' : 'نُقل مقال إلى سلة ووردبريس', String(id));
    return result;
  } catch (error) {
    await addNotification('WordPress', `تعذر حذف المقال: ${error.message}`);
    throw error;
  }
});

ipcMain.handle('fihaj:state', async () => {
  requireUnlocked();
  return getFihajState();
});

ipcMain.handle('fihaj:article:create', async (_event, input) => {
  requireUnlocked();
  try {
    const result = await createFihajArticle(input);
    recordActivity('تم إنشاء مقال فِهاج', String(result.id || ''));
    return result;
  } catch (error) {
    await addNotification('فِهاج', `تعذر إنشاء المقال: ${error.message}`);
    throw error;
  }
});

ipcMain.handle('fihaj:style:apply', async (_event, id) => {
  requireUnlocked();
  try {
    const result = await applyFihajStyle(id);
    recordActivity('تم تطبيق نسق فِهاج', String(id));
    return result;
  } catch (error) {
    await addNotification('فِهاج', `تعذر تطبيق النسق: ${error.message}`);
    throw error;
  }
});

ipcMain.handle('fihaj:article:publish', async (_event, id) => {
  requireUnlocked();
  try {
    const result = await publishFihajArticle(id);
    recordActivity('تم نشر مقال فِهاج', String(id));
    return result;
  } catch (error) {
    await addNotification('فِهاج', `تعذر نشر المقال: ${error.message}`);
    throw error;
  }
});

ipcMain.handle('notifications:get', async () => {
  requireUnlocked();
  return readNotifications();
});

ipcMain.handle('notifications:clear', async () => {
  requireUnlocked();
  await clearNotifications();
  return { ok: true };
});

ipcMain.handle('mail:test', async () => {
  requireUnlocked();
  const settings = await readSettings();
  try {
    await sendEmail(settings, {
      subject: 'اختبار إشعارات أبو الهنا',
      text: `تم إرسال رسالة الاختبار بنجاح.\nالوقت: ${new Date().toISOString()}`
    }, false);
    settings.mail.verified = true;
    await writeSettings(settings);
    return { ok: true, message: 'تم إرسال رسالة الاختبار. فُعّلت تنبيهات البريد.' };
  } catch (error) {
    await addNotification('البريد', `فشل اختبار بريد الإشعارات: ${error.message}`, false);
    throw new Error(`فشل إرسال رسالة الاختبار: ${error.message}`);
  }
});

ipcMain.handle('web:open', async () => {
  requireUnlocked();
  const url = await startLocalWebServer();
  await shell.openExternal(url);
  return { ok: true };
});



ipcMain.handle('external:open', async (_event, value) => {
  requireUnlocked();
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('رابط المقال غير صالح.');
  }
  const settings = await readSettings();
  if (url.protocol !== 'https:' || url.origin !== settings.wordpress.url) {
    throw new Error('يمكن فتح روابط HTTPS من موقع WordPress المتصل فقط.');
  }
  await shell.openExternal(url.href);
  return { ok: true };
});

ipcMain.handle('integrity:scan', async () => {
  requireUnlocked();
  return runIntegrityScan();
});

ipcMain.handle('monitor:get', async () => {
  requireUnlocked();
  return {
  enabled: monitorEnabled,
  scope: 'ملفات التطبيق وإعداداته فقط',
  activity
  };
});

ipcMain.handle('updates:check', async () => {
  requireUnlocked();
  return {
    configured: false,
    updated: false,
    message: 'التحديث الذاتي عبر الإنترنت مؤجل حتى إعداد خادم تحديثات خاص وآمن.'
  };
});

ipcMain.handle('app:info', async () => ({
  version: APP_VERSION,
  packaged: app.isPackaged,
  platform: process.platform,
  storageMode: app.isPackaged ? 'portable' : 'user'
}));

async function readWebBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (Buffer.byteLength(raw, 'utf8') > 32768) {
      throw Object.assign(new Error('الطلب أكبر من المسموح.'), { statusCode: 413 });
    }
  }
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw Object.assign(new Error('صيغة البيانات غير صالحة.'), { statusCode: 400 });
  }
}

function sendWebJson(res, status, value, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    ...headers
  });
  res.end(JSON.stringify(value));
}

function webSessionToken(req) {
  const cookies = String(req.headers.cookie || '').split(';');
  for (const cookie of cookies) {
    const [name, ...parts] = cookie.trim().split('=');
    if (name === 'abu_web_session') return parts.join('=');
  }
  return '';
}

function hasWebSession(req) {
  const token = webSessionToken(req);
  const expiresAt = webSessions.get(token);
  if (!token || !expiresAt) return false;
  if (expiresAt <= Date.now()) {
    webSessions.delete(token);
    return false;
  }
  webSessions.set(token, Date.now() + 30 * 60 * 1000);
  return true;
}

function webOrigin(req) {
  return `${req.socket.encrypted ? 'https' : 'http'}://${req.headers.host}`;
}

function isLoopbackAddress(value) {
  return value === '127.0.0.1' || value === '::1' || value === '::ffff:127.0.0.1';
}

function isAllowedWebPeer(req, server) {
  return server.webAccess.mode === 'local' &&
    isLoopbackAddress(req.socket.remoteAddress) &&
    req.headers.host === `127.0.0.1:${server.address().port}`;
}

async function handleLocalWebRequest(req, res, server) {
  if (!isAllowedWebPeer(req, server)) {
    return sendWebJson(res, 403, { error: 'الاتصال المحلي غير مسموح.' });
  }
  const origin = webOrigin(req);
  const expectedOrigin = `http://127.0.0.1:${server.address().port}`;
  if (!['GET', 'HEAD'].includes(req.method) && req.headers.origin !== expectedOrigin) {
    return sendWebJson(res, 403, { error: 'مصدر الطلب غير مسموح.' });
  }

  const url = new URL(req.url, origin);
  const staticFiles = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/index.html': ['index.html', 'text/html; charset=utf-8'],
    '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
    '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
    '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
    '/icon.svg': ['icon.svg', 'image/svg+xml'],
    '/sw.js': ['sw.js', 'text/javascript; charset=utf-8']
  };
  if (req.method === 'GET' && staticFiles[url.pathname]) {
    const [name, contentType] = staticFiles[url.pathname];
    let body = await fsp.readFile(path.join(__dirname, 'web', name), 'utf8');
    if (name === 'sw.js') body = body.replaceAll('__APP_VERSION__', APP_VERSION);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': name === 'sw.js' ? 'no-cache' : 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    });
    return res.end(body);
  }

  if (req.method === 'POST' && url.pathname === '/api/login') {
    const input = await readWebBody(req);
    const suppliedToken = typeof input.token === 'string' ? input.token : '';
    const expectedToken = webBootstrapTokens.get(suppliedToken);
    const supplied = Buffer.from(suppliedToken);
    const expected = Buffer.from(expectedToken?.value || '');
    if (!expectedToken || expectedToken.expiresAt <= Date.now() ||
      supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
      throw Object.assign(new Error('افتح نسخة الويب من داخل تطبيق أبو الهنا.'), { statusCode: 401 });
    }
    webBootstrapTokens.delete(suppliedToken);
    const token = crypto.randomBytes(32).toString('base64url');
    webSessions.set(token, Date.now() + 30 * 60 * 1000);
    return sendWebJson(res, 200, { ok: true }, {
      'Set-Cookie': `abu_web_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=1800${req.socket.encrypted ? '; Secure' : ''}`
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/session') {
    if (!hasWebSession(req)) return sendWebJson(res, 401, { error: 'سجّل الدخول أولًا.' });
    return sendWebJson(res, 200, { authenticated: true });
  }

  if (!hasWebSession(req)) return sendWebJson(res, 401, { error: 'انتهت الجلسة؛ سجّل الدخول مجددًا.' });

  if (req.method === 'POST' && url.pathname === '/api/logout') {
    webSessions.delete(webSessionToken(req));
    return sendWebJson(res, 200, { ok: true }, {
      'Set-Cookie': `abu_web_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${req.socket.encrypted ? '; Secure' : ''}`
    });
  }
  if (req.method === 'GET' && url.pathname === '/api/settings') {
    return sendWebJson(res, 200, publicSettings(await readSettings()));
  }
  if (req.method === 'POST' && url.pathname === '/api/settings') {
    const current = await readSettings();
    const next = mergeSettings(current, await readWebBody(req));
    await writeSettings(next);
    return sendWebJson(res, 200, publicSettings(next));
  }
  if (req.method === 'POST' && url.pathname === '/api/settings/clear-secret') {
    const input = await readWebBody(req);
    const next = clearSecret(await readSettings(), input.service);
    await writeSettings(next);
    return sendWebJson(res, 200, publicSettings(next));
  }
  if (req.method === 'POST' && url.pathname === '/api/services/test') {
    const input = await readWebBody(req);
    const message = await testService(input.service);
    return sendWebJson(res, 200, { ok: true, message });
  }
  if (req.method === 'GET' && url.pathname === '/api/wordpress/articles') {
    return sendWebJson(res, 200, await getWordPressArticles());
  }
  if (req.method === 'GET' && url.pathname === '/api/notifications') {
    return sendWebJson(res, 200, { items: await readNotifications() });
  }
  if (req.method === 'DELETE' && url.pathname === '/api/notifications') {
    await clearNotifications();
    return sendWebJson(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/mail/test') {
    const settings = await readSettings();
    try {
      await sendEmail(settings, {
        subject: 'اختبار إشعارات أبو الهنا',
        text: `تم إرسال رسالة الاختبار بنجاح.\nالوقت: ${new Date().toISOString()}`
      }, false);
      settings.mail.verified = true;
      await writeSettings(settings);
      return sendWebJson(res, 200, { ok: true, message: 'تم إرسال رسالة الاختبار وتفعيل البريد.' });
    } catch (error) {
      await addNotification('البريد', `فشل اختبار بريد الإشعارات: ${error.message}`, false);
      throw Object.assign(new Error(`فشل إرسال رسالة الاختبار: ${error.message}`), { statusCode: 502 });
    }
  }

  return sendWebJson(res, 404, { error: 'المسار غير موجود.' });
}

async function startLocalWebServer() {
  if (webServer?.listening) return createWebAccessUrl(webServer.address().port);
  if (webServerStarting) return webServerStarting;

  webServerStarting = new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      void handleLocalWebRequest(req, res, server).catch(error => {
        if (res.headersSent) return res.destroy(error);
        sendWebJson(res, error.statusCode || 500, { error: error.message || 'تعذر إكمال الطلب.' });
      });
    });
    server.webAccess = { mode: 'local' };
    const onError = error => reject(error);
    server.once('error', onError);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', onError);
      webServer = server;
      resolve(createWebAccessUrl(server.address().port));
    });
  }).finally(() => {
    webServerStarting = undefined;
  });

  return webServerStarting;
}

function createWebAccessUrl(port, mobileAddress = '') {
  const token = crypto.randomBytes(32).toString('base64url');
  for (const [value, entry] of webBootstrapTokens) {
    if (entry.expiresAt <= Date.now()) webBootstrapTokens.delete(value);
  }
  webBootstrapTokens.set(token, { value: token, expiresAt: Date.now() + 2 * 60 * 1000 });
  const origin = mobileAddress ? `https://${mobileAddress}:${port}` : `http://127.0.0.1:${port}`;
  return `${origin}/#token=${token}`;
}









function stopLocalWebServer() {
  webSessions.clear();
  webBootstrapTokens.clear();
  if (webServer?.listening) webServer.close();
  webServer = undefined;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 850,
    minWidth: 960,
    minHeight: 640,
    title: 'أبو الهنا',
    backgroundColor: '#f5f7f4',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', event => event.preventDefault());
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html')).catch(error => {
    dialog.showErrorBox('تعذر فتح أبو الهنا', error.message);
    app.quit();
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    await fsp.mkdir(app.getPath('userData'), { recursive: true });
    startFileMonitor();
    createWindow();
  }).catch(error => {
    dialog.showErrorBox('تعذر تشغيل أبو الهنا', error.message);
    app.quit();
  });
}

app.on('window-all-closed', () => {
  for (const watcher of watchers) watcher.close();
  watchers = [];
  stopLocalWebServer();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', stopLocalWebServer);
