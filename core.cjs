const MAX_SECRET_LENGTH = 4096;
const DEFAULT_MAIL_SETTINGS = Object.freeze({
  from: '',
  to: '',
  host: '',
  port: 587,
  secure: false,
  user: '',
  password: '',
  verified: false
});

function cleanText(value, maxLength = 2048) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

function validateHttpsUrl(value, label) {
  const text = cleanText(value, 2048);
  if (!text) return '';

  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`أدخل رابط ${label} صحيحًا.`);
  }

  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error(`يجب أن يستخدم رابط ${label} اتصال HTTPS وألا يتضمن بيانات دخول.`);
  }

  return url.origin;
}

function validateMasterPassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256) {
    throw new Error('اجعل كلمة المرور الرئيسية من 12 إلى 256 محرفًا.');
  }
  return password;
}




function mergeMailSettings(current, input) {
  const previous = current || DEFAULT_MAIL_SETTINGS;
  const from = cleanText(input.from, 320);
  const to = cleanText(input.to, 320);
  const host = cleanText(input.host, 253);
  const user = cleanText(input.user, 256);
  const port = Number(input.port);
  if (typeof input.password !== 'string' || input.password.length > MAX_SECRET_LENGTH) {
    throw new Error('كلمة مرور SMTP غير صالحة أو أطول من الحد المسموح.');
  }
  const password = input.password;
  const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  if (!emailPattern.test(from) || !emailPattern.test(to)) {
    throw new Error('أدخل بريدًا صحيحًا للمرسل وبريدًا صحيحًا للإشعارات.');
  }
  if (!host || /[\s/\\]/.test(host) || !user) {
    throw new Error('أدخل خادم SMTP واسم المستخدم.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('أدخل منفذ SMTP صحيحًا بين 1 و65535.');
  }
  if (!password && !previous.password) {
    throw new Error('أدخل كلمة مرور SMTP.');
  }

  return {
    from,
    to,
    host,
    port,
    secure: input.secure === true,
    user,
    password: password || previous.password,
    verified: false
  };
}

function mergeSettings(current, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('صيغة الإعدادات غير صالحة.');
  }

  const next = {
    auth: current.auth || null,
    wordpress: { ...current.wordpress },
    tavilyKey: current.tavilyKey || '',
    claudeKey: current.claudeKey || '',
    geminiKey: current.geminiKey || '',
    mail: { ...DEFAULT_MAIL_SETTINGS, ...(current.mail || {}) }
  };

  if (input.wordpress && typeof input.wordpress === 'object') {
    const wordpress = input.wordpress;
    next.wordpress.url = validateHttpsUrl(wordpress.url || '', 'موقع WordPress');
    next.wordpress.username = cleanText(wordpress.username, 256);
    const password = cleanText(wordpress.password, MAX_SECRET_LENGTH).replace(/\s/g, '');
    if (password) next.wordpress.password = password;
  }

  for (const [field, label] of [
    ['tavilyKey', 'Tavily'],
    ['claudeKey', 'Claude'],
    ['geminiKey', 'Gemini']
  ]) {
    if (Object.prototype.hasOwnProperty.call(input, field)) {
      const secret = cleanText(input[field], MAX_SECRET_LENGTH);
      if (secret) next[field] = secret;
    }
  }

  if (input.mail && typeof input.mail === 'object' && !Array.isArray(input.mail)) {
    next.mail = mergeMailSettings(next.mail, input.mail);
  }

  return next;
}

function clearSecret(settings, service) {
  const next = {
    ...settings,
    wordpress: { ...settings.wordpress }
  };

  if (service === 'wordpress') {
    next.wordpress.password = '';
  } else if (service === 'tavily') {
    next.tavilyKey = '';
  } else if (service === 'claude') {
    next.claudeKey = '';
  } else if (service === 'gemini') {
    next.geminiKey = '';
  } else if (service === 'mail') {
    next.mail = { ...(next.mail || DEFAULT_MAIL_SETTINGS), password: '', verified: false };
  } else {
    throw new Error('الخدمة المطلوبة غير معروفة.');
  }

  return next;
}

module.exports = {
  clearSecret,
  DEFAULT_MAIL_SETTINGS,
  mergeSettings,
  validateHttpsUrl,
  validateMasterPassword
};
